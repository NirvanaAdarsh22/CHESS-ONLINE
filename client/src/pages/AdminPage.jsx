import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.js';

export function AdminPage({ currentUser, onBackToLobby }) {
  const isAdmin = currentUser?.role === 'ADMIN';
  const [overview, setOverview] = useState(null);
  const [reports, setReports] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(isAdmin);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  const loadDashboard = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const [ovRes, repRes, usrRes] = await Promise.all([
        api('/v1/admin/overview'),
        api('/v1/admin/reports'),
        api('/v1/admin/users'),
      ]);
      setOverview(ovRes.data ?? null);
      setReports(repRes.data?.items ?? []);
      setUsers(usrRes.data?.items ?? []);
    } catch (err) {
      setError(err.message || 'Unable to load admin dashboard.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleToggleBan = async (user) => {
    setActionNotice('');
    try {
      await api(`/v1/admin/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isBanned: !user.isBanned }),
      });
      setActionNotice(`${user.username} ${user.isBanned ? 'unbanned' : 'banned'}.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message || 'Failed to update user.');
    }
  };

  const handleReportStatus = async (reportId, status) => {
    setActionNotice('');
    try {
      await api(`/v1/admin/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setActionNotice(`Report marked ${status}.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message || 'Failed to update report.');
    }
  };

  const handleVoidGame = async (gameId) => {
    setActionNotice('');
    try {
      await api(`/v1/admin/games/${gameId}/void`, { method: 'PATCH' });
      setActionNotice(`Game ${gameId} voided and ratings reverted.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message || 'Failed to void game.');
    }
  };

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

        {!isAdmin ? (
          <div className="empty-box" style={{ marginTop: '1rem' }}>
            <p className="empty-title">Admin access required</p>
            <p className="empty-desc">
              Sign in with an ADMIN account (e.g. seeded <code>admin@demo.com</code>) to moderate reports and users.
            </p>
          </div>
        ) : (
          <>
            {error && (
              <div className="game-status-banner is-check" role="alert">
                {error}
              </div>
            )}
            {actionNotice && (
              <div className="game-status-banner" role="status">
                {actionNotice}
              </div>
            )}

            <div className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-label">Online Users</span>
                <span className="kpi-value">{overview ? overview.onlineUsers : '—'}</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Live Games</span>
                <span className="kpi-value">{overview ? overview.liveGames : '—'}</span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">Open Reports</span>
                <span className="kpi-value">{overview ? overview.openReports : '—'}</span>
              </div>
            </div>
          </>
        )}
      </section>

      {isAdmin && !loading && (
        <>
          <section className="panel">
            <h2 className="section-title">Reports Queue</h2>
            {reports.length === 0 ? (
              <div className="empty-box">
                <p className="empty-title">No reports submitted</p>
              </div>
            ) : (
              <div className="form-stack" style={{ marginTop: '0.75rem' }}>
                {reports.map((r) => (
                  <div key={r.id} className="kpi-card">
                    <div>
                      <strong>{r.reporter.username}</strong> reported <strong>{r.reported.username}</strong> · [{r.status}]
                    </div>
                    <div className="kpi-sub">Game: {r.gameId} · Reason: {r.reason}</div>
                    <div className="shell-actions" style={{ marginTop: '0.5rem' }}>
                      <button type="button" className="secondary-btn" onClick={() => handleReportStatus(r.id, 'RESOLVED')}>
                        Resolve
                      </button>
                      <button type="button" className="secondary-btn" onClick={() => handleReportStatus(r.id, 'DISMISSED')}>
                        Dismiss
                      </button>
                      <button type="button" className="danger-btn" onClick={() => handleVoidGame(r.gameId)}>
                        Void Game
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <h2 className="section-title">Users</h2>
            <div style={{ overflowX: 'auto', marginTop: '0.75rem' }}>
              <table className="move-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th scope="col">Username</th>
                    <th scope="col">Role</th>
                    <th scope="col">Blitz</th>
                    <th scope="col">Status</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>{u.username}</td>
                      <td>{u.role}</td>
                      <td>{u.ratings?.blitz ?? 1200}</td>
                      <td>{u.isBanned ? 'Banned' : 'Active'}</td>
                      <td>
                        {u.id !== currentUser?.id && (
                          <button
                            type="button"
                            className={u.isBanned ? 'secondary-btn' : 'danger-btn'}
                            onClick={() => handleToggleBan(u)}
                          >
                            {u.isBanned ? 'Unban' : 'Ban'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
