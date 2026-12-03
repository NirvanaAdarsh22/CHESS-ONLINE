export const NAV_ITEMS = [
  { id: 'lobby', label: 'Lobby', path: '/' },
  { id: 'game', label: 'Game Room', path: '/game' },
  { id: 'ai', label: 'Play AI', path: '/ai' },
  { id: 'watch', label: 'Watch', path: '/watch' },
  { id: 'review', label: 'Review', path: '/review' },
  { id: 'leaderboard', label: 'Leaderboard', path: '/leaderboard' },
  { id: 'profile', label: 'Profile', path: '/profile' },
];

export function Navbar({
  activeRoute,
  onNavigate,
  connectionBadge,
  currentUser,
  onLogout,
}) {
  const handleLinkClick = (event, path) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(path);
  };

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a
          href="/"
          className="brand"
          onClick={(event) => handleLinkClick(event, '/')}
        >
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span>Chess Arena</span>
        </a>

        <nav className="nav-links" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const isActive = activeRoute === item.path;
            return (
              <a
                key={item.id}
                href={item.path}
                className={`nav-link${isActive ? ' is-active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={(event) => handleLinkClick(event, item.path)}
              >
                {item.label}
              </a>
            );
          })}

          {currentUser?.role === 'ADMIN' && (
            <a
              href="/admin"
              className={`nav-link${activeRoute === '/admin' ? ' is-active' : ''}`}
              aria-current={activeRoute === '/admin' ? 'page' : undefined}
              onClick={(event) => handleLinkClick(event, '/admin')}
            >
              Admin
            </a>
          )}

          {currentUser ? (
            <>
              <a
                href={`/u/${currentUser.username}`}
                className={`nav-link${activeRoute === '/profile' ? ' is-active' : ''}`}
                onClick={(event) => handleLinkClick(event, `/u/${currentUser.username}`)}
              >
                {currentUser.username}
              </a>
              <button
                type="button"
                className="nav-link"
                onClick={onLogout}
              >
                Sign Out
              </button>
            </>
          ) : (
            <a
              href="/login"
              className={`nav-link${activeRoute === '/login' || activeRoute === '/signup' ? ' is-active' : ''}`}
              aria-current={activeRoute === '/login' || activeRoute === '/signup' ? 'page' : undefined}
              onClick={(event) => handleLinkClick(event, '/login')}
            >
              Sign In
            </a>
          )}
        </nav>

        <div className="connection-pill" role="status" aria-live="polite">
          <span className={`status-dot ${connectionBadge.tone}`} aria-hidden="true" />
          <span>{connectionBadge.label}</span>
        </div>
      </div>
    </header>
  );
}
