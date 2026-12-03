import { useEffect, useState } from 'react';
import { api, getApiUrl } from '../lib/api.js';

const CATEGORIES = [
  { id: 'bullet', label: 'Bullet (1+0)' },
  { id: 'blitz', label: 'Blitz (3+2, 5+0)' },
  { id: 'rapid', label: 'Rapid (10+0)' },
];

function RatingHistoryChart({ points }) {
  if (!points || points.length === 0) {
    return <p className="sim-note">No rated history points in this category yet.</p>;
  }

  const values = points.map((p) => p.rating);
  const min = Math.min(...values, 1100);
  const max = Math.max(...values, 1300);
  const span = Math.max(40, max - min);

  const coords = points.map((p, idx) => {
    const x = points.length === 1 ? 160 : (idx / (points.length - 1)) * 300 + 10;
    const y = 76 - ((p.rating - min) / span) * 60;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      viewBox="0 0 320 90"
      style={{ width: '100%', height: '90px', background: '#161512', borderRadius: '6px', border: '1px solid #3a3732', marginTop: '0.5rem' }}
      role="img"
      aria-label="Rating history chart"
    >
      <polyline fill="none" stroke="#f5a524" strokeWidth="2.5" points={coords.join(' ')} />
      {points.map((p, idx) => {
        const [cx, cy] = coords[idx].split(',');
        return <circle key={idx} cx={cx} cy={cy} r="3" fill="#fff" />;
      })}
    </svg>
  );
}

export function ProfilePage({ username: routeUsername, currentUser, onBackToLobby, onNavigate }) {
  const targetUsername = routeUsername || currentUser?.username || '';
  const [profile, setProfile] = useState(null);
  const [ratingHistory, setRatingHistory] = useState({ bullet: [], blitz: [], rapid: [] });
  const [games, setGames] = useState([]);
  const [chartCategory, setChartCategory] = useState('blitz');
  const [loading, setLoading] = useState(Boolean(targetUsername));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!targetUsername) {
      setProfile(null);
      setGames([]);
      setLoading(false);
      return undefined;
    }

    let active = true;
    setLoading(true);
    setError('');

    Promise.all([
      api(`/v1/users/${encodeURIComponent(targetUsername)}`),
      api(`/v1/users/${encodeURIComponent(targetUsername)}/games?page=1&limit=20`),
    ])
      .then(([profileRes, gamesRes]) => {
        if (!active) return;
        setProfile(profileRes.data?.user ?? null);
        setRatingHistory(profileRes.data?.ratingHistory ?? { bullet: [], blitz: [], rapid: [] });
        setGames(gamesRes.data?.items ?? []);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Could not load profile.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [targetUsername]);

  const totalStats = CATEGORIES.reduce(
    (acc, cat) => {
      const s = profile?.stats?.[cat.id] ?? {};
      acc.wins += s.wins ?? 0;
      acc.losses += s.losses ?? 0;
      acc.draws += s.draws ?? 0;
      return acc;
    },
    { wins: 0, losses: 0, draws: 0 }
  );

  return (
    <div className="stack-layout">
      <section className="panel">
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Player Profile</p>
            <h1 className="page-title">
              {profile ? profile.username : 'Account & Ratings'}
            </h1>
            <p className="page-subtitle">
              Category ratings, W/L/D summary, rating history, and PGN export.
            </p>
          </div>
          <div className="shell-actions" style={{ marginTop: 0 }}>
            {!currentUser && (
              <button type="button" className="secondary-btn" onClick={() => onNavigate('/login')}>
                Sign In
              </button>
            )}
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>
        </div>

        {!targetUsername ? (
          <div className="empty-box" style={{ marginTop: '1rem' }}>
            <p className="empty-title">Sign in to view your profile</p>
            <p className="empty-desc">
              Or pick any player from the Leaderboard to inspect their ratings and games.
            </p>
          </div>
        ) : error ? (
          <div className="game-status-banner is-check" role="alert">
            {error}
          </div>
        ) : loading ? (
          <p className="sim-note" style={{ marginTop: '1rem' }}>Loading profile for {targetUsername}...</p>
        ) : profile ? (
          <>
            <div className="kpi-grid">
              {CATEGORIES.map((cat) => {
                const s = profile.stats?.[cat.id] ?? {};
                return (
                  <div key={cat.id} className="kpi-card">
                    <span className="kpi-label">{cat.label}</span>
                    <span className="kpi-value">{profile.ratings?.[cat.id] ?? 1200}</span>
                    <span className="kpi-sub">
                      {s.wins ?? 0}W / {s.losses ?? 0}L / {s.draws ?? 0}D
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', marginTop: '0.75rem' }}>
              <div className="kpi-card">
                <span className="kpi-label">Rated Overall (W / L / D)</span>
                <span className="kpi-value">
                  {totalStats.wins} / {totalStats.losses} / {totalStats.draws}
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">vs Stockfish AI</span>
                <span className="kpi-value">
                  {profile.stats?.vsAI?.wins ?? 0}W / {profile.stats?.vsAI?.losses ?? 0}L / {profile.stats?.vsAI?.draws ?? 0}D
                </span>
              </div>
            </div>

            <div style={{ marginTop: '1rem' }}>
              <div className="toolbar-row" style={{ marginTop: 0 }}>
                <span className="field-label" style={{ marginBottom: 0 }}>Rating History</span>
                <div className="mode-toggle">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      className={`mode-btn${chartCategory === cat.id ? ' is-active' : ''}`}
                      onClick={() => setChartCategory(cat.id)}
                    >
                      {cat.id}
                    </button>
                  ))}
                </div>
              </div>
              <RatingHistoryChart points={ratingHistory[chartCategory]} />
            </div>
          </>
        ) : null}
      </section>

      {profile && (
        <section className="panel">
          <h2 className="section-title">Recent Games &amp; PGN Export</h2>
          {games.length === 0 ? (
            <div className="empty-box">
              <p className="empty-title">No finished games yet</p>
              <p className="empty-desc">
                Finished online and AI games will appear here with Review and PGN export links.
              </p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: '0.75rem' }}>
              <table className="move-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th scope="col">Matchup</th>
                    <th scope="col">Mode</th>
                    <th scope="col">Result</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {games.map((g) => (
                    <tr key={g.id}>
                      <td>{g.whiteName} vs {g.blackName}</td>
                      <td>{g.timeControl?.category} · {g.mode}</td>
                      <td>{g.result ?? g.status} ({g.endReason ?? '—'})</td>
                      <td style={{ display: 'flex', gap: '0.5rem' }}>
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => onNavigate?.(`/review/${g.id}`)}
                        >
                          Review
                        </button>
                        <a
                          className="secondary-btn"
                          href={getApiUrl(`/v1/games/${g.id}/pgn`)}
                          download={`chess-arena-${g.id}.pgn`}
                        >
                          PGN
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
