import { Chess } from 'chess.js';
import { EVENTS, ERROR_CODES } from './events.js';
import { SocketError } from './utils.js';
import { createGameRoom, getGameRoom, removeGameRoom } from './gameRooms.js';
import { toGame } from './broadcast.js';
import { createClock, clockSnapshot, flagged, msUntilFlag, pressClock, stopClock } from './clock.js';
import { detectOutcome, timeoutOutcome, winFor, other, RESULTS, END_REASONS } from './outcome.js';
import { env } from '../config/env.js';
import { withGameLock } from './gameLock.js';

// Server-authoritative live game state. applyMove() is the ONLY way a live game's position changes.
//
// moveNo contract: the client sends the number of plies already played (0 for White's first move).
// It must equal the server's ply count, otherwise the move is STALE_MOVE (protects against
// double-sends and moves made from an out-of-date board). game:moved carries the new ply count.
//
// Concurrency: socket actions (game.handlers.js) and the flag/abort timers all run through
// withGameLock, so actions on one game never interleave, even while a move waits on I/O.

export const STATUS = { ACTIVE: 'ACTIVE', FINISHED: 'FINISHED', ABORTED: 'ABORTED' };

const games = new Map(); // gameId -> state

// SPEC: after the opponent has been disconnected for more than 60 s, the connected player may claim the win.
export const RECONNECT_GRACE_MS = 60000;

// A finished game stays in memory this long so players/spectators can still get game:state
// (result, rating delta). After that it is removed; clients load finished games via REST.
export const FINISHED_TTL_MS = 10 * 60 * 1000;

// Game Logic hook: persist the finished game and update ratings. Receives a summary
// (see endGame) and may return { w, b } rating deltas (or a Promise of them) for game:over.
let gameEndHandler = null;
export function setGameEndHandler(fn) {
  if (fn !== null && typeof fn !== 'function') throw new Error('Game end handler must be a function');
  gameEndHandler = fn;
}

// Game Logic hook: persist each move before it becomes official. Receives
// { gameId, ply, san, uci, fen, by, timeLeftMs, at, clocks } and may return a Promise.
// If it throws/rejects, the move is rejected (INTERNAL) and the game is left unchanged.
let moveHandler = null;
export function setMoveHandler(fn) {
  if (fn !== null && typeof fn !== 'function') throw new Error('Move handler must be a function');
  moveHandler = fn;
}

/**
 * Called by Game Logic after the game document exists (matchmaking / challenge).
 * Creates the socket room and the live position. Idempotent per gameId.
 * timeControl: { baseMs, incMs } (SPEC time controls); omit for an untimed game.
 * abortWindowMs: time allowed for each side's first move before the game is aborted.
 */
export function startLiveGame({
  gameId,
  white,
  black,
  fen,
  timeControl,
  abortWindowMs = env.ABORT_WINDOW_MS,
  reconnectGraceMs = RECONNECT_GRACE_MS,
  finishedTtlMs = FINISHED_TTL_MS,
}) {
  const id = String(gameId);
  if (!games.has(id)) {
    const clock = timeControl ? createClock(timeControl) : null; // validates before anything is created
    createGameRoom({ gameId: id, white, black });
    const game = {
      gameId: id,
      white: white == null ? null : String(white),
      black: black == null ? null : String(black),
      chess: fen ? new Chess(fen) : new Chess(),
      firstTurn: null, // side to move at ply 0 (set below)
      initialFen: fen ?? null, // null = standard start position
      moves: [], // { san, uci, fen, by, timeLeftMs, at }
      status: STATUS.ACTIVE,
      clock,
      flagTimer: null,
      abortWindowMs,
      abortTimer: null,
      reconnectGraceMs,
      finishedTtlMs,
      cleanupTimer: null,
      drawOffer: null, // colour with a pending draw offer
      result: null,
      endReason: null,
      ratingDelta: null,
      startedAt: Date.now(),
    };
    game.firstTurn = game.chess.turn();
    games.set(id, game);
    scheduleAbort(game);
  }
  return games.get(id);
}

/**
 * Rebuild a live game after a server restart from its persisted moves (Game Logic's Game doc).
 * moves: [{ uci, timeLeftMs, at }] in play order. Idempotent: returns the existing live game.
 *
 * - The position is replayed with chess.js first; corrupt data throws and creates nothing.
 * - Each side's clock is their last saved timeLeftMs (base time if they haven't moved). The side to
 *   move restarts from that value: server downtime is not charged to either player.
 * - Both players start as away (since now), so if one never returns the other can claim the win
 *   after the grace period. Pending draw offers are not restored (they were never persisted).
 */
