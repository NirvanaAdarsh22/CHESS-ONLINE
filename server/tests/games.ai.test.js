import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Game from '../src/models/Game.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdUserIds = [];
const createdGameIds = [];
let server;
let baseUrl;

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
  await User.syncIndexes();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (createdGameIds.length > 0) {
    await Game.deleteMany({ _id: { $in: createdGameIds } });
  }
  if (createdUserIds.length > 0) {
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
});

async function registerTestUser(suffix) {
  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: `AiPlayer_${suffix}`,
      email: `aiplayer_${suffix}@example.com`,
      password: 'Password123',
    }),
  });
  const body = await res.json();
  createdUserIds.push(body.data.user.id);
  return body.data;
}

test('AI game routes enforce auth, ownership, move validation, and update vsAI stats', async () => {
  const unauthRes = await fetch(`${baseUrl}/api/v1/games/ai`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ level: 3, colour: 'w', timeControl: '5+0' }),
  });
  assert.equal(unauthRes.status, 401);

  const ts = Date.now();
  const owner = await registerTestUser(`${ts}_1`);
  const outsider = await registerTestUser(`${ts}_2`);

  // Create AI game where owner plays Black
  const createRes = await fetch(`${baseUrl}/api/v1/games/ai`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${owner.token}`,
    },
    body: JSON.stringify({ level: 4, colour: 'b', timeControl: '5+0' }),
  });
  assert.equal(createRes.status, 201);
  const createBody = await createRes.json();
  const gameId = createBody.data.game.id;
  createdGameIds.push(gameId);

  assert.equal(createBody.data.game.mode, 'AI');
  assert.equal(createBody.data.game.rated, false);
  assert.equal(createBody.data.game.status, 'ACTIVE');
  assert.equal(createBody.data.game.white, 'AI');
  assert.equal(createBody.data.game.black, owner.user.id);

  // Outsider cannot post moves
  const outsiderRes = await fetch(`${baseUrl}/api/v1/games/ai/${gameId}/moves`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${outsider.token}`,
    },
    body: JSON.stringify({ uci: 'e2e4', moveNo: 0, actor: 'AI' }),
  });
  assert.equal(outsiderRes.status, 403);

  // Play Fool's Mate (AI white plays f3, g4; human black plays e5, Qh4#)
  const moves = [
    { uci: 'f2f3', moveNo: 0, actor: 'AI' },
    { uci: 'e7e5', moveNo: 1, actor: 'player' },
    { uci: 'g2g4', moveNo: 2, actor: 'AI' },
    { uci: 'd8h4', moveNo: 3, actor: 'player' },
  ];

  let lastMoveBody;
  for (const m of moves) {
    const moveRes = await fetch(`${baseUrl}/api/v1/games/ai/${gameId}/moves`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify(m),
    });
    assert.equal(moveRes.status, 200);
    lastMoveBody = await moveRes.json();
  }

  assert.equal(lastMoveBody.data.game.status, 'FINISHED');
  assert.equal(lastMoveBody.data.game.result, '0-1');
  assert.equal(lastMoveBody.data.gameOver.endReason, 'CHECKMATE');

  const updatedOwner = await User.findById(owner.user.id).lean();
  assert.equal(updatedOwner.stats.vsAI.wins, 1);

  // GET /api/v1/games/:id returns full persisted game for ReviewPage
  const getRes = await fetch(`${baseUrl}/api/v1/games/${gameId}`);
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.data.game.moveCount, 4);
  assert.equal(getBody.data.game.moves[3].san, 'Qh4#');
});
