import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { ChessPiece } from '../components/ChessPiece.jsx';
import { api } from '../lib/api.js';
import { AI_LEVELS, getMoveForLevel } from '../lib/aiLevels.js';
import { stockfish } from '../lib/stockfish.js';
import {
  boardMapFromChess,
  describeGameOver,
  findCheckSquare,
} from '../lib/chessHelpers.js';

const TIME_CONTROLS = ['1+0', '3+2', '5+0', '10+0'];

const PROMOTION_OPTIONS = [
  { type: 'q', label: 'Queen' },
  { type: 'r', label: 'Rook' },
  { type: 'b', label: 'Bishop' },
  { type: 'n', label: 'Knight' },
];

function parseUci(uci) {
  if (typeof uci !== 'string' || uci.length < 4) return null;
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length >= 5 ? uci[4] : undefined,
  };
}

export function AiGamePage({ currentUser, onBackToLobby, onNavigate }) {
  const chessRef = useRef(null);
  if (!chessRef.current) {
    chessRef.current = new Chess();
  }

  const sessionIdRef = useRef(1);
  const persistedGameIdRef = useRef(null);
  const persistChainRef = useRef(Promise.resolve());

  const [level, setLevel] = useState(3);
  const [playerColor, setPlayerColor] = useState('w');
  const [timeControl, setTimeControl] = useState('5+0');
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [engineError, setEngineError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [persistedGameId, setPersistedGameId] = useState(null);
  const [version, setVersion] = useState(0);

  const chess = chessRef.current;
  const board = useMemo(() => boardMapFromChess(chess), [chess, version]);
  const history = useMemo(() => chess.history({ verbose: true }), [chess, version]);
  const lastMove = history.length > 0 ? history[history.length - 1] : null;
  const checkSquare = useMemo(() => findCheckSquare(chess), [chess, version]);
  const gameOverInfo = useMemo(() => describeGameOver(chess), [chess, version]);
  const gameOverText = gameOverInfo?.message ?? '';
  const turn = chess.turn();
  const isPlayerTurn = !gameOverText && turn === playerColor;
  const levelConfig = AI_LEVELS[level - 1] ?? AI_LEVELS[2];

  // Warm up Stockfish WASM worker once on mount and stop pending searches on unmount.
  useEffect(() => {
    let active = true;
    stockfish.init().catch((err) => {
      if (active) setEngineError(err.message || 'Stockfish initialization failed.');
    });

    return () => {
      active = false;
      stockfish.stop().catch(() => {});
    };
  }, []);

  const enqueuePersistMove = ({ uci, moveNo, actor, sessionId, colour, tc, aiLvl }) => {
    if (!currentUser) return;
    persistChainRef.current = persistChainRef.current
      .then(async () => {
        if (sessionIdRef.current !== sessionId) return;
        let gameId = persistedGameIdRef.current;
        if (!gameId) {
          const createRes = await api('/v1/games/ai', {
            method: 'POST',
            body: JSON.stringify({ level: aiLvl, colour, timeControl: tc }),
          });
          if (sessionIdRef.current !== sessionId) return;
          gameId = createRes.data?.game?.id ?? null;
          persistedGameIdRef.current = gameId;
          setPersistedGameId(gameId);
        }
        if (!gameId) return;

        await api(`/v1/games/ai/${gameId}/moves`, {
          method: 'POST',
          body: JSON.stringify({ uci, moveNo, actor }),
        });
      })
      .catch((err) => {
        if (sessionIdRef.current === sessionId) {
          setSaveError(err.message || 'Could not save AI move to server.');
        }
      });
  };

  useEffect(() => {
    if (gameOverText || turn === playerColor) {
      return undefined;
    }

    const activeSession = sessionIdRef.current;
    const controller = new AbortController();
    const fen = chessRef.current.fen();
    const currentPly = chessRef.current.history().length;

    setAiThinking(true);
    setEngineError('');

    getMoveForLevel(fen, level, {
      newGame: currentPly <= 1,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted || sessionIdRef.current !== activeSession) return;
        const parsed = parseUci(res?.bestMove);
        if (!parsed) {
          setEngineError('Stockfish did not return a move.');
          return;
        }
        const applied = chessRef.current.move(parsed);
        if (!applied) {
          setEngineError(`Stockfish returned an illegal move (${res.bestMove}).`);
          return;
        }
        const uci = `${applied.from}${applied.to}${applied.promotion ?? ''}`;
        enqueuePersistMove({
          uci,
          moveNo: currentPly,
          actor: 'AI',
          sessionId: activeSession,
          colour: playerColor,
          tc: timeControl,
          aiLvl: level,
        });
        setVersion((v) => v + 1);
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.code === 'ABORTED') return;
        if (sessionIdRef.current === activeSession) {
          setEngineError(err.message || 'Stockfish failed to compute a move.');
        }
      })
      .finally(() => {
        if (sessionIdRef.current === activeSession) {
          setAiThinking(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [turn, playerColor, gameOverText, version, level, timeControl]);

  const destinationSquares = useMemo(() => {
    const targets = new Set();
    if (!selectedSquare || !isPlayerTurn || aiThinking || pendingPromotion) return targets;
    for (const move of chess.moves({ square: selectedSquare, verbose: true })) {
      targets.add(move.to);
    }
    return targets;
  }, [selectedSquare, isPlayerTurn, aiThinking, pendingPromotion, chess, version]);

  const startNewAiGame = (nextColor = playerColor) => {
    sessionIdRef.current += 1;
    persistedGameIdRef.current = null;
    persistChainRef.current = Promise.resolve();
    stockfish.stop().catch(() => {});

    chessRef.current.reset();
    setPlayerColor(nextColor);
    setSelectedSquare(null);
    setPendingPromotion(null);
    setAiThinking(false);
    setEngineError('');
    setSaveError('');
    setPersistedGameId(null);
    setVersion((v) => v + 1);
  };

  const applyHumanMove = (moveObj) => {
    const moveNo = chess.history().length;
    const applied = chess.move(moveObj);
    if (!applied) return;

    const uci = `${applied.from}${applied.to}${applied.promotion ?? ''}`;
    enqueuePersistMove({
      uci,
      moveNo,
      actor: 'player',
      sessionId: sessionIdRef.current,
      colour: playerColor,
      tc: timeControl,
      aiLvl: level,
    });
    setSelectedSquare(null);
    setPendingPromotion(null);
    setVersion((v) => v + 1);
  };

  const handleSquareClick = (square) => {
    if (!isPlayerTurn || aiThinking || pendingPromotion) return;

    const clickedPiece = board[square];
    if (!selectedSquare) {
      if (clickedPiece && clickedPiece.color === playerColor) {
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
        setPendingPromotion({ from: selectedSquare, to: square, color: playerColor });
        return;
      }
      applyHumanMove({ from: selectedSquare, to: square });
      return;
    }

    if (clickedPiece && clickedPiece.color === playerColor) {
      setSelectedSquare(square);
      return;
    }
    setSelectedSquare(null);
  };

  const handlePromotionChoice = (type) => {
    if (!pendingPromotion) return;
    applyHumanMove({
      from: pendingPromotion.from,
      to: pendingPromotion.to,
      promotion: type,
    });
  };

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="AI Chess board">
        <div className="board-frame">
          <ChessBoard
            board={board}
            orientation={playerColor === 'w' ? 'white' : 'black'}
            selectedSquare={selectedSquare}
            destinationSquares={destinationSquares}
            lastMove={lastMove ? { from: lastMove.from, to: lastMove.to } : null}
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
                      onClick={() => handlePromotionChoice(opt.type)}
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
                  onClick={() => setPendingPromotion(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <aside className="game-sidebar">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">Play vs Stockfish WASM · Unrated</p>
              <h1 className="game-title">Play vs AI</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <div className="form-stack">
            <label className="field-label" htmlFor="ai-level-slider">
              AI Level: <strong>{level} / 8 ({levelConfig.name})</strong>
            </label>
            <input
              id="ai-level-slider"
              type="range"
              min="1"
              max="8"
              value={level}
              onChange={(e) => setLevel(Number(e.target.value))}
            />

            <div className="field-row">
              <div>
                <span className="field-label">Play as</span>
                <div className="mode-toggle" role="group" aria-label="AI player colour">
                  <button
                    type="button"
                    className={`mode-btn${playerColor === 'w' ? ' is-active' : ''}`}
                    onClick={() => startNewAiGame('w')}
                  >
                    White
                  </button>
                  <button
                    type="button"
                    className={`mode-btn${playerColor === 'b' ? ' is-active' : ''}`}
                    onClick={() => startNewAiGame('b')}
                  >
                    Black
                  </button>
                </div>
              </div>

              <div>
                <span className="field-label">Time Control</span>
                <div className="mode-toggle" role="group" aria-label="AI time control">
                  {TIME_CONTROLS.map((tc) => (
                    <button
                      key={tc}
                      type="button"
                      className={`mode-btn${timeControl === tc ? ' is-active' : ''}`}
                      onClick={() => setTimeControl(tc)}
                    >
                      {tc}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {(aiThinking || gameOverText || engineError || saveError) && (
            <div
              className={`game-status-banner${gameOverText ? ' is-gameover' : engineError || saveError ? ' is-check' : ''}`}
              role="status"
            >
              {engineError || saveError || gameOverText || `Stockfish (${levelConfig.name}) thinking...`}
            </div>
          )}

          <p className="sim-note">
            {currentUser
              ? persistedGameId
                ? `Saving moves to your account (Game ID: ${persistedGameId}).`
                : 'Signed in: this AI game will be saved once the first move is played.'
              : 'Guest mode: playing locally in browser. Sign in to save AI games for Review.'}
          </p>

          <div className="shell-actions">
            <button
              type="button"
              className="primary-btn"
              onClick={() => startNewAiGame(playerColor)}
            >
              Reset AI Game ({timeControl})
            </button>
            {gameOverText && persistedGameId && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => onNavigate?.(`/review/${persistedGameId}`)}
              >
                Review Game
              </button>
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}
