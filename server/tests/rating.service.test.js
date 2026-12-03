import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Game from '../src/models/Game.js';
import RatingHistory from '../src/models/RatingHistory.js';
import {
  GameServiceError,
  createGame,
  finishGame,
  abortGame,
} from '../src/services/game.service.js';
import {
  DEFAULT_RATING,
  ELO_K,
  calculateExpectedScore,
  calculateMatchRatings,
  isGameEligibleForRating,
  applyGameRatings,
  getUserRatingHistory,
} from '../src/services/rating.service.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdGameIds = [];

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
});

test.after(async () => {
  if (createdGameIds.length > 0) {
    await RatingHistory.deleteMany({ gameId: { $in: createdGameIds } });
    await Game.deleteMany({ _id: { $in: createdGameIds } });
  }
  await mongoose.disconnect();
});

test('calculateMatchRatings matches the SPEC worked example (1200 vs 1260)', () => {
  assert.equal(DEFAULT_RATING, 1200);
  assert.equal(ELO_K, 32);

  const expected = calculateExpectedScore(1200, 1260);
  assert.ok(Math.abs(expected - 0.4145) < 0.001);

  const win1200 = calculateMatchRatings({
    whiteRating: 1200,
    blackRating: 1260,
    result: '1-0',
  });
  assert.deepEqual(win1200.ratingBefore, { w: 1200, b: 1260 });
  assert.deepEqual(win1200.ratingAfter, { w: 1219, b: 1241 });
  assert.deepEqual(win1200.ratingDelta, { w: 19, b: -19 });

  const equalDraw = calculateMatchRatings({
    whiteRating: 1200,
    blackRating: 1200,
    result: '½-½',
  });
  assert.deepEqual(equalDraw.ratingAfter, { w: 1200, b: 1200 });
  assert.deepEqual(equalDraw.ratingDelta, { w: 0, b: 0 });

  assert.throws(
    () => calculateMatchRatings({ whiteRating: 1200, blackRating: 1200, result: 'BAD' }),
    GameServiceError
  );
});

