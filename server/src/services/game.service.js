import mongoose from 'mongoose';
import { Chess, DEFAULT_POSITION } from 'chess.js';
import Game, {
  END_REASONS,
  GAME_MODES,
  GAME_RESULTS,
  TIME_CATEGORIES,
} from '../models/Game.js';

export const INITIAL_FEN = DEFAULT_POSITION;

export const TIME_CONTROLS = Object.freeze({
  '1+0': Object.freeze({ baseMs: 60_000, incMs: 0, category: 'bullet' }),
  '3+2': Object.freeze({ baseMs: 180_000, incMs: 2_000, category: 'blitz' }),
  '5+0': Object.freeze({ baseMs: 300_000, incMs: 0, category: 'blitz' }),
  '10+0': Object.freeze({ baseMs: 600_000, incMs: 0, category: 'rapid' }),
});

const OBJECT_ID_HEX_RE = /^[a-fA-F0-9]{24}$/;
const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;
const TERMINAL_STATUSES = new Set(['FINISHED', 'ABORTED', 'VOIDED']);

// In-memory per-game mutex queue so concurrent move/finish operations on one
// game run sequentially before hitting MongoDB's atomic ply condition.
const gameQueues = new Map();

async function withGameLock(gameId, task) {
  const key = gameId.toString();
  const prev = gameQueues.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  gameQueues.set(key, chained);

  await prev;
  try {
    return await task();
  } finally {
    release();
    if (gameQueues.get(key) === chained) {
      gameQueues.delete(key);
    }
  }
}

/**
 * Structured error thrown by Game Service operations so HTTP controllers and
 * Socket.io handlers can map failures consistently.
 */
export class GameServiceError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'GameServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizeObjectId(value, fieldName) {
  if (value instanceof mongoose.Types.ObjectId) {
    return value.toString();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX_RE.test(value)) {
    return value.toLowerCase();
  }
  throw new GameServiceError(
    'VALIDATION_ERROR',
    `${fieldName} must be a valid ObjectId`,
    400
  );
}

function normalizePlayerInput(value, fieldName) {
  if (value === 'AI') return 'AI';
  if (value === undefined || value === null || value === '') {
    throw new GameServiceError('VALIDATION_ERROR', `${fieldName} is required`, 400);
  }
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === 'string' && OBJECT_ID_HEX_RE.test(value)) {
    return new mongoose.Types.ObjectId(value);
  }
  throw new GameServiceError(
    'VALIDATION_ERROR',
    `${fieldName} must be a valid ObjectId or "AI"`,
    400
  );
}

function formatPlayerRef(value) {
  if (value === 'AI') return 'AI';
  return value ? value.toString() : null;
}

/**
 * Resolves a SPEC time-control key (e.g. "3+2") or explicit
 * { baseMs, incMs, category } object into a validated time-control object.
 */
export function resolveTimeControl(timeControl) {
  if (typeof timeControl === 'string') {
    const preset = TIME_CONTROLS[timeControl];
    if (!preset) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        `Unsupported time control: ${timeControl}`,
        400
      );
    }
    return { ...preset };
  }

  if (timeControl && typeof timeControl === 'object') {
    const { baseMs, incMs = 0, category } = timeControl;
    if (
      !Number.isFinite(baseMs) ||
      baseMs <= 0 ||
      !Number.isFinite(incMs) ||
      incMs < 0 ||
      !TIME_CATEGORIES.includes(category)
    ) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'timeControl must provide positive baseMs, non-negative incMs, and a valid category',
        400
      );
    }
    return { baseMs, incMs, category };
  }

  throw new GameServiceError('VALIDATION_ERROR', 'timeControl is required', 400);
}

/**
 * Returns the player's color ("w" | "b") in the game, or null if not a player.
 */
export function getPlayerColor(game, userId) {
  if (!game || !userId || userId === 'AI') return null;
  const target = userId.toString();
  if (game.white !== 'AI' && game.white?.toString() === target) return 'w';
  if (game.black !== 'AI' && game.black?.toString() === target) return 'b';
  return null;
}

/**
 * Returns true if userId is either the white or black human player in the game.
 */
export function isGamePlayer(game, userId) {
  return getPlayerColor(game, userId) !== null;
}

/**
 * Converts a Game Mongoose document into a sanitized public snapshot safe for
 * REST responses and Socket.io game:state payloads.
 */
