import { useState } from 'react';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

const CATEGORIES = [
  { id: 'bullet', label: 'Bullet' },
  { id: 'blitz', label: 'Blitz' },
  { id: 'rapid', label: 'Rapid' },
];

export function LeaderboardPage({ onBackToLobby }) {
  const [category, setCategory] = useState('blitz');
  const [search, setSearch] = useState('');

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

        <IntegrationNotice
          title="Leaderboard Endpoint Pending"
          endpoint={`GET /api/v1/leaderboard?category=${category}&page=1&limit=20&search=${search}`}
          details="Category rankings, search filtering, and pagination UI are ready; backend leaderboard API is not implemented yet."
        />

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

        <div className="empty-box">
          <p className="empty-title">No {category} rankings loaded</p>
          <p className="empty-desc">
            Player standings will populate once <code>/api/v1/leaderboard</code> is available on the server.
          </p>
        </div>
      </section>
    </div>
  );
}
