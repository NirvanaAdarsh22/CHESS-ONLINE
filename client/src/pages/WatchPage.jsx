import { useMemo } from 'react';
import { Chess } from 'chess.js';
import { ChessBoard } from '../components/ChessBoard.jsx';
import { IntegrationNotice } from '../components/IntegrationNotice.jsx';

function getStartBoard() {
  const chess = new Chess();
  const board = {};
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell) board[cell.square] = { color: cell.color, type: cell.type };
    }
  }
  return board;
}

export function WatchPage({ onBackToLobby }) {
  const previewBoard = useMemo(() => getStartBoard(), []);

  return (
    <div className="game-layout">
      <section className="board-column" aria-label="Read-only spectator board">
        <div className="board-frame">
          <ChessBoard
            board={previewBoard}
            orientation="white"
            selectedSquare={null}
            destinationSquares={new Set()}
            lastMove={null}
            checkSquare={null}
            onSquareClick={() => {}}
          />
        </div>
      </section>

      <aside className="game-sidebar">
        <section className="panel">
          <div className="game-meta-header">
            <div>
              <p className="eyebrow">Spectator Mode · Read-Only</p>
              <h1 className="game-title">Watch Live Games</h1>
            </div>
            <button type="button" className="secondary-btn" onClick={onBackToLobby}>
              Back to Lobby
            </button>
          </div>

          <IntegrationNotice
            title="Live Games Feed & Spectate Room Pending"
            endpoint="GET /api/v1/games/live & Socket.io room game:<gameId>"
            details="Spectators receive read-only board and clock updates with no move or chat actions. Backend live-games endpoint and game rooms are not implemented yet."
          />

          <div className="empty-box">
            <p className="empty-title">No live games available</p>
            <p className="empty-desc">
              Live matches will appear here once backend matchmaking and game rooms are connected.
            </p>
          </div>
        </section>
      </aside>
    </div>
  );
}
