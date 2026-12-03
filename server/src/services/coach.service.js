import { Chess, DEFAULT_POSITION } from 'chess.js';
import { env } from '../config/env.js';
import { Analysis } from '../models/Analysis.js';
import {
  AnalysisHttpError,
  assertGameAccess,
  findGameById,
} from './analysis.service.js';

const DEFAULT_TIMEOUT_MS = 15000;

function formatEvalText(evalObj) {
  if (!evalObj) return 'unknown';
  if (evalObj.mate !== null && evalObj.mate !== undefined) {
    if (evalObj.mate === 0) return 'checkmate (0)';
    return evalObj.mate > 0 ? `White mates in ${evalObj.mate}` : `Black mates in ${Math.abs(evalObj.mate)}`;
  }
  if (typeof evalObj.cp === 'number' && Number.isFinite(evalObj.cp)) {
    const pawns = (evalObj.cp / 100).toFixed(2);
    return evalObj.cp >= 0 ? `+${pawns} (White advantage)` : `${pawns} (Black advantage)`;
  }
  return 'unknown';
}

function resolveFenBefore(game, ply) {
  if (ply === 1) {
    return game.initialFen || DEFAULT_POSITION;
  }

  const prevFen = game.moves?.[ply - 2]?.fen;
  if (typeof prevFen === 'string' && prevFen.trim().split(/\s+/).length === 6) {
    return prevFen.trim();
  }

  // Fallback: replay moves up to ply - 1 using chess.js if stored moves lack intermediate FENs.
  const chess = new Chess(game.initialFen || DEFAULT_POSITION);
  const moves = Array.isArray(game.moves) ? game.moves : [];
  for (let i = 0; i < ply - 1; i += 1) {
    const m = moves[i];
    const token = typeof m === 'string' ? m : m?.uci ?? m?.san;
    if (!token) {
      throw new AnalysisHttpError(400, 'VALIDATION_ERROR', `Missing move data before ply ${ply}.`);
    }
    let applied = null;
    try {
      applied = chess.move(token);
    } catch {
      applied = null;
    }
    if (!applied) {
      throw new AnalysisHttpError(400, 'VALIDATION_ERROR', `Invalid move sequence before ply ${ply}.`);
    }
  }
  return chess.fen();
}

export function buildCoachFacts(game, analysis, ply) {
  const evalBeforeEntry = analysis.evals?.[ply - 1];
  const evalAfterEntry = analysis.evals?.[ply];
  if (!evalBeforeEntry || !evalAfterEntry) {
    throw new AnalysisHttpError(
      400,
      'INVALID_PLY',
      `Engine evaluations are unavailable for ply ${ply}.`,
    );
  }

  const classificationEntry =
    analysis.classifications?.find((entry) => entry.ply === ply) ?? null;
  const moveEntry = Array.isArray(game.moves) ? game.moves[ply - 1] : null;

  const playedMove =
    moveEntry?.uci ??
    moveEntry?.san ??
    classificationEntry?.playedMove ??
    null;

  if (!playedMove) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `Played move is unavailable for ply ${ply}.`,
    );
  }

  const fenBefore = resolveFenBefore(game, ply);
  const bestMove = classificationEntry?.bestMove ?? evalBeforeEntry.bestUci ?? null;
  const pv = Array.isArray(evalBeforeEntry.pv) ? evalBeforeEntry.pv : [];

  return {
    fenBefore,
    playedMove,
    playedSan: moveEntry?.san ?? null,
    bestMove,
    pv,
    evalBefore: {
      cp: evalBeforeEntry.cp ?? null,
      mate: evalBeforeEntry.mate ?? null,
    },
    evalAfter: {
      cp: evalAfterEntry.cp ?? null,
      mate: evalAfterEntry.mate ?? null,
    },
    classification: classificationEntry?.classification ?? null,
    mover: classificationEntry?.mover ?? moveEntry?.by ?? (ply % 2 === 1 ? 'w' : 'b'),
  };
}

/**
 * Construct a prompt strictly from structured chess engine facts (SPEC.md).
 * Never sends private user metadata; constrains output to <= 80 words and PV moves only.
 */
