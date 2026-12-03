import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

export function AdminPage({ onBackToLobby }) {
  return (
    <div className="stack-layout">
      <section className="panel">
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Moderation</p>
            <h1 className="page-title">Admin Dashboard</h1>
            <p className="page-subtitle">
              Live games count, user management, reports queue, and game voiding.
            </p>
          </div>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>

        <IntegrationNotice
          title="Admin Endpoints & Role Auth Pending"
          endpoint="GET /api/v1/admin/reports, PATCH /api/v1/admin/users/:id, PATCH /api/v1/admin/games/:id/void"
          details="Admin role protection, report moderation, user bans, and rating-reverting game voiding require backend implementation."
        />

        <div className="kpi-grid">
          <div className="kpi-card">
            <span className="kpi-label">Online Users</span>
            <span className="kpi-value">—</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Live Games</span>
            <span className="kpi-value">—</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Open Reports</span>
            <span className="kpi-value">—</span>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2 className="section-title">Reports Queue &amp; User Moderation</h2>
        <div className="empty-box">
          <p className="empty-title">No moderation data loaded</p>
          <p className="empty-desc">
            Reports and user tables will appear here once admin APIs and JWT role checks are connected.
          </p>
        </div>
      </section>
    </div>
  );
}
