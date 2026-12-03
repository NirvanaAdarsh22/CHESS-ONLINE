import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

const CATEGORIES = [
  { id: 'bullet', label: 'Bullet' },
  { id: 'blitz', label: 'Blitz' },
  { id: 'rapid', label: 'Rapid' },
];

export function LeaderboardPage({ onBackToLobby, onNavigate }) {
  const [category, setCategory] = useState('blitz');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setPage(1);
  }, [category, search]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({
      category,
      page: String(page),
      limit: '20',
      search: search.trim(),
    });

    api(`/v1/leaderboard?${params.toString()}`)
      .then((res) => {
        if (!active) return;
        setItems(res.data?.items ?? []);
        setTotalPages(res.data?.totalPages ?? 1);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Could not load leaderboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [category, page, search]);

  return (
    <div className="stack-layout">
      <section className="panel">
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Rankings</p>
            <h1 className="page-title">Leaderboard</h1>
            <p className="page-subtitle">
              Top players by time-control category.
            </p>
          </div>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>

        <div className="toolbar-row">
          <div className="mode-toggle" role="group" aria-label="Leaderboard category">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`mode-btn${category === cat.id ? ' is-active' : ''}`}
                aria-pressed={category === cat.id}
                onClick={() => setCategory(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <input
            type="search"
            className="text-input search-input"
            placeholder="Search username..."
            aria-label="Search username"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {error && (
          <div className="game-status-banner is-check" role="alert">
            {error}
          </div>
        )}

        {loading ? (
          <p className="sim-note" style={{ marginTop: '1rem' }}>Loading {category} rankings...</p>
        ) : items.length === 0 ? (
          <div className="empty-box">
            <p className="empty-title">No {category} players found</p>
            <p className="empty-desc">
              {search ? 'Try clearing the username search filter.' : 'Register players or run the seed script to populate rankings.'}
            </p>
          </div>
        ) : (
          <>
            <div style={{ overflowX: 'auto', marginTop: '1rem' }}>
              <table className="move-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Player</th>
                    <th scope="col">Elo</th>
                    <th scope="col">W / L / D</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((player) => (
                    <tr key={player.id}>
                      <td className="move-num">{player.rank}</td>
                      <td>
                        <button
                          type="button"
                          className="inline-link-btn"
                          onClick={() => onNavigate?.(`/u/${player.username}`)}
                        >
                          {player.username}
                        </button>
                      </td>
                      <td><strong>{player.rating}</strong></td>
                      <td>{player.wins} / {player.losses} / {player.draws}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="shell-actions" style={{ justifyContent: 'space-between', marginTop: '0.85rem' }}>
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="sim-note">Page {page} of {totalPages}</span>
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