export function toPublicGame(game) {
  if (!game) return null;
  const doc = typeof game.toObject === 'function' ? game.toObject() : game;
  const moves = Array.isArray(doc.moves) ? doc.moves : [];

  return {
    id: doc._id.toString(),
    white: formatPlayerRef(doc.white),
    black: formatPlayerRef(doc.black),
    aiLevel: doc.aiLevel ?? null,
    timeControl: {
      baseMs: doc.timeControl.baseMs,
      incMs: doc.timeControl.incMs,
      category: doc.timeControl.category,
    },
    rated: Boolean(doc.rated),
    mode: doc.mode,
    status: doc.status,
    fen: doc.fen,
    turn: doc.turn,
    moves: moves.map((m) => ({
      san: m.san,
      uci: m.uci,
      fen: m.fen,
      by: m.by,
      timeLeftMs: m.timeLeftMs,
      at: m.at,
    })),
    moveCount: moves.length,
    clocks: {
      wMs: doc.clocks.wMs,
      bMs: doc.clocks.bMs,
      lastMoveAt: doc.clocks.lastMoveAt ?? null,
    },
    result: doc.result ?? null,
    endReason: doc.endReason ?? null,
    ratingBefore: {
      w: doc.ratingBefore?.w ?? null,
      b: doc.ratingBefore?.b ?? null,
    },
    ratingDelta: {
      w: doc.ratingDelta?.w ?? null,
      b: doc.ratingDelta?.b ?? null,
    },
    startedAt: doc.startedAt ?? null,
    endedAt: doc.endedAt ?? null,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

/**
 * Creates and persists a new game document in WAITING (or ACTIVE) state.
 * Designed as the single entry point for matchmaking, challenges, and AI games.
 */
export async function createGame({
  white,
  black,
  timeControl,
  rated = true,
  mode,
  aiLevel = null,
  ratingBefore = { w: null, b: null },
  initialStatus = 'WAITING',
} = {}) {
  const whiteRef = normalizePlayerInput(white, 'white');
  const blackRef = normalizePlayerInput(black, 'black');
  const hasAI = whiteRef === 'AI' || blackRef === 'AI';

  if (whiteRef === 'AI' && blackRef === 'AI') {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'At least one player must be a human user',
      400
    );
  }

  if (!hasAI && whiteRef.toString() === blackRef.toString()) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'white and black players must be different users',
      400
    );
  }

  const resolvedMode = mode === undefined ? (hasAI ? 'AI' : 'MATCHMAKING') : mode;
  if (!GAME_MODES.includes(resolvedMode)) {
    throw new GameServiceError('VALIDATION_ERROR', `Invalid game mode: ${mode}`, 400);
  }

  if (hasAI && resolvedMode !== 'AI') {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'Games with an AI player must use mode "AI"',
      400
    );
  }

  if (!hasAI && resolvedMode === 'AI') {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'AI mode requires one side to be "AI"',
      400
    );
  }

  let normalizedAiLevel = null;
  if (hasAI) {
    if (!Number.isInteger(aiLevel) || aiLevel < 1 || aiLevel > 8) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'aiLevel must be an integer between 1 and 8 for AI games',
        400
      );
    }
    normalizedAiLevel = aiLevel;
  }

  if (initialStatus !== 'WAITING' && initialStatus !== 'ACTIVE') {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'initialStatus must be "WAITING" or "ACTIVE"',
      400
    );
  }

  const tc = resolveTimeControl(timeControl);
  const now = initialStatus === 'ACTIVE' ? new Date() : null;

  const game = await Game.create({
    white: whiteRef,
    black: blackRef,
    aiLevel: normalizedAiLevel,
    timeControl: tc,
    rated: hasAI ? false : Boolean(rated),
    mode: resolvedMode,
    status: initialStatus,
    fen: INITIAL_FEN,
    turn: 'w',
    moves: [],
    clocks: {
      wMs: tc.baseMs,
      bMs: tc.baseMs,
      lastMoveAt: null,
    },
    ratingBefore: {
      w: ratingBefore?.w ?? null,
      b: ratingBefore?.b ?? null,
    },
    startedAt: now,
  });

  return game;
}

/**
 * Fetches a Game document by ID. Returns null if not found.
 * Throws GameServiceError(VALIDATION_ERROR) for malformed ObjectIds.
 */
export async function getGameById(gameId) {
  const id = normalizeObjectId(gameId, 'gameId');
  return Game.findById(id);
}

/**
 * Fetches a sanitized public game snapshot by ID for REST or Socket.io game:state.
 * Throws GameServiceError(GAME_NOT_FOUND, 404) when the game does not exist.
 */
export async function getGameState(gameId) {
  const game = await getGameById(gameId);
  if (!game) {
    throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
  }
  return toPublicGame(game);
}

function resolveActorColor(game, userId) {
  if (userId === 'AI') {
    if (game.white === 'AI') return 'w';
    if (game.black === 'AI') return 'b';
    return null;
  }
  return getPlayerColor(game, userId);
}

