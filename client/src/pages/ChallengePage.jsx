import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { socket } from '../lib/socket.js';

const TIME_CONTROLS = ['1+0', '3+2', '5+0', '10+0'];
const COLOURS = [
  { id: 'random', label: 'Random' },
  { id: 'w', label: 'White' },
  { id: 'b', label: 'Black' },
];

export function ChallengePage({ token, currentUser, onBackToLobby, onNavigate }) {
  const [timeControl, setTimeControl] = useState('3+2');
  const [rated, setRated] = useState(true);
  const [colour, setColour] = useState('random');
  const [creating, setCreating] = useState(false);
  const [createdChallenge, setCreatedChallenge] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const [invite, setInvite] = useState(null);
  const [inviteLoading, setInviteLoading] = useState(Boolean(token));
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    if (!token) {
      setInvite(null);
      setInviteLoading(false);
      return undefined;
    }

    let active = true;
    setInviteLoading(true);
    setError('');
    api(`/v1/challenges/${encodeURIComponent(token)}`)
      .then((res) => {
        if (active) setInvite(res.data?.challenge ?? null);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Challenge not found or expired.');
      })
      .finally(() => {
        if (active) setInviteLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    if (!createdChallenge) return undefined;
    const onMatchFound = (payload) => {
      if (payload?.gameId) {
        onNavigate?.(`/game/${payload.gameId}`);
      }
    };
    socket.on('match:found', onMatchFound);
    return () => socket.off('match:found', onMatchFound);
  }, [createdChallenge, onNavigate]);

  const handleCreate = async (event) => {
    event.preventDefault();
    setError('');
    setCopied(false);
    if (!currentUser) {
      setError('Please sign in first to create a challenge link.');
      return;
    }
    setCreating(true);
    try {
      const res = await api('/v1/challenges', {
        method: 'POST',
        body: JSON.stringify({ timeControl, rated, colour }),
      });
      setCreatedChallenge(res.data?.challenge ?? null);
    } catch (err) {
      setError(err.message || 'Unable to create challenge link.');
    } finally {
      setCreating(false);
    }
  };

  const handleAccept = async () => {
    if (!currentUser) {
      onNavigate?.('/login');
      return;
    }
    setAccepting(true);
    setError('');
    try {
      const res = await api(`/v1/challenges/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
      });
      const gameId = res.data?.gameId;
      if (gameId) onNavigate?.(`/game/${gameId}`);
    } catch (err) {
      setError(err.message || 'Unable to accept challenge.');
    } finally {
      setAccepting(false);
    }
  };

  const inviteUrl = createdChallenge
    ? `${window.location.origin}/challenge/${createdChallenge.token}`
    : '';

  return (
    <div className="stack-layout">
      <section className="panel shell-card" style={{ marginTop: 0 }}>
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Direct Invite</p>
            <h1 className="page-title">{token ? 'Accept Challenge' : 'Challenge a Friend'}</h1>
            <p className="page-subtitle">
              {token
                ? 'Review the match terms and accept to enter the live game room.'
                : 'Configure time control, rated mode, and side preference for a shareable invite link.'}
            </p>
          </div>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>

        {error && (
          <div className="game-status-banner is-check" role="alert">
            {error}
          </div>
        )}

        {token ? (
          inviteLoading ? (
            <p className="sim-note">Loading challenge invite...</p>
          ) : invite ? (
            <div className="form-stack" style={{ marginTop: '1rem' }}>
              <div className="kpi-card">
                <span className="kpi-label">Challenger</span>
                <span className="kpi-value">{invite.fromUsername}</span>
                <span className="kpi-sub">
                  {invite.timeControl} · {invite.rated ? 'Rated' : 'Casual'} · Creator side: {invite.colour}
                </span>
              </div>
              <button
                type="button"
                className="primary-btn"
                disabled={accepting || Boolean(invite.acceptedGameId)}
                onClick={handleAccept}
              >
                {invite.acceptedGameId
                  ? 'Challenge Already Accepted'
                  : accepting
                    ? 'Starting Game...'
                    : currentUser
                      ? 'Accept Challenge & Play'
                      : 'Sign In to Accept'}
              </button>
            </div>
          ) : null
        ) : (
          <form className="form-stack" onSubmit={handleCreate}>
            <div>
              <span className="field-label">Time Control</span>
              <div className="mode-toggle" role="group" aria-label="Challenge time control">
                {TIME_CONTROLS.map((tc) => (
                  <button
                    key={tc}
                    type="button"
                    className={`mode-btn${timeControl === tc ? ' is-active' : ''}`}
                    aria-pressed={timeControl === tc}
                    onClick={() => setTimeControl(tc)}
                  >
                    {tc}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-row">
              <div>
                <span className="field-label">Mode</span>
                <div className="mode-toggle" role="group" aria-label="Challenge rated mode">
                  <button
                    type="button"
                    className={`mode-btn${rated ? ' is-active' : ''}`}
                    onClick={() => setRated(true)}
                  >
                    Rated
                  </button>
                  <button
                    type="button"
                    className={`mode-btn${!rated ? ' is-active' : ''}`}
                    onClick={() => setRated(false)}
                  >
                    Casual
                  </button>
                </div>
              </div>

              <div>
                <span className="field-label">Your Colour</span>
                <div className="mode-toggle" role="group" aria-label="Challenge colour">
                  {COLOURS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`mode-btn${colour === c.id ? ' is-active' : ''}`}
                      onClick={() => setColour(c.id)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button type="submit" className="primary-btn" disabled={creating}>
              {creating ? 'Creating Link...' : 'Create Challenge Link'}
            </button>

            {createdChallenge && (
              <div className="game-status-banner" role="status">
                <div>
                  <strong>Share this link with your friend:</strong>
                  <div style={{ marginTop: '0.4rem', wordBreak: 'break-all' }}>
                    <code>{inviteUrl}</code>
                  </div>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ marginTop: '0.5rem' }}
                    onClick={() => {
                      navigator.clipboard?.writeText(inviteUrl).catch(() => {});
                      setCopied(true);
                    }}
                  >
                    {copied ? 'Copied!' : 'Copy Invite Link'}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </section>
    </div>
  );
}
