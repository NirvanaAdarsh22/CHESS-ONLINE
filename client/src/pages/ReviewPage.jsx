import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess, DEFAULT_POSITION } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { api } from '../lib/api.js';
import { analyzeGame, classifyMove, normalizeEvaluation } from '../lib/reviewAnalysis.js';
import { boardMapFromChess } from '../lib/chessHelpers.js';

const SAMPLE_PGN = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O';

function parsePgnFrames(pgnText) {
  const chess = new Chess();
  try {
    chess.loadPgn(pgnText);
  } catch {
    return null;
  }

  const verboseMoves = chess.history({ verbose: true });
  const replay = new Chess();
  const frames = [{ board: boardMapFromChess(replay), fen: replay.fen(), lastMove: null, san: 'Start' }];
  const moves = [];

  for (const move of verboseMoves) {
    replay.move(move);
    const fen = replay.fen();
    const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
    frames.push({
      board: boardMapFromChess(replay),
      fen,
      lastMove: { from: move.from, to: move.to },
      san: move.san,
    });
    moves.push({ san: move.san, uci, fen });
  }

  return { frames, moves };
}

function buildFramesFromGame(game) {
  const replay = new Chess();
  const frames = [{ board: boardMapFromChess(replay), fen: DEFAULT_POSITION, lastMove: null, san: 'Start' }];
  const moves = [];

  for (const m of game?.moves ?? []) {
    const applied = replay.move(m.san || {
      from: m.uci?.slice(0, 2),
      to: m.uci?.slice(2, 4),
      promotion: m.uci?.slice(4, 5) || undefined,
    });
    const fen = m.fen || replay.fen();
    frames.push({
      board: boardMapFromChess(replay),
      fen,
      lastMove: applied ? { from: applied.from, to: applied.to } : null,
      san: m.san || applied?.san || m.uci,
    });
    moves.push({
      san: m.san || applied?.san || m.uci,
      uci: m.uci || (applied ? `${applied.from}${applied.to}${applied.promotion ?? ''}` : ''),
      fen,
    });
  }

  return { frames, moves };
}

function hydrateStoredAnalysis(stored, fens, moves) {
  if (!stored || !Array.isArray(stored.evals) || stored.evals.length === 0) return null;

  const evals = stored.evals.map((entry, idx) => {
    const fen = fens[idx] || DEFAULT_POSITION;
    const turn = fen.split(/\s+/)[1] === 'b' ? 'b' : 'w';
    const whiteCp = typeof entry.cp === 'number' ? entry.cp : 0;
    const rawEval =
      entry.mate !== null && entry.mate !== undefined
        ? { type: 'mate', value: turn === 'b' ? -entry.mate : entry.mate }
        : { type: 'cp', value: turn === 'b' ? -whiteCp : whiteCp };
    const normalized = normalizeEvaluation(rawEval, turn);
    return {
      ply: entry.ply ?? idx,
      fen,
      turn,
      bestMove: entry.bestUci ?? null,
      bestUci: entry.bestUci ?? null,
      pv: entry.pv ?? [],
      evaluation: normalized,
      cp: normalized.cp,
      mate: normalized.mate,
    };
  });

  const classifications =
    Array.isArray(stored.classifications) && stored.classifications.length === evals.length - 1
      ? stored.classifications
      : evals.slice(1).map((after, i) => {
          const before = evals[i];
          const m = moves[i];
          return classifyMove({
            ply: i + 1,
            mover: before.turn,
            playedMove: m?.uci ?? m?.san ?? null,
            bestMove: before.bestMove,
            evalBefore: before.evaluation,
            evalAfter: after.evaluation,
          });
        });

  return {
    depth: stored.depth ?? 12,
    evals,
    classifications,
    accuracy: stored.accuracy ?? { w: 0, b: 0 },
  };
}

function formatEvalLabel(evalEntry) {
  if (!evalEntry) return '—';
  if (evalEntry.mate !== null && evalEntry.mate !== undefined) {
    return evalEntry.mate >= 0 ? `M${evalEntry.mate}` : `-M${Math.abs(evalEntry.mate)}`;
  }
  const pawns = (evalEntry.cp ?? 0) / 100;
  return pawns >= 0 ? `+${pawns.toFixed(2)}` : pawns.toFixed(2);
}

