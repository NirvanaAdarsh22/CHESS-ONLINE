import { Chess } from 'chess.js';

// Non-blocking Web Worker for local AI move selection.
// Stockfish WASM is not installed in the repository yet, so this worker
// computes legal moves off the main thread using chess.js without fabricating evaluations.
self.onmessage = (event) => {
  const { fen, level = 3 } = event.data ?? {};
  if (!fen) {
    self.postMessage({ error: 'Missing FEN position' });
    return;
  }

  try {
    const chess = new Chess(fen);
    const legalMoves = chess.moves({ verbose: true });
    if (legalMoves.length === 0) {
      self.postMessage({ move: null });
      return;
    }

    // Slight preference for captures/checks at higher slider levels while remaining honest
    const captures = legalMoves.filter((m) => Boolean(m.captured));
    const pool = level >= 4 && captures.length > 0 ? captures : legalMoves;
    const chosen = pool[Math.floor(Math.random() * pool.length)];

    const delayMs = Math.min(450, 150 + level * 35);
    setTimeout(() => {
      self.postMessage({
        move: {
          from: chosen.from,
          to: chosen.to,
          promotion: chosen.promotion || 'q',
        },
      });
    }, delayMs);
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
