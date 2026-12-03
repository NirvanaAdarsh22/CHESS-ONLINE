import { stockfish } from './stockfish.js';

/**
 * Bounded centipawn equivalent used only for mathematical calculations
 * (win% and move loss) when Stockfish returns a forced mate score.
 * Exact mate distance is always preserved separately in `mate` and `rawValue`.
 */
export const MATE_CP_EQUIVALENT = 10000;

/**
 * Move classification thresholds (eval loss in pawns from mover's perspective).
 * Matches SPEC.md exactly.
 */
export const CLASSIFICATION_THRESHOLDS = Object.freeze([
  Object.freeze({ classification: 'Best', symbol: '!!', maxLoss: 0.05 }),
  Object.freeze({ classification: 'Excellent', symbol: '!', maxLoss: 0.2 }),
  Object.freeze({ classification: 'Good', symbol: '', maxLoss: 0.5 }),
  Object.freeze({ classification: 'Inaccuracy', symbol: '?!', maxLoss: 1.0 }),
  Object.freeze({ classification: 'Mistake', symbol: '?', maxLoss: 2.0 }),
  Object.freeze({ classification: 'Blunder', symbol: '??', maxLoss: Infinity }),
]);

function assertValidTurn(turn) {
  if (turn !== 'w' && turn !== 'b') {
    throw Object.assign(new Error(`Invalid side to move "${turn}". Expected "w" or "b".`), {
      code: 'INVALID_TURN',
    });
  }
}

function isNormalizedEvaluation(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value.type === 'cp' || value.type === 'mate') &&
    typeof value.cp === 'number' &&
    Number.isFinite(value.cp) &&
    typeof value.pawns === 'number' &&
    Number.isFinite(value.pawns) &&
    (value.turn === 'w' || value.turn === 'b')
  );
}

function resolveTurnFromFen(fen) {
  if (typeof fen !== 'string' || !fen.trim()) {
    throw Object.assign(new Error('FEN must be a non-empty string.'), {
      code: 'INVALID_FEN',
    });
  }
  const parts = fen.trim().split(/\s+/);
  if (parts.length !== 6 || (parts[1] !== 'w' && parts[1] !== 'b')) {
    throw Object.assign(new Error(`Invalid FEN "${fen}".`), {
      code: 'INVALID_FEN',
    });
  }
  return parts[1];
}

function resolveMoverSide({ mover, turn, ply }) {
  const candidate = mover ?? turn;
  if (candidate !== undefined && candidate !== null) {
    assertValidTurn(candidate);
    return candidate;
  }
  if (Number.isInteger(ply) && ply >= 1) {
    return ply % 2 === 1 ? 'w' : 'b';
  }
  throw Object.assign(new Error('Move record requires a valid mover ("w" or "b") or 1-based ply.'), {
    code: 'INVALID_TURN',
  });
}

function toMoverCentipawns(normalizedEval, mover) {
  assertValidTurn(mover);
  return mover === 'w' ? normalizedEval.cp : -normalizedEval.cp;
}

function computeMoveAccuracy(winBefore, winAfter) {
  const winDrop = Math.max(0, winBefore - winAfter);
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * winDrop) - 3.1669));
}

/**
 * Normalize a Stockfish UCI evaluation (`{ type: 'cp' | 'mate', value }`,
 * reported from the side-to-move's perspective) into a canonical White-positive
 * representation.
 *
 * Sign conventions:
 * - `cp > 0` / `mate > 0`: White advantage / White forces mate.
 * - `cp < 0` / `mate < 0`: Black advantage / Black forces mate.
 * - `mate === 0`: side `turn` is already checkmated (`-MATE_CP_EQUIVALENT` for `'w'`,
 *   `+MATE_CP_EQUIVALENT` for `'b'`).
 */
