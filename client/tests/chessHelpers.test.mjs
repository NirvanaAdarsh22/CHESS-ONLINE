import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chess.js';
import {
  boardMapFromChess,
  describeGameOver,
  findCheckSquare,
} from '../src/lib/chessHelpers.js';

test('boardMapFromChess returns 32 pieces on standard starting board', () => {
  const chess = new Chess();
  const map = boardMapFromChess(chess);
  assert.equal(Object.keys(map).length, 32);
  assert.deepEqual(map.e1, { color: 'w', type: 'k' });
  assert.deepEqual(map.d8, { color: 'b', type: 'q' });
});

test('findCheckSquare and describeGameOver detect Fool\'s Mate', () => {
  const chess = new Chess();
  chess.move('f3');
  chess.move('e5');
  chess.move('g4');
  chess.move('Qh4#');

  assert.equal(findCheckSquare(chess), 'e1');
  assert.deepEqual(describeGameOver(chess), {
    reason: 'CHECKMATE',
    result: '0-1',
    message: 'Checkmate! Black wins (0-1).',
  });
});

test('describeGameOver detects threefold repetition', () => {
  const chess = new Chess();
  const sequence = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'];
  for (const san of sequence) {
    chess.move(san);
  }
  assert.equal(describeGameOver(chess)?.reason, 'REPETITION');
});
