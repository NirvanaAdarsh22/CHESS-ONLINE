import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';
import { boardMapFromChess } from '../lib/chessHelpers.js';

const SAMPLE_PGN = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O';

function parsePgnFrames(pgnText) {
  const chess = new Chess();
  try {
    chess.loadPgn(pgnText);
  } catch {
    return null;
  }

  const moves = chess.history({ verbose: true });
  const replay = new Chess();
  const frames = [{ board: boardMapFromChess(replay), lastMove: null, san: 'Start' }];

  for (const move of moves) {
    replay.move(move);
    frames.push({
      board: boardMapFromChess(replay),
      lastMove: { from: move.from, to: move.to },
      san: move.san,
    });
  }

  return { frames, moves };
}

export function ReviewPage({ onBackToLobby }) {
  const [pgnInput, setPgnInput] = useState(SAMPLE_PGN);
  const [appliedPgn, setAppliedPgn] = useState(SAMPLE_PGN);
  const [pgnError, setPgnError] = useState('');
  const [plyIndex, setPlyIndex] = useState(0);

  const parsed = useMemo(() => parsePgnFrames(appliedPgn), [appliedPgn]);
  const frames = parsed?.frames ?? [];
  const moves = parsed?.moves ?? [];
  const currentFrame = frames[plyIndex] ?? frames[0];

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

  const handleLoadPgn = (event) => {
    event.preventDefault();
    const result = parsePgnFrames(pgnInput.trim());
    if (!result) {
      setPgnError('Invalid PGN format. Enter standard SAN moves (e.g. "1. e4 e5 2. Nf3 Nc6").');
      return;
    }
    setPgnError('');
    setAppliedPgn(pgnInput.trim());
    setPlyIndex(0);
  };

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Game review board">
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
              <p className="eyebrow">Game Review · Replay Viewer</p>
              <h1 className="game-title">Position Review</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <IntegrationNotice
            title="Engine Evaluation & AI Coach Pending"
            endpoint="GET/POST /api/v1/games/:id/analysis & POST /api/v1/coach/explain"
            details="Local PGN replay works via chess.js. Stockfish depth 12–14 evaluation, accuracy %, and AI Coach explanations are not connected yet — no fabricated evaluations are shown."
          />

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
        </section>

        <section className="panel" aria-labelledby="review-moves-heading">
          <h2 id="review-moves-heading" className="section-title">
            Moves ({moves.length} plies)
          </h2>
          <div className="review-chips">
            {moves.map((move, idx) => {
              const targetPly = idx + 1;
              return (
                <button
                  key={`${move.san}-${idx}`}
                  type="button"
                  className={`review-chip${plyIndex === targetPly ? ' is-active' : ''}`}
                  onClick={() => setPlyIndex(targetPly)}
                >
                  {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                  {move.san}
                </button>
              );
            })}
          </div>
        </section>
      </aside>
    </div>
  );
}
