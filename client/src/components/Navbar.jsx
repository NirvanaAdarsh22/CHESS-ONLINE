export const NAV_ITEMS = [
  { id: 'lobby', label: 'Lobby', path: '/' },
  { id: 'game', label: 'Game Room', path: '/game' },
  { id: 'profile', label: 'Profile', path: '/profile' },
  { id: 'review', label: 'Game Review', path: '/review' },
];

export function Navbar({ activeRoute, onNavigate, connectionBadge }) {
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
        </nav>

        <div className="connection-pill" role="status" aria-live="polite">
          <span className={`status-dot ${connectionBadge.tone}`} aria-hidden="true" />
          <span>{connectionBadge.label}</span>
        </div>
      </div>
    </header>
  );
}