function parseUciMove(uci, explicitPromotion) {
  if (typeof uci !== 'string') {
    throw new GameServiceError('ILLEGAL_MOVE', 'UCI move string is required', 400);
  }
  const match = UCI_RE.exec(uci.trim().toLowerCase());
  if (!match) {
    throw new GameServiceError('ILLEGAL_MOVE', `Invalid UCI move format: ${uci}`, 400);
  }
  const [, from, to, uciPromo] = match;
  if (explicitPromotion && uciPromo && explicitPromotion !== uciPromo) {
    throw new GameServiceError('ILLEGAL_MOVE', 'Conflicting promotion piece', 400);
  }
  const promotion = (uciPromo || explicitPromotion || undefined)?.toLowerCase();
  if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) {
    throw new GameServiceError('ILLEGAL_MOVE', `Invalid promotion piece: ${promotion}`, 400);
  }
  return { from, to, promotion };
}

function loadChessFromGame(game) {
  if (Array.isArray(game.moves) && game.moves.length > 0) {
    const chess = new Chess();
    for (const move of game.moves) {
      chess.move(move.san);
    }
    return chess;
  }
  return new Chess(game.fen || INITIAL_FEN);
}

/**
 * Inspects a chess.js instance right after a legal move and returns the
 * terminal game outcome if the move ended the game, or null otherwise.
 */
export function detectBoardEnd(chess, moverColor) {
  if (chess.isCheckmate()) {
    return {
      result: moverColor === 'w' ? '1-0' : '0-1',
      endReason: 'CHECKMATE',
    };
  }
  if (chess.isStalemate()) {
    return { result: '½-½', endReason: 'STALEMATE' };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: '½-½', endReason: 'REPETITION' };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: '½-½', endReason: 'INSUFFICIENT' };
  }
  if (chess.isDrawByFiftyMoves() || chess.isDraw()) {
    return { result: '½-½', endReason: 'FIFTY_MOVE' };
  }
  return null;
}

/**
 * Transitions a WAITING game to ACTIVE when both players are ready.
 */
