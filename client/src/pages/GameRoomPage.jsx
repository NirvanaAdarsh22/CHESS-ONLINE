import { useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { ChessPiece } from '../components/ChessPiece.jsx';
import { PlayerPanel } from '../components/PlayerPanel.jsx';

const TIME_CONTROL_CLOCKS = {
  '1+0': { base: '01:00', inc: '+0s' },
  '3+2': { base: '03:00', inc: '+2s' },
  '5+0': { base: '05:00', inc: '+0s' },
  '10+0': { base: '10:00', inc: '+0s' },
};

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
      if (cell) {
        board[cell.square] = { color: cell.color, type: cell.type };
      }
    }
  }
  return board;
}

function findKingInCheckSquare(chess) {
  if (!chess.isCheck()) return null;
  const turn = chess.turn();
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell && cell.type === 'k' && cell.color === turn) {
        return cell.square;
      }
    }
  }
  return null;
}

function getGameOverState(chess) {
  if (!chess.isGameOver()) return null;

  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'Black' : 'White';
    const result = chess.turn() === 'w' ? '0-1' : '1-0';
    return {
      reason: 'CHECKMATE',
      result,
      message: `Checkmate! ${winner} wins (${result}).`,
    };
  }

  if (chess.isStalemate()) {
    return {
      reason: 'STALEMATE',
      result: '½-½',
      message: 'Stalemate! Draw (½-½).',
    };
  }

  if (chess.isThreefoldRepetition()) {
    return {
      reason: 'REPETITION',
      result: '½-½',
      message: 'Draw by threefold repetition (½-½).',
    };
  }

  if (chess.isInsufficientMaterial()) {
    return {
      reason: 'INSUFFICIENT',
      result: '½-½',
      message: 'Draw by insufficient material (½-½).',
    };
  }

  if (chess.isDrawByFiftyMoves()) {
    return {
      reason: 'FIFTY_MOVE',
      result: '½-½',
      message: 'Draw by fifty-move rule (½-½).',
    };
  }

  return {
    reason: 'DRAW',
    result: '½-½',
    message: 'Game drawn (½-½).',
  };
}

function extractCaptures(history) {
  const capturedByWhite = [];
  const capturedByBlack = [];

  for (const move of history) {
    if (!move.captured) continue;
    const capturedPiece = {
      type: move.captured,
      color: move.color === 'w' ? 'b' : 'w',
    };
    if (move.color === 'w') {
      capturedByWhite.push(capturedPiece);
    } else {
      capturedByBlack.push(capturedPiece);
    }
  }

  return { capturedByWhite, capturedByBlack };
}

function readSnapshot(chess) {
  const history = chess.history({ verbose: true });
  const latest = history[history.length - 1] ?? null;
  const { capturedByWhite, capturedByBlack } = extractCaptures(history);

  return {
    board: buildBoardMap(chess),
    turn: chess.turn(),
    history,
    lastMove: latest ? { from: latest.from, to: latest.to } : null,
    capturedByWhite,
    capturedByBlack,
    checkSquare: findKingInCheckSquare(chess),
    gameOver: getGameOverState(chess),
  };
}

function pairMoveHistory(history) {
  const rows = [];
  for (let i = 0; i < history.length; i += 2) {
    rows.push({
      moveNumber: Math.floor(i / 2) + 1,
      white: history[i]?.san ?? '',
      black: history[i + 1]?.san ?? '',
    });
  }
  return rows;
}

