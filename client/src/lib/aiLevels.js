import { stockfish } from './stockfish.js';

/**
 * Progressive 8-level AI difficulty configuration for Stockfish 19 WASM.
 *
 * Uses Stockfish's `Skill Level` (0..20) with `UCI_LimitStrength = false`
 * (avoiding conflicting strength limiters and Stockfish 19's 1320 minimum
 * on `UCI_Elo`). Each level sets a single search limit (`go depth` or
 * `go movetime`), never both simultaneously.
 */
export const AI_LEVELS = Object.freeze([
  Object.freeze({
    level: 1,
    name: 'Novice',
    description: 'Weakest setting: Skill Level 0 with a shallow 2-ply search.',
    skillLevel: 0,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 2 }),
  }),
  Object.freeze({
    level: 2,
    name: 'Beginner',
    description: 'Skill Level 2 with a 4-ply search; spots basic captures.',
    skillLevel: 2,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 4 }),
  }),
  Object.freeze({
    level: 3,
    name: 'Casual',
    description: 'Skill Level 5 with a 6-ply search.',
    skillLevel: 5,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 6 }),
  }),
  Object.freeze({
    level: 4,
    name: 'Intermediate',
    description: 'Skill Level 8 with an 8-ply search.',
    skillLevel: 8,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 8 }),
  }),
  Object.freeze({
    level: 5,
    name: 'Club',
    description: 'Skill Level 11 with a 10-ply search.',
    skillLevel: 11,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 10 }),
  }),
  Object.freeze({
    level: 6,
    name: 'Advanced',
    description: 'Skill Level 14 with a 12-ply search.',
    skillLevel: 14,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'depth', value: 12 }),
  }),
  Object.freeze({
    level: 7,
    name: 'Expert',
    description: 'Skill Level 17 with an 800 ms search time budget.',
    skillLevel: 17,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'movetime', value: 800 }),
  }),
  Object.freeze({
    level: 8,
    name: 'Master',
    description: 'Full Skill Level 20 with a 1500 ms search time budget.',
    skillLevel: 20,
    limitStrength: false,
    searchLimit: Object.freeze({ type: 'movetime', value: 1500 }),
  }),
]);

export const MIN_AI_LEVEL = 1;
export const MAX_AI_LEVEL = 8;

/**
 * Validate and return the configuration for a given AI level (1–8).
 */
export function getAiLevelConfig(level) {
  const numeric = typeof level === 'string' && level.trim() !== '' ? Number(level) : level;
  if (!Number.isInteger(numeric) || numeric < MIN_AI_LEVEL || numeric > MAX_AI_LEVEL) {
    throw Object.assign(
      new Error(`AI level must be an integer between ${MIN_AI_LEVEL} and ${MAX_AI_LEVEL}.`),
      { code: 'INVALID_LEVEL' },
    );
  }
  return AI_LEVELS[numeric - 1];
}

/**
 * Request the best move from Stockfish for a FEN position at difficulty level 1–8.
 * Reuses the shared Stockfish client instance by default.
 */
export async function getMoveForLevel(fen, level, options = {}) {
  const {
    onInfo,
    timeoutMs,
    newGame = false,
    moves,
    signal,
    client = stockfish,
  } = options;

  if (typeof fen !== 'string' || !fen.trim()) {
    throw Object.assign(new Error('FEN must be a non-empty string.'), {
      code: 'INVALID_FEN',
    });
  }

  const config = getAiLevelConfig(level);

  if (signal?.aborted) {
    throw Object.assign(new Error('AI move request was aborted.'), {
      code: 'ABORTED',
    });
  }

  const searchParams = {
    newGame,
    moves,
    onInfo,
    timeoutMs,
    options: {
      skillLevel: config.skillLevel,
      limitStrength: config.limitStrength,
    },
  };

  if (config.searchLimit.type === 'movetime') {
    searchParams.movetimeMs = config.searchLimit.value;
  } else {
    searchParams.depth = config.searchLimit.value;
  }

  let onAbort;
  if (signal) {
    onAbort = () => {
      client.stop().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const result = await client.getBestMove(fen, searchParams);
    return {
      ...result,
      level: config.level,
      levelName: config.name,
      appliedConfig: {
        skillLevel: config.skillLevel,
        limitStrength: config.limitStrength,
        searchLimit: config.searchLimit,
      },
    };
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
