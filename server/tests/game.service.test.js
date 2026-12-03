import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Game from '../src/models/Game.js';
import {
  INITIAL_FEN,
  TIME_CONTROLS,
  GameServiceError,
  resolveTimeControl,
  createGame,
  getGameById,
  getGameState,
  getPlayerColor,
  isGamePlayer,
  toPublicGame,
  startGame,
  finishGame,
  resignGame,
  abortGame,
} from '../src/services/game.service.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/chess-arena-test';
const createdIds = [];

test.before(async () => {
  await mongoose.connect(TEST_DB_URI);
});

test.after(async () => {
  if (createdIds.length > 0) {
    await Game.deleteMany({ _id: { $in: createdIds } });
  }
  await mongoose.disconnect();
});

test('resolveTimeControl resolves SPEC presets and rejects invalid inputs', () => {
  assert.deepEqual(resolveTimeControl('1+0'), TIME_CONTROLS['1+0']);
  assert.deepEqual(resolveTimeControl('3+2'), {
    baseMs: 180_000,
    incMs: 2_000,
    category: 'blitz',
  });
  assert.deepEqual(resolveTimeControl('5+0'), TIME_CONTROLS['5+0']);
  assert.deepEqual(resolveTimeControl('10+0'), TIME_CONTROLS['10+0']);

  assert.throws(() => resolveTimeControl('15+10'), GameServiceError);
  assert.throws(
    () => resolveTimeControl({ baseMs: -1, incMs: 0, category: 'blitz' }),
    GameServiceError
  );
});

test('Game model validates player references strictly', async () => {
  const badGame = new Game({
    white: 'not-an-id-12', // 12 chars must not pass as ObjectId
    black: new mongoose.Types.ObjectId(),
    timeControl: TIME_CONTROLS['3+2'],
    clocks: { wMs: 180_000, bMs: 180_000 },
  });
  await assert.rejects(
    () => badGame.validate(),
    (err) => Boolean(err?.errors?.white)
  );
});

test('createGame persists a MATCHMAKING game and getGameById/getGameState retrieve it', async () => {
  const whiteId = new mongoose.Types.ObjectId();
  const blackId = new mongoose.Types.ObjectId();

  const game = await createGame({
    white: whiteId.toString(),
    black: blackId.toString(),
    timeControl: '3+2',
    rated: true,
    mode: 'MATCHMAKING',
    ratingBefore: { w: 1200, b: 1260 },
  });
  createdIds.push(game._id);

  assert.equal(game.status, 'WAITING');
  assert.equal(game.mode, 'MATCHMAKING');
  assert.equal(game.rated, true);
  assert.equal(game.fen, INITIAL_FEN);
  assert.equal(game.turn, 'w');
  assert.equal(game.clocks.wMs, 180_000);
  assert.equal(game.clocks.bMs, 180_000);
  assert.equal(game.clocks.lastMoveAt, null);
  assert.deepEqual(game.ratingBefore.toObject(), { w: 1200, b: 1260 });

  const fetched = await getGameById(game._id);
  assert.ok(fetched);
  assert.equal(fetched._id.toString(), game._id.toString());

  const state = await getGameState(game._id.toString());
  assert.equal(state.id, game._id.toString());
  assert.equal(state.white, whiteId.toString());
  assert.equal(state.black, blackId.toString());
  assert.equal(state.moveCount, 0);
  assert.equal(state._id, undefined);
  assert.equal(state.__v, undefined);

  assert.equal(getPlayerColor(fetched, whiteId), 'w');
  assert.equal(getPlayerColor(fetched, blackId), 'b');
  assert.equal(getPlayerColor(fetched, new mongoose.Types.ObjectId()), null);
  assert.equal(isGamePlayer(fetched, whiteId), true);
  assert.equal(isGamePlayer(fetched, 'AI'), false);
});

