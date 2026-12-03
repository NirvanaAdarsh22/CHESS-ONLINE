import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from './ChessBoard.jsx';
import { ChessPiece } from './ChessPiece.jsx';
import { PlayerPanel } from './PlayerPanel.jsx';
import { api } from '../lib/api.js';
import { emitWithAck, socket } from '../lib/socket.js';
import { boardMapFromChess, findCheckSquare } from '../lib/chessHelpers.js';

const PROMOTION_OPTIONS = [
  { type: 'q', label: 'Queen' },
  { type: 'r', label: 'Rook' },
  { type: 'b', label: 'Bishop' },
  { type: 'n', label: 'Knight' },
];

function formatClockMs(ms) {
  const clamped = Math.max(0, ms ?? 0);
  if (clamped < 10000) {
    return (clamped / 1000).toFixed(1);
  }
  const totalSec = Math.ceil(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function pairMoves(moves) {
  const rows = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push({
      moveNumber: Math.floor(i / 2) + 1,
      white: moves[i]?.san ?? '',
      black: moves[i + 1]?.san ?? '',
    });
  }
  return rows;
}

function extractCapturesFromHistory(chess) {
  const capturedByWhite = [];
  const capturedByBlack = [];
  for (const move of chess.history({ verbose: true })) {
    if (!move.captured) continue;
    const piece = { type: move.captured, color: move.color === 'w' ? 'b' : 'w' };
    if (move.color === 'w') capturedByWhite.push(piece);
    else capturedByBlack.push(piece);
  }
  return { capturedByWhite, capturedByBlack };
}

export function LiveGameView({ gameId, spectatorOnly = false, onBackToLobby, onNavigate }) {
  const [game, setGame] = useState(null);
  const [loading, setLoading] = useState(true);
  const [joinError, setJoinError] = useState('');
  const [actionError, setActionError] = useState('');
  const [orientation, setOrientation] = useState('white');
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [chatMuted, setChatMuted] = useState(false);
  const [chatError, setChatError] = useState('');
  const [reportNotice, setReportNotice] = useState('');
  const orientationInitializedRef = useRef(false);
  const moveNoRef = useRef(0);

  const applySnapshot = useCallback((snapshot) => {
    if (!snapshot) return;
    moveNoRef.current = snapshot.moveNo ?? 0;
    setGame(snapshot);
    setLoading(false);
    setJoinError('');
    setSelectedSquare(null);
    setPendingPromotion(null);
    if (!orientationInitializedRef.current) {
      orientationInitializedRef.current = true;
      setOrientation(snapshot.role === 'b' ? 'black' : 'white');
    }
  }, []);

  const joinOrSync = useCallback(
    async (eventName = 'game:join') => {
      const res = await emitWithAck(eventName, { gameId });
      if (res.success && res.data) {
        applySnapshot(res.data);
      } else {
        setLoading(false);
        setJoinError(res.error?.message || `Could not join game ${gameId}`);
      }
    },
    [gameId, applySnapshot],
  );

  useEffect(() => {
    orientationInitializedRef.current = false;
    setLoading(true);
    setJoinError('');
    setActionError('');

    if (socket.connected) {
      joinOrSync('game:join');
      emitWithAck('chat:history', { gameId }).then((res) => {
        if (res.success && Array.isArray(res.data?.messages)) {
          setChatMessages(res.data.messages);
        }
      });
    }

    const onConnect = () => {
      joinOrSync('game:join');
      emitWithAck('chat:history', { gameId }).then((res) => {
        if (res.success && Array.isArray(res.data?.messages)) {
          setChatMessages(res.data.messages);
        }
      });
    };

    const onGameState = (snapshot) => {
      if (snapshot?.gameId === gameId) applySnapshot(snapshot);
    };

    const onGameMoved = (payload) => {
      if (payload?.gameId !== gameId) return;
      if (payload.moveNo !== moveNoRef.current + 1) {
        joinOrSync('game:sync');
        return;
      }
      moveNoRef.current = payload.moveNo;
      setGame((prev) => {
        if (!prev) return prev;
        const nextMoves = [
          ...(prev.moves ?? []),
          {
            san: payload.san,
            uci: payload.uci,
            by: payload.turn === 'w' ? 'b' : 'w',
            timeLeftMs: payload.clocks?.[payload.turn === 'w' ? 'b' : 'w'] ?? null,
            at: payload.serverTs,
          },
        ];
        const moverColor = payload.turn === 'w' ? 'b' : 'w';
        return {
          ...prev,
          fen: payload.fen,
          turn: payload.turn,
          moveNo: payload.moveNo,
          moves: nextMoves,
          clocks: payload.clocks ?? prev.clocks,
          clockRunning: prev.status === 'ACTIVE' ? payload.turn : null,
          serverTs: payload.serverTs,
          drawOffer: prev.drawOffer && prev.drawOffer !== moverColor ? null : prev.drawOffer,
        };
      });
      setSelectedSquare(null);
      setPendingPromotion(null);
      setActionError('');
    };

    const onDrawOffered = (payload) => {
      if (payload?.gameId !== gameId) return;
      setGame((prev) => (prev ? { ...prev, drawOffer: payload.by } : prev));
    };

    const onOpponentStatus = (payload) => {
      if (payload?.gameId !== gameId) return;
      setGame((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          presence: {
            ...(prev.presence ?? {}),
            [payload.colour]: {
              connected: payload.connected,
              since: payload.since,
              claimableAt: payload.claimableAt ?? null,
            },
          },
        };
      });
    };

    const onGameOver = (payload) => {
      if (payload?.gameId !== gameId) return;
      setGame((prev) =>
        prev
          ? {
              ...prev,
              status: payload.status,
              result: payload.result,
              endReason: payload.reason,
              ratingDelta: payload.ratingDelta ?? null,
              clocks: payload.clocks ?? prev.clocks,
              clockRunning: null,
              drawOffer: null,
              serverTs: payload.serverTs,
            }
          : prev,
      );
      setSelectedSquare(null);
      setPendingPromotion(null);
    };

    const onGameError = (err) => {
      setActionError(err?.message || 'Game error');
    };

    const onChatMessage = (msg) => {
      if (msg?.gameId !== gameId) return;
      setChatMessages((prev) => [...prev, msg]);
    };

    socket.on('connect', onConnect);
    socket.on('game:state', onGameState);
    socket.on('game:moved', onGameMoved);
    socket.on('game:draw-offered', onDrawOffered);
    socket.on('opponent:status', onOpponentStatus);
    socket.on('game:over', onGameOver);
    socket.on('game:error', onGameError);
    socket.on('chat:message', onChatMessage);

    return () => {
      socket.off('connect', onConnect);
      socket.off('game:state', onGameState);
      socket.off('game:moved', onGameMoved);
      socket.off('game:draw-offered', onDrawOffered);
      socket.off('opponent:status', onOpponentStatus);
      socket.off('game:over', onGameOver);
      socket.off('game:error', onGameError);
      socket.off('chat:message', onChatMessage);
      if (socket.connected) {
        socket.emit('game:leave', { gameId });
      }
    };
  }, [gameId, joinOrSync, applySnapshot]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 100);
    return () => window.clearInterval(id);
  }, []);

  const chess = useMemo(() => {
    if (!game) return new Chess();
    try {
      const c = game.initialFen ? new Chess(game.initialFen) : new Chess();
      for (const m of game.moves ?? []) {
        const uci = String(m.uci ?? '');
        c.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          ...(uci[4] ? { promotion: uci[4] } : {}),
        });
      }
      return c;
    } catch {
      return new Chess(game.fen);
    }
  }, [game]);

  const board = useMemo(() => boardMapFromChess(chess), [chess]);
  const checkSquare = useMemo(() => findCheckSquare(chess), [chess]);
  const { capturedByWhite, capturedByBlack } = useMemo(
    () => extractCapturesFromHistory(chess),
    [chess],
  );

  const isSpectator = spectatorOnly || !game || game.role === 'spectator';
  const isActive = game?.status === 'ACTIVE';
  const isMyTurn = !isSpectator && isActive && game?.turn === game?.role;
  const lastUci = game?.moves?.[game.moves.length - 1]?.uci;
  const lastMove = lastUci ? { from: lastUci.slice(0, 2), to: lastUci.slice(2, 4) } : null;

  const destinationSquares = useMemo(() => {
    const targets = new Set();
    if (!selectedSquare || !isMyTurn || pendingPromotion) return targets;
    for (const move of chess.moves({ square: selectedSquare, verbose: true })) {
      targets.add(move.to);
    }
    return targets;
  }, [chess, selectedSquare, isMyTurn, pendingPromotion]);

  const sendMove = async (from, to, promotion) => {
    const uci = `${from}${to}`;
    const res = await emitWithAck('game:move', {
      gameId,
      uci,
      ...(promotion ? { promotion } : {}),
      moveNo: game.moveNo,
    });

    if (!res.success && res.error) {
      if (res.error.code === 'PROMOTION_REQUIRED') {
        setPendingPromotion({ from, to, color: game.role });
        return;
      }
      setActionError(res.error.message || res.error.code);
      if (res.error.code === 'STALE_MOVE' || res.error.code === 'NOT_YOUR_TURN') {
        joinOrSync('game:sync');
      }
    }
  };

  const handleSquareClick = (square) => {
    if (!isMyTurn || pendingPromotion) return;
    const clickedPiece = board[square];

    if (!selectedSquare) {
      if (clickedPiece && clickedPiece.color === game.role) {
        setSelectedSquare(square);
      }
      return;
    }

    if (selectedSquare === square) {
      setSelectedSquare(null);
      return;
    }

    const matchingMoves = chess
      .moves({ square: selectedSquare, verbose: true })
      .filter((m) => m.to === square);

    if (matchingMoves.length > 0) {
      if (matchingMoves.some((m) => m.promotion)) {
        setPendingPromotion({ from: selectedSquare, to: square, color: game.role });
        return;
      }
      const from = selectedSquare;
      setSelectedSquare(null);
      sendMove(from, square);
      return;
    }

    if (clickedPiece && clickedPiece.color === game.role) {
      setSelectedSquare(square);
      return;
    }
    setSelectedSquare(null);
  };

  const runGameAction = async (event) => {
    setActionError('');
    const res = await emitWithAck(event, { gameId });
    if (!res.success && res.error) {
      setActionError(res.error.message || res.error.code);
    }
  };

  if (loading) {
    return (
      <section className="panel shell-card" role="status">
        <h1 className="page-title">Connecting to Game {gameId}...</h1>
        <p className="page-subtitle">Joining room and syncing board state from server.</p>
      </section>
    );
  }

  if (joinError || !game) {
    return (
      <section className="panel shell-card">
        <h1 className="page-title">Game Unavailable</h1>
        <p className="page-subtitle">{joinError || 'Game not found.'}</p>
        <div className="shell-actions">
          <button type="button" className="secondary-btn" onClick={() => joinOrSync('game:join')}>
            Retry Join
          </button>
          <button type="button" className="secondary-btn" onClick={onBackToLobby}>
            Back to Lobby
          </button>
        </div>
      </section>
    );
  }

  const elapsed = game.clockRunning && game.serverTs ? Math.max(0, nowMs - game.serverTs) : 0;
  const wMs = game.clocks
    ? game.clockRunning === 'w'
      ? game.clocks.w - elapsed
      : game.clocks.w
    : 0;
  const bMs = game.clocks
    ? game.clockRunning === 'b'
      ? game.clocks.b - elapsed
      : game.clocks.b
    : 0;
  const incLabel = game.timeControl ? `+${Math.round(game.timeControl.incMs / 1000)}s` : '';

  const opponentColor = game.role === 'w' ? 'b' : 'w';
  const opponentPresence = game.presence?.[opponentColor];
  const claimCountdownSec =
    opponentPresence && !opponentPresence.connected && opponentPresence.claimableAt
      ? Math.max(0, Math.ceil((opponentPresence.claimableAt - nowMs) / 1000))
      : null;
  const canClaimWin =
    !isSpectator &&
    isActive &&
    opponentPresence &&
    !opponentPresence.connected &&
    opponentPresence.claimableAt &&
    nowMs >= opponentPresence.claimableAt;

  const whitePanel = (
    <PlayerPanel
      color="w"
      username={game.players?.w ? `Player (${game.players.w.slice(0, 6)})` : 'White'}
      rating={game.ratingDelta?.w != null ? `Δ ${game.ratingDelta.w >= 0 ? `+${game.ratingDelta.w}` : game.ratingDelta.w}` : 'Live'}
      capturedPieces={capturedByWhite}
      clockDisplay={game.clocks ? formatClockMs(wMs) : '--:--'}
      incrementLabel={incLabel}
      isActiveTurn={isActive && game.turn === 'w'}
    />
  );

  const blackPanel = (
    <PlayerPanel
      color="b"
      username={game.players?.b ? `Player (${game.players.b.slice(0, 6)})` : 'Black'}
      rating={game.ratingDelta?.b != null ? `Δ ${game.ratingDelta.b >= 0 ? `+${game.ratingDelta.b}` : game.ratingDelta.b}` : 'Live'}
      capturedPieces={capturedByBlack}
      clockDisplay={game.clocks ? formatClockMs(bMs) : '--:--'}
      incrementLabel={incLabel}
      isActiveTurn={isActive && game.turn === 'b'}
    />
  );

  const moveRows = pairMoves(game.moves ?? []);
  const incomingDrawOffer = !isSpectator && isActive && game.drawOffer && game.drawOffer !== game.role;

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Live chessboard">
        {orientation === 'white' ? blackPanel : whitePanel}

        <div className="board-frame">
          <ChessBoard
            board={board}
            orientation={orientation}
            selectedSquare={selectedSquare}
            destinationSquares={destinationSquares}
            lastMove={lastMove}
            checkSquare={checkSquare}
            onSquareClick={handleSquareClick}
          />

          {pendingPromotion && (
            <div className="promotion-overlay">
              <div className="promotion-dialog" role="dialog" aria-modal="true">
                <p className="promotion-title">Choose Promotion Piece</p>
                <div className="promotion-choices">
                  {PROMOTION_OPTIONS.map((opt) => (
                    <button
                      key={opt.type}
                      type="button"
                      className="promotion-btn"
                      onClick={() => {
                        const { from, to } = pendingPromotion;
                        setPendingPromotion(null);
                        setSelectedSquare(null);
                        sendMove(from, to, opt.type);
                      }}
                    >
                      <ChessPiece
                        piece={{ color: pendingPromotion.color, type: opt.type }}
                        size={36}
                      />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    setPendingPromotion(null);
                    setSelectedSquare(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {orientation === 'white' ? whitePanel : blackPanel}
      </section>

      <aside className="game-sidebar">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">
                {isSpectator ? 'Spectating Live Game' : `Live Match · You are ${game.role === 'w' ? 'White' : 'Black'}`}
              </p>
              <h1 className="game-title">Game #{gameId}</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <p className="game-demo-note">
            Viewers: <strong>{game.viewers ?? 0}</strong> · Status: <strong>{game.status}</strong>
          </p>

          {!isSpectator && isActive && opponentPresence && !opponentPresence.connected && (
            <div className="game-status-banner is-check" role="status">
              {canClaimWin
                ? 'Opponent disconnected beyond grace period — you can claim the win.'
                : `Opponent disconnected. Claim win available in ${claimCountdownSec}s.`}
            </div>
          )}

          {incomingDrawOffer && (
            <div className="game-status-banner" role="status">
              Opponent offered a draw. Accept draw or make a move to decline.
            </div>
          )}

          {game.status !== 'ACTIVE' && (
            <div className="game-status-banner is-gameover" role="status">
              Game {game.status}: {game.result ?? 'Aborted'} ({game.endReason})
              {game.ratingDelta && (
                <span>
                  {' '}
                  · Rating Δ W: {game.ratingDelta.w >= 0 ? `+${game.ratingDelta.w}` : game.ratingDelta.w}, B:{' '}
                  {game.ratingDelta.b >= 0 ? `+${game.ratingDelta.b}` : game.ratingDelta.b}
                </span>
              )}
            </div>
          )}

          {actionError && (
            <div className="game-status-banner is-check" role="alert">
              {actionError}
            </div>
          )}

          <div className="game-controls-grid">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setOrientation((prev) => (prev === 'white' ? 'black' : 'white'))}
            >
              Flip Board
            </button>

            {!isSpectator && (
              <>
                {incomingDrawOffer ? (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => runGameAction('game:draw-accept')}
                  >
                    Accept Draw
                  </button>
                ) : (
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={!isActive || game.drawOffer === game.role}
                    onClick={() => runGameAction('game:draw-offer')}
                  >
                    {game.drawOffer === game.role ? 'Draw Offered' : 'Offer Draw'}
                  </button>
                )}

                {game.moveNo < 2 ? (
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={!isActive}
                    onClick={() => runGameAction('game:abort')}
                  >
                    Abort Game
                  </button>
                ) : (
                  <button
                    type="button"
                    className="danger-btn"
                    disabled={!isActive}
                    onClick={() => runGameAction('game:resign')}
                  >
                    Resign
                  </button>
                )}

                {canClaimWin && (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ gridColumn: '1 / -1' }}
                    onClick={() => runGameAction('game:claim-win')}
                  >
                    Claim Win (Opponent Abandoned)
                  </button>
                )}

                {game.status === 'FINISHED' && onNavigate && (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ gridColumn: '1 / -1' }}
                    onClick={() => onNavigate(`/review/${gameId}`)}
                  >
                    Review Game with Stockfish
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="live-moves-heading">
          <div className="move-history-header">
            <h2 id="live-moves-heading" className="section-title">
              Move History
            </h2>
            <span className="move-badge">{game.moveNo} plies</span>
          </div>
          <div className="move-history-scroll" tabIndex={0}>
            {moveRows.length === 0 ? (
              <p className="move-empty">Waiting for White&apos;s first move.</p>
            ) : (
              <table className="move-table">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">White</th>
                    <th scope="col">Black</th>
                  </tr>
                </thead>
                <tbody>
                  {moveRows.map((row) => (
                    <tr key={row.moveNumber}>
                      <td className="move-num">{row.moveNumber}.</td>
                      <td className="move-san">{row.white}</td>
                      <td className="move-san">{row.black || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {!isSpectator && (
          <section className="panel" aria-labelledby="live-chat-heading">
            <div className="move-history-header">
              <h2 id="live-chat-heading" className="section-title">
                Game Chat
              </h2>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setChatMuted((m) => !m)}
              >
                {chatMuted ? 'Unmute' : 'Mute'}
              </button>
            </div>
            {chatMuted ? (
              <p className="sim-note">Chat is muted.</p>
            ) : (
              <>
                <div className="move-history-scroll" style={{ maxHeight: '130px' }}>
                  {chatMessages.length === 0 ? (
                    <p className="move-empty">No messages yet.</p>
                  ) : (
                    chatMessages.map((m, idx) => (
                      <div key={idx} style={{ fontSize: '0.84rem', marginBottom: '0.25rem' }}>
                        <strong>{m.username || 'Player'}:</strong> {m.text}
                      </div>
                    ))
                  )}
                </div>
                {chatError && <p className="field-error">{chatError}</p>}
                <form
                  className="password-row"
                  style={{ marginTop: '0.5rem' }}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const text = chatInput.trim();
                    if (!text) return;
                    setChatError('');
                    const res = await emitWithAck('chat:message', { gameId, text });
                    if (!res.success) {
                      setChatError(res.error?.message || 'Failed to send message.');
                    } else {
                      setChatInput('');
                    }
                  }}
                >
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Send message..."
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                  />
                  <button type="submit" className="secondary-btn">
                    Send
                  </button>
                </form>
              </>
            )}

            {game.status === 'FINISHED' && (
              <div style={{ marginTop: '0.75rem' }}>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={async () => {
                    setReportNotice('');
                    try {
                      await api('/v1/reports', {
                        method: 'POST',
                        body: JSON.stringify({ gameId, reason: 'Suspicious play / misconduct reported from game room' }),
                      });
                      setReportNotice('Report submitted for admin review.');
                    } catch (err) {
                      setReportNotice(err.message || 'Could not submit report.');
                    }
                  }}
                >
                  Report Opponent
                </button>
                {reportNotice && <p className="sim-note">{reportNotice}</p>}
              </div>
            )}
          </section>
        )}
      </aside>
    </div>
  );
}
