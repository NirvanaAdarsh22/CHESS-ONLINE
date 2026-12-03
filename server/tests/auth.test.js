import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import app from '../src/app.js';
import User from '../src/models/User.js';
import { socketAuth } from '../src/socket/auth.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdUserIds = [];
let server;
let baseUrl;

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
  await User.syncIndexes();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (createdUserIds.length > 0) {
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
});

test('POST /api/v1/auth/register creates user, hashes password, and rejects duplicates/invalid input', async () => {
  const uniqueSuffix = Date.now();
  const payload = {
    username: `Riya_${uniqueSuffix}`,
    email: `riya.${uniqueSuffix}@example.com`,
    password: 'Password123',
  };

  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 201);

  const body = await res.json();
  assert.equal(body.success, true);
  assert.ok(typeof body.data.token === 'string' && body.data.token.length > 20);
  assert.equal(body.data.user.username, payload.username);
  assert.equal(body.data.user.email, payload.email);
  assert.equal(body.data.user.passwordHash, undefined);
  assert.deepEqual(body.data.user.ratings, { bullet: 1200, blitz: 1200, rapid: 1200 });
  createdUserIds.push(body.data.user.id);

  // Duplicate email -> 409
  const dupEmailRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, username: `Other_${uniqueSuffix}` }),
  });
  assert.equal(dupEmailRes.status, 409);

  // Invalid password -> 400
  const badRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ab', email: 'bad', password: '123' }),
  });
  assert.equal(badRes.status, 400);
});

test('POST /api/v1/auth/login and GET /api/v1/auth/me verify credentials, JWT, and bans', async () => {
  const uniqueSuffix = `${Date.now()}_2`;
  const email = `kabir.${uniqueSuffix}@example.com`;
  const username = `Kabir_${uniqueSuffix}`;
  const password = 'SecretPassword1';

  const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password }),
  });
  const regBody = await regRes.json();
  createdUserIds.push(regBody.data.user.id);

  // Wrong password -> 401
  const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrong-password' }),
  });
  assert.equal(badLogin.status, 401);

  // Valid login -> 200
  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  const token = loginBody.data.token;
  assert.ok(token);

  // /auth/me without token -> 401
  const unauthMe = await fetch(`${baseUrl}/api/v1/auth/me`);
  assert.equal(unauthMe.status, 401);

  // /auth/me with Bearer token -> 200
  const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.data.user.username, username);
  assert.equal(meBody.data.user.ratings.blitz, 1200);

  // Socket handshake with valid token succeeds
  const okSocket = { handshake: { auth: { token }, headers: {} }, data: {} };
  await new Promise((resolve, reject) => {
    socketAuth(okSocket, (err) => (err ? reject(err) : resolve()));
  });
  assert.equal(okSocket.data.userId, regBody.data.user.id);
  assert.equal(okSocket.data.username, username);

  // Ban user -> login, /auth/me, and socket handshake all reject with 403 / FORBIDDEN
  await User.updateOne({ _id: regBody.data.user.id }, { $set: { isBanned: true } });

  const bannedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(bannedLogin.status, 403);

  const bannedMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(bannedMe.status, 403);

  const bannedSocket = { handshake: { auth: { token }, headers: {} }, data: {} };
  const socketErr = await new Promise((resolve) => {
    socketAuth(bannedSocket, (err) => resolve(err));
  });
  assert.equal(socketErr?.data?.code, 'FORBIDDEN');
});
