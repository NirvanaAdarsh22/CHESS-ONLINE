// Matchmaking socket layer: thin handlers over services/matchmaking.service.js (Game Logic owns
// the queue rules and pairing). When a pair is made the game goes live and both players get
// match:found on every tab (user room).
//
//   C->S queue:join  { timeControl: "3+2", rated?: true } -> ack { status: 'QUEUED', ... } | { status: 'MATCHED', gameId, colour }
//   C->S queue:leave {}                                    -> ack { removed }
//   S->C match:found { gameId, colour, opponent: { userId, username, rating } }
//   S->C queue:ai-offer { waitMs, timeControl }           (alone in the queue for 60 s: offer "Play AI instead")

import mongoose from 'mongoose';
import { EVENTS, ERROR_CODES } from './events.js';
import { onEvent, SocketError } from './utils.js';
import { requireUser } from './auth.js';
import { toUser } from './broadcast.js';
import { LIMITS } from './game.handlers.js';
import { startMatchedGame } from './gameLogicBridge.js';
import { joinQueue, leaveQueue, tickQueue, getQueueStatus } from '../services/matchmaking.service.js';
import { TIME_CONTROLS } from '../services/game.service.js';

export const QUEUE_TICK_MS = 1000;

// Service validation errors -> BAD_REQUEST; anything else is unexpected (INTERNAL, logged by onEvent).
function mapServiceError(err) {
  if (err?.code === 'VALIDATION_ERROR') return new SocketError(ERROR_CODES.BAD_REQUEST, err.message);
  return err;
}

// Current rating for the time control's category, once a User model exists (auth feature).
async function currentRating(userId, timeControl) {
  const User = mongoose.models.User;
  const category = TIME_CONTROLS[timeControl]?.category;
  if (!User || !category) return undefined; // matchmaking defaults to 1200
  const user = await User.findById(userId, `ratings.${category}`).lean();
  return user?.ratings?.[category];
}

/** Start the matched game and tell both players. Returns false if the game could not start. */
export async function goLive(match) {
  try {
    await startMatchedGame(match.game.id);
  } catch (err) {
    console.error(`[queue] could not start game ${match.game.id}:`, err.message);
    for (const side of [match.white, match.black]) {
      toUser(side.userId, EVENTS.SOCKET_ERROR, { event: EVENTS.QUEUE_JOIN, code: ERROR_CODES.INTERNAL, message: 'Could not start the game' });
    }
    return false;
  }
  toUser(match.white.userId, EVENTS.MATCH_FOUND, match.white.payload);
  toUser(match.black.userId, EVENTS.MATCH_FOUND, match.black.payload);
  return true;
}

export function registerQueueHandlers(socket) {
  const opts = { rateLimit: LIMITS.rate };

  onEvent(
    socket,
    EVENTS.QUEUE_JOIN,
    async (payload) => {
      const userId = requireUser(socket);
      const { timeControl, rated = true } = payload;
      if (typeof timeControl !== 'string' || !TIME_CONTROLS[timeControl]) {
        throw new SocketError(ERROR_CODES.BAD_REQUEST, `timeControl must be one of ${Object.keys(TIME_CONTROLS).join(', ')}`);
      }
      if (typeof rated !== 'boolean') throw new SocketError(ERROR_CODES.BAD_REQUEST, 'rated must be a boolean');

      let res;
      try {
        res = await joinQueue({
          userId,
          username: socket.data.username ?? undefined,
          rating: await currentRating(userId, timeControl),
          timeControl,
          rated,
          socketId: socket.id,
        });
      } catch (err) {
        throw mapServiceError(err);
      }

      if (res.status === 'MATCHED') {
        const ok = await goLive(res.match);
        if (!ok) throw new SocketError(ERROR_CODES.INTERNAL, 'Could not start the game');
        const mine = res.match.white.userId === userId ? res.match.white : res.match.black;
        return { status: 'MATCHED', gameId: mine.payload.gameId, colour: mine.payload.colour };
      }
      const { timeControl: tc, rated: r, ratingBand, waitMs, joinedAt } = res.entry;
      return { status: 'QUEUED', timeControl: tc, rated: r, ratingBand, waitMs, joinedAt };
    },
    opts,
  );

  onEvent(
    socket,
    EVENTS.QUEUE_LEAVE,
    async () => {
      const userId = requireUser(socket);
      const { removed } = await leaveQueue(userId).catch((err) => { throw mapServiceError(err); });
      return { removed };
    },
    opts,
  );

  // Closing the tab that queued removes the user from the queue (other tabs don't).
  socket.on('disconnect', () => {
    const { userId } = socket.data;
    if (!userId) return;
    try {
      if (getQueueStatus(userId)?.socketId === socket.id) leaveQueue(userId).catch(() => {});
    } catch {
      // userId not an ObjectId: was never queued
    }
  });
}

// Periodic sweep: rating bands widen over time, so waiting players can become a match later.
let ticker = null;
export function startQueueTicker(intervalMs = QUEUE_TICK_MS) {
  if (ticker) return;
  let running = false;
  ticker = setInterval(async () => {
    if (running) return; // never overlap sweeps
    running = true;
    try {
      const { matches, aiSuggestions } = await tickQueue();
      for (const match of matches) await goLive(match);
      for (const s of aiSuggestions) {
        toUser(s.userId, EVENTS.QUEUE_AI_OFFER, { waitMs: s.waitMs, timeControl: s.timeControl });
      }
    } catch (err) {
      console.error('[queue] tick failed:', err.message);
    } finally {
      running = false;
    }
  }, intervalMs);
  ticker.unref?.();
}

export function stopQueueTicker() {
  clearInterval(ticker);
  ticker = null;
}
