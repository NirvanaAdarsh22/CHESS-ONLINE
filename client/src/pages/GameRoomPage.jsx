import { useMemo, useState } from 'react';
import { ChessBoard, createInitialBoard, FILES, RANKS } from '../components/ChessBoard.jsx';
import { PlayerPanel } from '../components/PlayerPanel.jsx';

const TIME_CONTROL_CLOCKS = {
  '1+0': '01:00',
  '3+2': '03:00',
  '5+0': '05:00',
  '10+0': '10:00',
};

const SAMPLE_MOVE_ROWS = [
  { moveNumber: 1, white: 'e4', black: 'e5' },
  { moveNumber: 2, white: 'Nf3', black: 'Nc6' },
  { moveNumber: 3, white: 'Bb5', black: 'a6' },
  { moveNumber: 4, white: 'Ba4', black: 'Nf6' },
  { moveNumber: 5, white: 'O-O', black: 'Be7' },
  { moveNumber: 6, white: 'Re1', black: 'b5' },
  { moveNumber: 7, white: 'Bb3', black: 'd6' },
  { moveNumber: 8, white: 'c3', black: 'O-O' },
];

const PIECE_LETTER = {
  k: 'K',
  q: 'Q',
  r: 'R',
  b: 'B',
  n: 'N',
  p: '',
};

function formatDemoMove(piece, from, to, captured) {
  const prefix = PIECE_LETTER[piece.type] ?? '';
  const separator = captured ? '×' : '→';
  return `${prefix}${from}${separator}${to}`;
}

function pairMoves(moves) {
  const rows = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push({
      moveNumber: Math.floor(i / 2) + 1,
      white: moves[i] ?? '',
      black: moves[i + 1] ?? '',
    });
  }
  return rows;
}

export function GameRoomPage({ selectedControl = '3+2', onBackToLobby }) {
  const [board, setBoard] = useState(() => createInitialBoard());
  const [orientation, setOrientation] = useState('white');
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [lastMove, setLastMove] = useState(null);
  const [turn, setTurn] = useState('w');
  const [capturedByWhite, setCapturedByWhite] = useState([]);
  const [capturedByBlack, setCapturedByBlack] = useState([]);
  const [demoMoves, setDemoMoves] = useState([]);
  const [statusMessage, setStatusMessage] = useState('');

  const startingClock = TIME_CONTROL_CLOCKS[selectedControl] ?? '03:00';

  const destinationSquares = useMemo(() => {
    const targets = new Set();
    if (!selectedSquare) return targets;
    const selectedPiece = board[selectedSquare];
    if (!selectedPiece) return targets;

    for (const file of FILES) {
      for (const rank of RANKS) {
        const sq = `${file}${rank}`;
        if (sq === selectedSquare) continue;
        const targetPiece = board[sq];
        if (!targetPiece || targetPiece.color !== selectedPiece.color) {
          targets.add(sq);
        }
      }
    }
    return targets;
  }, [board, selectedSquare]);

  const handleSquareClick = (square) => {
    const clickedPiece = board[square];

    if (!selectedSquare) {
      if (clickedPiece) {
        setSelectedSquare(square);
      }
      return;
    }

    if (selectedSquare === square) {
      setSelectedSquare(null);
      return;
    }

    const activePiece = board[selectedSquare];
    if (!activePiece) {
      setSelectedSquare(null);
      return;
    }

    if (clickedPiece && clickedPiece.color === activePiece.color) {
      setSelectedSquare(square);
      return;
    }

    const nextBoard = { ...board };
    delete nextBoard[selectedSquare];
    nextBoard[square] = activePiece;

    if (clickedPiece) {
      if (activePiece.color === 'w') {
        setCapturedByWhite((prev) => [...prev, clickedPiece]);
      } else {
        setCapturedByBlack((prev) => [...prev, clickedPiece]);
      }
    }

    setBoard(nextBoard);
    setLastMove({ from: selectedSquare, to: square });
    setSelectedSquare(null);
    setTurn((prev) => (prev === 'w' ? 'b' : 'w'));
    setDemoMoves((prev) => [
      ...prev,
      formatDemoMove(activePiece, selectedSquare, square, clickedPiece),
    ]);
    setStatusMessage('');
  };

  const handleFlipBoard = () => {
    setOrientation((prev) => (prev === 'white' ? 'black' : 'white'));
  };

  const handleOfferDraw = () => {
    setStatusMessage('Draw offered (UI demonstration only — no backend request sent).');
  };

  const handleResign = () => {
    setStatusMessage('Resigned (UI demonstration only — no rating or game state changed).');
  };

  const handleNewGame = () => {
    setBoard(createInitialBoard());
    setSelectedSquare(null);
    setLastMove(null);
    setTurn('w');
    setCapturedByWhite([]);
    setCapturedByBlack([]);
    setDemoMoves([]);
    setStatusMessage('Board reset to starting position (UI demonstration).');
  };

  const whitePanel = (
    <PlayerPanel
      color="w"
      username="Player 1 (White)"
      rating="1200"
      capturedPieces={capturedByWhite}
      clockDisplay={startingClock}
      isActiveTurn={turn === 'w'}
    />
  );

  const blackPanel = (
    <PlayerPanel
      color="b"
      username="Opponent (Black)"
      rating="1245"
      capturedPieces={capturedByBlack}
      clockDisplay={startingClock}
      isActiveTurn={turn === 'b'}
    />
  );

  const moveRows = demoMoves.length > 0 ? pairMoves(demoMoves) : SAMPLE_MOVE_ROWS;

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Chess game board">
        {orientation === 'white' ? blackPanel : whitePanel}

        <div className="board-frame">
          <ChessBoard
            board={board}
            orientation={orientation}
            selectedSquare={selectedSquare}
            destinationSquares={destinationSquares}
            lastMove={lastMove}
            onSquareClick={handleSquareClick}
          />
        </div>

        {orientation === 'white' ? whitePanel : blackPanel}
      </section>

      <aside className="game-sidebar" aria-label="Game controls and move history">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">Game Room · UI Demo</p>
              <h1 className="game-title">Time Control: {selectedControl}</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <p className="game-demo-note">
            Local board &amp; clock UI preview only — chess rules, server clocks, and multiplayer sockets are not connected yet.
          </p>

          {statusMessage && (
            <div className="game-status-banner" role="status" aria-live="polite">
              {statusMessage}
            </div>
          )}

          <div className="game-controls-grid">
            <button type="button" className="secondary-btn" onClick={handleFlipBoard}>
              Flip Board
            </button>
            <button type="button" className="secondary-btn" onClick={handleNewGame}>
              New Game
            </button>
            <button type="button" className="secondary-btn" onClick={handleOfferDraw}>
              Offer Draw
            </button>
            <button type="button" className="danger-btn" onClick={handleResign}>
              Resign
            </button>
          </div>
        </section>

        <section className="panel" aria-labelledby="move-history-heading">
          <div className="move-history-header">
            <h2 id="move-history-heading" className="section-title">
              Move History
            </h2>
            <span className="move-badge">
              {demoMoves.length > 0 ? 'Local UI moves' : 'Sample notation'}
            </span>
          </div>

          <div className="move-history-scroll" tabIndex={0} aria-label="Move notation list">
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
          </div>
        </section>
      </aside>
    </div>
  );
}
