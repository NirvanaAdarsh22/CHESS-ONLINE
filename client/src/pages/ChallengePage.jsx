import { useState } from 'react';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

const TIME_CONTROLS = ['1+0', '3+2', '5+0', '10+0'];
const COLOURS = [
  { id: 'random', label: 'Random' },
  { id: 'w', label: 'White' },
  { id: 'b', label: 'Black' },
];

export function ChallengePage({ onBackToLobby }) {
  const [timeControl, setTimeControl] = useState('3+2');
  const [rated, setRated] = useState(true);
  const [colour, setColour] = useState('random');
  const [submittedNotice, setSubmittedNotice] = useState('');

  const handleSubmit = (event) => {
    event.preventDefault();
    setSubmittedNotice(
      `Challenge configuration ready (${timeControl} · ${rated ? 'Rated' : 'Casual'} · ${colour}), but POST /api/v1/challenges is not implemented on the backend yet.`,
    );
  };

  return (
    <div className="stack-layout">
      <section className="panel shell-card" style={{ marginTop: 0 }}>
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Direct Invite</p>
            <h1 className="page-title">Challenge a Friend</h1>
            <p className="page-subtitle">
              Configure time control, rated mode, and side preference for a shareable invite link.
            </p>
          </div>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>

        <IntegrationNotice
          title="Challenge Link Creation Pending"
          endpoint="POST /api/v1/challenges"
          details="Backend challenge token creation and TTL expiry are not implemented yet."
        />

        <form className="form-stack" onSubmit={handleSubmit}>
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

          {submittedNotice && (
            <div className="game-status-banner" role="status">
              {submittedNotice}
            </div>
          )}

          <button type="submit" className="primary-btn">
            Create Challenge Link
          </button>
        </form>
      </section>
    </div>
  );
}