export function normalizeEvaluation(evaluation, turn = 'w') {
  assertValidTurn(turn);

  if (isNormalizedEvaluation(evaluation)) {
    if (evaluation.turn === turn) return evaluation;
    // Re-normalize from rawValue if a caller explicitly supplies a different turn.
    if (Number.isFinite(evaluation.rawValue)) {
      return normalizeEvaluation({ type: evaluation.type, value: evaluation.rawValue }, turn);
    }
    return evaluation;
  }

  if (
    !evaluation ||
    typeof evaluation !== 'object' ||
    (evaluation.type !== 'cp' && evaluation.type !== 'mate') ||
    typeof evaluation.value !== 'number' ||
    !Number.isFinite(evaluation.value)
  ) {
    throw Object.assign(new Error('Engine evaluation must be { type: "cp" | "mate", value: finite number }.'), {
      code: 'INVALID_EVALUATION',
    });
  }

  const sideSign = turn === 'b' ? -1 : 1;

  if (evaluation.type === 'mate') {
    const rawMate = Math.trunc(evaluation.value);
    let sideCp;
    if (rawMate === 0) {
      sideCp = -MATE_CP_EQUIVALENT;
    } else {
      const distancePenalty = Math.min(Math.abs(rawMate), 99) * 10;
      sideCp = (rawMate > 0 ? 1 : -1) * (MATE_CP_EQUIVALENT - distancePenalty);
    }

    const whiteCp = sideSign * sideCp || 0;
    const whiteMate = rawMate === 0 ? 0 : sideSign * rawMate || 0;

    return {
      type: 'mate',
      isMate: true,
      rawValue: rawMate,
      turn,
      cp: whiteCp,
      mate: whiteMate,
      pawns: whiteCp / 100,
    };
  }

  const whiteCp = sideSign * evaluation.value || 0;
  return {
    type: 'cp',
    isMate: false,
    rawValue: evaluation.value,
    turn,
    cp: whiteCp,
    mate: null,
    pawns: whiteCp / 100,
  };
}

/**
 * Expected winning percentage (0..100) for a given centipawn evaluation (`cp`)
 * using the SPEC.md Lichess-style logistic curve.
 * `cp` must be in centipawns (from the perspective being evaluated).
 */
