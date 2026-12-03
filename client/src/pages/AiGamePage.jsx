import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { ChessPiece } from '../components/ChessPiece.jsx';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

const TIME_CONTROLS = ['1+0', '3+2', '5+0', '10+0'];

const PROMOTION_OPTIONS = [
  { type: 'q', label: 'Queen' },
  { type: 'r', label: 'Rook' },
  { type: 'b', label: 'Bishop' },
  { type: 'n', label: 'Knight' },
];

function buildBoardMap(chess) {
  const board = {};
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell) board[cell.square] = { color: cell.color, type: cell.type };
    }
  }
  return board;
}

function findCheckSquare(chess) {
  if (!chess.isCheck()) return null;
  const turn = chess.turn();
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell && cell.type === 'k' && cell.color === turn) return cell.square;
    }
  }
  return null;
}

function getGameOverText(chess) {
  if (!chess.isGameOver()) return '';
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'Black' : 'White';
    return `Checkmate! ${winner} wins.`;
  }
  if (chess.isStalemate()) return 'Stalemate! Draw (½-½).';
  if (chess.isThreefoldRepetition()) return 'Draw by threefold repetition (½-½).';
  if (chess.isInsufficientMaterial()) return 'Draw by insufficient material (½-½).';
  if (chess.isDrawByFiftyMoves()) return 'Draw by fifty-move rule (½-½).';
  return 'Game drawn (½-½).';
}

export function AiGamePage({ onBackToLobby }) {
  const chessRef = useRef(null);
  if (!chessRef.current) {
    chessRef.current = new Chess();
  }
  const workerRef = useRef(null);

  const [level, setLevel] = useState(3);
  const [playerColor, setPlayerColor] = useState('w');
  const [timeControl, setTimeControl] = useState('5+0');
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [workerError, setWorkerError] = useState('');
  const [version, setVersion] = useState(0);

  const chess = chessRef.current;
  const board = useMemo(() => buildBoardMap(chess), [chess, version]);
  const history = useMemo(() => chess.history({ verbose: true }), [chess, version]);
  const lastMove = history.length > 0 ? history[history.length - 1] : null;
  const checkSquare = useMemo(() => findCheckSquare(chess), [chess, version]);
  const gameOverText = useMemo(() => getGameOverText(chess), [chess, version]);
  const turn = chess.turn();
  const isPlayerTurn = !gameOverText && turn === playerColor;

  useEffect(() => {
    const worker = new Worker(new URL('../workers/ai.worker.js', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const { move, error } = event.data ?? {};
      setAiThinking(false);
      if (error) {
        setWorkerError(error);
        return;
      }
      if (move && !chessRef.current.isGameOver()) {
        try {
          chessRef.current.move(move);
          setVersion((v) => v + 1);
        } catch {
          setWorkerError('AI worker returned an invalid move.');
        }
      }
    };

    worker.onerror = () => {
      setAiThinking(false);
      setWorkerError('Web Worker failed to respond.');
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (gameOverText || turn === playerColor || !workerRef.current) {
      return;
    }
    setAiThinking(true);
    setWorkerError('');
    workerRef.current.postMessage({ fen: chess.fen(), level });
  }, [turn, playerColor, gameOverText, version, level, chess]);

  const destinationSquares = useMemo(() => {
    const targets = new Set();
    if (!selectedSquare || !isPlayerTurn || aiThinking || pendingPromotion) return targets;
    for (const move of chess.moves({ square: selectedSquare, verbose: true })) {
      targets.add(move.to);
    }
    return targets;
  }, [selectedSquare, isPlayerTurn, aiThinking, pendingPromotion, chess, version]);

  const startNewAiGame = (nextColor = playerColor) => {
    chessRef.current.reset();
    setPlayerColor(nextColor);
    setSelectedSquare(null);
    setPendingPromotion(null);
    setAiThinking(false);
    setWorkerError('');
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
      chess.move({ from: selectedSquare, to: square });
      setSelectedSquare(null);
      setVersion((v) => v + 1);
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
    chess.move({
      from: pendingPromotion.from,
      to: pendingPromotion.to,
      promotion: type,
    });
    setPendingPromotion(null);
    setSelectedSquare(null);
    setVersion((v) => v + 1);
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
              <p className="eyebrow">Play vs AI · Unrated</p>
              <h1 className="game-title">AI Practice Board</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <IntegrationNotice
            title="Web Worker Fallback Active (Stockfish Pending)"
            endpoint="POST /api/v1/games/ai & POST /api/v1/games/ai/:id/moves"
            details="Opponent moves run off the main thread in a Web Worker using chess.js. Stockfish WASM and backend AI game persistence are not installed/connected yet."
          />

          <div className="form-stack">
            <label className="field-label" htmlFor="ai-level-slider">
              AI Level: <strong>{level} / 8</strong>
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

          {(aiThinking || gameOverText || workerError) && (
            <div
              className={`game-status-banner${gameOverText ? ' is-gameover' : workerError ? ' is-check' : ''}`}
              role="status"
            >
              {workerError || gameOverText || 'AI thinking in Web Worker...'}
            </div>
          )}

          <div className="shell-actions">
            <button
              type="button"
              className="primary-btn"
              onClick={() => startNewAiGame(playerColor)}
            >
              Reset AI Game ({timeControl})
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