export function restoreLiveGame({ gameId, white, black, fen, timeControl, moves = [], startedAt, ...opts }) {
  const id = String(gameId);
  if (games.has(id)) return games.get(id);

  const chess = fen ? new Chess(fen) : new Chess();
  const records = moves.map((m) => {
    const uci = String(m.uci);
    const mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
    return {
      san: mv.san,
      uci: mv.lan,
      fen: mv.after,
      by: mv.color,
      timeLeftMs: Number.isFinite(m.timeLeftMs) ? m.timeLeftMs : null,
      at: m.at ? new Date(m.at).getTime() : null,
    };
  });

  const game = startLiveGame({ gameId: id, white, black, fen, timeControl, ...opts });
  const now = Date.now();
  game.chess = chess;
  game.moves = records;
  if (startedAt) game.startedAt = new Date(startedAt).getTime();
  if (game.clock) {
    for (const colour of ['w', 'b']) {
      const last = records.findLast((r) => r.by === colour);
      if (last?.timeLeftMs !== null && last?.timeLeftMs !== undefined) game.clock[`${colour}Ms`] = last.timeLeftMs;
    }
    // White's first move is free: no clock runs until ply 1.
    game.clock.running = records.length ? chess.turn() : null;
    game.clock.lastMoveAt = records.length ? now : null;
    scheduleFlag(game);
  }
  scheduleAbort(game); // abort window (plies 0-1) restarts from now
  const room = getGameRoom(id);
  if (room) room.away = { w: now, b: now };

  const outcome = detectOutcome(chess); // persisted as ACTIVE but already over: finish it now
  if (outcome) endGame(game, outcome, now);
  return game;
}

export const getLiveGame = (gameId) => games.get(String(gameId)) ?? null;

export function removeLiveGame(gameId) {
  const game = getLiveGame(gameId);
  if (game) {
    clearTimers(game);
    clearTimeout(game.cleanupTimer);
  }
  return games.delete(String(gameId));
}

function clearTimers(game) {
  clearTimeout(game.flagTimer);
  clearTimeout(game.abortTimer);
  game.flagTimer = null;
  game.abortTimer = null;
}

/**
 * The only way a live game ends. Idempotent: only the first call for a game has effect.
 * State changes synchronously (no further moves are possible), then the Game Logic hook runs
 * and game:over is broadcast with its rating deltas. Returns a Promise for tests.
 */
function endGame(game, { result, reason, status = STATUS.FINISHED }, now = Date.now()) {
  if (game.status !== STATUS.ACTIVE) return Promise.resolve();
  game.status = status;
  game.result = result;
  game.endReason = reason;
  game.drawOffer = null;
  clearTimers(game);
  if (game.clock) stopClock(game.clock, now);
  const clocks = game.clock ? clockSnapshot(game.clock, now) : null;

  const summary = {
    gameId: game.gameId,
    white: game.white,
    black: game.black,
    status,
    result,
    reason,
    moves: game.moves.map((m) => ({ ...m })),
    pgn: game.chess.pgn(),
    fen: game.chess.fen(),
    timeControl: game.clock ? { baseMs: game.clock.baseMs, incMs: game.clock.incMs } : null,
    clocks,
    startedAt: game.startedAt,
    endedAt: now,
  };

  return Promise.resolve()
    .then(() => (gameEndHandler ? gameEndHandler(summary) : null))
    .catch((err) => {
      console.error(`[game] end handler failed for ${game.gameId}:`, err);
      return null;
    })
    .then((ratingDelta) => {
      game.ratingDelta = ratingDelta ?? null;
      toGame(game.gameId, EVENTS.GAME_OVER, {
        gameId: game.gameId,
        status,
        result,
        reason,
        ratingDelta: game.ratingDelta,
        clocks,
        serverTs: now,
      });
      scheduleCleanup(game);
    });
}

// Free memory for a finished game after finishedTtlMs (live game + room registry).
function scheduleCleanup(game) {
  // Negative/NaN or beyond setTimeout's max (~24.8 days, incl. Infinity) = keep forever.
  if (!(game.finishedTtlMs >= 0) || game.finishedTtlMs > 2 ** 31 - 1) return;
  game.cleanupTimer = setTimeout(() => {
    if (getLiveGame(game.gameId) !== game) return; // already removed / replaced
    removeLiveGame(game.gameId);
    removeGameRoom(game.gameId);
  }, game.finishedTtlMs);
  game.cleanupTimer.unref?.();
}

function endOnTimeout(game, now) {
  return endGame(game, timeoutOutcome(game.chess, game.clock.running), now);
}