export async function startGame(gameId) {
  const id = normalizeObjectId(gameId, 'gameId');
  return withGameLock(id, async () => {
    const game = await Game.findById(id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }
    if (game.status !== 'WAITING') {
      throw new GameServiceError(
        TERMINAL_STATUSES.has(game.status) ? 'GAME_OVER' : 'INVALID_STATE',
        `Cannot start game in status "${game.status}"`,
        409
      );
    }

    const updated = await Game.findOneAndUpdate(
      { _id: id, status: 'WAITING' },
      { $set: { status: 'ACTIVE', startedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      throw new GameServiceError('INVALID_STATE', 'Game could not be started', 409);
    }
    return toPublicGame(updated);
  });
}

/**
 * Server-authoritative move execution. Validates status, player ownership,
 * turn order, expected ply (moveNo), and chess.js legality sequentially per
 * gameId and persists atomically conditioned on the previous ply count.
 */
export async function applyMove(gameId, userId, uci, moveNo, options = {}) {
  const id = normalizeObjectId(gameId, 'gameId');
  if (!Number.isInteger(moveNo) || moveNo < 0) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'moveNo must be a non-negative integer',
      400
    );
  }

  return withGameLock(id, async () => {
    const game = await Game.findById(id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }

    if (TERMINAL_STATUSES.has(game.status)) {
      throw new GameServiceError('GAME_OVER', 'Game is already over', 409);
    }
    if (game.status !== 'ACTIVE') {
      throw new GameServiceError(
        'INVALID_STATE',
        `Game is not active (status: ${game.status})`,
        409
      );
    }

    const actorColor = resolveActorColor(game, userId);
    if (!actorColor) {
      throw new GameServiceError(
        'NOT_A_PLAYER',
        'User is not a player in this game',
        403
      );
    }

    if (actorColor !== game.turn) {
      throw new GameServiceError('NOT_YOUR_TURN', 'It is not your turn', 409);
    }

    const expectedPly = game.moves.length;
    if (moveNo !== expectedPly) {
      throw new GameServiceError(
        'STALE_MOVE',
        `Expected moveNo ${expectedPly}, got ${moveNo}`,
        409
      );
    }

    const { from, to, promotion } = parseUciMove(uci, options.promotion);
    const chess = loadChessFromGame(game);

    let executed;
    try {
      executed = chess.move({ from, to, ...(promotion ? { promotion } : {}) });
    } catch {
      executed = null;
    }

    if (!executed) {
      throw new GameServiceError('ILLEGAL_MOVE', `Illegal move: ${uci}`, 400);
    }

    const now = new Date();
    const nextFen = chess.fen();
    const nextTurn = chess.turn();
    const end = detectBoardEnd(chess, actorColor);
    const normalizedUci = `${executed.from}${executed.to}${executed.promotion ?? ''}`;
    const defaultTimeLeft = actorColor === 'w' ? game.clocks.wMs : game.clocks.bMs;
    const timeLeftMs = Number.isFinite(options.timeLeftMs)
      ? Math.max(0, options.timeLeftMs)
      : defaultTimeLeft;

    const moveEntry = {
      san: executed.san,
      uci: normalizedUci,
      fen: nextFen,
      by: actorColor,
      timeLeftMs,
      at: now,
    };

    const updateSet = {
      fen: nextFen,
      turn: nextTurn,
      ...(end
        ? {
            status: 'FINISHED',
            result: end.result,
            endReason: end.endReason,
            endedAt: now,
          }
        : {}),
    };

    const updated = await Game.findOneAndUpdate(
      {
        _id: game._id,
        status: 'ACTIVE',
        turn: actorColor,
        [`moves.${expectedPly}`]: { $exists: false },
      },
      {
        $push: { moves: moveEntry },
        $set: updateSet,
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      throw new GameServiceError(
        'STALE_MOVE',
        'Concurrent move or state change rejected',
        409
      );
    }

    return {
      game: toPublicGame(updated),
      move: moveEntry,
      gameOver: end
        ? { result: end.result, endReason: end.endReason, endedAt: now }
        : null,
    };
  });
}

/**
 * Transitions an ACTIVE game to FINISHED for non-move outcomes (RESIGN,
 * TIMEOUT, AGREEMENT, or explicit terminal status). Guarded by per-game lock
 * and an atomic status === 'ACTIVE' condition.
 */
export async function finishGame(gameId, { result, endReason, endedAt } = {}) {
  const id = normalizeObjectId(gameId, 'gameId');
  if (!GAME_RESULTS.includes(result)) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      `Invalid game result: ${result}`,
      400
    );
  }
  if (!END_REASONS.includes(endReason) || endReason === 'ABORT') {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      `Invalid endReason for finished game: ${endReason}`,
      400
    );
  }

  return withGameLock(id, async () => {
    const game = await Game.findById(id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }
    if (TERMINAL_STATUSES.has(game.status)) {
      throw new GameServiceError('GAME_OVER', 'Game is already over', 409);
    }
    if (game.status !== 'ACTIVE') {
      throw new GameServiceError(
        'INVALID_STATE',
        `Only ACTIVE games can be finished (status: ${game.status})`,
        409
      );
    }

    const finishedAt = endedAt instanceof Date ? endedAt : new Date();
    const updated = await Game.findOneAndUpdate(
      { _id: id, status: 'ACTIVE' },
      {
        $set: {
          status: 'FINISHED',
          result,
          endReason,
          endedAt: finishedAt,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      throw new GameServiceError('GAME_OVER', 'Game is already over', 409);
    }

    return toPublicGame(updated);
  });
}

/**
 * Allows an active human player to resign, awarding the win to the opponent.
 */
export async function resignGame(gameId, userId) {
  const id = normalizeObjectId(gameId, 'gameId');
  const game = await Game.findById(id);
  if (!game) {
    throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
  }
  const color = getPlayerColor(game, userId);
  if (!color) {
    throw new GameServiceError(
      'NOT_A_PLAYER',
      'User is not a player in this game',
      403
    );
  }
  const result = color === 'w' ? '0-1' : '1-0';
  return finishGame(id, { result, endReason: 'RESIGN' });
}

/**
 * Aborts a WAITING or early ACTIVE game (< 2 plies). Always unrated.
 */
export async function abortGame(gameId, { userId } = {}) {
  const id = normalizeObjectId(gameId, 'gameId');
  return withGameLock(id, async () => {
    const game = await Game.findById(id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }
    if (userId !== undefined && !isGamePlayer(game, userId)) {
      throw new GameServiceError(
        'NOT_A_PLAYER',
        'User is not a player in this game',
        403
      );
    }
    if (TERMINAL_STATUSES.has(game.status)) {
      throw new GameServiceError('GAME_OVER', 'Game is already over', 409);
    }
    if (game.moves.length >= 2) {
      throw new GameServiceError(
        'INVALID_STATE',
        'Cannot abort a game after move 2 has started',
        409
      );
    }

    const updated = await Game.findOneAndUpdate(
      { _id: id, status: { $in: ['WAITING', 'ACTIVE'] } },
      {
        $set: {
          status: 'ABORTED',
          rated: false,
          result: null,
          endReason: 'ABORT',
          endedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      throw new GameServiceError('GAME_OVER', 'Game is already over', 409);
    }

    return toPublicGame(updated);
  });
}
