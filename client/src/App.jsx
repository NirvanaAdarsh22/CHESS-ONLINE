import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { socket } from './lib/socket.js';

// Foundation page: shows that the client can reach the API and the socket server.
// Replace with real routes/pages as features are built.
export default function App() {
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [socketStatus, setSocketStatus] = useState('connecting');

  useEffect(() => {
    api('/health').then(setHealth).catch((err) => setHealthError(err.message));

    const onConnect = () => {
      socket.emit('ping:test', (res) => setSocketStatus(res?.pong ? 'connected (pong ok)' : 'connected'));
    };
    const onDisconnect = () => setSocketStatus('disconnected');
    const onError = () => setSocketStatus('error');

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onError);
    socket.connect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onError);
      socket.disconnect();
    };
  }, []);

  return (
    <main className="container">
      <h1>Chess Arena</h1>
      <p>Project foundation: connection check</p>
      <ul className="status">
        <li>
          API: {health ? health.status : healthError ? `error: ${healthError}` : 'checking...'}
        </li>
        <li>Database: {health ? health.db : '-'}</li>
        <li>Socket: {socketStatus}</li>
      </ul>
    </main>
  );
}