// SPEC: no first move within the abort window -> ABORTED (unrated). Applies to each side's
// first move (plies 0 and 1); rescheduled after every move, cleared from move 2 on.
function scheduleAbort(game) {
  clearTimeout(game.abortTimer);
  game.abortTimer = null;
  if (game.status !== STATUS.ACTIVE || game.moves.length >= 2 || !(game.abortWindowMs > 0)) return;

  const plyAtSchedule = game.moves.length;
  const timer = setTimeout(() => {
    // Queued behind any in-flight action; re-checked once it gets the lock.
    withGameLock(game.gameId, () => {
      if (game.abortTimer !== timer) return; // rescheduled or cleared meanwhile
      if (game.status === STATUS.ACTIVE && game.moves.length === plyAtSchedule) {
        endGame(game, { result: null, reason: END_REASONS.ABORTED, status: STATUS.ABORTED });
      }
    });
  }, game.abortWindowMs);
  game.abortTimer = timer;
  game.abortTimer.unref?.();
}

// Common precondition for every action: ends the game first if a flag has fallen.
function activeGame(gameId) {
  const game = getLiveGame(gameId);
  if (!game) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');
  const now = Date.now();
  if (game.status === STATUS.ACTIVE && game.clock && flagged(game.clock, now)) endOnTimeout(game, now);
  if (game.status !== STATUS.ACTIVE) throw new SocketError(ERROR_CODES.GAME_OVER, 'Game is over');
  return { game, now };
}

// One timer per game, set to fire when the running side's time hits zero, so a player who
// closes the tab still loses on time. Rescheduled after every move.
function scheduleFlag(game) {
  clearTimeout(game.flagTimer);
  game.flagTimer = null;
  const ms = game.clock && msUntilFlag(game.clock, Date.now());
  if (ms === null || ms === undefined || game.status !== STATUS.ACTIVE) return;

  const timer = setTimeout(() => {
    // Queued behind any in-flight action (e.g. a move being saved); re-checked once it gets the lock.
    withGameLock(game.gameId, () => {
      if (game.flagTimer !== timer || game.status !== STATUS.ACTIVE) return; // superseded
      const now = Date.now();
      if (flagged(game.clock, now)) endOnTimeout(game, now);
      else scheduleFlag(game); // fired a little early; try again
    });
  }, ms + 1);
  game.flagTimer = timer;
  game.flagTimer.unref?.();
}

