import { useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';
import { LiveGameView } from '../components/LiveGameView.jsx';
import { boardMapFromChess } from '../lib/chessHelpers.js';

export function WatchPage({ gameId, onBackToLobby }) {
  const [joinId, setJoinId] = useState('');
  const [activeId, setActiveId] = useState(gameId ?? '');
  const previewBoard = useMemo(() => boardMapFromChess(new Chess()), []);

  const resolvedId = gameId || activeId;
  if (resolvedId) {
    return (
      <LiveGameView
        gameId={resolvedId}
        spectatorOnly
        onBackToLobby={() => {
          setActiveId('');
          onBackToLobby();
        }}
      />
    );
  }

  const handleWatchSubmit = (event) => {
    event.preventDefault();
    const trimmed = joinId.trim();
    if (trimmed) {
      setActiveId(trimmed);
    }
  };

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Read-only spectator board">
        <div className="board-frame">
          <ChessBoard
            board={previewBoard}
            orientation="white"
            selectedSquare={null}
            destinationSquares={new Set()}
            lastMove={null}
            checkSquare={null}
            onSquareClick={() => {}}
          />
        </div>
      </section>

      <aside className="game-sidebar">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">Spectator Mode · Read-Only</p>
              <h1 className="game-title">Watch Live Games</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <IntegrationNotice
            title="Socket Spectator Room Ready (Live List REST Pending)"
            endpoint="Socket: game:join { gameId } | REST: GET /api/v1/games/live"
            details="Guests can spectate any active game by Game ID via /watch/:gameId. The live-games directory REST endpoint is not mounted on the backend yet."
          />

          <form className="form-stack" onSubmit={handleWatchSubmit}>
            <label className="field-label" htmlFor="watch-game-id">
              Join Live Game by ID
            </label>
            <div className="password-row">
              <input
                id="watch-game-id"
                type="text"
                className="text-input"
                placeholder="Enter gameId..."
                value={joinId}
                onChange={(e) => setJoinId(e.target.value)}
              />
              <button type="submit" className="secondary-btn">
                Watch
              </button>
            </div>
          </form>
        </section>
      </aside>
    </div>
  );
}
