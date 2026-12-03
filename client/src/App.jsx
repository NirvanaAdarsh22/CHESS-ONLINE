import { useEffect, useState } from 'react';
import { api } from './lib/api.js';
import { socket } from './lib/socket.js';
import { stockfish } from './lib/stockfish.js';

const DEFAULT_TEST_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

// Foundation page: shows that the client can reach the API, socket, and Stockfish worker.
// Replace with real routes/pages as features are built.
export default function App() {
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [socketStatus, setSocketStatus] = useState('connecting');

  const [engineStatus, setEngineStatus] = useState(stockfish.status);
  const [engineError, setEngineError] = useState('');
  const [fen, setFen] = useState(DEFAULT_TEST_FEN);
  const [depth, setDepth] = useState(12);
  const [liveInfo, setLiveInfo] = useState(null);
  const [engineResult, setEngineResult] = useState(null);
  const [uiClicks, setUiClicks] = useState(0);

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

    const unsubscribeEngine = stockfish.onStatusChange((status, err) => {
      setEngineStatus(status);
      if (err) setEngineError(err);
    });

    stockfish.init().catch((err) => {
      setEngineError(err.message);
    });

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onError);
      socket.disconnect();
      unsubscribeEngine();
    };
  }, []);

  async function handleAnalyze() {
    setEngineError('');
    setEngineResult(null);
    setLiveInfo(null);
    try {
      const result = await stockfish.getBestMove(fen, {
        depth: Number(depth) || 12,
        onInfo: (info) => setLiveInfo(info),
      });
      setEngineResult(result);
    } catch (err) {
      setEngineError(err.message);
    }
  }

  function handleStop() {
    stockfish.stop().catch((err) => setEngineError(err.message));
  }

  const formatScore = (score) => {
    if (!score) return '-';
    if (score.type === 'mate') return `#${score.value}`;
    return `${(score.value / 100).toFixed(2)} pawns`;
  };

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
        <li>Stockfish worker: {engineStatus}</li>
      </ul>

      <section className="engine-check">
        <h2>Stockfish Worker Check</h2>
        <label className="field">
          <span>FEN</span>
          <input
            type="text"
            value={fen}
            onChange={(e) => setFen(e.target.value)}
            aria-label="Test FEN"
          />
        </label>
        <div className="controls">
          <label className="depth-field">
            <span>Depth</span>
            <input
              type="number"
              min={1}
              max={18}
              value={depth}
              onChange={(e) => setDepth(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            onClick={handleAnalyze}
            disabled={engineStatus === 'loading' || engineStatus === 'thinking'}
          >
            {engineStatus === 'thinking' ? 'Thinking...' : 'Get Best Move'}
          </button>
          <button
            type="button"
            onClick={handleStop}
            disabled={engineStatus !== 'thinking'}
          >
            Stop
          </button>
          <button type="button" onClick={() => setUiClicks((c) => c + 1)}>
            UI Check ({uiClicks})
          </button>
        </div>

        {engineError && <p className="error-text">Error: {engineError}</p>}

        {engineStatus === 'thinking' && liveInfo && (
          <p className="muted">
            Searching depth {liveInfo.depth ?? '-'} · eval {formatScore(liveInfo.score)}
          </p>
        )}

        {engineResult && (
          <ul className="status">
            <li>Best move: {engineResult.bestMove ?? '(none)'}</li>
            <li>Ponder: {engineResult.ponder ?? '-'}</li>
            <li>Evaluation (side to move): {formatScore(engineResult.evaluation)}</li>
            <li>Depth: {engineResult.depth ?? '-'}</li>
            <li>PV: {engineResult.pv?.join(' ') || '-'}</li>
          </ul>
        )}
      </section>
    </main>
  );
}
