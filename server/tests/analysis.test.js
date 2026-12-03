import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app.js';
import { connectDB } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { Analysis } from '../src/models/Analysis.js';

const createdGameIds = [];
const createdAnalysisGameIds = [];

let server;
let baseUrl;

function signToken(payload) {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });
}

async function apiRequest(method, path, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  return { status: res.status, json };
}

async function insertTestGame(overrides = {}) {
  const _id = new mongoose.Types.ObjectId();
  const whiteId = overrides.white ?? new mongoose.Types.ObjectId();
  const blackId = overrides.black ?? new mongoose.Types.ObjectId();

  const doc = {
    _id,
    white: whiteId,
    black: blackId,
    mode: 'MATCHMAKING',
    status: 'FINISHED',
    result: '1-0',
    endReason: 'RESIGN',
    moves: [
      { san: 'e4', uci: 'e2e4', fen: 'fen1', by: 'w', timeLeftMs: 180000 },
      { san: 'e5', uci: 'e7e5', fen: 'fen2', by: 'b', timeLeftMs: 180000 },
      { san: 'Nf3', uci: 'g1f3', fen: 'fen3', by: 'w', timeLeftMs: 179000 },
      { san: 'Nc6', uci: 'b8c6', fen: 'fen4', by: 'b', timeLeftMs: 179000 },
    ],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };

  await mongoose.connection.db.collection('games').insertOne(doc);
  createdGameIds.push(_id);
  createdAnalysisGameIds.push(_id);
  return doc;
}

function buildValidWorkerPayload() {
  return {
    depth: 12,
    evals: [
      { ply: 0, turn: 'w', cp: 31, mate: null, bestUci: 'e2e4', pv: ['e2e4', 'c7c5'] },
      { ply: 1, turn: 'b', cp: 28, mate: null, bestUci: 'e7e6', pv: ['e7e6', 'b1c3'] },
      { ply: 2, turn: 'w', cp: 34, mate: null, bestUci: 'g1f3', pv: ['g1f3', 'b8c6'] },
      { ply: 3, turn: 'b', cp: 28, mate: null, bestUci: 'b8c6', pv: ['b8c6', 'd2d4'] },
      { ply: 4, turn: 'w', cp: 21, mate: null, bestUci: 'd2d4', pv: ['d2d4', 'e5d4'] },
    ],
  };
}

