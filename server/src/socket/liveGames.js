import { Chess } from 'chess.js';
import { EVENTS, ERROR_CODES } from './events.js';
import { SocketError } from './utils.js';
import { createGameRoom } from './gameRooms.js';
import { toGame } from './broadcast.js';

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
 */
export function startLiveGame({ gameId, white, black, fen }) {
  const id = String(gameId);
  createGameRoom({ gameId: id, white, black });
  if (!games.has(id)) {
    games.set(id, {
      gameId: id,
      chess: fen ? new Chess(fen) : new Chess(),
      moves: [], // { san, uci, fen, by, at }
      status: STATUS.ACTIVE,
    });
  }
  return games.get(id);
}

export const getLiveGame = (gameId) => games.get(String(gameId)) ?? null;
export const removeLiveGame = (gameId) => games.delete(String(gameId));

// Public snapshot (no internal objects). Used for game:state in later steps.
export function getGameState(gameId) {
  const game = getLiveGame(gameId);
  if (!game) return null;
  return {
    gameId: game.gameId,
    fen: game.chess.fen(),
    turn: game.chess.turn(),
    moveNo: game.moves.length,
    moves: game.moves.map(({ san, uci, by, at }) => ({ san, uci, by, at })),
    status: game.status,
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
  if (game.status !== STATUS.ACTIVE) throw new SocketError(ERROR_CODES.GAME_OVER, 'Game is over');

  const { chess } = game;
  if (colour !== chess.turn()) throw new SocketError(ERROR_CODES.NOT_YOUR_TURN, 'Not your turn');
  if (moveNo !== game.moves.length) {
    throw new SocketError(ERROR_CODES.STALE_MOVE, `Expected moveNo ${game.moves.length}`);
  }

  const move = chess.move(findLegalMove(chess, uci.slice(0, 2), uci.slice(2, 4), promotion));

  const record = { san: move.san, uci: move.lan, fen: chess.fen(), by: colour, at: Date.now() };
  game.moves.push(record);

  const payload = {
    gameId: game.gameId,
    san: record.san,
    uci: record.uci,
    fen: record.fen,
    turn: chess.turn(),
    moveNo: game.moves.length,
    serverTs: record.at,
  };
  toGame(game.gameId, EVENTS.GAME_MOVED, payload);
  return payload;
}
