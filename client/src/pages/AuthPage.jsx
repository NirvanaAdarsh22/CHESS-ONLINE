import { useState } from 'react';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

export function AuthPage({ mode = 'login', onNavigate, onBackToLobby }) {
  const isSignup = mode === 'signup';
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitStatus, setSubmitStatus] = useState('');

  const validate = () => {
    const nextErrors = {};
    if (isSignup && username.trim().length < 3) {
      nextErrors.username = 'Username must be at least 3 characters.';
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = 'Enter a valid email address.';
    }
    if (password.length < 6) {
      nextErrors.password = 'Password must be at least 6 characters.';
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    setSubmitStatus('');
    if (!validate()) return;

    const endpoint = isSignup ? 'POST /api/v1/auth/register' : 'POST /api/v1/auth/login';
    setSubmitStatus(
      `Form validated on client. ${endpoint} is not implemented on the backend yet.`,
    );
  };

  return (
    <div className="stack-layout">
      <section className="panel shell-card" style={{ marginTop: 0 }}>
        <div className="game-meta-header">
          <div>
            <p className="eyebrow">Authentication</p>
            <h1 className="page-title">{isSignup ? 'Create Account' : 'Sign In'}</h1>
            <p className="page-subtitle">
              {isSignup
                ? 'Register a Chess Arena player account.'
                : 'Sign in with your Chess Arena credentials.'}
            </p>
          </div>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>

        <IntegrationNotice
          title="Auth Backend Endpoints Pending"
          endpoint="POST /api/v1/auth/register, POST /api/v1/auth/login, GET /api/v1/auth/me"
          details="Client-side validation and Bearer token storage (client/src/lib/api.js) are ready; backend auth routes and JWT socket handshake are not implemented yet."
        />

        <form className="form-stack" noValidate onSubmit={handleSubmit}>
          {isSignup && (
            <div className="field-group">
              <label className="field-label" htmlFor="auth-username">
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                className="text-input"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
              {errors.username && <p className="field-error">{errors.username}</p>}
            </div>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="auth-email">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              className="text-input"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            {errors.email && <p className="field-error">{errors.email}</p>}
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="auth-password">
              Password
            </label>
            <div className="password-row">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                className="text-input"
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {errors.password && <p className="field-error">{errors.password}</p>}
          </div>

          {submitStatus && (
            <div className="game-status-banner" role="status">
              {submitStatus}
            </div>
          )}

          <button type="submit" className="primary-btn">
            {isSignup ? 'Create Account' : 'Sign In'}
          </button>

          <p className="auth-switch">
            {isSignup ? 'Already have an account?' : 'Need an account?'}{' '}
            <button
              type="button"
              className="inline-link-btn"
              onClick={() => onNavigate(isSignup ? '/login' : '/signup')}
            >
              {isSignup ? 'Sign In' : 'Sign Up'}
            </button>
          </p>
        </form>
      </section>
    </div>
  );
}
