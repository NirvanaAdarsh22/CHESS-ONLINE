import mongoose from 'mongoose';
import {
  TIME_CONTROLS,
  GameServiceError,
  createGame,
  toPublicGame,
} from './game.service.js';

export const BASE_RATING_BAND = 100;
export const BAND_STEP = 50;
export const BAND_STEP_MS = 10_000;
export const MAX_WAIT_BEFORE_EXPAND_MS = 60_000;
export const EXPANDED_RATING_BAND = 400;

const OBJECT_ID_HEX_RE = /^[a-fA-F0-9]{24}$/;

// Active queue entries keyed by normalized userId (at most one entry per user).
const queue = new Map();

// Serializes all queue mutations and pairing sweeps so simultaneous joins or
// cancellations cannot double-match a single user or queue entry.
let queueLock = Promise.resolve();

async function withMatchmakingLock(task) {
  const prev = queueLock;
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  queueLock = prev.then(() => current);

  await prev;
  try {
    return await task();
  } finally {
    release();
  }
}

function normalizeUserId(userId) {
  if (userId instanceof mongoose.Types.ObjectId) {
    return userId.toString();
  }
  if (typeof userId === 'string' && OBJECT_ID_HEX_RE.test(userId)) {
    return userId.toLowerCase();
  }
  throw new GameServiceError(
    'VALIDATION_ERROR',
    'userId must be a valid ObjectId',
    400
  );
}

function validateTimeControlKey(timeControl) {
  if (typeof timeControl !== 'string' || !TIME_CONTROLS[timeControl]) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      `Unsupported matchmaking time control: ${timeControl}`,
      400
    );
  }
  return timeControl;
}

/**
 * Computes the allowed rating band for a queued player after waitMs:
 * starts at ±100, widens +50 every 10 s, and expands to ±400 at >= 60 s.
 */
export function getAllowedRatingBand(waitMs) {
  const elapsed = Math.max(0, Number(waitMs) || 0);
  if (elapsed >= MAX_WAIT_BEFORE_EXPAND_MS) {
    return EXPANDED_RATING_BAND;
  }
  const steps = Math.floor(elapsed / BAND_STEP_MS);
  return Math.min(EXPANDED_RATING_BAND, BASE_RATING_BAND + steps * BAND_STEP);
}

function canPairEntries(a, b, now) {
  if (a.userId === b.userId) return false;
  if (a.timeControl !== b.timeControl) return false;
  if (a.rated !== b.rated) return false;

  const diff = Math.abs(a.rating - b.rating);
  const bandA = getAllowedRatingBand(now - a.joinedAt);
  const bandB = getAllowedRatingBand(now - b.joinedAt);
  return diff <= Math.max(bandA, bandB);
}

function findBestOpponent(entry, now) {
  let best = null;
  let bestDiff = Infinity;

  for (const candidate of queue.values()) {
    if (!canPairEntries(entry, candidate, now)) continue;
    const diff = Math.abs(entry.rating - candidate.rating);
    if (
      diff < bestDiff ||
      (diff === bestDiff && best && candidate.joinedAt < best.joinedAt)
    ) {
      best = candidate;
      bestDiff = diff;
    }
  }

  return best;
}

function formatEntry(entry, now = Date.now()) {
  const waitMs = Math.max(0, now - entry.joinedAt);
  return {
    userId: entry.userId,
    username: entry.username,
    rating: entry.rating,
    timeControl: entry.timeControl,
    rated: entry.rated,
    category: entry.category,
    joinedAt: entry.joinedAt,
    waitMs,
    ratingBand: getAllowedRatingBand(waitMs),
    offerAiInstead: waitMs >= MAX_WAIT_BEFORE_EXPAND_MS,
    socketId: entry.socketId ?? null,
  };
}