describe('Game Review Backend Integration', () => {
  before(async () => {
    await connectDB();
    assert.equal(mongoose.connection.readyState, 1, 'MongoDB must be connected for backend tests');
    await Analysis.init();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    if (createdAnalysisGameIds.length > 0) {
      await Analysis.deleteMany({ gameId: { $in: createdAnalysisGameIds.splice(0) } });
    }
    if (createdGameIds.length > 0) {
      await mongoose.connection.db
        .collection('games')
        .deleteMany({ _id: { $in: createdGameIds.splice(0) } });
    }
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
  });

  it('1. validates Analysis schema fields and enforces unique gameId index', async () => {
    const missingGameId = new Analysis({ depth: 12 });
    await assert.rejects(() => missingGameId.validate(), /gameId/);

    const gameId = new mongoose.Types.ObjectId();
    const badDepth = new Analysis({ gameId, depth: 30 });
    await assert.rejects(() => badDepth.validate(), /depth/);

    const badEvalEntry = new Analysis({
      gameId,
      depth: 12,
      evals: [{ ply: 0, cp: null, mate: null, pv: [] }],
    });
    await assert.rejects(() => badEvalEntry.validate(), /cp or mate/);

    const badAccuracy = new Analysis({
      gameId,
      depth: 12,
      accuracy: { w: 150, b: 80 },
    });
    await assert.rejects(() => badAccuracy.validate(), /accuracy\.w/);

    createdAnalysisGameIds.push(gameId);
    await Analysis.create({ gameId, status: 'completed', depth: 12 });
    await assert.rejects(
      () => Analysis.create({ gameId, status: 'completed', depth: 12 }),
      (err) => err.code === 11000,
    );
  });

  it('2 & 3 & 10. creates, persists, and retrieves analysis for a valid FINISHED game', async () => {
    const game = await insertTestGame();
    const token = signToken({ sub: String(game.white), role: 'PLAYER', username: 'whitePlayer' });

    const postRes = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token,
      body: buildValidWorkerPayload(),
    });

    assert.equal(postRes.status, 201);
    assert.equal(postRes.json.success, true);
    assert.equal(postRes.json.data.status, 'completed');
    assert.equal(postRes.json.data.depth, 12);
    assert.equal(postRes.json.data.evals.length, 5);
    assert.equal(postRes.json.data.classifications.length, 4);
    assert.equal(postRes.json.data.classifications[0].classification, 'Best');
    assert.equal(postRes.json.data.classifications[0].symbol, '!!');
    assert.ok(postRes.json.data.accuracy.w > 95 && postRes.json.data.accuracy.w <= 100);
    assert.ok(postRes.json.data.accuracy.b > 95 && postRes.json.data.accuracy.b <= 100);
    assert.ok(postRes.json.data.createdAt);

    // Retrieve via GET
    const getRes = await apiRequest('GET', `/api/v1/games/${game._id}/analysis`, { token });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.success, true);
    assert.equal(getRes.json.data.gameId, String(game._id));
    assert.equal(getRes.json.data.classifications.length, 4);

    // Verify direct MongoDB persistence
    const stored = await Analysis.findOne({ gameId: game._id }).lean();
    assert.ok(stored);
    assert.equal(stored.status, 'completed');
    assert.equal(stored.evals.length, 5);
  });

  it('4. prevents duplicate analyses on repeat or in-progress POST requests', async () => {
    const game = await insertTestGame();
    const token = signToken({ sub: String(game.white), role: 'PLAYER' });
    const payload = buildValidWorkerPayload();

    const first = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token,
      body: payload,
    });
    assert.equal(first.status, 201);

    const second = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token,
      body: payload,
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.data._id, first.json.data._id);
    assert.equal(await Analysis.countDocuments({ gameId: game._id }), 1);

    // Test active 'processing' duplicate lock & 202 GET status
    const game2 = await insertTestGame();
    await Analysis.create({ gameId: game2._id, status: 'processing', depth: 12 });

    const getProcessing = await apiRequest('GET', `/api/v1/games/${game2._id}/analysis`, { token });
    assert.equal(getProcessing.status, 202);
    assert.equal(getProcessing.json.data.status, 'processing');

    const postWhileProcessing = await apiRequest('POST', `/api/v1/games/${game2._id}/analysis`, {
      token,
      body: payload,
    });
    assert.equal(postWhileProcessing.status, 409);
    assert.equal(postWhileProcessing.json.error.code, 'ANALYSIS_IN_PROGRESS');
  });

  it('5 & 6. handles invalid game IDs, missing games, and missing analyses', async () => {
    const token = signToken({ sub: String(new mongoose.Types.ObjectId()), role: 'PLAYER' });

    const invalidGet = await apiRequest('GET', '/api/v1/games/not-a-valid-id/analysis', { token });
    assert.equal(invalidGet.status, 400);
    assert.equal(invalidGet.json.error.code, 'INVALID_GAME_ID');

    const invalidPost = await apiRequest('POST', '/api/v1/games/not-a-valid-id/analysis', {
      token,
      body: buildValidWorkerPayload(),
    });
    assert.equal(invalidPost.status, 400);
    assert.equal(invalidPost.json.error.code, 'INVALID_GAME_ID');

    const missingId = new mongoose.Types.ObjectId();
    const missingGameGet = await apiRequest('GET', `/api/v1/games/${missingId}/analysis`, { token });
    assert.equal(missingGameGet.status, 404);
    assert.equal(missingGameGet.json.error.code, 'GAME_NOT_FOUND');

    const gameWithoutAnalysis = await insertTestGame();
    const missingAnalysisGet = await apiRequest(
      'GET',
      `/api/v1/games/${gameWithoutAnalysis._id}/analysis`,
      { token },
    );
    assert.equal(missingAnalysisGet.status, 404);
    assert.equal(missingAnalysisGet.json.error.code, 'ANALYSIS_NOT_FOUND');
  });

  it('7. enforces authentication (401) and private/AI game authorization (403)', async () => {
    const game = await insertTestGame({ mode: 'AI', black: 'AI', isPrivate: true });
    const ownerToken = signToken({ sub: String(game.white), role: 'PLAYER' });
    const otherUserToken = signToken({ sub: String(new mongoose.Types.ObjectId()), role: 'PLAYER' });
    const adminToken = signToken({ sub: String(new mongoose.Types.ObjectId()), role: 'ADMIN' });

    const noAuth = await apiRequest('GET', `/api/v1/games/${game._id}/analysis`);
    assert.equal(noAuth.status, 401);

    const badAuth = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token: 'invalid.jwt.token',
      body: buildValidWorkerPayload(),
    });
    assert.equal(badAuth.status, 401);

    const outsiderPost = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token: otherUserToken,
      body: buildValidWorkerPayload(),
    });
    assert.equal(outsiderPost.status, 403);
    assert.equal(outsiderPost.json.error.code, 'FORBIDDEN');

    const ownerPost = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token: ownerToken,
      body: buildValidWorkerPayload(),
    });
    assert.equal(ownerPost.status, 201);

    const outsiderGet = await apiRequest('GET', `/api/v1/games/${game._id}/analysis`, {
      token: otherUserToken,
    });
    assert.equal(outsiderGet.status, 403);

    const adminGet = await apiRequest('GET', `/api/v1/games/${game._id}/analysis`, {
      token: adminToken,
    });
    assert.equal(adminGet.status, 200);
  });

  it('8. rejects unfinished games (ACTIVE, WAITING, ABORTED)', async () => {
    for (const status of ['WAITING', 'ACTIVE', 'ABORTED']) {
      const game = await insertTestGame({ status, result: null, endReason: null });
      const token = signToken({ sub: String(game.white), role: 'PLAYER' });

      const res = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
        token,
        body: buildValidWorkerPayload(),
      });
      assert.equal(res.status, 409);
      assert.equal(res.json.error.code, 'GAME_NOT_FINISHED');
    }
  });

  it('9. allows clean retry after failed analysis without leaving stuck processing state', async () => {
    const game = await insertTestGame();
    const token = signToken({ sub: String(game.white), role: 'PLAYER' });

    await Analysis.create({
      gameId: game._id,
      status: 'failed',
      depth: 12,
      error: 'Previous worker aborted.',
    });

    // Invalid payload should fail with 400 and not corrupt or stick as processing
    const badRetry = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token,
      body: { depth: 12, evals: [] },
    });
    assert.equal(badRetry.status, 400);

    const stillFailed = await Analysis.findOne({ gameId: game._id }).lean();
    assert.equal(stillFailed.status, 'failed');

    // Valid retry succeeds
    const retryRes = await apiRequest('POST', `/api/v1/games/${game._id}/analysis`, {
      token,
      body: buildValidWorkerPayload(),
    });
    assert.equal(retryRes.status, 201);
    assert.equal(retryRes.json.data.status, 'completed');
    assert.equal(retryRes.json.data.error, null);

    // Concurrent duplicate POSTs produce at most one saved analysis doc
    const game2 = await insertTestGame();
    const token2 = signToken({ sub: String(game2.white), role: 'PLAYER' });
    const [r1, r2] = await Promise.all([
      apiRequest('POST', `/api/v1/games/${game2._id}/analysis`, {
        token: token2,
        body: buildValidWorkerPayload(),
      }),
      apiRequest('POST', `/api/v1/games/${game2._id}/analysis`, {
        token: token2,
        body: buildValidWorkerPayload(),
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.ok(
      (statuses[0] === 200 && statuses[1] === 201) ||
        (statuses[0] === 201 && statuses[1] === 409),
      `Expected [200,201] or [201,409], got ${statuses.join(',')}`,
    );
    assert.equal(await Analysis.countDocuments({ gameId: game2._id }), 1);

    // Existing health check stays intact
    const health = await apiRequest('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.db, 'connected');
  });
});
