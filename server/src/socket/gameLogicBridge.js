// Connects the realtime layer (live games in memory) to Game Logic (Game documents in MongoDB).
//
// Realtime stays the authority for the live position and clocks; Game Logic persists:
//   - every move, before it becomes official  -> game.service applyMove (atomic, ply-checked)
//   - the result when a live game ends         -> game.service finishGame / abortGame
//   - ratings for rated games                  -> rating.service applyGameRatings
// installGameLogicBridge() is called once from src/index.js after the DB connects; the realtime
// modules themselves never import Mongo code, so they stay testable in memory.

import {
  startGame,
  applyMove as saveMove,
  finishGame,
  abortGame,
  getGameById,
} from '../services/game.service.js';
import { applyGameRatings } from '../services/rating.service.js';
import { startLiveGame, getLiveGame, setMoveHandler, setGameEndHandler, STATUS } from './liveGames.js';

const isGameOverError = (err) => err?.code === 'GAME_OVER';

/**
 * Make a Game document live: WAITING -> ACTIVE in MongoDB, then create the in-memory live game
 * (room, position, clocks, abort timer). Idempotent; returns the live game.
 */
export async function startMatchedGame(gameId) {
  const id = String(gameId).toLowerCase();
  const existing = getLiveGame(id);
  if (existing) return existing;

  const doc = await getGameById(id);
  if (!doc) throw new Error(`Game ${id} not found`);
  if (doc.status === 'WAITING') await startGame(id);
  else if (doc.status !== 'ACTIVE') throw new Error(`Game ${id} cannot go live (status ${doc.status})`);

  return startLiveGame({
    gameId: id,
    white: doc.white.toString(),
    black: doc.black.toString(),
    timeControl: { baseMs: doc.timeControl.baseMs, incMs: doc.timeControl.incMs },
  });
}

// Move hook: persist the move with the mover's clock. A failure rejects the move (liveGames).
async function persistMove({ gameId, ply, uci, by, timeLeftMs }) {
  const live = getLiveGame(gameId);
  const userId = by === 'w' ? live.white : live.black;
  await saveMove(gameId, userId, uci, ply, { timeLeftMs });
}

// End hook: persist the outcome, then ratings. Returns { w, b } rating deltas or null.
async function persistEnd({ gameId, status, result, reason, endedAt }) {
  if (status === STATUS.ABORTED) {
    await abortGame(gameId).catch((err) => { if (!isGameOverError(err)) throw err; });
    return null; // aborted games are unrated
  }

  try {
    await finishGame(gameId, { result, endReason: reason, endedAt: new Date(endedAt) });
  } catch (err) {
    // Checkmate/stalemate/draw rules: Game Logic already finished the game when it saved the move.
    if (!isGameOverError(err)) throw err;
    const doc = await getGameById(gameId);
    if (doc?.result !== result) {
      console.error(`[bridge] ${gameId}: stored result ${doc?.result} differs from live result ${result}`);
    }
  }

  try {
    const rating = await applyGameRatings(gameId);
    return typeof rating?.ratingDelta?.w === 'number' ? rating.ratingDelta : null;
  } catch (err) {
    // The result is saved; ratings can be retried safely (applyGameRatings is idempotent).
    console.error(`[bridge] ${gameId}: ratings not applied (${err.code ?? err.message})`);
    return null;
  }
}

let installed = false;
export function installGameLogicBridge() {
  if (installed) return;
  installed = true;
  setMoveHandler(persistMove);
  setGameEndHandler(persistEnd);
}
