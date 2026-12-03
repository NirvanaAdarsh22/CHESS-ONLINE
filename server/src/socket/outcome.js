// Game-end detection from a chess.js position (pure; no I/O).

export const RESULTS = { WHITE: '1-0', BLACK: '0-1', DRAW: '½-½' };

export const END_REASONS = {
  CHECKMATE: 'CHECKMATE',
  STALEMATE: 'STALEMATE',
  REPETITION: 'REPETITION',
  FIFTY_MOVE: 'FIFTY_MOVE',
  INSUFFICIENT: 'INSUFFICIENT',
  RESIGN: 'RESIGN',
  TIMEOUT: 'TIMEOUT',
  AGREEMENT: 'AGREEMENT',
  ABORTED: 'ABORTED',
  ABANDONED: 'ABANDONED', // win claimed after the opponent stayed disconnected past the grace period
};

export const winFor = (colour) => (colour === 'w' ? RESULTS.WHITE : RESULTS.BLACK);
export const other = (colour) => (colour === 'w' ? 'b' : 'w');

// Position-based end after a move, or null if the game continues.
export function detectOutcome(chess) {
  if (chess.isCheckmate()) return { result: winFor(other(chess.turn())), reason: END_REASONS.CHECKMATE };
  if (chess.isStalemate()) return { result: RESULTS.DRAW, reason: END_REASONS.STALEMATE };
  if (chess.isInsufficientMaterial()) return { result: RESULTS.DRAW, reason: END_REASONS.INSUFFICIENT };
  if (chess.isThreefoldRepetition()) return { result: RESULTS.DRAW, reason: END_REASONS.REPETITION };
  if (chess.isDrawByFiftyMoves()) return { result: RESULTS.DRAW, reason: END_REASONS.FIFTY_MOVE };
  return null;
}

// True if `colour` has nothing but its king.
function hasLoneKing(chess, colour) {
  return chess.board().every((row) => row.every((sq) => !sq || sq.color !== colour || sq.type === 'k'));
}

/**
 * `loser` ran out of time. SPEC: if the side with time left cannot mate, it's a draw.
 * Draw when the winner has a bare king, or neither side has mating material.
 * (K+minor vs extra material can still mate in theory, so that remains a win, as in FIDE rules.)
 */
export function timeoutOutcome(chess, loser) {
  const winner = other(loser);
  if (hasLoneKing(chess, winner) || chess.isInsufficientMaterial()) {
    return { result: RESULTS.DRAW, reason: END_REASONS.TIMEOUT };
  }
  return { result: winFor(winner), reason: END_REASONS.TIMEOUT };
}
