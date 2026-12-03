import mongoose from 'mongoose';
import Game from '../models/Game.js';
import RatingHistory from '../models/RatingHistory.js';
import { GameServiceError } from './game.service.js';

export const DEFAULT_RATING = 1200;
export const ELO_K = Number(process.env.ELO_K) || 32;

const SCORE_BY_RESULT = Object.freeze({
  '1-0': Object.freeze({ w: 1, b: 0 }),
  '0-1': Object.freeze({ w: 0, b: 1 }),
  '½-½': Object.freeze({ w: 0.5, b: 0.5 }),
});

const OBJECT_ID_HEX_RE = /^[a-fA-F0-9]{24}$/;

// Serializes rating persistence per gameId in standalone mode so concurrent
// calls or retries cannot overlap while rolling back or committing.
const ratingLocks = new Map();

async function withRatingLock(gameId, task) {
  const key = gameId.toString();
  const prev = ratingLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  ratingLocks.set(key, chained);

  await prev;
  try {
    return await task();
  } finally {
    release();
    if (ratingLocks.get(key) === chained) {
      ratingLocks.delete(key);
    }
  }
}

function normalizeObjectId(value, fieldName) {
  if (value instanceof mongoose.Types.ObjectId) {
    return value.toString();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX_RE.test(value)) {
    return value.toLowerCase();
  }
  throw new GameServiceError(
    'VALIDATION_ERROR',
    `${fieldName} must be a valid ObjectId`,
    400
  );
}

function isStandaloneTransactionError(err) {
  let cur = err;
  while (cur) {
    const msg = cur.message || '';
    if (
      cur.code === 20 ||
      msg.includes('Transaction numbers are only allowed on a replica set') ||
      msg.includes('does not support retryable writes') ||
      msg.includes('replica set')
    ) {
      return true;
    }
    cur = cur.originalError || cur.cause || null;
  }
  return false;
}

/**
 * Expected score for player A against player B per SPEC.md Elo formula.
 */
export function calculateExpectedScore(ratingA, ratingB) {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

/**
 * Computes rounded new rating and delta for one player given score (1 | 0.5 | 0).
 */
export function calculateEloUpdate(ratingA, ratingB, score, k = ELO_K) {
  const expected = calculateExpectedScore(ratingA, ratingB);
  const newRating = Math.round(ratingA + k * (score - expected));
  return {
    newRating,
    delta: newRating - ratingA,
    expected,
  };
}

/**
 * Computes ratingBefore, ratingAfter, and ratingDelta for both sides of a
 * finished game result ("1-0" | "0-1" | "½-½").
 */
export function calculateMatchRatings({
  whiteRating = DEFAULT_RATING,
  blackRating = DEFAULT_RATING,
  result,
  k = ELO_K,
} = {}) {
  const scores = SCORE_BY_RESULT[result];
  if (!scores) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      `Invalid result for Elo calculation: ${result}`,
      400
    );
  }
  if (!Number.isFinite(whiteRating) || !Number.isFinite(blackRating)) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'Player ratings must be finite numbers',
      400
    );
  }

  const wUpdate = calculateEloUpdate(whiteRating, blackRating, scores.w, k);
  const bUpdate = calculateEloUpdate(blackRating, whiteRating, scores.b, k);

  return {
    ratingBefore: { w: whiteRating, b: blackRating },
    ratingAfter: { w: wUpdate.newRating, b: bUpdate.newRating },
    ratingDelta: { w: wUpdate.delta, b: bUpdate.delta },
  };
}

/**
 * Checks whether a game document is eligible for rated Elo updates.
 */
export function isGameEligibleForRating(game) {
  if (!game) return { eligible: false, reason: 'GAME_NOT_FOUND' };
  if (game.status !== 'FINISHED') {
    return { eligible: false, reason: 'GAME_NOT_FINISHED' };
  }
  if (!game.rated) {
    return { eligible: false, reason: 'GAME_UNRATED' };
  }
  if (game.mode === 'AI' || game.white === 'AI' || game.black === 'AI') {
    return { eligible: false, reason: 'AI_GAME_UNRATED' };
  }
  if (!SCORE_BY_RESULT[game.result]) {
    return { eligible: false, reason: 'MISSING_OR_INVALID_RESULT' };
  }
  return { eligible: true };
}

