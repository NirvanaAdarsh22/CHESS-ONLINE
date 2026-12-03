import { ChessPiece, getPieceLabel } from './ChessPiece.jsx';

export const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
export const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

export function createInitialBoard() {
  const backRank = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
  const board = {};

  for (let fileIdx = 0; fileIdx < 8; fileIdx += 1) {
    const file = FILES[fileIdx];
    board[`${file}8`] = { color: 'b', type: backRank[fileIdx] };
    board[`${file}7`] = { color: 'b', type: 'p' };
    board[`${file}2`] = { color: 'w', type: 'p' };
    board[`${file}1`] = { color: 'w', type: backRank[fileIdx] };
  }

  return board;
}

export function ChessBoard({
  board,
  orientation = 'white',
  selectedSquare,
  destinationSquares,
  lastMove,
  onSquareClick,
}) {
  const rankIndices = orientation === 'white' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const fileIndices = orientation === 'white' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  const bottomRankIdx = rankIndices[rankIndices.length - 1];
  const leftFileIdx = fileIndices[0];

  return (
    <div
      className="chess-board"
      role="group"
      aria-label="Chessboard"
      data-orientation={orientation}
    >
      {rankIndices.map((rankIdx) =>
        fileIndices.map((fileIdx) => {
          const rank = RANKS[rankIdx];
          const file = FILES[fileIdx];
          const square = `${file}${rank}`;
          const isLight = (rankIdx + fileIdx) % 2 === 0;
          const piece = board[square] ?? null;
          const isSelected = selectedSquare === square;
          const isDestination = destinationSquares.has(square);
          const isLastMove = lastMove?.from === square || lastMove?.to === square;
          const showRankLabel = fileIdx === leftFileIdx;
          const showFileLabel = rankIdx === bottomRankIdx;

          const squareLabel = piece
            ? `${square}, ${getPieceLabel(piece)}`
            : `${square}, empty`;

          const classNames = [
            'board-square',
            isLight ? 'is-light' : 'is-dark',
            isLastMove ? 'is-last-move' : '',
            isSelected ? 'is-selected' : '',
            isDestination ? (piece ? 'is-capture-target' : 'is-move-target') : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={square}
              type="button"
              data-square={square}
              data-color={isLight ? 'light' : 'dark'}
              className={classNames}
              aria-label={squareLabel}
              aria-pressed={isSelected}
              onClick={() => onSquareClick(square)}
            >
              {showRankLabel && (
                <span className="coord-rank" aria-hidden="true">
                  {rank}
                </span>
              )}
              {showFileLabel && (
                <span className="coord-file" aria-hidden="true">
                  {file}
                </span>
              )}

              {piece && (
                <span className="piece-wrap">
                  <ChessPiece piece={piece} />
                </span>
              )}

              {isDestination && !piece && (
                <span className="dest-dot" aria-hidden="true" />
              )}
              {isDestination && piece && (
                <span className="capture-ring" aria-hidden="true" />
              )}
            </button>
          );
        }),
      )}
    </div>
  );
}
