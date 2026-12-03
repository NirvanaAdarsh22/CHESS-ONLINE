import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { io } from '../../client/node_modules/socket.io-client/build/esm/index.js';
import app from '../src/app.js';
import { initSocket } from '../src/socket/index.js';
import User from '../src/models/User.js';
import Game from '../src/models/Game.js';
import Challenge from '../src/models/Challenge.js';
import Report from '../src/models/Report.js';
import Chat from '../src/models/Chat.js';
import RatingHistory from '../src/models/RatingHistory.js';
import { createGame, finishGame } from '../src/services/game.service.js';
import { applyGameRatings } from '../src/services/rating.service.js';
import { startLiveGame, resign as liveResign } from '../src/socket/liveGames.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdUserIds = [];
const createdGameIds = [];
const createdChallengeTokens = [];
const createdReportIds = [];
let server;
let baseUrl;

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
  await User.syncIndexes();
  server = http.createServer(app);
  initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (createdReportIds.length > 0) {
    await Report.deleteMany({ _id: { $in: createdReportIds } });
  }
  if (createdChallengeTokens.length > 0) {
    await Challenge.deleteMany({ token: { $in: createdChallengeTokens } });
  }
  if (createdGameIds.length > 0) {
    await Chat.deleteMany({ gameId: { $in: createdGameIds } });
    await RatingHistory.deleteMany({ gameId: { $in: createdGameIds } });
    await Game.deleteMany({ _id: { $in: createdGameIds } });
  }
  if (createdUserIds.length > 0) {
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
});

async function registerUser(name, role = 'PLAYER') {
  const ts = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: `${name}_${ts}`.slice(0, 22),
      email: `${name.toLowerCase()}_${ts}@example.com`,
      password: 'Password123',
    }),
  });
  const body = await res.json();
  createdUserIds.push(body.data.user.id);
  if (role === 'ADMIN') {
    await User.updateOne({ _id: body.data.user.id }, { $set: { role: 'ADMIN' } });
  }
  return body.data;
}

test('games/live, PGN export, users profile/games, and leaderboard endpoints work', async () => {
  const p1 = await registerUser('Riya');
  const p2 = await registerUser('Kabir');

  const active = await createGame({
    white: p1.user.id,
    black: p2.user.id,
    timeControl: '3+2',
    initialStatus: 'ACTIVE',
  });
  createdGameIds.push(active._id);

  const liveRes = await fetch(`${baseUrl}/api/v1/games/live`);
  assert.equal(liveRes.status, 200);
  const liveBody = await liveRes.json();
  assert.ok(liveBody.data.items.some((g) => g.id === active._id.toString()));

  await finishGame(active._id, { result: '1-0', endReason: 'CHECKMATE' });
  await applyGameRatings(active._id);

  const pgnRes = await fetch(`${baseUrl}/api/v1/games/${active._id}/pgn`);
  assert.equal(pgnRes.status, 200);
  const pgnText = await pgnRes.text();
  assert.ok(pgnText.includes('[Event "Chess Arena"]'));

  const profRes = await fetch(`${baseUrl}/api/v1/users/${p1.user.username}`);
  assert.equal(profRes.status, 200);
  const profBody = await profRes.json();
  assert.equal(profBody.data.user.ratings.blitz, 1216);
  assert.equal(profBody.data.ratingHistory.blitz.length, 1);

  const gamesRes = await fetch(`${baseUrl}/api/v1/users/${p1.user.username}/games`);
  assert.equal(gamesRes.status, 200);
  const gamesBody = await gamesRes.json();
  assert.equal(gamesBody.data.items.length, 1);

  const lbRes = await fetch(`${baseUrl}/api/v1/leaderboard?category=blitz&search=${p1.user.username}`);
  assert.equal(lbRes.status, 200);
  const lbBody = await lbRes.json();
  assert.equal(lbBody.data.items[0].username, p1.user.username);
  assert.equal(lbBody.data.items[0].rating, 1216);
});