function hasRecordedRatingDelta(game) {
  return (
    typeof game?.ratingDelta?.w === 'number' &&
    typeof game?.ratingDelta?.b === 'number'
  );
}

async function resolveStartingRatings(game, explicitRatings, session) {
  const category = game.timeControl?.category;
  let w = explicitRatings?.w ?? game.ratingBefore?.w ?? null;
  let b = explicitRatings?.b ?? game.ratingBefore?.b ?? null;

  const UserModel = mongoose.models.User;
  if ((w === null || b === null) && UserModel && category) {
    const queryOptions = session ? { session } : {};
    const [whiteUser, blackUser] = await Promise.all([
      w === null ? UserModel.findById(game.white, `ratings.${category}`, queryOptions) : null,
      b === null ? UserModel.findById(game.black, `ratings.${category}`, queryOptions) : null,
    ]);
    if (w === null) w = whiteUser?.ratings?.[category] ?? DEFAULT_RATING;
    if (b === null) b = blackUser?.ratings?.[category] ?? DEFAULT_RATING;
  }

  return {
    w: Number.isFinite(w) ? w : DEFAULT_RATING,
    b: Number.isFinite(b) ? b : DEFAULT_RATING,
  };
}

async function applyUserUpdates({ game, calc, updateUsers, session = null }) {
  const category = game.timeControl.category;

  if (typeof updateUsers === 'function') {
    await updateUsers(
      {
        gameId: game._id.toString(),
        category,
        result: game.result,
        white: {
          userId: game.white.toString(),
          ratingBefore: calc.ratingBefore.w,
          ratingAfter: calc.ratingAfter.w,
          ratingDelta: calc.ratingDelta.w,
        },
        black: {
          userId: game.black.toString(),
          ratingBefore: calc.ratingBefore.b,
          ratingAfter: calc.ratingAfter.b,
          ratingDelta: calc.ratingDelta.b,
        },
      },
      session
    );
    return { whiteUpdated: false, blackUpdated: false };
  }

  const UserModel = mongoose.models.User;
  if (!UserModel) {
    throw new GameServiceError(
      'USER_MODEL_UNAVAILABLE',
      'Cannot apply ratings: User model is not registered and no updateUsers handler was provided',
      503
    );
  }

  const wOutcome = game.result === '1-0' ? 'wins' : game.result === '0-1' ? 'losses' : 'draws';
  const bOutcome = game.result === '0-1' ? 'wins' : game.result === '1-0' ? 'losses' : 'draws';
  const sessionOpt = session ? { session } : {};

  if (session) {
    await Promise.all([
      UserModel.updateOne(
        { _id: game.white },
        {
          $set: { [`ratings.${category}`]: calc.ratingAfter.w },
          $inc: { [`stats.${category}.${wOutcome}`]: 1 },
        },
        sessionOpt
      ),
      UserModel.updateOne(
        { _id: game.black },
        {
          $set: { [`ratings.${category}`]: calc.ratingAfter.b },
          $inc: { [`stats.${category}.${bOutcome}`]: 1 },
        },
        sessionOpt
      ),
    ]);
    return { whiteUpdated: true, blackUpdated: true };
  }

  // Track each user update individually on standalone mongod so a failure on
  // the second write can revert the first write during rollback.
  let whiteUpdated = false;
  let blackUpdated = false;
  try {
    await UserModel.updateOne(
      { _id: game.white },
      {
        $set: { [`ratings.${category}`]: calc.ratingAfter.w },
        $inc: { [`stats.${category}.${wOutcome}`]: 1 },
      }
    );
    whiteUpdated = true;

    await UserModel.updateOne(
      { _id: game.black },
      {
        $set: { [`ratings.${category}`]: calc.ratingAfter.b },
        $inc: { [`stats.${category}.${bOutcome}`]: 1 },
      }
    );
    blackUpdated = true;
    return { whiteUpdated, blackUpdated };
  } catch (err) {
    err._ratingRollbackState = { whiteUpdated, blackUpdated, wOutcome, bOutcome };
    throw err;
  }
}

