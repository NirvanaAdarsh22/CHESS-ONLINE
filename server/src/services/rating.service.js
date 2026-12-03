import { GameServiceError } from './game.service.js';

export const DEFAULT_RATING = 1200;
export const ELO_K = Number(process.env.ELO_K) || 32;

const SCORE_BY_RESULT = Object.freeze({
  '1-0': Object.freeze({ w: 1, b: 0 }),
  '0-1': Object.freeze({ w: 0, b: 1 }),
  '½-½': Object.freeze({ w: 0.5, b: 0.5 }),
});

/**
 * Expected score for player A against player B per SPEC.md Elo formula.
 */
export function calculateExpectedScore(ratingA, ratingB) {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

/**
 * Computes rounded new rating and delta for one player given score (1 | 0.5 | 0).
 */
export function calculateEloUpdate(ratingA, ratingB, score, k = ELO_K) {
  const expected = calculateExpectedScore(ratingA, ratingB);
  const newRating = Math.round(ratingA + k * (score - expected));
  return {
    newRating,
    delta: newRating - ratingA,
    expected,
  };
}

/**
 * Computes ratingBefore, ratingAfter, and ratingDelta for both sides of a
 * finished game result ("1-0" | "0-1" | "½-½").
 */
export function calculateMatchRatings({
  whiteRating = DEFAULT_RATING,
  blackRating = DEFAULT_RATING,
  result,
  k = ELO_K,
} = {}) {
  const scores = SCORE_BY_RESULT[result];
  if (!scores) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      `Invalid result for Elo calculation: ${result}`,
      400
    );
  }
  if (!Number.isFinite(whiteRating) || !Number.isFinite(blackRating)) {
    throw new GameServiceError(
      'VALIDATION_ERROR',
      'Player ratings must be finite numbers',
      400
    );
  }

  const wUpdate = calculateEloUpdate(whiteRating, blackRating, scores.w, k);
  const bUpdate = calculateEloUpdate(blackRating, whiteRating, scores.b, k);

  return {
    ratingBefore: { w: whiteRating, b: blackRating },
    ratingAfter: { w: wUpdate.newRating, b: bUpdate.newRating },
    ratingDelta: { w: wUpdate.delta, b: bUpdate.delta },
  };
}

/**
 * Checks whether a game document is eligible for rated Elo updates.
 */
export function isGameEligibleForRating(game) {
  if (!game) return { eligible: false, reason: 'GAME_NOT_FOUND' };
  if (game.status !== 'FINISHED') {
    return { eligible: false, reason: 'GAME_NOT_FINISHED' };
  }
  if (!game.rated) {
    return { eligible: false, reason: 'GAME_UNRATED' };
  }
  if (game.mode === 'AI' || game.white === 'AI' || game.black === 'AI') {
    return { eligible: false, reason: 'AI_GAME_UNRATED' };
  }
  if (!SCORE_BY_RESULT[game.result]) {
    return { eligible: false, reason: 'MISSING_OR_INVALID_RESULT' };
  }
  return { eligible: true };
}
