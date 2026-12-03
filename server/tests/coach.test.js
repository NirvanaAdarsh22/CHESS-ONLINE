import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app.js';
import { connectDB } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { Analysis } from '../src/models/Analysis.js';
import {
  buildCoachFacts,
  buildCoachPrompt,
  requestCoachExplanation,
} from '../src/services/coach.service.js';

const createdGameIds = [];
const createdAnalysisGameIds = [];

let server;
let baseUrl;
const realFetch = globalThis.fetch;

function signToken(payload) {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });
}

async function apiRequest(method, path, { token, body } = {}) {
  const res = await realFetch(`${baseUrl}${path}`, {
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

async function insertAnalyzedGame(overrides = {}) {
  const _id = new mongoose.Types.ObjectId();
  const whiteId = overrides.white ?? new mongoose.Types.ObjectId();
  const blackId = overrides.black ?? new mongoose.Types.ObjectId();

  const gameDoc = {
    _id,
    white: whiteId,
    black: blackId,
    mode: 'MATCHMAKING',
    status: 'FINISHED',
    result: '1-0',
    endReason: 'RESIGN',
    moves: [
      {
        san: 'e4',
        uci: 'e2e4',
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        by: 'w',
        timeLeftMs: 180000,
      },
      {
        san: 'e5',
        uci: 'e7e5',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
        by: 'b',
        timeLeftMs: 180000,
      },
      {
        san: 'Nf3',
        uci: 'g1f3',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
        by: 'w',
        timeLeftMs: 179000,
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };

  await mongoose.connection.db.collection('games').insertOne(gameDoc);
  createdGameIds.push(_id);

  if (overrides.skipAnalysis !== true) {
    await Analysis.create({
      gameId: _id,
      status: overrides.analysisStatus ?? 'completed',
      depth: 12,
      evals: [
        { ply: 0, cp: 31, mate: null, bestUci: 'e2e4', pv: ['e2e4', 'c7c5'] },
        { ply: 1, cp: 28, mate: null, bestUci: 'e7e6', pv: ['e7e6', 'b1c3'] },
        { ply: 2, cp: 34, mate: null, bestUci: 'g1f3', pv: ['g1f3', 'b8c6'] },
        { ply: 3, cp: 28, mate: null, bestUci: 'b8c6', pv: ['b8c6', 'd2d4'] },
      ],
      classifications: [
        {
          ply: 1,
          mover: 'w',
          playedMove: 'e2e4',
          bestMove: 'e2e4',
          loss: 0.03,
          classification: 'Best',
          symbol: '!!',
          moveAcc: 98.77,
        },
        {
          ply: 2,
          mover: 'b',
          playedMove: 'e7e5',
          bestMove: 'e7e6',
          loss: 0.06,
          classification: 'Excellent',
          symbol: '!',
          moveAcc: 97.56,
        },
        {
          ply: 3,
          mover: 'w',
          playedMove: 'g1f3',
          bestMove: 'g1f3',
          loss: 0.06,
          classification: 'Excellent',
          symbol: '!',
          moveAcc: 97.56,
        },
      ],
      accuracy: { w: 98.16, b: 97.56 },
    });
    createdAnalysisGameIds.push(_id);
  }

  return gameDoc;
}

describe('AI Coach Backend Integration', () => {
  before(async () => {
    await connectDB();
    assert.equal(mongoose.connection.readyState, 1, 'MongoDB must be connected for coach tests');
    await Analysis.init();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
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
    globalThis.fetch = realFetch;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
  });

  it('1. requires JWT authentication (401 on missing or invalid token)', async () => {
    const game = await insertAnalyzedGame();

    const missingAuth = await apiRequest('POST', '/api/v1/coach/explain', {
      body: { gameId: String(game._id), ply: 1 },
    });
    assert.equal(missingAuth.status, 401);
    assert.equal(missingAuth.json.error.code, 'UNAUTHORIZED');

    const badAuth = await apiRequest('POST', '/api/v1/coach/explain', {
      token: 'not.a.valid.jwt',
      body: { gameId: String(game._id), ply: 1 },
    });
    assert.equal(badAuth.status, 401);
    assert.equal(badAuth.json.error.code, 'UNAUTHORIZED');
  });

  it('2. enforces private/AI game authorization (403 for outsider, allowed for owner/ADMIN)', async () => {
    const game = await insertAnalyzedGame({ mode: 'AI', black: 'AI', isPrivate: true });
    const outsiderToken = signToken({ sub: String(new mongoose.Types.ObjectId()), role: 'PLAYER' });
    const ownerToken = signToken({ sub: String(game.white), role: 'PLAYER' });

    const forbidden = await apiRequest('POST', '/api/v1/coach/explain', {
      token: outsiderToken,
      body: { gameId: String(game._id), ply: 2 },
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error.code, 'FORBIDDEN');

    // Mock Gemini provider & key only for the external provider call
    const originalKey = env.AI_API_KEY;
    env.AI_API_KEY = 'AIzaTestSecretKeyShouldNeverLeak';
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, init);
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: 'Playing e7e5 contests the center cleanly, though e7e6 was slightly more solid.' }] } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const ok = await apiRequest('POST', '/api/v1/coach/explain', {
        token: ownerToken,
        body: { gameId: String(game._id), ply: 2 },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.success, true);
      assert.ok(ok.json.data.explanation.includes('e7e5'));
      assert.equal(JSON.stringify(ok.json).includes('AIzaTestSecretKeyShouldNeverLeak'), false);
    } finally {
      env.AI_API_KEY = originalKey;
    }
  });

  it('3. validates gameId, ply range, missing game, and missing analysis (400 / 404)', async () => {
    const token = signToken({ sub: String(new mongoose.Types.ObjectId()), role: 'PLAYER' });

    const badGameId = await apiRequest('POST', '/api/v1/coach/explain', {
      token,
      body: { gameId: 'bad-id', ply: 1 },
    });
    assert.equal(badGameId.status, 400);
    assert.equal(badGameId.json.error.code, 'INVALID_GAME_ID');

    const missingGame = await apiRequest('POST', '/api/v1/coach/explain', {
      token,
      body: { gameId: String(new mongoose.Types.ObjectId()), ply: 1 },
    });
    assert.equal(missingGame.status, 404);
    assert.equal(missingGame.json.error.code, 'GAME_NOT_FOUND');

    const noAnalysisGame = await insertAnalyzedGame({ skipAnalysis: true });
    const missingAnalysis = await apiRequest('POST', '/api/v1/coach/explain', {
      token,
      body: { gameId: String(noAnalysisGame._id), ply: 1 },
    });
    assert.equal(missingAnalysis.status, 404);
    assert.equal(missingAnalysis.json.error.code, 'ANALYSIS_NOT_FOUND');

    const analyzedGame = await insertAnalyzedGame();
    for (const badPly of [0, -1, 1.5, '1', 99]) {
      const res = await apiRequest('POST', '/api/v1/coach/explain', {
        token,
        body: { gameId: String(analyzedGame._id), ply: badPly },
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.error.code, 'VALIDATION_ERROR');
    }
  });

  it('4. builds prompt strictly from structured facts (<= 80 words and PV-only rules)', async () => {
    const game = await insertAnalyzedGame();
    const analysis = await Analysis.findOne({ gameId: game._id }).lean();

    const facts = buildCoachFacts(game, analysis, 2);
    assert.equal(facts.fenBefore, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    assert.equal(facts.playedMove, 'e7e5');
    assert.equal(facts.bestMove, 'e7e6');
    assert.deepEqual(facts.pv, ['e7e6', 'b1c3']);
    assert.deepEqual(facts.evalBefore, { cp: 28, mate: null });
    assert.deepEqual(facts.evalAfter, { cp: 34, mate: null });

    const { systemPrompt, userPrompt } = buildCoachPrompt(facts);
    assert.match(systemPrompt, /80 words/i);
    assert.match(systemPrompt, /1200/);
    assert.match(systemPrompt, /PV/i);
    assert.match(userPrompt, /FEN before move:/);
    assert.match(userPrompt, /Principal variation \(PV\): e7e6 b1c3/);
    assert.equal(userPrompt.includes(String(game.white)), false);
    assert.equal(userPrompt.includes(String(game.black)), false);
  });

  it('5. handles missing AI_API_KEY and provider failures safely without leaking keys', async () => {
    const game = await insertAnalyzedGame();
    const token = signToken({ sub: String(game.white), role: 'PLAYER' });

    const originalKey = env.AI_API_KEY;
    env.AI_API_KEY = '';
    try {
      const noKeyRes = await apiRequest('POST', '/api/v1/coach/explain', {
        token,
        body: { gameId: String(game._id), ply: 1 },
      });
      assert.equal(noKeyRes.status, 503);
      assert.equal(noKeyRes.json.error.code, 'AI_COACH_UNAVAILABLE');
    } finally {
      env.AI_API_KEY = originalKey;
    }

    const analysis = await Analysis.findOne({ gameId: game._id }).lean();
    const facts = buildCoachFacts(game, analysis, 1);

    await assert.rejects(
      () =>
        requestCoachExplanation(facts, {
          apiKey: 'sk-secret-do-not-leak',
          fetchImpl: async () => new Response('upstream failure with sk-secret-do-not-leak', { status: 500 }),
        }),
      (err) => {
        assert.equal(err.statusCode, 502);
        assert.equal(err.code, 'AI_PROVIDER_ERROR');
        assert.equal(err.message.includes('sk-secret-do-not-leak'), false);
        return true;
      },
    );

    await assert.rejects(
      () =>
        requestCoachExplanation(facts, {
          apiKey: 'sk-test-key',
          fetchImpl: async () => new Response('{}', { status: 429 }),
        }),
      (err) => err.statusCode === 429 && err.code === 'AI_RATE_LIMITED',
    );
  });

  it('6. returns grounded explanation via POST /api/v1/coach/explain with mocked OpenAI-compatible provider', async () => {
    const game = await insertAnalyzedGame();
    const token = signToken({ sub: String(game.white), role: 'PLAYER' });
    const originalKey = env.AI_API_KEY;
    const originalModel = env.AI_MODEL;

    env.AI_API_KEY = 'sk-test-key-123';
    env.AI_MODEL = 'gpt-4o-mini';

    let capturedHeaders = null;
    let capturedBody = null;
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, init);
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '1. e4 claims central space immediately and matches the engine top choice e2e4.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    try {
      const res = await apiRequest('POST', '/api/v1/coach/explain', {
        token,
        body: { gameId: String(game._id), ply: 1 },
      });

      assert.equal(res.status, 200);
      assert.equal(res.json.success, true);
      assert.equal(res.json.data.gameId, String(game._id));
      assert.equal(res.json.data.ply, 1);
      assert.match(res.json.data.explanation, /e4|e2e4/);
      assert.equal(capturedHeaders.Authorization, 'Bearer sk-test-key-123');
      assert.equal(capturedBody.model, 'gpt-4o-mini');
      assert.equal(JSON.stringify(res.json).includes('sk-test-key-123'), false);
    } finally {
      env.AI_API_KEY = originalKey;
      env.AI_MODEL = originalModel;
    }
  });
});