export function GameRoomPage({
  selectedControl = '3+2',
  health,
  healthError,
  socketStatus,
  onBackToLobby,
}) {
  const chessRef = useRef(null);
  if (!chessRef.current) {
    chessRef.current = new Chess();
  }

  const [gameState, setGameState] = useState(() => readSnapshot(chessRef.current));
  const [orientation, setOrientation] = useState('white');
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [demoNotice, setDemoNotice] = useState(null);

  const clockSpec = TIME_CONTROL_CLOCKS[selectedControl] ?? TIME_CONTROL_CLOCKS['3+2'];
  const startingClock = clockSpec.base;
  const incrementLabel = clockSpec.inc;
  const isBoardLocked = Boolean(gameState.gameOver || demoNotice?.ended || pendingPromotion);

  const destinationSquares = useMemo(() => {
    const targets = new Set();
    if (!selectedSquare || isBoardLocked) return targets;

    const legalMoves = chessRef.current.moves({
      square: selectedSquare,
      verbose: true,
    });
    for (const move of legalMoves) {
      targets.add(move.to);
    }
    return targets;
  }, [selectedSquare, isBoardLocked, gameState.history.length]);

  const syncFromChess = () => {
    setGameState(readSnapshot(chessRef.current));
  };

  const applyMove = (moveInput) => {
    try {
      const move = chessRef.current.move(moveInput);
      if (!move) return false;
      setSelectedSquare(null);
      setPendingPromotion(null);
      setDemoNotice(null);
      syncFromChess();
      return true;
    } catch {
      return false;
    }
  };

  const handleSquareClick = (square) => {
    if (isBoardLocked) return;

    const chess = chessRef.current;
    const clickedPiece = gameState.board[square];

    if (!selectedSquare) {
      if (clickedPiece && clickedPiece.color === gameState.turn) {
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
      .filter((move) => move.to === square);

    if (matchingMoves.length > 0) {
      if (matchingMoves.some((move) => move.promotion)) {
        setPendingPromotion({
          from: selectedSquare,
          to: square,
          color: gameState.turn,
        });
        return;
      }

      applyMove({ from: selectedSquare, to: square });
      return;
    }

    if (clickedPiece && clickedPiece.color === gameState.turn) {
      setSelectedSquare(square);
      return;
    }

    setSelectedSquare(null);
  };

  const handlePromotionChoice = (pieceType) => {
    if (!pendingPromotion) return;
    applyMove({
      from: pendingPromotion.from,
      to: pendingPromotion.to,
      promotion: pieceType,
    });
  };

  const handleCancelPromotion = () => {
    setPendingPromotion(null);
    setSelectedSquare(null);
  };

  const handleFlipBoard = () => {
    setOrientation((prev) => (prev === 'white' ? 'black' : 'white'));
  };

  const handleUndo = () => {
    if (gameState.history.length === 0) return;
    chessRef.current.undo();
    setSelectedSquare(null);
    setPendingPromotion(null);
    setDemoNotice(null);
    syncFromChess();
  };

  const handleOfferDraw = () => {
    if (gameState.gameOver) return;
    setDemoNotice({
      ended: false,
      message:
        'Draw offer simulated in UI only — opponent & server confirmation are not connected.',
    });
  };

  const handleResign = () => {
    if (gameState.gameOver) return;
    setSelectedSquare(null);
    setPendingPromotion(null);
    setDemoNotice({
      ended: true,
      message:
        'Resignation triggered in UI only — awaiting server confirmation (no rating or server state changed).',
    });
  };

  const handleNewGame = () => {
    chessRef.current.reset();
    setSelectedSquare(null);
    setPendingPromotion(null);
    setDemoNotice({
      ended: false,
      message: 'New game started from initial position.',
    });
    syncFromChess();
  };

  const whitePanel = (
    <PlayerPanel
      color="w"
      username="Player 1"
      rating="1200"
      capturedPieces={gameState.capturedByWhite}
      clockDisplay={startingClock}
      incrementLabel={incrementLabel}
      isActiveTurn={!gameState.gameOver && !demoNotice?.ended && gameState.turn === 'w'}
    />
  );

  const blackPanel = (
    <PlayerPanel
      color="b"
      username="Opponent"
      rating="1245"
      capturedPieces={gameState.capturedByBlack}
      clockDisplay={startingClock}
      incrementLabel={incrementLabel}
      isActiveTurn={!gameState.gameOver && !demoNotice?.ended && gameState.turn === 'b'}
    />
  );

  const moveRows = pairMoveHistory(gameState.history);

  let bannerText = '';
  let bannerVariant = '';
  if (gameState.gameOver) {
    bannerText = gameState.gameOver.message;
    bannerVariant = 'is-gameover';
  } else if (demoNotice?.message) {
    bannerText = demoNotice.message;
    bannerVariant = demoNotice.ended ? 'is-gameover' : '';
  } else if (gameState.checkSquare) {
    bannerText = `${gameState.turn === 'w' ? 'White' : 'Black'} is in check!`;
    bannerVariant = 'is-check';
  }

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Chess game board">
        {orientation === 'white' ? blackPanel : whitePanel}

        <div className="board-frame">
          <ChessBoard
            board={gameState.board}
            orientation={orientation}
            selectedSquare={selectedSquare}
            destinationSquares={destinationSquares}
            lastMove={gameState.lastMove}
            checkSquare={gameState.checkSquare}
            onSquareClick={handleSquareClick}
          />

          {pendingPromotion && (
            <div className="promotion-overlay">
              <div
                className="promotion-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="promotion-dialog-title"
              >
                <p id="promotion-dialog-title" className="promotion-title">
                  Choose Promotion Piece
                </p>
                <div className="promotion-choices">
                  {PROMOTION_OPTIONS.map((opt) => (
                    <button
                      key={opt.type}
                      type="button"
                      className="promotion-btn"
                      data-promotion={opt.type}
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
                  onClick={handleCancelPromotion}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {orientation === 'white' ? whitePanel : blackPanel}
      </section>

      <aside className="game-sidebar" aria-label="Game controls and move history">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">Game Room · Local Chess Rules</p>
              <h1 className="game-title">Time Control: {selectedControl}</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <p className="game-demo-note">
            Local client-side chess.js rules are active. Clocks, Resign, and Offer Draw are UI demonstrations only (not server-authoritative).
          </p>

          {(healthError || socketStatus === 'error' || socketStatus === 'disconnected' || !health) && (
            <div
              className={`game-status-banner${healthError || socketStatus === 'error' ? ' is-check' : ''}`}
              role="status"
            >
              {healthError
                ? `Backend API error: ${healthError}`
                : socketStatus === 'error' || socketStatus === 'disconnected'
                  ? `Socket status: ${socketStatus} (local chess.js play remains available)`
                  : 'Checking backend & Socket.io connection...'}
            </div>
          )}

          {bannerText && (
            <div
              className={`game-status-banner${bannerVariant ? ` ${bannerVariant}` : ''}`}
              role="status"
              aria-live="polite"
            >
              {bannerText}
            </div>
          )}

          <div className="game-controls-grid">
            <button type="button" className="secondary-btn" onClick={handleFlipBoard}>
              Flip Board
            </button>
            <button
              type="button"
              className="secondary-btn"
              disabled={gameState.history.length === 0}
              onClick={handleUndo}
            >
              Undo
            </button>
            <button
              type="button"
              className="secondary-btn"
              disabled={Boolean(gameState.gameOver || demoNotice?.ended)}
              onClick={handleOfferDraw}
            >
              Offer Draw
            </button>
            <button
              type="button"
              className="danger-btn"
              disabled={Boolean(gameState.gameOver || demoNotice?.ended)}
              onClick={handleResign}
            >
              Resign
            </button>
            <button
              type="button"
              className="secondary-btn"
              style={{ gridColumn: '1 / -1' }}
              onClick={handleNewGame}
            >
              New Game
            </button>
          </div>
        </section>

        <section className="panel" aria-labelledby="move-history-heading">
          <div className="move-history-header">
            <h2 id="move-history-heading" className="section-title">
              Move History
            </h2>
            <span className="move-badge">
              {gameState.history.length} {gameState.history.length === 1 ? 'ply' : 'plies'}
            </span>
          </div>

          <div className="move-history-scroll" tabIndex={0} aria-label="Move notation list">
            {moveRows.length === 0 ? (
              <p className="move-empty">No moves yet — play White&apos;s first move.</p>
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
      </aside>
    </div>
  );
}
