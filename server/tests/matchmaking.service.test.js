import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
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

test.afterEach(async () => {
  await clearQueue();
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

test('queue entries enforce valid time controls, single entry per user, cancellation, and 60s AI timing', async () => {
  const u1 = new mongoose.Types.ObjectId();

  await assert.rejects(
    () => joinQueue({ userId: u1, timeControl: '99+0' }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR'
  );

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

  const tick60 = await tickQueue({ now: 60_000 });
  assert.equal(tick60.aiSuggestions.length, 1);
  assert.equal(tick60.aiSuggestions[0].offerAiInstead, true);
  assert.equal(tick60.aiSuggestions[0].ratingBand, 400);

  const tick70 = await tickQueue({ now: 70_000 });
  assert.equal(tick70.aiSuggestions.length, 0);

  const left = await leaveQueue(u1);
  assert.equal(left.removed, true);
  assert.equal(getQueueStatus(u1), null);
});