test('createGame handles AI games and enforces unrated + valid aiLevel', async () => {
  const humanId = new mongoose.Types.ObjectId();

  const aiGame = await createGame({
    white: humanId,
    black: 'AI',
    timeControl: '5+0',
    rated: true, // must be forced false for AI games
    mode: 'AI',
    aiLevel: 5,
    initialStatus: 'ACTIVE',
  });
  createdIds.push(aiGame._id);

  const snapshot = toPublicGame(aiGame);
  assert.equal(snapshot.mode, 'AI');
  assert.equal(snapshot.rated, false);
  assert.equal(snapshot.aiLevel, 5);
  assert.equal(snapshot.status, 'ACTIVE');
  assert.ok(snapshot.startedAt instanceof Date);

  await assert.rejects(
    () =>
      createGame({
        white: 'AI',
        black: 'AI',
        timeControl: '5+0',
        mode: 'AI',
        aiLevel: 3,
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR'
  );

  await assert.rejects(
    () =>
      createGame({
        white: humanId,
        black: 'AI',
        timeControl: '5+0',
        mode: 'AI',
        aiLevel: 10,
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR'
  );
});

test('createGame rejects identical white and black players and invalid IDs on getGameState', async () => {
  const userId = new mongoose.Types.ObjectId();

  await assert.rejects(
    () =>
      createGame({
        white: userId,
        black: userId.toString(),
        timeControl: '1+0',
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR'
  );

  await assert.rejects(
    () => getGameState('invalid-id'),
    (err) => err instanceof GameServiceError && err.statusCode === 400
  );

  await assert.rejects(
    () => getGameState(new mongoose.Types.ObjectId().toString()),
    (err) => err instanceof GameServiceError && err.code === 'GAME_NOT_FOUND' && err.statusCode === 404
  );

  const missingGame = await getGameById(new mongoose.Types.ObjectId().toString());
  assert.equal(missingGame, null);
});

test('createGame infers omitted mode, supports CHALLENGE and AI white, and rejects mode/player mismatches', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();

  // Omitted mode with two humans -> MATCHMAKING
  const inferredHuman = await createGame({
    white: userA,
    black: userB,
    timeControl: '3+2',
  });
  createdIds.push(inferredHuman._id);
  assert.equal(inferredHuman.mode, 'MATCHMAKING');
  assert.equal(inferredHuman.rated, true);

  // Omitted mode with an AI player -> AI (and unrated)
  const inferredAI = await createGame({
    white: 'AI',
    black: userA,
    timeControl: '5+0',
    aiLevel: 4,
    rated: true,
  });
  createdIds.push(inferredAI._id);
  assert.equal(inferredAI.mode, 'AI');
  assert.equal(inferredAI.rated, false);
  assert.equal(inferredAI.white, 'AI');
  assert.equal(inferredAI.black.toString(), userA.toString());
  assert.equal(getPlayerColor(inferredAI, userA), 'b');
  assert.equal(getPlayerColor(inferredAI, 'AI'), null);

  // Explicit CHALLENGE human vs human
  const challengeGame = await createGame({
    white: userA,
    black: userB,
    timeControl: '10+0',
    mode: 'CHALLENGE',
    rated: false,
  });
  createdIds.push(challengeGame._id);
  assert.equal(challengeGame.mode, 'CHALLENGE');
  assert.equal(challengeGame.rated, false);

  // Explicit MATCHMAKING with AI -> VALIDATION_ERROR
  await assert.rejects(
    () =>
      createGame({
        white: userA,
        black: 'AI',
        timeControl: '5+0',
        mode: 'MATCHMAKING',
        aiLevel: 3,
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR' && err.statusCode === 400
  );

  // Explicit CHALLENGE with AI -> VALIDATION_ERROR
  await assert.rejects(
    () =>
      createGame({
        white: 'AI',
        black: userA,
        timeControl: '5+0',
        mode: 'CHALLENGE',
        aiLevel: 3,
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR' && err.statusCode === 400
  );

  // Explicit AI with two humans -> VALIDATION_ERROR
  await assert.rejects(
    () =>
      createGame({
        white: userA,
        black: userB,
        timeControl: '5+0',
        mode: 'AI',
        aiLevel: 3,
      }),
    (err) => err instanceof GameServiceError && err.code === 'VALIDATION_ERROR' && err.statusCode === 400
  );
});

test('startGame, finishGame, resignGame, and abortGame enforce valid state transitions', async () => {
  const whiteId = new mongoose.Types.ObjectId();
  const blackId = new mongoose.Types.ObjectId();

  const g1 = await createGame({
    white: whiteId,
    black: blackId,
    timeControl: '3+2',
  });
  createdIds.push(g1._id);

  const active = await startGame(g1._id);
  assert.equal(active.status, 'ACTIVE');
  assert.ok(active.startedAt);

  const resigned = await resignGame(g1._id, whiteId);
  assert.equal(resigned.status, 'FINISHED');
  assert.equal(resigned.result, '0-1');
  assert.equal(resigned.endReason, 'RESIGN');

  await assert.rejects(
    () => finishGame(g1._id, { result: '1-0', endReason: 'TIMEOUT' }),
    (err) => err instanceof GameServiceError && err.code === 'GAME_OVER'
  );

  const g3 = await createGame({
    white: whiteId,
    black: blackId,
    timeControl: '3+2',
  });
  createdIds.push(g3._id);
  const aborted = await abortGame(g3._id, { userId: blackId });
  assert.equal(aborted.status, 'ABORTED');
  assert.equal(aborted.rated, false);
  assert.equal(aborted.endReason, 'ABORT');
});