async function createMatchPair(entryA, entryB, rng = Math.random) {
  // Remove both entries before awaiting createGame so neither can be paired again.
  queue.delete(entryA.userId);
  queue.delete(entryB.userId);

  const aIsWhite = rng() < 0.5;
  const whiteEntry = aIsWhite ? entryA : entryB;
  const blackEntry = aIsWhite ? entryB : entryA;

  try {
    const gameDoc = await createGame({
      white: whiteEntry.userId,
      black: blackEntry.userId,
      timeControl: whiteEntry.timeControl,
      rated: whiteEntry.rated,
      mode: 'MATCHMAKING',
      ratingBefore: {
        w: whiteEntry.rating,
        b: blackEntry.rating,
      },
      initialStatus: 'WAITING',
    });

    const game = toPublicGame(gameDoc);
    return {
      game,
      white: {
        userId: whiteEntry.userId,
        socketId: whiteEntry.socketId ?? null,
        payload: {
          gameId: game.id,
          colour: 'w',
          opponent: {
            userId: blackEntry.userId,
            username: blackEntry.username,
            rating: blackEntry.rating,
          },
        },
      },
      black: {
        userId: blackEntry.userId,
        socketId: blackEntry.socketId ?? null,
        payload: {
          gameId: game.id,
          colour: 'b',
          opponent: {
            userId: whiteEntry.userId,
            username: whiteEntry.username,
            rating: whiteEntry.rating,
          },
        },
      },
    };
  } catch (err) {
    // Restore queue entries if persistence fails so players are not silently dropped.
    if (!queue.has(entryA.userId)) queue.set(entryA.userId, entryA);
    if (!queue.has(entryB.userId)) queue.set(entryB.userId, entryB);
    throw err;
  }
}

/**
 * Adds a player to the matchmaking queue (or updates their existing entry on
 * repeated joins) and immediately attempts to pair them within rating bands.
 */
export async function joinQueue({
  userId,
  username = 'Player',
  rating = 1200,
  timeControl,
  rated = true,
  socketId = null,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const id = normalizeUserId(userId);
  const tcKey = validateTimeControlKey(timeControl);
  const normalizedRating = Number.isFinite(rating) ? rating : 1200;
  const normalizedRated = Boolean(rated);

  return withMatchmakingLock(async () => {
    const existing = queue.get(id);
    const sameBucket =
      existing &&
      existing.timeControl === tcKey &&
      existing.rated === normalizedRated;

    const entry = {
      userId: id,
      username: typeof username === 'string' && username.trim() ? username.trim() : 'Player',
      rating: normalizedRating,
      timeControl: tcKey,
      rated: normalizedRated,
      category: TIME_CONTROLS[tcKey].category,
      joinedAt: sameBucket ? existing.joinedAt : now,
      aiOffered: sameBucket ? existing.aiOffered : false,
      socketId: socketId ?? existing?.socketId ?? null,
    };

    queue.set(id, entry);

    const opponent = findBestOpponent(entry, now);
    if (opponent) {
      const match = await createMatchPair(entry, opponent, rng);
      return { status: 'MATCHED', match };
    }

    return {
      status: 'QUEUED',
      entry: formatEntry(entry, now),
    };
  });
}

/**
 * Removes a player from the matchmaking queue if present.
 */
export async function leaveQueue(userId) {
  const id = normalizeUserId(userId);
  return withMatchmakingLock(async () => {
    const existing = queue.get(id);
    if (!existing) {
      return { removed: false, entry: null };
    }
    queue.delete(id);
    return { removed: true, entry: formatEntry(existing) };
  });
}

/**
 * Sweeps waiting queue entries to pair players whose rating bands have widened
 * and reports any entries waiting >= 60 s that qualify for "Play AI instead".
 */
export async function tickQueue({ now = Date.now(), rng = Math.random } = {}) {
  return withMatchmakingLock(async () => {
    const matches = [];
    const entries = [...queue.values()].sort((a, b) => a.joinedAt - b.joinedAt);

    for (const entry of entries) {
      if (!queue.has(entry.userId)) continue;
      const opponent = findBestOpponent(entry, now);
      if (opponent) {
        const match = await createMatchPair(entry, opponent, rng);
        matches.push(match);
      }
    }

    const aiSuggestions = [];
    for (const entry of queue.values()) {
      const waitMs = Math.max(0, now - entry.joinedAt);
      if (waitMs >= MAX_WAIT_BEFORE_EXPAND_MS && !entry.aiOffered) {
        entry.aiOffered = true;
        aiSuggestions.push(formatEntry(entry, now));
      }
    }

    return { matches, aiSuggestions };
  });
}

/**
 * Returns the current queue entry for a single player, or null if not queued.
 */
export function getQueueStatus(userId, now = Date.now()) {
  const id = normalizeUserId(userId);
  const entry = queue.get(id);
  return entry ? formatEntry(entry, now) : null;
}

/**
 * Returns all currently queued entries (for diagnostics or admin KPIs).
 */
export function getQueueSnapshot(now = Date.now()) {
  return [...queue.values()].map((entry) => formatEntry(entry, now));
}

/**
 * Clears all in-memory queue entries (intended for tests/shutdown).
 */
export async function clearQueue() {
  return withMatchmakingLock(async () => {
    queue.clear();
  });
}