function evalToWhiteShare(evalEntry) {
  if (!evalEntry) return 50;
  if (evalEntry.mate !== null && evalEntry.mate !== undefined) {
    return evalEntry.mate >= 0 ? 96 : 4;
  }
  const cp = Math.max(-800, Math.min(800, evalEntry.cp ?? 0));
  return Math.round(50 + (cp / 800) * 46);
}

export function ReviewPage({ gameId, currentUser, onBackToLobby }) {
  const abortRef = useRef(null);

  const [pgnInput, setPgnInput] = useState(SAMPLE_PGN);
  const [appliedPgn, setAppliedPgn] = useState(SAMPLE_PGN);
  const [pgnError, setPgnError] = useState('');
  const [loadedGame, setLoadedGame] = useState(null);
  const [gameLoadError, setGameLoadError] = useState('');
  const [plyIndex, setPlyIndex] = useState(0);

  const [analysis, setAnalysis] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [analysisError, setAnalysisError] = useState('');
  const [cacheNotice, setCacheNotice] = useState('');

  const [coachText, setCoachText] = useState('');
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState('');

  const parsed = useMemo(() => {
    if (gameId && loadedGame) return buildFramesFromGame(loadedGame);
    return parsePgnFrames(appliedPgn);
  }, [gameId, loadedGame, appliedPgn]);

  const frames = parsed?.frames ?? [];
  const moves = parsed?.moves ?? [];
  const fens = useMemo(() => frames.map((f) => f.fen), [frames]);
  const currentFrame = frames[plyIndex] ?? frames[0];

  useEffect(() => {
    setAnalysis(null);
    setAnalysisError('');
    setCacheNotice('');
    setCoachText('');
    setCoachError('');
    setPlyIndex(0);

    if (!gameId) {
      setLoadedGame(null);
      setGameLoadError('');
      return undefined;
    }

    let active = true;
    setGameLoadError('');
    api(`/v1/games/${gameId}`)
      .then(async (res) => {
        if (!active) return;
        const game = res.data?.game ?? null;
        setLoadedGame(game);

        if (currentUser && game) {
          try {
            const cached = await api(`/v1/games/${gameId}/analysis`);
            if (active && cached.data?.status === 'completed') {
              const built = buildFramesFromGame(game);
              const hydrated = hydrateStoredAnalysis(
                cached.data,
                built.frames.map((f) => f.fen),
                built.moves
              );
              if (hydrated) {
                setAnalysis(hydrated);
                setCacheNotice(`Loaded cached analysis (depth ${hydrated.depth}).`);
              }
            }
          } catch {
            // 404 means not analyzed yet; ignore cleanly
          }
        }
      })
      .catch((err) => {
        if (active) setGameLoadError(err.message || 'Could not load game for review.');
      });

    return () => {
      active = false;
    };
  }, [gameId, currentUser]);

  useEffect(() => {
    setCoachText('');
    setCoachError('');
  }, [plyIndex]);

  useEffect(() => {
    const onKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if (event.key === 'ArrowLeft') {
        setPlyIndex((p) => Math.max(0, p - 1));
      } else if (event.key === 'ArrowRight') {
        setPlyIndex((p) => Math.min(moves.length, p + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moves.length]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const handleLoadPgn = (event) => {
    event.preventDefault();
    const result = parsePgnFrames(pgnInput.trim());
    if (!result) {
      setPgnError('Invalid PGN format. Enter standard SAN moves (e.g. "1. e4 e5 2. Nf3 Nc6").');
      return;
    }
    abortRef.current?.abort();
    setPgnError('');
    setAnalysis(null);
    setAnalysisError('');
    setCacheNotice('');
    setAppliedPgn(pgnInput.trim());
    setPlyIndex(0);
  };

  const handleRunAnalysis = async () => {
    if (analyzing || fens.length < 2) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setAnalyzing(true);
    setProgressPct(0);
    setAnalysisError('');
    setCacheNotice('');

    try {
      const result = await analyzeGame({
        fens,
        moves,
        depth: 12,
        signal: controller.signal,
        onProgress: (pct) => setProgressPct(pct),
      });
      if (controller.signal.aborted) return;

      setAnalysis(result);

      if (gameId && currentUser && loadedGame?.status === 'FINISHED') {
        try {
          await api(`/v1/games/${gameId}/analysis`, {
            method: 'POST',
            body: JSON.stringify({
              depth: result.depth,
              evals: result.evals,
              classifications: result.classifications,
              accuracy: result.accuracy,
            }),
          });
          setCacheNotice('Analysis saved & cached on server.');
        } catch (saveErr) {
          setCacheNotice(`Analyzed locally (could not cache: ${saveErr.message}).`);
        }
      }
    } catch (err) {
      if (err?.code !== 'ABORTED') {
        setAnalysisError(err.message || 'Stockfish analysis failed.');
      }
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAskCoach = async () => {
    if (!gameId || plyIndex < 1 || coachLoading) return;
    setCoachLoading(true);
    setCoachError('');
    setCoachText('');
    try {
      const res = await api('/v1/coach/explain', {
        method: 'POST',
        body: JSON.stringify({ gameId, ply: plyIndex }),
      });
      setCoachText(res.data?.explanation || 'No explanation returned.');
    } catch (err) {
      setCoachError(err.message || 'AI Coach request failed.');
    } finally {
      setCoachLoading(false);
    }
  };

  const currentEval = analysis?.evals?.[plyIndex] ?? null;
  const currentClass = plyIndex > 0 ? analysis?.classifications?.[plyIndex - 1] ?? null : null;
  const whiteShare = evalToWhiteShare(currentEval);

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Game review board">
        {analysis && (
          <div style={{ marginBottom: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.25rem' }}>
              <span>Eval: <strong>{formatEvalLabel(currentEval)}</strong></span>
              <span>White {whiteShare}%</span>
            </div>
            <div style={{ height: '10px', borderRadius: '6px', overflow: 'hidden', background: '#111', border: '1px solid #3a3732' }}>
              <div style={{ width: `${whiteShare}%`, height: '100%', background: '#eeeed2', transition: 'width 150ms ease' }} />
            </div>
          </div>
        )}

        <div className="board-frame">
          <ChessBoard
            board={currentFrame?.board ?? {}}
            orientation="white"
            selectedSquare={null}
            destinationSquares={new Set()}
            lastMove={currentFrame?.lastMove ?? null}
            checkSquare={null}
            onSquareClick={() => {}}
          />
        </div>

        <div className="review-nav-bar" role="group" aria-label="Move navigation">
          <button
            type="button"
            className="secondary-btn"
            disabled={plyIndex === 0}
            onClick={() => setPlyIndex(0)}
          >
            |&lt; Start
          </button>
          <button
            type="button"
            className="secondary-btn"
            disabled={plyIndex === 0}
            onClick={() => setPlyIndex((p) => Math.max(0, p - 1))}
          >
            &lt; Prev
          </button>
          <span className="review-ply-label">
            Ply {plyIndex} / {moves.length}
          </span>
          <button
            type="button"
            className="secondary-btn"
            disabled={plyIndex >= moves.length}
            onClick={() => setPlyIndex((p) => Math.min(moves.length, p + 1))}
          >
            Next &gt;
          </button>
          <button
            type="button"
            className="secondary-btn"
            disabled={plyIndex >= moves.length}
            onClick={() => setPlyIndex(moves.length)}
          >
            End &gt;|
          </button>
        </div>
      </section>

      <aside className="game-sidebar">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">{gameId ? `Game Review · ${gameId.slice(-6)}` : 'Game Review · Local PGN'}</p>
              <h1 className="game-title">Position Review</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          {gameLoadError && (
            <div className="game-status-banner is-check" role="alert">
              {gameLoadError}
            </div>
          )}

          <div className="shell-actions" style={{ marginTop: '0.75rem' }}>
            <button
              type="button"
              className="primary-btn"
              disabled={analyzing || fens.length < 2}
              onClick={handleRunAnalysis}
            >
              {analyzing ? `Analyzing... ${progressPct}%` : 'Analyze with Stockfish (Depth 12)'}
            </button>
            {analyzing && (
              <button
                type="button"
                className="danger-btn"
                onClick={() => abortRef.current?.abort()}
              >
                Stop
              </button>
            )}
          </div>

          {analysisError && (
            <div className="game-status-banner is-check" role="alert">
              {analysisError}
            </div>
          )}

          {cacheNotice && (
            <p className="sim-note">{cacheNotice}</p>
          )}

          {analysis && (
            <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', marginTop: '0.75rem' }}>
              <div className="kpi-card">
                <span className="kpi-label">White Accuracy</span>
                <span className="kpi-value">{analysis.accuracy.w.toFixed(1)}%</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Black Accuracy</span>
                <span className="kpi-value">{analysis.accuracy.b.toFixed(1)}%</span>
              </div>
            </div>
          )}

          {analysis && analysis.evals.length > 1 && (
            <div style={{ marginTop: '0.85rem' }}>
              <span className="field-label">Evaluation Graph (click a point to jump)</span>
              <svg
                viewBox="0 0 320 72"
                style={{ width: '100%', height: '72px', background: '#161512', borderRadius: '6px', border: '1px solid #3a3732' }}
                role="img"
                aria-label="Evaluation graph"
              >
                <line x1="0" y1="36" x2="320" y2="36" stroke="#3a3732" strokeDasharray="3 3" />
                <polyline
                  fill="none"
                  stroke="#f5a524"
                  strokeWidth="2"
                  points={analysis.evals
                    .map((ev, i) => {
                      const x = (i / Math.max(1, analysis.evals.length - 1)) * 310 + 5;
                      const clamped = Math.max(-600, Math.min(600, ev.cp ?? 0));
                      const y = 36 - (clamped / 600) * 30;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                />
                {analysis.evals.map((ev, i) => {
                  const x = (i / Math.max(1, analysis.evals.length - 1)) * 310 + 5;
                  const clamped = Math.max(-600, Math.min(600, ev.cp ?? 0));
                  const y = 36 - (clamped / 600) * 30;
                  return (
                    <circle
                      key={i}
                      cx={x}
                      cy={y}
                      r={plyIndex === i ? 4 : 2.5}
                      fill={plyIndex === i ? '#fff' : '#f5a524'}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setPlyIndex(i)}
                    />
                  );
                })}
              </svg>
            </div>
          )}

          {currentClass && (
            <div className="game-status-banner" style={{ marginTop: '0.85rem' }}>
              <strong>
                Ply {currentClass.ply}: {currentClass.classification} {currentClass.symbol}
              </strong>{' '}
              · Best: <code>{currentClass.bestMove || '—'}</code> · Loss:{' '}
              {currentClass.loss.toFixed(2)} pawns
            </div>
          )}

          {gameId && currentUser && analysis && plyIndex >= 1 && (
            <div style={{ marginTop: '0.75rem' }}>
              <button
                type="button"
                className="secondary-btn"
                disabled={coachLoading}
                onClick={handleAskCoach}
              >
                {coachLoading ? 'Asking AI Coach...' : `Ask AI Coach about Ply ${plyIndex}`}
              </button>
              {coachError && (
                <div className="game-status-banner is-check" role="alert">
                  {coachError}
                </div>
              )}
              {coachText && (
                <div className="game-status-banner" role="status">
                  {coachText}
                </div>
              )}
            </div>
          )}

          {!gameId && (
            <form className="form-stack" onSubmit={handleLoadPgn}>
              <label className="field-label" htmlFor="pgn-input">
                Load PGN for Local Replay
              </label>
              <textarea
                id="pgn-input"
                className="text-input"
                rows={3}
                value={pgnInput}
                onChange={(e) => setPgnInput(e.target.value)}
              />
              {pgnError && <p className="field-error">{pgnError}</p>}
              <button type="submit" className="secondary-btn">
                Load PGN
              </button>
            </form>
          )}
        </section>

        <section className="panel" aria-labelledby="review-moves-heading">
          <h2 id="review-moves-heading" className="section-title">
            Moves ({moves.length} plies)
          </h2>
          <div className="review-chips">
            {moves.map((move, idx) => {
              const targetPly = idx + 1;
              const cls = analysis?.classifications?.[idx];
              return (
                <button
                  key={`${move.san}-${idx}`}
                  type="button"
                  className={`review-chip${plyIndex === targetPly ? ' is-active' : ''}`}
                  onClick={() => setPlyIndex(targetPly)}
                >
                  {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                  {move.san}
                  {cls?.symbol ? ` ${cls.symbol}` : ''}
                </button>
              );
            })}
          </div>
        </section>
      </aside>
    </div>
  );
}
