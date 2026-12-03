import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { emitWithAck, socket } from '../lib/socket.js';

const TIME_CONTROLS = [
  { id: '1+0', label: '1+0', category: 'Bullet', description: '1 min · No increment' },
  { id: '3+2', label: '3+2', category: 'Blitz', description: '3 min · +2 sec / move' },
  { id: '5+0', label: '5+0', category: 'Blitz', description: '5 min · No increment' },
  { id: '10+0', label: '10+0', category: 'Rapid', description: '10 min · No increment' },
];

export function LobbyPage({
  selectedControl: controlledTimeControl,
  onSelectControl,
  onNavigate,
  health,
  healthError,
  socketStatus,
}) {
  const [internalControl, setInternalControl] = useState('3+2');
  const selectedControl = controlledTimeControl ?? internalControl;
  const setSelectedControl = onSelectControl ?? setInternalControl;

  const [rated, setRated] = useState(true);
  const [isSearching, setIsSearching] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [queueBand, setQueueBand] = useState(null);
  const [queueError, setQueueError] = useState('');
  const [aiOffer, setAiOffer] = useState(null);
  const [liveGames, setLiveGames] = useState([]);

  useEffect(() => {
    let active = true;
    api('/v1/games/live')
      .then((res) => {
        if (active) setLiveGames((res.data?.items ?? []).slice(0, 5));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isSearching) {
      setElapsedSeconds(0);
      return undefined;
    }

    const timerId = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    return () => window.clearInterval(timerId);
  }, [isSearching]);

  useEffect(() => {
    const onMatchFound = (payload) => {
      setIsSearching(false);
      setAiOffer(null);
      setQueueError('');
      if (payload?.gameId) {
        onNavigate?.(`/game/${payload.gameId}`);
      }
    };

    const onAiOffer = (payload) => {
      setAiOffer(payload ?? { timeControl: selectedControl });
    };

    socket.on('match:found', onMatchFound);
    socket.on('queue:ai-offer', onAiOffer);
    return () => {
      socket.off('match:found', onMatchFound);
      socket.off('queue:ai-offer', onAiOffer);
    };
  }, [onNavigate, selectedControl]);

  const activeControl = TIME_CONTROLS.find((tc) => tc.id === selectedControl) ?? TIME_CONTROLS[1];

  const handleStartSearch = async () => {
    setQueueError('');
    setAiOffer(null);
    const res = await emitWithAck('queue:join', {
      timeControl: selectedControl,
      rated,
    });

    if (!res.success) {
      const code = res.error?.code;
      if (code === 'UNAUTHORIZED') {
        setQueueError(
          'Authentication required for matchmaking. Set a dev JWT token in localStorage or sign in first.',
        );
      } else {
        setQueueError(res.error?.message || 'Unable to join matchmaking queue.');
      }
      return;
    }

    if (res.data?.status === 'MATCHED' && res.data?.gameId) {
      onNavigate?.(`/game/${res.data.gameId}`);
      return;
    }

    setQueueBand(res.data?.ratingBand ?? 100);
    setIsSearching(true);
  };

  const handleCancelSearch = async () => {
    await emitWithAck('queue:leave', {});
    setIsSearching(false);
    setQueueBand(null);
    setAiOffer(null);
  };

  return (
    <div className="lobby-grid">
      <section className="panel" aria-labelledby="lobby-heading">
        <div className="lobby-header">
          <div>
            <p className="eyebrow">Quick Pairing</p>
            <h1 id="lobby-heading" className="page-title">
              Play Chess Online
            </h1>
            <p className="page-subtitle">
              Choose a time control to enter the realtime matchmaking queue.
            </p>
          </div>

          <div className="mode-toggle" role="group" aria-label="Game mode">
            <button
              type="button"
              className={`mode-btn${rated ? ' is-active' : ''}`}
              disabled={isSearching}
              aria-pressed={rated}
              onClick={() => setRated(true)}
            >
              Rated
            </button>
            <button
              type="button"
              className={`mode-btn${!rated ? ' is-active' : ''}`}
              disabled={isSearching}
              aria-pressed={!rated}
              onClick={() => setRated(false)}
            >
              Casual
            </button>
          </div>
        </div>

        <div className="tc-grid" role="group" aria-label="Time controls">
          {TIME_CONTROLS.map((tc) => {
            const isSelected = tc.id === selectedControl;
            return (
              <button
                key={tc.id}
                type="button"
                aria-pressed={isSelected}
                disabled={isSearching}
                className={`tc-card${isSelected ? ' is-selected' : ''}`}
                onClick={() => setSelectedControl(tc.id)}
              >
                <span className="tc-top">
                  <span className="tc-label">{tc.label}</span>
                  <span className="tc-category">{tc.category}</span>
                </span>
                <span className="tc-desc">{tc.description}</span>
              </button>
            );
          })}
        </div>

        <div className="match-actions">
          {queueError && (
            <div className="game-status-banner is-check" role="alert">
              {queueError}
            </div>
          )}

          {!isSearching ? (
            <>
              <button
                type="button"
                className="primary-btn"
                onClick={handleStartSearch}
              >
                Find {activeControl.label} {rated ? 'Rated' : 'Casual'} Match
              </button>
              <p className="sim-note">
                Connected to Socket.io <code>queue:join</code> matchmaking (requires JWT token in <code>localStorage.token</code>).
              </p>
            </>
          ) : (
            <div className="search-banner" role="status" aria-live="polite">
              <div className="search-info">
                <span className="spinner" aria-hidden="true" />
                <div>
                  <p className="search-title">
                    Searching for opponent ({activeControl.label} · {activeControl.category} ·{' '}
                    {rated ? 'Rated' : 'Casual'})
                  </p>
                  <p className="search-meta">
                    Elapsed: {elapsedSeconds}s · Rating band ±{queueBand ?? 100}
                  </p>
                </div>
              </div>

              <button
                type="button"
                className="danger-btn"
                onClick={handleCancelSearch}
              >
                Cancel
              </button>
            </div>
          )}

          {aiOffer && isSearching && (
            <div className="search-banner" role="status">
              <p className="search-title">Still waiting — Play AI instead?</p>
              <button
                type="button"
                className="secondary-btn"
                onClick={async () => {
                  await handleCancelSearch();
                  onNavigate?.('/ai');
                }}
              >
                Play AI Instead
              </button>
            </div>
          )}
        </div>
      </section>

      <aside>
        <section className="panel" aria-labelledby="connection-heading">
          <h2 id="connection-heading" className="section-title">
            Server Connection
          </h2>
          <ul className="status-list">
            <li className="status-row">
              <span className="status-key">API</span>
              <span className={`status-val${healthError ? ' is-error' : ''}`}>
                {health ? health.status : healthError ? `error: ${healthError}` : 'checking...'}
              </span>
            </li>
            <li className="status-row">
              <span className="status-key">Database</span>
              <span className="status-val">{health ? health.db : '-'}</span>
            </li>
            <li className="status-row">
              <span className="status-key">Socket.io</span>
              <span className={`status-val${socketStatus === 'error' ? ' is-error' : ''}`}>
                {socketStatus}
              </span>
            </li>
          </ul>
        </section>

        <section className="panel" aria-labelledby="arena-sections-heading">
          <h2 id="arena-sections-heading" className="section-title">
            Arena Modes
          </h2>
          <div className="quick-links-grid">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => onNavigate?.('/ai')}
            >
              Play vs AI
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => onNavigate?.('/challenge')}
            >
              Challenge Friend
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => onNavigate?.('/watch')}
            >
              Watch Live
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => onNavigate?.('/dev')}
            >
              Stockfish /dev
            </button>
          </div>
        </section>

        <section className="panel" aria-labelledby="lobby-live-heading">
          <h2 id="lobby-live-heading" className="section-title">
            Live Games ({liveGames.length})
          </h2>
          {liveGames.length === 0 ? (
            <p className="sim-note">No live matches right now.</p>
          ) : (
            <div className="form-stack">
              {liveGames.map((g) => (
                <div
                  key={g.id}
                  className="status-row"
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}
                >
                  <span className="status-key" style={{ fontSize: '0.82rem' }}>
                    {g.white?.username} vs {g.black?.username}
                  </span>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => onNavigate?.(`/watch/${g.id}`)}
                  >
                    Watch
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
