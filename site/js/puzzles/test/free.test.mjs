// The line of free moves after a puzzle (#318).
//
//   node --test site/js/puzzles/test/free.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { FreeLine } from '../free.js';

const START = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 2 2';
const mv = (uci, san, fen = `${uci}-fen`) => ({ uci, san, fen });

test('starts at the puzzle, with nothing to step to', () => {
  const l = new FreeLine({ fen: START, lastMove: ['g1', 'f3'] });
  assert.equal(l.atPuzzle, true);
  assert.equal(l.canBack, false);
  assert.equal(l.canForward, false);
  assert.equal(l.fen, START);
  assert.deepEqual(l.lastMove, ['g1', 'f3']);
  assert.deepEqual(l.items(), []);
});

test('moves extend the line and step back and forward', () => {
  const l = new FreeLine({ fen: START });
  l.push(mv('g8f6', 'Nf6'));
  l.push(mv('f1c4', 'Bc4'));
  assert.equal(l.index, 2);
  assert.equal(l.fen, 'f1c4-fen');
  assert.deepEqual(l.lastMove, ['f1', 'c4']);
  l.back();
  assert.equal(l.fen, 'g8f6-fen');
  assert.equal(l.canForward, true);
  l.back();
  assert.equal(l.atPuzzle, true);
  assert.equal(l.back(), 0, 'cannot go before the puzzle');
  l.forward();
  l.forward();
  assert.equal(l.forward(), 2, 'cannot go past the last move');
});

test('back to the puzzle restores its position from anywhere in the line', () => {
  const l = new FreeLine({ fen: START, lastMove: ['g1', 'f3'] });
  l.push(mv('g8f6', 'Nf6'));
  l.push(mv('f1c4', 'Bc4'));
  l.toPuzzle();
  assert.equal(l.fen, START);
  assert.deepEqual(l.lastMove, ['g1', 'f3']);
  assert.equal(l.length, 2, 'the moves are kept so Forward still works');
  l.goTo(99);
  assert.equal(l.index, 2);
});

test('a different move after stepping back starts a new branch; the same move just steps on', () => {
  const l = new FreeLine({ fen: START });
  l.push(mv('g8f6', 'Nf6'));
  l.push(mv('f1c4', 'Bc4'));
  l.back();
  l.push(mv('f1c4', 'Bc4', 'other-fen'));
  assert.equal(l.length, 2);
  assert.equal(l.fen, 'f1c4-fen', 'the same move keeps what was there');
  l.back();
  l.push(mv('d2d4', 'd4'));
  assert.equal(l.length, 2);
  assert.deepEqual(l.items().map((i) => i.san), ['Nf6', 'd4']);
});

test('items number the moves from the side to move', () => {
  const black = new FreeLine({ fen: START }); // 2... Black to move
  for (const [u, s] of [['g8f6', 'Nf6'], ['f1c4', 'Bc4'], ['f6e4', 'Nxe4']]) black.push(mv(u, s));
  assert.deepEqual(black.items(), [
    { n: '2\u2026', san: 'Nf6', i: 1 },
    { n: '3.', san: 'Bc4', i: 2 },
    { n: null, san: 'Nxe4', i: 3 },
  ]);
  const white = new FreeLine({ fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' });
  white.push(mv('e2e4', 'e4'));
  white.push(mv('e7e5', 'e5'));
  white.push(mv('g1f3', 'Nf3'));
  assert.deepEqual(white.items().map((i) => i.n), ['1.', null, '2.']);
});

test('the puzzle\'s own moves are the start of the line: back to the question, a branch there, and the solution again', () => {
  const l = new FreeLine({ fen: START, lastMove: ['g1', 'f3'], moves: [mv('g8f6', 'Nf6'), mv('f3e5', 'Nxe5'), mv('c6e5', 'Nxe5', 'end')] });
  assert.equal(l.fen, 'end');
  assert.equal(l.atPuzzle, true);
  l.push(mv('d2d4', 'd4'));
  assert.equal(l.atPuzzle, false);
  l.goTo(0);
  assert.equal(l.atStart, true);
  assert.equal(l.atPuzzle, false);
  assert.deepEqual(l.lastMove, ['g1', 'f3']);
  l.push(mv('d7d5', 'd5'));
  assert.deepEqual(l.items().map((x) => x.san), ['d5'], 'the branch replaces the solution');
  l.toPuzzle();
  assert.equal(l.fen, 'end');
  assert.equal(l.atPuzzle, true);
  assert.deepEqual(l.items().map((x) => x.san), ['Nf6', 'Nxe5', 'Nxe5']);
});