export function winPct(cp) {
  if (typeof cp !== 'number' || !Number.isFinite(cp)) {
    throw Object.assign(new Error('Centipawn value for winPct must be a finite number.'), {
      code: 'INVALID_EVALUATION',
    });
  }
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/**
 * Classify a single played move by comparing the position evaluation before the
 * move (`evalBefore`, best continuation) with the evaluation after the move
 * (`evalAfter`, played continuation), both converted to the mover's perspective.
 */
export function classifyMove({
  ply = null,
  mover,
  turn,
  playedMove = null,
  bestMove = null,
  evalBefore,
  evalAfter,
} = {}) {
  const moverSide = resolveMoverSide({ mover, turn, ply });
  const oppositeSide = moverSide === 'w' ? 'b' : 'w';

  const normBefore = isNormalizedEvaluation(evalBefore)
    ? evalBefore
    : normalizeEvaluation(evalBefore, moverSide);

  const normAfter = isNormalizedEvaluation(evalAfter)
    ? evalAfter
    : normalizeEvaluation(evalAfter, oppositeSide);

  const moverCpBefore = toMoverCentipawns(normBefore, moverSide);
  const moverCpAfter = toMoverCentipawns(normAfter, moverSide);

  const loss = Math.max(0, (moverCpBefore - moverCpAfter) / 100);
  const winBefore = winPct(moverCpBefore);
  const winAfter = winPct(moverCpAfter);
  const moveAcc = computeMoveAccuracy(winBefore, winAfter);

  const rule = CLASSIFICATION_THRESHOLDS.find((entry) => loss <= entry.maxLoss);

  return {
    ply,
    mover: moverSide,
    playedMove,
    bestMove,
    loss,
    classification: rule.classification,
    symbol: rule.symbol,
    evalBefore: normBefore,
    evalAfter: normAfter,
    winBefore,
    winAfter,
    moveAcc,
  };
}

/**
 * Calculate average move accuracy per side (`{ w, b }`) from move records.
 * Returns `null` for a side that has no moves.
 */
export function calculateAccuracy(records) {
  if (!Array.isArray(records)) {
    throw Object.assign(new Error('calculateAccuracy requires an array of move records.'), {
      code: 'INVALID_INPUT',
    });
  }

  let wSum = 0;
  let wCount = 0;
  let bSum = 0;
  let bCount = 0;

  for (const record of records) {
    if (!record || typeof record !== 'object') {
      throw Object.assign(new Error('Each accuracy move record must be an object.'), {
        code: 'INVALID_INPUT',
      });
    }

    const moverSide = resolveMoverSide({
      mover: record.mover,
      turn: record.turn,
      ply: record.ply,
    });

    let moveAcc;
    if (record.evalBefore !== undefined && record.evalAfter !== undefined) {
      const classified = classifyMove({
        ply: record.ply,
        mover: moverSide,
        playedMove: record.playedMove,
        bestMove: record.bestMove,
        evalBefore: record.evalBefore,
        evalAfter: record.evalAfter,
      });
      moveAcc = classified.moveAcc;
    } else if (
      typeof record.winBefore === 'number' &&
      Number.isFinite(record.winBefore) &&
      typeof record.winAfter === 'number' &&
      Number.isFinite(record.winAfter)
    ) {
      moveAcc = computeMoveAccuracy(record.winBefore, record.winAfter);
    } else if (typeof record.moveAcc === 'number' && Number.isFinite(record.moveAcc)) {
      moveAcc = Math.max(0, Math.min(100, record.moveAcc));
    } else {
      throw Object.assign(new Error('Move record is missing valid evaluation data.'), {
        code: 'INVALID_EVALUATION',
      });
    }

    if (moverSide === 'w') {
      wSum += moveAcc;
      wCount += 1;
    } else {
      bSum += moveAcc;
      bCount += 1;
    }
  }

  return {
    w: wCount > 0 ? wSum / wCount : null,
    b: bCount > 0 ? bSum / bCount : null,
  };
}

function createAbortError(message = 'Game analysis was aborted.') {
  return Object.assign(new Error(message), { code: 'ABORTED', name: 'AbortError' });
}

/**
 * Sequentially analyze every FEN position of a game via the Stockfish Web Worker,
 * returning per-position evaluations, move classifications, and per-side accuracy.
 */
export async function analyzeGame({
  fens,
  moves,
  depth = 12,
  onProgress,
  signal,
  client = stockfish,
} = {}) {
  if (!Array.isArray(fens) || fens.length === 0) {
    throw Object.assign(new Error('fens must be a non-empty array of FEN strings.'), {
      code: 'INVALID_INPUT',
    });
  }

  if (moves !== undefined) {
    if (!Array.isArray(moves)) {
      throw Object.assign(new Error('moves must be an array matching fens.length - 1.'), {
        code: 'INVALID_INPUT',
      });
    }
    if (fens.length !== moves.length + 1) {
      throw Object.assign(
        new Error(`fens length (${fens.length}) must equal moves length + 1 (${moves.length + 1}).`),
        { code: 'INVALID_INPUT' },
      );
    }
  }

  const parsedDepth = Number(depth);
  if (!Number.isInteger(parsedDepth) || parsedDepth < 1 || parsedDepth > 24) {
    throw Object.assign(new Error('Analysis depth must be an integer between 1 and 24.'), {
      code: 'INVALID_OPTION',
    });
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  // Validate all FENs upfront so invalid positions fail before starting engine work.
  const turns = fens.map((fen) => resolveTurnFromFen(fen));

  const onAbort = () => {
    client.stop().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const emitProgress = (completed, total, ply) => {
    if (typeof onProgress === 'function') {
      const percent = Math.round((completed / total) * 100);
      onProgress(percent, { completed, total, ply });
    }
  };

  try {
    emitProgress(0, fens.length, 0);
    await client.init();

    const evals = [];
    for (let i = 0; i < fens.length; i += 1) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const result = await client.analyzePosition(fens[i], {
        depth: parsedDepth,
        newGame: i === 0,
        options: { multiPv: 1 },
      });

      if (signal?.aborted || result.stopped) {
        throw createAbortError();
      }

      if (!result.evaluation) {
        throw Object.assign(new Error(`Missing engine evaluation at ply ${i}.`), {
          code: 'INVALID_EVALUATION',
        });
      }

      const normalized = normalizeEvaluation(result.evaluation, turns[i]);
      evals.push({
        ply: i,
        fen: fens[i].trim(),
        turn: turns[i],
        bestMove: result.bestMove,
        bestUci: result.bestMove,
        pv: result.pv ?? [],
        depth: result.depth ?? parsedDepth,
        evaluation: normalized,
        cp: normalized.cp,
        mate: normalized.mate,
      });

      emitProgress(i + 1, fens.length, i);
    }

    const classifications = [];
    for (let ply = 1; ply < evals.length; ply += 1) {
      const before = evals[ply - 1];
      const after = evals[ply];
      const rawMove = moves?.[ply - 1];
      const playedMove =
        typeof rawMove === 'string'
          ? rawMove
          : rawMove?.uci ?? rawMove?.san ?? null;

      classifications.push(
        classifyMove({
          ply,
          mover: before.turn,
          playedMove,
          bestMove: before.bestMove,
          evalBefore: before.evaluation,
          evalAfter: after.evaluation,
        }),
      );
    }

    const accuracy = calculateAccuracy(classifications);

    return {
      depth: parsedDepth,
      evals,
      classifications,
      accuracy,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