async function persistRatingChangesInTransaction({
  game,
  calc,
  at,
  updateUsers,
  session,
}) {
  const updatedGame = await Game.findOneAndUpdate(
    {
      _id: game._id,
      status: 'FINISHED',
      rated: true,
      'ratingDelta.w': null,
      'ratingDelta.b': null,
    },
    {
      $set: {
        ratingBefore: calc.ratingBefore,
        ratingDelta: calc.ratingDelta,
      },
    },
    { session, returnDocument: 'after' }
  );

  if (!updatedGame) {
    return { applied: false, alreadyRated: true };
  }

  const category = game.timeControl.category;
  const historyRows = [
    {
      userId: game.white,
      category,
      rating: calc.ratingAfter.w,
      gameId: game._id,
      at,
    },
    {
      userId: game.black,
      category,
      rating: calc.ratingAfter.b,
      gameId: game._id,
      at,
    },
  ];

  for (const row of historyRows) {
    await RatingHistory.updateOne(
      { gameId: row.gameId, userId: row.userId },
      { $setOnInsert: row },
      { upsert: true, session }
    );
  }

  await applyUserUpdates({ game, calc, updateUsers, session });

  return { applied: true, alreadyRated: false, game: updatedGame };
}

async function persistRatingChangesStandalone({
  game,
  calc,
  at,
  updateUsers,
}) {
  const prevRatingBefore = {
    w: game.ratingBefore?.w ?? null,
    b: game.ratingBefore?.b ?? null,
  };

  const updatedGame = await Game.findOneAndUpdate(
    {
      _id: game._id,
      status: 'FINISHED',
      rated: true,
      'ratingDelta.w': null,
      'ratingDelta.b': null,
    },
    {
      $set: {
        ratingBefore: calc.ratingBefore,
        ratingDelta: calc.ratingDelta,
      },
    },
    { returnDocument: 'after' }
  );

  if (!updatedGame) {
    return { applied: false, alreadyRated: true };
  }

  const category = game.timeControl.category;
  const insertedHistoryIds = [];
  const historyRows = [
    {
      userId: game.white,
      category,
      rating: calc.ratingAfter.w,
      gameId: game._id,
      at,
    },
    {
      userId: game.black,
      category,
      rating: calc.ratingAfter.b,
      gameId: game._id,
      at,
    },
  ];

  try {
    for (const row of historyRows) {
      const res = await RatingHistory.updateOne(
        { gameId: row.gameId, userId: row.userId },
        { $setOnInsert: row },
        { upsert: true }
      );
      if (res?.upsertedId) {
        insertedHistoryIds.push(res.upsertedId);
      }
    }

    await applyUserUpdates({ game, calc, updateUsers, session: null });
    return { applied: true, alreadyRated: false, game: updatedGame };
  } catch (writeErr) {
    try {
      const rb = writeErr?._ratingRollbackState;
      const UserModel = mongoose.models.User;
      if (rb && UserModel) {
        if (rb.blackUpdated) {
          await UserModel.updateOne(
            { _id: game.black },
            {
              $set: { [`ratings.${category}`]: calc.ratingBefore.b },
              $inc: { [`stats.${category}.${rb.bOutcome}`]: -1 },
            }
          );
        }
        if (rb.whiteUpdated) {
          await UserModel.updateOne(
            { _id: game.white },
            {
              $set: { [`ratings.${category}`]: calc.ratingBefore.w },
              $inc: { [`stats.${category}.${rb.wOutcome}`]: -1 },
            }
          );
        }
      }

      if (insertedHistoryIds.length > 0) {
        await RatingHistory.deleteMany({ _id: { $in: insertedHistoryIds } });
      }

      await Game.updateOne(
        { _id: game._id },
        {
          $set: {
            ratingBefore: prevRatingBefore,
            ratingDelta: { w: null, b: null },
          },
        }
      );
    } catch (rollbackErr) {
      const partialErr = new GameServiceError(
        'RATING_PARTIAL_WRITE',
        `Failed to persist ratings and rollback failed: ${writeErr.message} (rollback error: ${rollbackErr.message})`,
        500
      );
      partialErr.cause = writeErr;
      partialErr.rolledBack = false;
      throw partialErr;
    }

    const failedErr = new GameServiceError(
      'RATING_PERSISTENCE_FAILED',
      `Failed to persist ratings; changes rolled back so retry is safe: ${writeErr.message}`,
      500
    );
    failedErr.cause = writeErr;
    failedErr.rolledBack = true;
    throw failedErr;
  }
}

