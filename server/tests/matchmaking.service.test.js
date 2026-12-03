import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Game from '../src/models/Game.js';
import { GameServiceError } from '../src/services/game.service.js';
import {
  getAllowedRatingBand,
  joinQueue,
  leaveQueue,
  tickQueue,
  getQueueStatus,
  getQueueSnapshot,
  clearQueue,
} from '../src/services/matchmaking.service.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdGameIds = [];

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
  await clearQueue();
});

test.afterEach(async () => {
  await clearQueue();
});

test.after(async () => {
  if (createdGameIds.length > 0) {
    await Game.deleteMany({ _id: { $in: createdGameIds } });
  }
  await mongoose.disconnect();
});

test('getAllowedRatingBand widens +50 every 10s and expands to ±400 at 60s', () => {
  assert.equal(getAllowedRatingBand(0), 100);
  assert.equal(getAllowedRatingBand(9_999), 100);
  assert.equal(getAllowedRatingBand(10_000), 150);
  assert.equal(getAllowedRatingBand(20_000), 200);
  assert.equal(getAllowedRatingBand(50_000), 350);
  assert.equal(getAllowedRatingBand(60_000), 400);
  assert.equal(getAllowedRatingBand(120_000), 400);
});

test('joinQueue pairs players within ±100 via createGame and keeps separate buckets isolated', async () => {
  const u1 = new mongoose.Types.ObjectId();
  const u2 = new mongoose.Types.ObjectId();
  const u3 = new mongoose.Types.ObjectId();

  const res1 = await joinQueue({
    userId: u1,
    username: 'Riya',
    rating: 1200,
    timeControl: '3+2',
    rated: true,
    now: 1_000,
  });
  assert.equal(res1.status, 'QUEUED');

  // Different time control must not pair
  const resOtherTc = await joinQueue({
    userId: u3,
    username: 'OtherTC',
    rating: 1210,
    timeControl: '5+0',
    rated: true,
    now: 1_100,
  });
  assert.equal(resOtherTc.status, 'QUEUED');

  // Matching bucket & within ±100 pairs immediately
  const res2 = await joinQueue({
    userId: u2,
    username: 'Kabir',
    rating: 1260,
    timeControl: '3+2',
    rated: true,
    now: 1_200,
    rng: () => 0.1, // u2 (entry) becomes white
  });
  assert.equal(res2.status, 'MATCHED');
  createdGameIds.push(res2.match.game.id);

  assert.equal(res2.match.game.mode, 'MATCHMAKING');
  assert.equal(res2.match.game.rated, true);
  assert.equal(res2.match.game.status, 'WAITING');
  assert.equal(res2.match.game.timeControl.baseMs, 180_000);
  assert.equal(res2.match.white.userId, u2.toString());
  assert.equal(res2.match.black.userId, u1.toString());
  assert.equal(res2.match.white.payload.colour, 'w');
  assert.equal(res2.match.white.payload.opponent.username, 'Riya');
  assert.equal(res2.match.black.payload.colour, 'b');
  assert.equal(res2.match.black.payload.opponent.username, 'Kabir');

  assert.equal(getQueueStatus(u1), null);
  assert.equal(getQueueStatus(u2), null);
  assert.equal(getQueueSnapshot().length, 1);

  await assert.rejects(
    () => joinQueue({ userId: u1, timeControl: '99+0' }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR'
  );
});

test('tickQueue widens bands over time, suggests AI at 60s, and handles repeated joins and leaveQueue', async () => {
  const u1 = new mongoose.Types.ObjectId();
  const u2 = new mongoose.Types.ObjectId();

  // Repeated join by same user keeps single entry and preserves joinedAt
  await joinQueue({ userId: u1, username: 'Alice', rating: 1200, timeControl: '10+0', now: 0 });
  const repeat = await joinQueue({
    userId: u1,
    username: 'Alice',
    rating: 1200,
    timeControl: '10+0',
    socketId: 'sock-2',
    now: 5_000,
  });
  assert.equal(repeat.status, 'QUEUED');
  assert.equal(repeat.entry.joinedAt, 0);
  assert.equal(repeat.entry.socketId, 'sock-2');
  assert.equal(getQueueSnapshot().length, 1);

  // Player 250 Elo away does not match at t=5s (band ±100)
  const farJoin = await joinQueue({
    userId: u2,
    username: 'Bob',
    rating: 1450,
    timeControl: '10+0',
    now: 5_000,
  });
  assert.equal(farJoin.status, 'QUEUED');

  // At t=30s, u1 band is ±250 -> tickQueue pairs them
  const tickMatch = await tickQueue({ now: 30_000 });
  assert.equal(tickMatch.matches.length, 1);
  createdGameIds.push(tickMatch.matches[0].game.id);
  assert.equal(getQueueSnapshot().length, 0);

  // Solo player at 60s gets AI suggestion once, then cancel works
  await joinQueue({ userId: u1, username: 'Alice', rating: 1200, timeControl: '1+0', now: 100_000 });
  const tick60 = await tickQueue({ now: 160_000 });
  assert.equal(tick60.matches.length, 0);
  assert.equal(tick60.aiSuggestions.length, 1);
  assert.equal(tick60.aiSuggestions[0].offerAiInstead, true);
  assert.equal(tick60.aiSuggestions[0].ratingBand, 400);

  // Subsequent tick does not repeat the same suggestion
  const tick70 = await tickQueue({ now: 170_000 });
  assert.equal(tick70.aiSuggestions.length, 0);

  const left = await leaveQueue(u1);
  assert.equal(left.removed, true);
  assert.equal(getQueueStatus(u1), null);
});

test('simultaneous joins cannot double-match a single queued player', async () => {
  const waiting = new mongoose.Types.ObjectId();
  const joinerA = new mongoose.Types.ObjectId();
  const joinerB = new mongoose.Types.ObjectId();

  await joinQueue({
    userId: waiting,
    username: 'Waiting',
    rating: 1200,
    timeControl: '3+2',
    now: 1_000,
  });

  const [resA, resB] = await Promise.all([
    joinQueue({ userId: joinerA, username: 'A', rating: 1210, timeControl: '3+2', now: 1_001 }),
    joinQueue({ userId: joinerB, username: 'B', rating: 1220, timeControl: '3+2', now: 1_001 }),
  ]);

  const matched = [resA, resB].filter((r) => r.status === 'MATCHED');
  const queued = [resA, resB].filter((r) => r.status === 'QUEUED');

  assert.equal(matched.length, 1);
  assert.equal(queued.length, 1);
  createdGameIds.push(matched[0].match.game.id);

  // Exactly one player remains queued (the unmatched joiner)
  const remaining = getQueueSnapshot();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].userId, queued[0].entry.userId);
});
