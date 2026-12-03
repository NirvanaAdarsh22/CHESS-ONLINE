import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Game from '../src/models/Game.js';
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
} from '../src/services/rating.service.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdGameIds = [];

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
});

test.after(async () => {
  if (createdGameIds.length > 0) {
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
