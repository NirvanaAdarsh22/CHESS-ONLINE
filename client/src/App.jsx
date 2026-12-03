import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { socket } from './lib/socket.js';
import { Navbar } from './components/Navbar.jsx';
import { LobbyPage } from './pages/LobbyPage.jsx';
import { GameRoomPage } from './pages/GameRoomPage.jsx';
import { PlaceholderPage } from './pages/PlaceholderPage.jsx';

const ROUTES = {
  '/': { id: 'lobby' },
  '/game': { id: 'game' },
  '/profile': {
    id: 'profile',
    title: 'Player Profile',
    description:
      'Category ratings, rating history, recent matches, and PGN export will live here.',
  },
  '/review': {
    id: 'review',
    title: 'Game Review',
    description:
      'Move-by-move engine evaluation, accuracy breakdown, and AI coaching will live here.',
  },
};

function normalizePath(pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return Object.hasOwn(ROUTES, clean) ? clean : '/';
}

function getConnectionBadge(health, healthError, socketStatus) {
  if (healthError || socketStatus === 'error') {
    return { tone: 'red', label: 'Offline' };
  }
  if (health?.status === 'ok' && socketStatus.startsWith('connected')) {
    return { tone: 'green', label: 'Connected' };
  }
  return { tone: 'amber', label: 'Connecting' };
}

export default function App() {
  const [route, setRoute] = useState(() => normalizePath(window.location.pathname));
  const [selectedControl, setSelectedControl] = useState('3+2');
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [socketStatus, setSocketStatus] = useState('connecting');

  useEffect(() => {
    const onPopState = () => setRoute(normalizePath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    api('/health')
      .then((data) => {
        if (active) setHealth(data);
      })
      .catch((err) => {
        if (active) setHealthError(err.message);
      });

    const onConnect = () => {
      socket.emit('ping:test', (res) => {
        if (active) setSocketStatus(res?.pong ? 'connected (pong ok)' : 'connected');
      });
    };
    const onDisconnect = () => {
      if (active) setSocketStatus('disconnected');
    };
    const onError = () => {
      if (active) setSocketStatus('error');
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onError);
    socket.connect();

    return () => {
      active = false;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onError);
      socket.disconnect();
    };
  }, []);

  const navigate = (nextPath) => {
    const normalized = normalizePath(nextPath);
    if (normalized !== window.location.pathname) {
      window.history.pushState({}, '', normalized);
    }
    setRoute(normalized);
  };

  const connectionBadge = getConnectionBadge(health, healthError, socketStatus);
  const currentRoute = ROUTES[route];

  return (
    <div className="app-shell">
      <Navbar
        activeRoute={route}
        onNavigate={navigate}
        connectionBadge={connectionBadge}
      />

      <main className="main-content">
        {route === '/' ? (
          <LobbyPage
            selectedControl={selectedControl}
            onSelectControl={setSelectedControl}
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
          />
        ) : route === '/game' ? (
          <GameRoomPage
            selectedControl={selectedControl}
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
            onBackToLobby={() => navigate('/')}
          />
        ) : (
          <PlaceholderPage
            route={route}
            title={currentRoute.title}
            description={currentRoute.description}
            onBackToLobby={() => navigate('/')}
          />
        )}
      </main>

      <footer className="footer-bar">
        Chess Arena · Frontend Shell &amp; Lobby
      </footer>
    </div>
  );
}