/**
 * Applies Elo rating updates and records RatingHistory entries for an eligible
 * finished rated game. Safe to call multiple times on the same gameId.
 * Requires either a registered Mongoose User model or an updateUsers handler
 * before making any database writes. Uses a MongoDB transaction on replica sets
 * and falls back on standalone mongod with per-game locking and rollback.
 */
export async function applyGameRatings(
  gameId,
  { ratings, updateUsers, k = ELO_K, at = new Date() } = {}
) {
  const id = normalizeObjectId(gameId, 'gameId');

  return withRatingLock(id, async () => {
    const game = await Game.findById(id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }

    if (hasRecordedRatingDelta(game)) {
      return {
        applied: false,
        alreadyRated: true,
        reason: 'ALREADY_RATED',
        ratingBefore: { w: game.ratingBefore.w, b: game.ratingBefore.b },
        ratingDelta: { w: game.ratingDelta.w, b: game.ratingDelta.b },
      };
    }

    const eligibility = isGameEligibleForRating(game);
    if (!eligibility.eligible) {
      return {
        applied: false,
        alreadyRated: false,
        reason: eligibility.reason,
      };
    }

    if (typeof updateUsers !== 'function' && !mongoose.models.User) {
      throw new GameServiceError(
        'USER_MODEL_UNAVAILABLE',
        'Cannot apply ratings: User model is not registered and no updateUsers handler was provided',
        503
      );
    }

    const startRatings = await resolveStartingRatings(game, ratings, null);
    const calc = calculateMatchRatings({
      whiteRating: startRatings.w,
      blackRating: startRatings.b,
      result: game.result,
      k,
    });

    let outcome;
    const session = await mongoose.startSession();
    try {
      let txResult;
      await session.withTransaction(async () => {
        txResult = await persistRatingChangesInTransaction({
          game,
          calc,
          at,
          updateUsers,
          session,
        });
      });
      outcome = txResult;
    } catch (err) {
      if (!isStandaloneTransactionError(err)) {
        throw err;
      }
      outcome = await persistRatingChangesStandalone({
        game,
        calc,
        at,
        updateUsers,
      });
    } finally {
      await session.endSession();
    }

    if (!outcome.applied) {
      const latest = await Game.findById(id);
      return {
        applied: false,
        alreadyRated: true,
        reason: 'ALREADY_RATED',
        ratingBefore: { w: latest?.ratingBefore?.w ?? null, b: latest?.ratingBefore?.b ?? null },
        ratingDelta: { w: latest?.ratingDelta?.w ?? null, b: latest?.ratingDelta?.b ?? null },
      };
    }

    return {
      applied: true,
      alreadyRated: false,
      category: game.timeControl.category,
      ratingBefore: calc.ratingBefore,
      ratingAfter: calc.ratingAfter,
      ratingDelta: calc.ratingDelta,
    };
  });
}

/**
 * Lists chronological rating history entries for a user (optionally filtered
 * by time-control category) for profile rating charts.
 */
export async function getUserRatingHistory(userId, { category } = {}) {
  const id = normalizeObjectId(userId, 'userId');
  const query = { userId: id };
  if (category) query.category = category;
  return RatingHistory.find(query).sort({ at: 1, _id: 1 }).lean();
}
