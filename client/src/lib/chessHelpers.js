export function boardMapFromChess(chess) {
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

export function findCheckSquare(chess) {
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

export function describeGameOver(chess) {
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