// Public snapshot (whitelisted fields only, no internal objects or timers). Sent as game:state.
// Clients can rebuild the board by replaying `moves` from `initialFen` (null = standard start).
export function getGameState(gameId) {
  const game = getLiveGame(gameId);
  if (!game) return null;
  const now = Date.now();
  return {
    gameId: game.gameId,
    initialFen: game.initialFen,
    fen: game.chess.fen(),
    turn: game.chess.turn(),
    moveNo: game.moves.length,
    moves: game.moves.map(({ san, uci, by, timeLeftMs, at }) => ({ san, uci, by, timeLeftMs, at })),
    status: game.status,
    result: game.result,
    endReason: game.endReason,
    ratingDelta: game.ratingDelta,
    drawOffer: game.drawOffer,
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

// Side to move at a given ply, from the starting side and ply parity.
const turnAt = (game, ply) => (ply % 2 === 0 ? game.firstTurn : other(game.firstTurn));

/**
 * Engine `move` action. ctx comes from the socket guard: the sender is already known
 * to be an authenticated player of this game with colour ctx.colour.
 *
 * Runs under the per-game lock. Everything is validated and computed on copies first, then the
 * optional move handler (persistence) is awaited, and only then is the live game updated. So a
 * failed save changes nothing, and snapshots taken during the save show the pre-move state.
 */
export async function applyMove({ gameId, colour, uci, promotion, moveNo }) {
  // Server time only. A flag that fell before this event ends the game, whoever sent it.
  const { game, now } = activeGame(gameId);
  const { chess } = game;
  const ply = game.moves.length;

  // Stale-action protection (moveNo = plies the client had seen):
  //  ahead of the server            -> STALE_MOVE (client state is corrupt; resync)
  //  numbered for the other side    -> NOT_YOUR_TURN (e.g. both players sent at once)
  //  old ply from the right side    -> STALE_MOVE (duplicate send, out-of-date tab)
  if (moveNo > ply) throw new SocketError(ERROR_CODES.STALE_MOVE, `Expected moveNo ${ply}`);
  if (colour !== turnAt(game, moveNo)) {
    throw new SocketError(ERROR_CODES.NOT_YOUR_TURN, 'Not your turn');
  }
  if (moveNo < ply) throw new SocketError(ERROR_CODES.STALE_MOVE, `Expected moveNo ${ply}`);

  // Compute the move on a scratch board and a copy of the clock.
  const legal = findLegalMove(chess, uci.slice(0, 2), uci.slice(2, 4), promotion);
  const move = new Chess(chess.fen()).move(legal);
  const nextClock = game.clock ? { ...game.clock } : null;
  if (nextClock) pressClock(nextClock, colour, now);
  const clocks = nextClock ? clockSnapshot(nextClock, now) : null;

  const record = {
    san: move.san,
    uci: move.lan,
    fen: move.after,
    by: colour,
    timeLeftMs: clocks ? clocks[colour] : null,
    at: now,
  };

  if (moveHandler) {
    try {
      await moveHandler({ gameId: game.gameId, ply, ...record, clocks });
    } catch (err) {
      console.error(`[game] move handler failed for ${game.gameId} ply ${ply}:`, err);
      throw new SocketError(ERROR_CODES.INTERNAL, 'Could not save move');
    }
    // Only actions under the lock can end a game, but removeLiveGame() may have run meanwhile.
    if (game.status !== STATUS.ACTIVE || getLiveGame(game.gameId) !== game) {
      throw new SocketError(ERROR_CODES.GAME_OVER, 'Game is over');
    }
  }

  // Commit. The mover was charged up to `now` (when the move arrived); the opponent's clock starts
  // only now that the move is official and broadcast, so save latency is charged to nobody.
  const committedAt = Date.now();
  chess.move(legal);
  if (game.clock) {
    Object.assign(game.clock, nextClock, { lastMoveAt: committedAt });
    scheduleFlag(game);
  }
  game.moves.push(record);
  // A move by the player who received a draw offer declines it.
  if (game.drawOffer && game.drawOffer !== colour) game.drawOffer = null;
  scheduleAbort(game);

  const payload = {
    gameId: game.gameId,
    san: record.san,
    uci: record.uci,
    fen: record.fen,
    clocks,
    turn: chess.turn(),
    moveNo: game.moves.length,
    serverTs: committedAt, // clocks are valid at this time (the opponent's starts running here)
  };
  toGame(game.gameId, EVENTS.GAME_MOVED, payload);

  // Checkmate / stalemate / repetition / 50-move / insufficient material. game:over follows game:moved.
  const outcome = detectOutcome(chess);
  if (outcome) endGame(game, outcome, committedAt);
  return payload;
}

// ---- Other engine actions (ctx from the socket guard: authenticated player, colour known) ----

export function resign({ gameId, colour }) {
  const { game, now } = activeGame(gameId);
  const outcome = { result: winFor(other(colour)), reason: END_REASONS.RESIGN };
  endGame(game, outcome, now);
  return outcome;
}

export function offerDraw({ gameId, colour }) {
  const { game, now } = activeGame(gameId);
  // Offering while the opponent's offer is pending means both agree.
  if (game.drawOffer === other(colour)) return acceptDraw({ gameId, colour });
  // Repeating a pending offer is a no-op (no re-broadcast, so it can't be used to spam the opponent).
  if (game.drawOffer === colour) return { offered: true };
  game.drawOffer = colour;
  toGame(game.gameId, EVENTS.GAME_DRAW_OFFERED, { gameId: game.gameId, by: colour, serverTs: now });
  return { offered: true };
}

export function acceptDraw({ gameId, colour }) {
  const { game, now } = activeGame(gameId);
  if (game.drawOffer !== other(colour)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'No draw offer from your opponent');
  }
  const outcome = { result: RESULTS.DRAW, reason: END_REASONS.AGREEMENT };
  endGame(game, outcome, now);
  return outcome;
}

export function abort({ gameId }) {
  const { game, now } = activeGame(gameId);
  if (game.moves.length >= 2) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'A game can only be aborted before move 2');
  }
  endGame(game, { result: null, reason: END_REASONS.ABORTED, status: STATUS.ABORTED }, now);
  return { result: null, reason: END_REASONS.ABORTED };
}

// Opponent's last tab left the room more than reconnectGraceMs ago (presence.js tracks it).
export function claimWin({ gameId, colour }) {
  const { game, now } = activeGame(gameId);
  const since = getGameRoom(game.gameId)?.away[other(colour)] ?? null;
  if (since === null) throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Opponent is connected');
  const claimableAt = since + game.reconnectGraceMs;
  if (now < claimableAt) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, `Opponent can still reconnect (claimable at ${claimableAt})`);
  }
  const outcome = { result: winFor(colour), reason: END_REASONS.ABANDONED };
  endGame(game, outcome, now);
  return outcome;
}
