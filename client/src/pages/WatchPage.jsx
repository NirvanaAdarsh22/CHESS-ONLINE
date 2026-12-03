import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { LiveGameView } from '../components/LiveGameView.jsx';
import { api } from '../lib/api.js';
import { boardMapFromChess } from '../lib/chessHelpers.js';

function formatTimeControl(tc) {
  if (!tc) return '—';
  return `${Math.round(tc.baseMs / 60000)}+${Math.round(tc.incMs / 1000)}`;
}

export function WatchPage({ gameId, onBackToLobby, onNavigate }) {
  const [joinId, setJoinId] = useState('');
  const [activeId, setActiveId] = useState(gameId ?? '');
  const [liveGames, setLiveGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const previewBoard = useMemo(() => boardMapFromChess(new Chess()), []);

  const loadLiveGames = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await api('/v1/games/live');
      setLiveGames(res.data?.items ?? []);
    } catch (err) {
      setLoadError(err.message || 'Could not load live games.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!gameId && !activeId) {
      loadLiveGames();
    }
  }, [gameId, activeId, loadLiveGames]);

  const resolvedId = gameId || activeId;
  if (resolvedId) {
    return (
      <LiveGameView
        gameId={resolvedId}
        spectatorOnly
        onNavigate={onNavigate}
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
      onNavigate?.(`/watch/${trimmed}`);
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
            <div className="shell-actions" style={{ marginTop: 0 }}>
              <button type="button" className="secondary-btn" onClick={loadLiveGames}>
                Refresh
              </button>
              <button type="button" className="secondary-btn" onClick={onBackToLobby}>
                Back to Lobby
              </button>
            </div>
          </div>

          {loadError && (
            <div className="game-status-banner is-check" role="alert">
              {loadError}
            </div>
          )}

          <div style={{ marginTop: '0.85rem' }}>
            {loading ? (
              <p className="sim-note">Loading live games...</p>
            ) : liveGames.length === 0 ? (
              <div className="empty-box">
                <p className="empty-title">No active games right now</p>
                <p className="empty-desc">
                  Start a match in the Lobby or enter a specific Game ID below.
                </p>
              </div>
            ) : (
              <div className="form-stack">
                {liveGames.map((g) => (
                  <div
                    key={g.id}
                    className="kpi-card"
                    style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <div>
                      <strong>
                        {g.white?.username} ({g.white?.rating}) vs {g.black?.username} ({g.black?.rating})
                      </strong>
                      <div className="kpi-sub">
                        {formatTimeControl(g.timeControl)} · {g.moveCount} plies · {g.viewers} watching
                      </div>
                    </div>
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ width: 'auto', padding: '0.45rem 0.9rem' }}
                      onClick={() => onNavigate?.(`/watch/${g.id}`)}
                    >
                      Watch
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form className="form-stack" style={{ marginTop: '1rem' }} onSubmit={handleWatchSubmit}>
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
