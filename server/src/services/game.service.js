import mongoose from 'mongoose';
import { DEFAULT_POSITION } from 'chess.js';
import Game, { GAME_MODES, TIME_CATEGORIES } from '../models/Game.js';

export const INITIAL_FEN = DEFAULT_POSITION;

export const TIME_CONTROLS = Object.freeze({
  '1+0': Object.freeze({ baseMs: 60_000, incMs: 0, category: 'bullet' }),
  '3+2': Object.freeze({ baseMs: 180_000, incMs: 2_000, category: 'blitz' }),
  '5+0': Object.freeze({ baseMs: 300_000, incMs: 0, category: 'blitz' }),
  '10+0': Object.freeze({ baseMs: 600_000, incMs: 0, category: 'rapid' }),
});

const OBJECT_ID_HEX_RE = /^[a-fA-F0-9]{24}$/;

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
