import { Chess } from 'chess.js';
import { EVENTS, ERROR_CODES } from './events.js';
import { SocketError } from './utils.js';
import { createGameRoom } from './gameRooms.js';
import { toGame } from './broadcast.js';
import { createClock, clockSnapshot, flagged, msUntilFlag, pressClock, stopClock } from './clock.js';

// Server-authoritative live game state. applyMove() is the ONLY way a live game's position changes.
//
// moveNo contract: the client sends the number of plies already played (0 for White's first move).
// It must equal the server's ply count, otherwise the move is STALE_MOVE (protects against
// double-sends and moves made from an out-of-date board). game:moved carries the new ply count.

export const STATUS = { ACTIVE: 'ACTIVE', FINISHED: 'FINISHED', ABORTED: 'ABORTED' };

const games = new Map(); // gameId -> state

/**
 * Called by Game Logic after the game document exists (matchmaking / challenge).
 * Creates the socket room and the live position. Idempotent per gameId.
 * timeControl: { baseMs, incMs } (SPEC time controls); omit for an untimed game.
 */
export function startLiveGame({ gameId, white, black, fen, timeControl }) {
  const id = String(gameId);
  if (!games.has(id)) {
    const clock = timeControl ? createClock(timeControl) : null; // validates before anything is created
    createGameRoom({ gameId: id, white, black });
    games.set(id, {
      gameId: id,
      chess: fen ? new Chess(fen) : new Chess(),
      moves: [], // { san, uci, fen, by, timeLeftMs, at }
      status: STATUS.ACTIVE,
      clock,
      flagTimer: null,
      result: null,
      endReason: null,
    });
  }
  return games.get(id);
}

export const getLiveGame = (gameId) => games.get(String(gameId)) ?? null;

export function removeLiveGame(gameId) {
  const game = getLiveGame(gameId);
  if (game) clearTimeout(game.flagTimer);
  return games.delete(String(gameId));
}

// Minimal game end (Step 6: timeout). Idempotent; later steps add the other end conditions.
function endGame(game, { result, reason }, now = Date.now()) {
  if (game.status !== STATUS.ACTIVE) return;
  game.status = STATUS.FINISHED;
  game.result = result;
  game.endReason = reason;
  clearTimeout(game.flagTimer);
  game.flagTimer = null;
  if (game.clock) stopClock(game.clock, now);

  toGame(game.gameId, EVENTS.GAME_OVER, {
    gameId: game.gameId,
    result,
    reason,
    clocks: game.clock ? clockSnapshot(game.clock, now) : null,
    serverTs: now,
  });
}

function endOnTimeout(game, now) {
  const loser = game.clock.running;
  endGame(game, { result: loser === 'w' ? '0-1' : '1-0', reason: 'TIMEOUT' }, now);
}

// One timer per game, set to fire when the running side's time hits zero, so a player who
// closes the tab still loses on time. Rescheduled after every move.
function scheduleFlag(game) {
  clearTimeout(game.flagTimer);
  game.flagTimer = null;
  const ms = game.clock && msUntilFlag(game.clock, Date.now());
  if (ms === null || ms === undefined || game.status !== STATUS.ACTIVE) return;

  game.flagTimer = setTimeout(() => {
    const now = Date.now();
    if (game.status !== STATUS.ACTIVE) return;
    if (flagged(game.clock, now)) endOnTimeout(game, now);
    else scheduleFlag(game); // fired a little early; try again
  }, ms + 1);
  game.flagTimer.unref?.();
}

// Public snapshot (no internal objects). Used for game:state in later steps.
export function getGameState(gameId) {
  const game = getLiveGame(gameId);
  if (!game) return null;
  const now = Date.now();
  return {
    gameId: game.gameId,
    fen: game.chess.fen(),
    turn: game.chess.turn(),
    moveNo: game.moves.length,
    moves: game.moves.map(({ san, uci, by, timeLeftMs, at }) => ({ san, uci, by, timeLeftMs, at })),
    status: game.status,
    result: game.result,
    endReason: game.endReason,
    clocks: game.clock ? clockSnapshot(game.clock, now) : null,
    clockRunning: game.clock?.running ?? null,
    timeControl: game.clock ? { baseMs: game.clock.baseMs, incMs: game.clock.incMs } : null,
    serverTs: now,
  };
}

function findLegalMove(chess, from, to, promotion) {
  const candidates = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (candidates.length === 0) throw new SocketError(ERROR_CODES.ILLEGAL_MOVE, 'Illegal move');

  const isPromotion = candidates.some((m) => m.promotion);
  if (isPromotion && !promotion) {
    throw new SocketError(ERROR_CODES.PROMOTION_REQUIRED, 'Choose a promotion piece');
  }
  // chess.js would silently ignore a promotion piece on a normal move; reject it instead.
  if (!isPromotion && promotion) throw new SocketError(ERROR_CODES.ILLEGAL_MOVE, 'Not a promotion move');
  return { from, to, ...(promotion ? { promotion } : {}) };
}

/**
 * Engine `move` action. ctx comes from the socket guard: the sender is already known
 * to be an authenticated player of this game with colour ctx.colour.
 */
export function applyMove({ gameId, colour, uci, promotion, moveNo }) {
  const game = getLiveGame(gameId);
  if (!game) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');

  // Server time only. A flag that fell before this event ends the game, whoever sent it.
  const now = Date.now();
  if (game.status === STATUS.ACTIVE && game.clock && flagged(game.clock, now)) endOnTimeout(game, now);
  if (game.status !== STATUS.ACTIVE) throw new SocketError(ERROR_CODES.GAME_OVER, 'Game is over');

  const { chess } = game;
  if (colour !== chess.turn()) throw new SocketError(ERROR_CODES.NOT_YOUR_TURN, 'Not your turn');
  if (moveNo !== game.moves.length) {
    throw new SocketError(ERROR_CODES.STALE_MOVE, `Expected moveNo ${game.moves.length}`);
  }

  const move = chess.move(findLegalMove(chess, uci.slice(0, 2), uci.slice(2, 4), promotion));

  if (game.clock) {
    pressClock(game.clock, colour, now);
    scheduleFlag(game);
  }
  const clocks = game.clock ? clockSnapshot(game.clock, now) : null;

  const record = {
    san: move.san,
    uci: move.lan,
    fen: chess.fen(),
    by: colour,
    timeLeftMs: clocks ? clocks[colour] : null,
    at: now,
  };
  game.moves.push(record);

  const payload = {
    gameId: game.gameId,
    san: record.san,
    uci: record.uci,
    fen: record.fen,
    clocks,
    turn: chess.turn(),
    moveNo: game.moves.length,
    serverTs: now,
  };
  toGame(game.gameId, EVENTS.GAME_MOVED, payload);
  return payload;
}