test('isGameEligibleForRating rejects unfinished, casual, and AI games', async () => {
  const u1 = new mongoose.Types.ObjectId();
  const u2 = new mongoose.Types.ObjectId();

  const activeGame = await createGame({
    white: u1,
    black: u2,
    timeControl: '3+2',
    rated: true,
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(activeGame._id);
  assert.deepEqual(isGameEligibleForRating(activeGame), {
    eligible: false,
    reason: 'GAME_NOT_FINISHED',
  });

  const casualGame = await createGame({
    white: u1,
    black: u2,
    timeControl: '5+0',
    rated: false,
    mode: 'CHALLENGE',
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(casualGame._id);
  await finishGame(casualGame._id, { result: '1-0', endReason: 'RESIGN' });
  const finishedCasual = await Game.findById(casualGame._id);
  assert.deepEqual(isGameEligibleForRating(finishedCasual), {
    eligible: false,
    reason: 'GAME_UNRATED',
  });

  const aiGame = await createGame({
    white: u1,
    black: 'AI',
    timeControl: '5+0',
    mode: 'AI',
    aiLevel: 3,
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(aiGame._id);
  await finishGame(aiGame._id, { result: '1-0', endReason: 'CHECKMATE' });
  const finishedAi = await Game.findById(aiGame._id);
  assert.deepEqual(isGameEligibleForRating(finishedAi), {
    eligible: false,
    reason: 'GAME_UNRATED',
  });

  const abortedGame = await createGame({
    white: u1,
    black: u2,
    timeControl: '1+0',
  });
  createdGameIds.push(abortedGame._id);
  await abortGame(abortedGame._id, { userId: u1 });
  const abortedDoc = await Game.findById(abortedGame._id);
  assert.deepEqual(isGameEligibleForRating(abortedDoc), {
    eligible: false,
    reason: 'GAME_NOT_FINISHED',
  });
});

test('applyGameRatings updates game deltas, creates RatingHistory once, and is safe on repeated or concurrent calls', async () => {
  const whiteId = new mongoose.Types.ObjectId();
  const blackId = new mongoose.Types.ObjectId();

  const game = await createGame({
    white: whiteId,
    black: blackId,
    timeControl: '3+2',
    rated: true,
    mode: 'MATCHMAKING',
    ratingBefore: { w: 1200, b: 1260 },
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(game._id);

  await finishGame(game._id, { result: '1-0', endReason: 'CHECKMATE' });

  let userHookCalls = 0;
  let lastHookPayload = null;
  const updateUsers = async (payload) => {
    userHookCalls += 1;
    lastHookPayload = payload;
  };

  // Concurrent calls to applyGameRatings for the same game
  const [r1, r2] = await Promise.all([
    applyGameRatings(game._id, { updateUsers }),
    applyGameRatings(game._id, { updateUsers }),
  ]);

  const appliedResults = [r1, r2].filter((r) => r.applied === true);
  const skippedResults = [r1, r2].filter((r) => r.alreadyRated === true);
  assert.equal(appliedResults.length, 1);
  assert.equal(skippedResults.length, 1);
  assert.equal(userHookCalls, 1);

  assert.deepEqual(appliedResults[0].ratingAfter, { w: 1219, b: 1241 });
  assert.deepEqual(appliedResults[0].ratingDelta, { w: 19, b: -19 });
  assert.equal(lastHookPayload.category, 'blitz');
  assert.equal(lastHookPayload.white.ratingAfter, 1219);
  assert.equal(lastHookPayload.black.ratingAfter, 1241);

  // Subsequent sequential retry is also a safe no-op
  const r3 = await applyGameRatings(game._id, { updateUsers });
  assert.equal(r3.applied, false);
  assert.equal(r3.alreadyRated, true);
  assert.equal(userHookCalls, 1);

  const savedGame = await Game.findById(game._id);
  assert.deepEqual(savedGame.ratingDelta.toObject(), { w: 19, b: -19 });

  const whiteHistory = await getUserRatingHistory(whiteId, { category: 'blitz' });
  const blackHistory = await getUserRatingHistory(blackId, { category: 'blitz' });
  assert.equal(whiteHistory.length, 1);
  assert.equal(blackHistory.length, 1);
  assert.equal(whiteHistory[0].rating, 1219);
  assert.equal(blackHistory[0].rating, 1241);
});

test('applyGameRatings does not apply ratings to ineligible games', async () => {
  const u1 = new mongoose.Types.ObjectId();
  const u2 = new mongoose.Types.ObjectId();

  const casual = await createGame({
    white: u1,
    black: u2,
    timeControl: '10+0',
    rated: false,
    mode: 'CHALLENGE',
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(casual._id);
  await finishGame(casual._id, { result: '0-1', endReason: 'RESIGN' });

  const res = await applyGameRatings(casual._id);
  assert.equal(res.applied, false);
  assert.equal(res.reason, 'GAME_UNRATED');

  const historyCount = await RatingHistory.countDocuments({ gameId: casual._id });
  assert.equal(historyCount, 0);
});

test('applyGameRatings fails before writes if User model and updateUsers are unavailable, then succeeds on retry', async () => {
  const whiteId = new mongoose.Types.ObjectId();
  const blackId = new mongoose.Types.ObjectId();

  const game = await createGame({
    white: whiteId,
    black: blackId,
    timeControl: '3+2',
    rated: true,
    ratingBefore: { w: 1200, b: 1260 },
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(game._id);
  await finishGame(game._id, { result: '1-0', endReason: 'CHECKMATE' });

  // First call before User model / updateUsers exists
  await assert.rejects(
    () => applyGameRatings(game._id),
    (err) => err instanceof GameServiceError && err.code === 'USER_MODEL_UNAVAILABLE' && err.statusCode === 503
  );

  const untouched = await Game.findById(game._id);
  assert.equal(untouched.ratingDelta.w, null);
  assert.equal(untouched.ratingDelta.b, null);
  assert.equal(await RatingHistory.countDocuments({ gameId: game._id }), 0);

  // Retry once updateUsers becomes available
  let credited = null;
  const retry = await applyGameRatings(game._id, {
    updateUsers: async (payload) => {
      credited = payload;
    },
  });
  assert.equal(retry.applied, true);
  assert.deepEqual(retry.ratingAfter, { w: 1219, b: 1241 });
  assert.equal(credited.white.ratingAfter, 1219);
  assert.equal(credited.black.ratingAfter, 1241);
  assert.equal(await RatingHistory.countDocuments({ gameId: game._id }), 2);
});

test('applyGameRatings rolls back standalone partial writes on failure so retries stay safe', async () => {
  const whiteId = new mongoose.Types.ObjectId();
  const blackId = new mongoose.Types.ObjectId();

  const game = await createGame({
    white: whiteId,
    black: blackId,
    timeControl: '3+2',
    rated: true,
    ratingBefore: { w: 1200, b: 1260 },
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(game._id);
  await finishGame(game._id, { result: '1-0', endReason: 'CHECKMATE' });

  // Simulate updateUsers failing after Game + RatingHistory writes in standalone mode
  await assert.rejects(
    () =>
      applyGameRatings(game._id, {
        updateUsers: async () => {
          throw new Error('simulated user write error');
        },
      }),
    (err) =>
      err instanceof GameServiceError &&
      err.code === 'RATING_PERSISTENCE_FAILED' &&
      err.rolledBack === true
  );

  const afterRollback = await Game.findById(game._id);
  assert.deepEqual(afterRollback.ratingBefore.toObject(), { w: 1200, b: 1260 });
  assert.equal(afterRollback.ratingDelta.w, null);
  assert.equal(afterRollback.ratingDelta.b, null);
  assert.equal(await RatingHistory.countDocuments({ gameId: game._id }), 0);

  // Also test partial failure between white and black UserModel updates
  const userSchema = new mongoose.Schema({
    username: String,
    email: String,
    ratings: {
      bullet: { type: Number, default: 1200 },
      blitz: { type: Number, default: 1200 },
      rapid: { type: Number, default: 1200 },
    },
    stats: {
      blitz: {
        wins: { type: Number, default: 0 },
        losses: { type: Number, default: 0 },
        draws: { type: Number, default: 0 },
      },
    },
  });
  const TestUser = mongoose.models.User || mongoose.model('User', userSchema);
  await TestUser.create([
    {
      _id: whiteId,
      username: `w_${whiteId}`,
      email: `w_${whiteId}@test.local`,
      ratings: { blitz: 1200 },
      stats: { blitz: { wins: 0, losses: 0, draws: 0 } },
    },
    {
      _id: blackId,
      username: `b_${blackId}`,
      email: `b_${blackId}@test.local`,
      ratings: { blitz: 1260 },
      stats: { blitz: { wins: 0, losses: 0, draws: 0 } },
    },
  ]);

  const origUpdateOne = TestUser.updateOne.bind(TestUser);
  let updateCallCount = 0;
  TestUser.updateOne = async (...args) => {
    updateCallCount += 1;
    if (updateCallCount === 2) {
      throw new Error('simulated second user update failure');
    }
    return origUpdateOne(...args);
  };

  try {
    await assert.rejects(
      () => applyGameRatings(game._id),
      (err) =>
        err instanceof GameServiceError &&
        err.code === 'RATING_PERSISTENCE_FAILED' &&
        err.rolledBack === true
    );

    // White user update and Game/RatingHistory must all be reverted
    const whiteAfterFail = await TestUser.findById(whiteId);
    assert.equal(whiteAfterFail.ratings.blitz, 1200);
    assert.equal(whiteAfterFail.stats.blitz.wins, 0);
    assert.equal(await RatingHistory.countDocuments({ gameId: game._id }), 0);
    const gameAfterFail = await Game.findById(game._id);
    assert.equal(gameAfterFail.ratingDelta.w, null);

    // Restore normal User.updateOne and retry -> succeeds cleanly once
    TestUser.updateOne = origUpdateOne;
    const retryRes = await applyGameRatings(game._id);
    assert.equal(retryRes.applied, true);
    assert.deepEqual(retryRes.ratingAfter, { w: 1219, b: 1241 });

    const whiteFinal = await TestUser.findById(whiteId);
    const blackFinal = await TestUser.findById(blackId);
    assert.equal(whiteFinal.ratings.blitz, 1219);
    assert.equal(whiteFinal.stats.blitz.wins, 1);
    assert.equal(blackFinal.ratings.blitz, 1241);
    assert.equal(blackFinal.stats.blitz.losses, 1);
    assert.equal(await RatingHistory.countDocuments({ gameId: game._id }), 2);

    // Second retry is an idempotent no-op
    const secondRetry = await applyGameRatings(game._id);
    assert.equal(secondRetry.applied, false);
    assert.equal(secondRetry.alreadyRated, true);
  } finally {
    TestUser.updateOne = origUpdateOne;
    await TestUser.deleteMany({ _id: { $in: [whiteId, blackId] } });
    mongoose.deleteModel('User');
  }
});
