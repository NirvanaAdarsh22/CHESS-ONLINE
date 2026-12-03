import mongoose from 'mongoose';
import {
  calculateAccuracy,
  classifyMove,
  normalizeEvaluation,
} from '../../../client/src/lib/reviewAnalysis.js';
import { Analysis } from '../models/Analysis.js';

export class AnalysisHttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'AnalysisHttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function assertDbConnected() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new AnalysisHttpError(503, 'DB_UNAVAILABLE', 'Database connection is unavailable.');
  }
}

export async function findGameById(gameId) {
  if (typeof gameId !== 'string' || !mongoose.Types.ObjectId.isValid(gameId)) {
    throw new AnalysisHttpError(400, 'INVALID_GAME_ID', 'Invalid game ID.');
  }

  assertDbConnected();

  const objectId = new mongoose.Types.ObjectId(gameId);
  const GameModel = mongoose.models.Game;
  const game = GameModel
    ? await GameModel.findById(objectId).lean()
    : await mongoose.connection.db.collection('games').findOne({ _id: objectId });

  if (!game) {
    throw new AnalysisHttpError(404, 'GAME_NOT_FOUND', 'Game not found.');
  }

  return game;
}

export function assertGameAccess(game, user) {
  if (!user?.id) {
    throw new AnalysisHttpError(401, 'UNAUTHORIZED', 'Authentication is required.');
  }
  if (user.isBanned) {
    throw new AnalysisHttpError(403, 'FORBIDDEN', 'Your account is banned.');
  }
  if (user.role === 'ADMIN') {
    return;
  }

  const isPrivateGame = Boolean(game.isPrivate || game.visibility === 'private' || game.mode === 'AI');
  if (isPrivateGame) {
    const isParticipant =
      (game.white != null && String(game.white) === user.id) ||
      (game.black != null && String(game.black) === user.id);

    if (!isParticipant) {
      throw new AnalysisHttpError(
        403,
        'FORBIDDEN',
        'You do not have permission to access this private game analysis.',
      );
    }
  }
}

function toCanonicalEvalEntry(rawEntry, index) {
  if (!rawEntry || typeof rawEntry !== 'object') {
    throw new AnalysisHttpError(400, 'VALIDATION_ERROR', `evals[${index}] must be an object.`);
  }

  const ply = rawEntry.ply ?? index;
  if (!Number.isInteger(ply) || ply !== index) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `evals[${index}].ply must equal ${index}.`,
    );
  }

  const turn = rawEntry.turn === 'w' || rawEntry.turn === 'b' ? rawEntry.turn : ply % 2 === 0 ? 'w' : 'b';

  let normalized;
  try {
    if (rawEntry.evaluation !== undefined) {
      normalized = normalizeEvaluation(rawEntry.evaluation, turn);
    } else if (rawEntry.mate !== undefined && rawEntry.mate !== null) {
      const whiteMate = Number(rawEntry.mate);
      if (!Number.isInteger(whiteMate)) {
        throw new Error('mate must be an integer.');
      }
      const sideMate = whiteMate === 0 ? 0 : turn === 'b' ? -whiteMate : whiteMate;
      normalized = normalizeEvaluation({ type: 'mate', value: sideMate }, turn);
    } else if (rawEntry.cp !== undefined && rawEntry.cp !== null) {
      const whiteCp = Number(rawEntry.cp);
      if (!Number.isFinite(whiteCp)) {
        throw new Error('cp must be a finite number.');
      }
      const sideCp = turn === 'b' ? -whiteCp : whiteCp;
      normalized = normalizeEvaluation({ type: 'cp', value: sideCp }, turn);
    } else {
      throw new Error('Missing cp or mate.');
    }
  } catch (err) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `Invalid evaluation at evals[${index}]: ${err.message}`,
    );
  }

  const bestUciRaw = rawEntry.bestUci ?? rawEntry.bestMove ?? null;
  const bestUci = typeof bestUciRaw === 'string' && bestUciRaw.trim() ? bestUciRaw.trim() : null;

  const pvRaw = rawEntry.pv ?? [];
  if (!Array.isArray(pvRaw) || !pvRaw.every((m) => typeof m === 'string' && m.trim().length > 0)) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `evals[${index}].pv must be an array of UCI move strings.`,
    );
  }

  return {
    stored: {
      ply,
      cp: normalized.type === 'cp' ? normalized.cp : null,
      mate: normalized.type === 'mate' ? normalized.mate : null,
      bestUci,
      pv: pvRaw.map((m) => m.trim()),
    },
    normalized,
    turn,
    bestUci,
  };
}

