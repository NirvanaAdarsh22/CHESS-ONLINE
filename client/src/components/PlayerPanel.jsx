import { ChessPiece } from './ChessPiece.jsx';

export function PlayerPanel({
  color,
  username,
  rating,
  capturedPieces,
  clockDisplay,
  isActiveTurn,
}) {
  const isWhite = color === 'w';
  const avatarText = isWhite ? 'W' : 'B';

  return (
    <div
      className={`player-panel${isActiveTurn ? ' is-active-turn' : ''}`}
      data-player-color={color}
    >
      <div className="player-identity">
        <div
          className={`player-avatar ${isWhite ? 'is-white' : 'is-black'}`}
          aria-hidden="true"
        >
          {avatarText}
        </div>

        <div className="player-meta">
          <div className="player-name-row">
            <span className="player-name">{username}</span>
            <span className="player-rating">({rating})</span>
            {isActiveTurn && <span className="turn-pill">Turn</span>}
          </div>

          <div className="captured-row" aria-label={`${username} captured pieces`}>
            {capturedPieces.length === 0 ? (
              <span className="captured-empty">No captures</span>
            ) : (
              capturedPieces.map((piece, idx) => (
                <span key={`${piece.type}-${idx}`} className="captured-icon">
                  <ChessPiece piece={piece} size={18} />
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      <div
        className={`chess-clock${isActiveTurn ? ' is-active' : ''}`}
        aria-label={`${isWhite ? 'White' : 'Black'} UI demonstration clock ${clockDisplay}`}
      >
        <span className="clock-time">{clockDisplay}</span>
        <span className="clock-tag">UI Demo</span>
      </div>
    </div>
  );
}
