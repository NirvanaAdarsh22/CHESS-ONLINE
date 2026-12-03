import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { connectSocketWithAuth, reconnectSocketWithAuth, socket } from './lib/socket.js';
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
  '/admin',
  '/dev',
]);

function parseRoute(pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (clean === '/register') return { route: '/signup', param: null, fullPath: '/signup' };
  if (STATIC_ROUTES.has(clean)) return { route: clean, param: null, fullPath: clean };
  if (clean.startsWith('/game/')) {
    return { route: '/game', param: clean.slice(6), fullPath: clean };
  }
  if (clean.startsWith('/watch/')) {
    return { route: '/watch', param: clean.slice(7), fullPath: clean };
  }
  if (clean.startsWith('/review/')) {
    return { route: '/review', param: clean.slice(8), fullPath: clean };
  }
  if (clean.startsWith('/u/')) {
    return { route: '/profile', param: clean.slice(3), fullPath: clean };
  }
  if (clean.startsWith('/challenge/')) {
    return { route: '/challenge', param: clean.slice(11), fullPath: clean };
  }
  return { route: '/', param: null, fullPath: '/' };
}

function getConnectionBadge(health, healthError, socketStatus) {
  if (healthError || socketStatus === 'error' || socketStatus === 'unauthorized') {
    return { tone: 'red', label: socketStatus === 'unauthorized' ? 'Auth Required' : 'Offline' };
  }
  if (health?.status === 'ok' && socketStatus.startsWith('connected')) {
    return { tone: 'green', label: 'Connected' };
  }
  return { tone: 'amber', label: 'Connecting' };
}

export default function App() {
  const [locationState, setLocationState] = useState(() => parseRoute(window.location.pathname));
  const [selectedControl, setSelectedControl] = useState('3+2');
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [socketStatus, setSocketStatus] = useState('connecting');
  const [currentUser, setCurrentUser] = useState(null);

  useEffect(() => {
    const onPopState = () => setLocationState(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    const token = localStorage.getItem('token');
    if (token) {
      api('/v1/auth/me')
        .then((res) => {
          if (active && res?.data?.user) {
            setCurrentUser(res.data.user);
          }
        })
        .catch(() => {
          localStorage.removeItem('token');
          if (active) {
            setCurrentUser(null);
            reconnectSocketWithAuth();
          }
        });
    }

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
      if (!active) return;
      if (err?.data?.code === 'UNAUTHORIZED' || err?.data?.code === 'FORBIDDEN') {
        localStorage.removeItem('token');
        setCurrentUser(null);
        setSocketStatus('unauthorized');
        setLocationState(parseRoute('/login'));
        window.history.pushState({}, '', '/login');
      } else {
        setSocketStatus('error');
      }
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onError);
    connectSocketWithAuth();

    return () => {
      active = false;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onError);
      socket.disconnect();
    };
  }, []);

  const navigate = (nextPath) => {
    const parsed = parseRoute(nextPath);
    if (parsed.fullPath !== window.location.pathname) {
      window.history.pushState({}, '', parsed.fullPath);
    }
    setLocationState(parsed);
  };

  const connectionBadge = getConnectionBadge(health, healthError, socketStatus);
  const goToLobby = () => navigate('/');
  const handleLogout = () => {
    localStorage.removeItem('token');
    setCurrentUser(null);
    reconnectSocketWithAuth();
    navigate('/');
  };

  const renderPage = () => {
    switch (locationState.route) {
      case '/game':
        return (
          <GameRoomPage
            gameId={locationState.param}
            selectedControl={selectedControl}
            health={health}
            healthError={healthError}
            socketStatus={socketStatus}
            onBackToLobby={goToLobby}
            onNavigate={navigate}
          />
        );
      case '/ai':
        return (
          <AiGamePage
            currentUser={currentUser}
            onBackToLobby={goToLobby}
            onNavigate={navigate}
          />
        );
      case '/review':
        return (
          <ReviewPage
            gameId={locationState.param}
            currentUser={currentUser}
            onBackToLobby={goToLobby}
          />
        );
      case '/watch':
        return (
          <WatchPage
            gameId={locationState.param}
            onBackToLobby={goToLobby}
            onNavigate={navigate}
          />
        );
      case '/profile':
        return (
          <ProfilePage
            username={locationState.param}
            currentUser={currentUser}
            onBackToLobby={goToLobby}
            onNavigate={navigate}
          />
        );
      case '/leaderboard':
        return <LeaderboardPage onBackToLobby={goToLobby} onNavigate={navigate} />;
      case '/challenge':
        return (
          <ChallengePage
            token={locationState.param}
            currentUser={currentUser}
            onBackToLobby={goToLobby}
            onNavigate={navigate}
          />
        );
      case '/login':
        return (
          <AuthPage
            mode="login"
            onNavigate={navigate}
            onBackToLobby={goToLobby}
            onAuthSuccess={setCurrentUser}
          />
        );
      case '/signup':
        return (
          <AuthPage
            mode="signup"
            onNavigate={navigate}
            onBackToLobby={goToLobby}
            onAuthSuccess={setCurrentUser}
          />
        );
      case '/admin':
        return <AdminPage currentUser={currentUser} onBackToLobby={goToLobby} />;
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
        activeRoute={locationState.route}
        onNavigate={navigate}
        connectionBadge={connectionBadge}
        currentUser={currentUser}
        onLogout={handleLogout}
      />

      <main className="main-content">{renderPage()}</main>

      <footer className="footer-bar">
        Chess Arena · Frontend Experience
      </footer>
    </div>
  );
}
