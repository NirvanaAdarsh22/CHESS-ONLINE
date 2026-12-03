import mongoose from 'mongoose';
import { DEFAULT_POSITION } from 'chess.js';

export const GAME_MODES = ['MATCHMAKING', 'CHALLENGE', 'AI'];
export const GAME_STATUSES = ['WAITING', 'ACTIVE', 'FINISHED', 'ABORTED', 'VOIDED'];
export const TIME_CATEGORIES = ['bullet', 'blitz', 'rapid'];
export const GAME_RESULTS = ['1-0', '0-1', '½-½'];
export const END_REASONS = [
  'CHECKMATE',
  'TIMEOUT',
  'RESIGN',
  'STALEMATE',
  'REPETITION',
  'FIFTY_MOVE',
  'INSUFFICIENT',
  'AGREEMENT',
  'ABANDONED', // opponent disconnected past the reconnect grace period; win claimed (realtime)
  'ABORT',
];

const OBJECT_ID_HEX_RE = /^[a-fA-F0-9]{24}$/;

function isValidPlayerRef(value) {
  if (value === 'AI') return true;
  if (value instanceof mongoose.Types.ObjectId) return true;
  return typeof value === 'string' && OBJECT_ID_HEX_RE.test(value);
}

function normalizePlayerRef(value) {
  if (value === 'AI') return 'AI';
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === 'string' && OBJECT_ID_HEX_RE.test(value)) {
    return new mongoose.Types.ObjectId(value);
  }
  return value;
}

const moveSchema = new mongoose.Schema(
  {
    san: { type: String, required: true, trim: true },
    uci: { type: String, required: true, trim: true },
    fen: { type: String, required: true },
    by: { type: String, enum: ['w', 'b'], required: true },
    timeLeftMs: { type: Number, required: true, min: 0 },
    at: { type: Date, required: true, default: Date.now },
  },
  { _id: false }
);

const timeControlSchema = new mongoose.Schema(
  {
    baseMs: { type: Number, required: true, min: 0 },
    incMs: { type: Number, required: true, min: 0 },
    category: { type: String, enum: TIME_CATEGORIES, required: true },
  },
  { _id: false }
);

const clocksSchema = new mongoose.Schema(
  {
    wMs: { type: Number, required: true, min: 0 },
    bMs: { type: Number, required: true, min: 0 },
    lastMoveAt: { type: Date, default: null },
  },
  { _id: false }
);

const sideRatingsSchema = new mongoose.Schema(
  {
    w: { type: Number, default: null },
    b: { type: Number, default: null },
  },
  { _id: false }
);

const gameSchema = new mongoose.Schema(
  {
    white: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      set: normalizePlayerRef,
      validate: {
        validator: isValidPlayerRef,
        message: 'white must be a valid User ObjectId or "AI"',
      },
    },
    black: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      set: normalizePlayerRef,
      validate: {
        validator: isValidPlayerRef,
        message: 'black must be a valid User ObjectId or "AI"',
      },
    },
    aiLevel: {
      type: Number,
      min: 1,
      max: 8,
      default: null,
    },
    timeControl: {
      type: timeControlSchema,
      required: true,
    },
    rated: {
      type: Boolean,
      required: true,
      default: true,
    },
    mode: {
      type: String,
      enum: GAME_MODES,
      required: true,
      default: 'MATCHMAKING',
    },
    status: {
      type: String,
      enum: GAME_STATUSES,
      required: true,
      default: 'WAITING',
      index: true,
    },
    moves: {
      type: [moveSchema],
      default: [],
    },
    fen: {
      type: String,
      required: true,
      default: DEFAULT_POSITION,
    },
    turn: {
      type: String,
      enum: ['w', 'b'],
      required: true,
      default: 'w',
    },
    clocks: {
      type: clocksSchema,
      required: true,
    },
    result: {
      type: String,
      enum: [...GAME_RESULTS, null],
      default: null,
    },
    endReason: {
      type: String,
      enum: [...END_REASONS, null],
      default: null,
    },
    ratingBefore: {
      type: sideRatingsSchema,
      default: () => ({ w: null, b: null }),
    },
    ratingDelta: {
      type: sideRatingsSchema,
      default: () => ({ w: null, b: null }),
    },
    startedAt: {
      type: Date,
      default: null,
    },
    endedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

gameSchema.index({ status: 1, createdAt: -1 });
gameSchema.index({ white: 1, createdAt: -1 });
gameSchema.index({ black: 1, createdAt: -1 });

export const Game = mongoose.models.Game || mongoose.model('Game', gameSchema);
export default Game;
