import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { socket } from './lib/socket.js';
import { Navbar } from './components/Navbar.jsx';
import { LobbyPage } from './pages/LobbyPage.jsx';
import { GameRoomPage } from './pages/GameRoomPage.jsx';
import { AiGamePage } from './pages/AiGamePage.jsx';
import { ReviewPage } from './pages/ReviewPage.jsx';
import { WatchPage } from './pages/WatchPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { LeaderboardPage } from './pages/LeaderboardPage.jsx';
import { ChallengePage } from './pages/ChallengePage.jsx';
import { AuthPage } from './pages/AuthPage.jsx';
import { AdminPage } from './pages/AdminPage.jsx';
import { DevStockfishPage } from './pages/DevStockfishPage.jsx';

const STATIC_ROUTES = new Set([
  '/',
  '/game',
  '/ai',
  '/review',
  '/watch',
  '/profile',
  '/leaderboard',
  '/challenge',
  '/login',
  '/signup',
  '/register',
  '/admin',
  '/dev',
]);

function normalizePath(pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (clean === '/register') return '/signup';
  if (STATIC_ROUTES.has(clean)) return clean;
  if (clean.startsWith('/game/')) return '/game';
  if (clean.startsWith('/review/')) return '/review';
  if (clean.startsWith('/watch/')) return '/watch';
  if (clean.startsWith('/u/')) return '/profile';
  return '/';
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
    const onError = (err) => {
      if (active) {
        setSocketStatus(err?.data?.code === 'UNAUTHORIZED' ? 'unauthorized' : 'error');
      }
    };

    const token = localStorage.getItem('token');
    if (token) {
      socket.auth = { token };
    }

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
  const goToLobby = () => navigate('/');

  const renderPage = () => {
    switch (route) {
      case '/game':
        return (
          <GameRoomPage
            selectedControl={selectedControl}
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
            onBackToLobby={goToLobby}
          />
        );
      case '/ai':
        return <AiGamePage onBackToLobby={goToLobby} />;
      case '/review':
        return <ReviewPage onBackToLobby={goToLobby} />;
      case '/watch':
        return <WatchPage onBackToLobby={goToLobby} />;
      case '/profile':
        return <ProfilePage onBackToLobby={goToLobby} onNavigate={navigate} />;
      case '/leaderboard':
        return <LeaderboardPage onBackToLobby={goToLobby} />;
      case '/challenge':
        return <ChallengePage onBackToLobby={goToLobby} />;
      case '/login':
        return <AuthPage mode="login" onNavigate={navigate} onBackToLobby={goToLobby} />;
      case '/signup':
        return <AuthPage mode="signup" onNavigate={navigate} onBackToLobby={goToLobby} />;
      case '/admin':
        return <AdminPage onBackToLobby={goToLobby} />;
      case '/dev':
        return (
          <DevStockfishPage
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
          />
        );
      default:
        return (
          <LobbyPage
            selectedControl={selectedControl}
            onSelectControl={setSelectedControl}
            onNavigate={navigate}
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
          />
        );
    }
  };

  return (
    <div className="app-shell">
      <Navbar
        activeRoute={route}
        onNavigate={navigate}
        connectionBadge={connectionBadge}
      />

      <main className="main-content">{renderPage()}</main>

      <footer className="footer-bar">
        Chess Arena · Frontend Experience
      </footer>
    </div>
  );
}
