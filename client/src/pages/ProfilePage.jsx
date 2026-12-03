import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

const CATEGORIES = [
  { id: 'bullet', label: 'Bullet (1+0)' },
  { id: 'blitz', label: 'Blitz (3+2, 5+0)' },
  { id: 'rapid', label: 'Rapid (10+0)' },
];

export function ProfilePage({ onBackToLobby, onNavigate }) {
  return (
    <div className="stack-layout">
      <section className="panel">
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Player Profile</p>
            <h1 className="page-title">Account &amp; Ratings</h1>
            <p className="page-subtitle">
              Category ratings, W/L/D summary, rating history, and PGN export.
            </p>
          </div>
          <div className="shell-actions" style={{ marginTop: 0 }}>
            <button type="button" className="secondary-btn" onClick={() => onNavigate('/login')}>
              Sign In
            </button>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>
        </div>

        <IntegrationNotice
          title="User Profile & Rating History Pending"
          endpoint="GET /api/v1/auth/me, GET /api/v1/users/:username, GET /api/v1/users/:username/games"
          details="Ratings start at 1200 per category once authentication and Elo persistence are implemented on the backend."
        />

        <div className="kpi-grid">
          {CATEGORIES.map((cat) => (
            <div key={cat.id} className="kpi-card">
              <span className="kpi-label">{cat.label}</span>
              <span className="kpi-value">—</span>
              <span className="kpi-sub">Default starting Elo: 1200</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <h2 className="section-title">Recent Games &amp; PGN Export</h2>
        <div className="empty-box">
          <p className="empty-title">No recorded games loaded</p>
          <p className="empty-desc">
            Finished games and PGN downloads (<code>GET /api/v1/games/:id/pgn</code>) will appear here after backend integration.
          </p>
        </div>
      </section>
    </div>
  );
}