export function buildCoachPrompt(facts) {
  const sideLabel = facts.mover === 'w' ? 'White' : 'Black';
  const pvText = facts.pv.length > 0 ? facts.pv.join(' ') : '(none)';

  const systemPrompt = [
    'You are a concise chess coach explaining one move to a roughly 1200-rated player.',
    'Write 80 words or fewer.',
    'Use ONLY the structured engine facts provided.',
    'STRICT RULE: Never recommend, suggest, or mention any chess move that is not in the provided PV, playedMove, or bestMove.',
    'Focus on the practical reason why the played move was strong or flawed compared to the best continuation.',
  ].join(' ');

  const userPrompt = [
    `Side to move: ${sideLabel}`,
    `FEN before move: ${facts.fenBefore}`,
    `Played move: ${facts.playedSan ? `${facts.playedSan} (${facts.playedMove})` : facts.playedMove}`,
    `Engine best move: ${facts.bestMove ?? 'none'}`,
    `Principal variation (PV): ${pvText}`,
    `Eval before move: ${formatEvalText(facts.evalBefore)}`,
    `Eval after move: ${formatEvalText(facts.evalAfter)}`,
    ...(facts.classification ? [`Move classification: ${facts.classification}`] : []),
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function isGeminiProvider(model, apiUrl, apiKey) {
  if (apiUrl) {
    return apiUrl.includes('generativelanguage.googleapis.com') || apiUrl.includes(':generateContent');
  }
  return apiKey.startsWith('AIza') || model.toLowerCase().startsWith('gemini');
}

export async function requestCoachExplanation(facts, options = {}) {
  const apiKey = options.apiKey ?? env.AI_API_KEY;
  const model = options.model || env.AI_MODEL || 'gemini-2.5-flash';
  const apiUrl = options.apiUrl ?? env.AI_API_URL;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new AnalysisHttpError(
      503,
      'AI_COACH_UNAVAILABLE',
      'AI Coach is not configured on the server.',
    );
  }

  const { systemPrompt, userPrompt } = buildCoachPrompt(facts);
  const useGemini = isGeminiProvider(model, apiUrl, apiKey.trim());

  let response;
  try {
    if (useGemini) {
      const endpoint =
        apiUrl ||
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey.trim(),
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 180,
          },
        }),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } else {
      const endpoint = apiUrl || 'https://api.openai.com/v1/chat/completions';

      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_tokens: 180,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    }
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new AnalysisHttpError(504, 'AI_PROVIDER_TIMEOUT', 'AI Coach request timed out.');
    }
    throw new AnalysisHttpError(502, 'AI_PROVIDER_ERROR', 'Failed to reach AI Coach provider.');
  }

  if (!response?.ok) {
    if (response?.status === 429) {
      throw new AnalysisHttpError(429, 'AI_RATE_LIMITED', 'AI Coach is temporarily rate limited.');
    }
    throw new AnalysisHttpError(502, 'AI_PROVIDER_ERROR', 'AI Coach provider returned an error.');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new AnalysisHttpError(502, 'AI_PROVIDER_ERROR', 'Invalid response from AI Coach provider.');
  }

  const rawText = useGemini
    ? data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ?? ''
    : data?.choices?.[0]?.message?.content ?? '';

  const explanation = typeof rawText === 'string' ? rawText.trim() : '';
  if (!explanation) {
    throw new AnalysisHttpError(502, 'AI_PROVIDER_ERROR', 'AI Coach returned an empty explanation.');
  }

  return explanation;
}

export async function explainGameMove(body, user, providerOptions = {}) {
  if (!body || typeof body !== 'object') {
    throw new AnalysisHttpError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  const { gameId, ply } = body;
  if (typeof gameId !== 'string' || !gameId.trim()) {
    throw new AnalysisHttpError(400, 'INVALID_GAME_ID', 'gameId is required.');
  }

  if (!Number.isInteger(ply) || ply < 1) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      'ply must be a positive integer (1-based).',
    );
  }

  const game = await findGameById(gameId);
  assertGameAccess(game, user);

  const analysis = await Analysis.findOne({ gameId: game._id, status: 'completed' }).lean();
  if (!analysis) {
    throw new AnalysisHttpError(
      404,
      'ANALYSIS_NOT_FOUND',
      'Completed game analysis is required before requesting AI Coach explanation.',
    );
  }

  const maxEvalPly = Array.isArray(analysis.evals) ? analysis.evals.length - 1 : 0;
  const maxMovePly = Array.isArray(game.moves) && game.moves.length > 0 ? game.moves.length : maxEvalPly;
  const maxPly = Math.min(maxEvalPly, maxMovePly);

  if (maxPly < 1 || ply > maxPly) {
    throw new AnalysisHttpError(
      400,
      'VALIDATION_ERROR',
      `ply must be between 1 and ${Math.max(1, maxPly)}.`,
    );
  }

  const facts = buildCoachFacts(game, analysis, ply);
  const explanation = await requestCoachExplanation(facts, providerOptions);

  return {
    gameId: String(game._id),
    ply,
    explanation,
    facts,
  };
}
