import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrowSvg, piecesOf } from '../miniboard.js';

test('an arrow runs between square centres, from the side the board is seen from', () => {
  assert.match(arrowSvg({ from: 'a1', to: 'a8' }, 'white'), /x1="0.50" y1="7.50" x2="0.50" y2="1.20"/);
  assert.match(arrowSvg({ from: 'a1', to: 'a8' }, 'black'), /x1="7.50" y1="0.50" x2="7.50" y2="6.80"/);
});

test('a position lists its pieces by square', () => {
  const p = piecesOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.equal(p.size, 32);
  assert.equal(p.get(4), 'wK');
  assert.equal(p.get(60), 'bK');
});