test('challenges, reports, admin voiding/banning, and socket chat filtering work', async () => {
  const creator = await registerUser('Challenger');
  const accepter = await registerUser('Accepter');
  const admin = await registerUser('ModAdmin', 'ADMIN');

  // Create challenge
  const createCh = await fetch(`${baseUrl}/api/v1/challenges`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creator.token}` },
    body: JSON.stringify({ timeControl: '5+0', rated: true, colour: 'w' }),
  });
  assert.equal(createCh.status, 201);
  const chBody = await createCh.json();
  const chToken = chBody.data.challenge.token;
  createdChallengeTokens.push(chToken);

  // Self-accept rejected
  const selfAccept = await fetch(`${baseUrl}/api/v1/challenges/${chToken}/accept`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${creator.token}` },
  });
  assert.equal(selfAccept.status, 400);

  // Friend accepts
  const acceptRes = await fetch(`${baseUrl}/api/v1/challenges/${chToken}/accept`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accepter.token}` },
  });
  assert.equal(acceptRes.status, 200);
  const acceptBody = await acceptRes.json();
  const gameId = acceptBody.data.gameId;
  createdGameIds.push(gameId);

  // Second accept rejected
  const dupAccept = await fetch(`${baseUrl}/api/v1/challenges/${chToken}/accept`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin.token}` },
  });
  assert.equal(dupAccept.status, 409);

  // Socket chat (HTML escaping + profanity filtering + guest/signed-in spectator rejected)
  startLiveGame({
    gameId,
    white: creator.user.id,
    black: accepter.user.id,
    timeControl: { baseMs: 300000, incMs: 0 },
    abortWindowMs: 500,
    finishedTtlMs: 50,
  });
  const s1 = io(baseUrl, { auth: { token: creator.token } });
  const sGuest = io(baseUrl);
  const sSignedSpec = io(baseUrl, { auth: { token: admin.token } });
  try {
    await Promise.all([
      new Promise((r) => s1.on('connect', r)),
      new Promise((r) => sGuest.on('connect', r)),
      new Promise((r) => sSignedSpec.on('connect', r)),
    ]);
    await new Promise((r) => s1.emit('game:join', { gameId }, r));
    await new Promise((r) => sGuest.emit('game:join', { gameId }, r));
    await new Promise((r) => sSignedSpec.emit('game:join', { gameId }, r));

    const guestChat = await new Promise((r) => sGuest.emit('chat:message', { gameId, text: 'hello' }, r));
    assert.equal(guestChat.success, false);
    assert.equal(guestChat.error.code, 'UNAUTHORIZED');

    const signedSpecChat = await new Promise((r) => sSignedSpec.emit('chat:message', { gameId, text: 'hello' }, r));
    assert.equal(signedSpecChat.success, false);
    assert.equal(signedSpecChat.error.code, 'FORBIDDEN');

    const okChat = await new Promise((r) => s1.emit('chat:message', { gameId, text: '<b>shit</b> move' }, r));
    assert.equal(okChat.success, true);
    assert.equal(okChat.data.text, '&lt;b&gt;****&lt;/b&gt; move');
  } finally {
    s1.disconnect();
    sGuest.disconnect();
    sSignedSpec.disconnect();
    try {
      liveResign({ gameId, userId: accepter.user.id });
    } catch {
      // Ignore if already ended
    }
  }

  // Finish game, apply ratings, report opponent, and admin voids game
  await finishGame(gameId, { result: '1-0', endReason: 'RESIGN' });
  await applyGameRatings(gameId);

  const reportRes = await fetch(`${baseUrl}/api/v1/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accepter.token}` },
    body: JSON.stringify({ gameId, reason: 'Suspicious timing' }),
  });
  assert.equal(reportRes.status, 201);
  createdReportIds.push((await reportRes.json()).data.report.id);

  // Non-admin rejected from admin endpoints
  const nonAdminOv = await fetch(`${baseUrl}/api/v1/admin/overview`, {
    headers: { Authorization: `Bearer ${creator.token}` },
  });
  assert.equal(nonAdminOv.status, 403);

  const voidRes = await fetch(`${baseUrl}/api/v1/admin/games/${gameId}/void`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin.token}` },
  });
  assert.equal(voidRes.status, 200);

  const creatorAfterVoid = await User.findById(creator.user.id).lean();
  assert.equal(creatorAfterVoid.ratings.blitz, 1200);
  assert.equal(await RatingHistory.countDocuments({ gameId }), 0);
});