function validateAndComputeAnalysis(game, payload) {
  if (!payload || typeof payload !== 'object') {
    throw new AnalysisHttpError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  const depth = Number(payload.depth);
  if (!Number.isInteger(depth) || depth < 1 || depth > 24) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      'depth must be an integer between 1 and 24.',
    );
  }

  if (!Array.isArray(payload.evals) || payload.evals.length === 0) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      'evals must be a non-empty array of position evaluations from the Stockfish worker.',
    );
  }

  const gameMoves = Array.isArray(game.moves) ? game.moves : [];
  if (gameMoves.length > 0 && payload.evals.length !== gameMoves.length + 1) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `evals length (${payload.evals.length}) must equal game moves + 1 (${gameMoves.length + 1}).`,
    );
  }

  const parsedEntries = payload.evals.map((entry, idx) => toCanonicalEvalEntry(entry, idx));
  const evals = parsedEntries.map((item) => item.stored);

  const classifications = [];
  for (let ply = 1; ply < parsedEntries.length; ply += 1) {
    const before = parsedEntries[ply - 1];
    const after = parsedEntries[ply];
    const rawMove = gameMoves[ply - 1] ?? payload.moves?.[ply - 1];
    const playedMove =
      typeof rawMove === 'string'
        ? rawMove
        : rawMove?.uci ?? rawMove?.san ?? null;

    const classified = classifyMove({
      ply,
      mover: before.turn,
      playedMove,
      bestMove: before.bestUci,
      evalBefore: before.normalized,
      evalAfter: after.normalized,
    });

    classifications.push({
      ply: classified.ply,
      mover: classified.mover,
      playedMove: classified.playedMove,
      bestMove: classified.bestMove,
      loss: classified.loss,
      classification: classified.classification,
      symbol: classified.symbol,
      moveAcc: classified.moveAcc,
      evalBefore: before.normalized,
      evalAfter: after.normalized,
    });
  }

  const accuracy = calculateAccuracy(classifications);

  // Strip internal evalBefore/evalAfter objects after accuracy calculation to match storage schema.
  const storedClassifications = classifications.map(
    ({ ply, mover, playedMove, bestMove, loss, classification, symbol, moveAcc }) => ({
      ply,
      mover,
      playedMove,
      bestMove,
      loss,
      classification,
      symbol,
      moveAcc,
    }),
  );

  return {
    depth,
    evals,
    classifications: storedClassifications,
    accuracy,
  };
}

export async function getGameAnalysis(gameId, user) {
  const game = await findGameById(gameId);
  assertGameAccess(game, user);

  const analysis = await Analysis.findOne({ gameId: game._id }).lean();
  if (!analysis) {
    throw new AnalysisHttpError(404, 'ANALYSIS_NOT_FOUND', 'Analysis not found for this game.');
  }

  const statusCode = analysis.status === 'processing' ? 202 : 200;
  return { statusCode, analysis };
}

export async function saveGameAnalysis(gameId, payload, user) {
  const game = await findGameById(gameId);
  assertGameAccess(game, user);

  if (game.status !== 'FINISHED') {
    throw new AnalysisHttpError(
      409,
      'GAME_NOT_FINISHED',
      'Only finished games can be analyzed.',
    );
  }

  const existing = await Analysis.findOne({ gameId: game._id }).lean();
  if (existing?.status === 'completed') {
    return { statusCode: 200, cached: true, analysis: existing };
  }
  if (existing?.status === 'processing') {
    throw new AnalysisHttpError(
      409,
      'ANALYSIS_IN_PROGRESS',
      'Analysis is already in progress for this game.',
    );
  }

  const computed = validateAndComputeAnalysis(game, payload);
  const requesterId = mongoose.Types.ObjectId.isValid(user.id)
    ? new mongoose.Types.ObjectId(user.id)
    : null;

  let lockAcquired = false;
  try {
    if (existing?.status === 'failed') {
      const claimed = await Analysis.findOneAndUpdate(
        { gameId: game._id, status: 'failed' },
        {
          $set: {
            status: 'processing',
            depth: computed.depth,
            requestedBy: requesterId,
            error: null,
          },
        },
        { returnDocument: 'after' },
      );
      if (!claimed) {
        throw new AnalysisHttpError(
          409,
          'ANALYSIS_IN_PROGRESS',
          'Analysis is already in progress for this game.',
        );
      }
      lockAcquired = true;
    } else {
      await Analysis.create({
        gameId: game._id,
        status: 'processing',
        depth: computed.depth,
        requestedBy: requesterId,
        error: null,
      });
      lockAcquired = true;
    }
  } catch (err) {
    if (err instanceof AnalysisHttpError) throw err;
    if (err?.code === 11000) {
      const raceDoc = await Analysis.findOne({ gameId: game._id }).lean();
      if (raceDoc?.status === 'completed') {
        return { statusCode: 200, cached: true, analysis: raceDoc };
      }
      throw new AnalysisHttpError(
        409,
        'ANALYSIS_IN_PROGRESS',
        'Analysis is already in progress for this game.',
      );
    }
    throw new AnalysisHttpError(500, 'DB_ERROR', 'Failed to start game analysis.');
  }

  try {
    const saved = await Analysis.findOneAndUpdate(
      { gameId: game._id, status: 'processing' },
      {
        $set: {
          status: 'completed',
          depth: computed.depth,
          evals: computed.evals,
          classifications: computed.classifications,
          accuracy: computed.accuracy,
          requestedBy: requesterId,
          error: null,
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!saved) {
      throw new AnalysisHttpError(409, 'ANALYSIS_CONFLICT', 'Analysis state changed unexpectedly.');
    }

    return { statusCode: 201, cached: false, analysis: saved };
  } catch (err) {
    if (lockAcquired) {
      await Analysis.findOneAndUpdate(
        { gameId: game._id, status: 'processing' },
        { $set: { status: 'failed', error: 'Failed to store completed analysis.' } },
      ).catch(() => {});
    }
    if (err instanceof AnalysisHttpError) throw err;
    if (err?.name === 'ValidationError') {
      throw new AnalysisHttpError(400, 'VALIDATION_ERROR', err.message);
    }
    throw new AnalysisHttpError(500, 'DB_ERROR', 'Failed to save game analysis.');
  }
}
