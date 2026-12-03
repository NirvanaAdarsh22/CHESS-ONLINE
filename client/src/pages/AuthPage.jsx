import { useState } from 'react';
import { api } from '../lib/api.js';
import { reconnectSocketWithAuth } from '../lib/socket.js';

export function AuthPage({ mode = 'login', onNavigate, onBackToLobby, onAuthSuccess }) {
  const isSignup = mode === 'signup';
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const validate = () => {
    const nextErrors = {};
    if (isSignup && (username.trim().length < 3 || username.trim().length > 24)) {
      nextErrors.username = 'Username must be between 3 and 24 characters.';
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

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitError('');
    if (!validate() || submitting) return;

    setSubmitting(true);
    try {
      const path = isSignup ? '/v1/auth/register' : '/v1/auth/login';
      const payload = isSignup
        ? { username: username.trim(), email: email.trim(), password }
        : { email: email.trim(), password };

      const response = await api(path, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      const { token, user } = response.data ?? {};
      if (!token || !user) {
        throw new Error('Authentication succeeded without a valid session payload.');
      }

      localStorage.setItem('token', token);
      reconnectSocketWithAuth();
      onAuthSuccess?.(user);
      onNavigate?.('/');
    } catch (err) {
      if (err.details && typeof err.details === 'object') {
        setErrors(err.details);
      }
      setSubmitError(err.message || 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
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

          {submitError && (
            <div className="game-status-banner is-check" role="alert">
              {submitError}
            </div>
          )}

          <button type="submit" className="primary-btn" disabled={submitting}>
            {submitting
              ? isSignup
                ? 'Creating Account...'
                : 'Signing In...'
              : isSignup
                ? 'Create Account'
                : 'Sign In'}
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
