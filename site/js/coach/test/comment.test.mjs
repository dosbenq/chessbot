// The coach's word after a move is graded by the gap finder's thresholds, and its reasons are checked
// facts and the engine's own moves and numbers (#332).
//   node --test site/js/coach/test/comment.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveComment, gradeOf } from '../comment.js';

const cp = (n) => ({ cp: n, mate: null });
const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
const before = { lines: [{ ucis: ['g7g6', 'h5f3', 'g8f6'], score: cp(-20) }, { ucis: ['d8e7'], score: cp(-30) }] };

test('grades follow the gap finder: 0.07 an inaccuracy, 0.15 a mistake, 0.30 a blunder', () => {
  assert.equal(gradeOf(0), 'good');
  assert.equal(gradeOf(0.069), 'good');
  assert.equal(gradeOf(0.07), 'inaccuracy');
  assert.equal(gradeOf(0.15), 'mistake');
  assert.equal(gradeOf(0.3), 'blunder');
});

test('a move that allows mate is a blunder, says so, and offers a take-back', () => {
  const c = moveComment({ fen: SCHOLAR, uci: 'g8f6', before, after: { lines: [{ ucis: ['h5f7'], score: { cp: null, mate: 1 } }] } });
  assert.equal(c.grade, 'blunder');
  assert.equal(c.text, 'Nf6 is a blunder: it allows mate in 1.');
  assert.equal(c.takeBack, true);
  assert.deepEqual(c.why, [
    "The engine's answer: 4.Qxf7#.",
    'Better was g6.',
    "Scores (White's side): -0.2 with the best move, M1 after Nf6.",
  ]);
});

test('the engine\'s own move is "the engine\'s choice"; a move close to it is good', () => {
  const best = moveComment({ fen: SCHOLAR, uci: 'g7g6', before, after: { lines: [{ ucis: ['h5f3'], score: cp(-20) }] } });
  assert.equal(best.grade, 'best');
  assert.equal(best.text, 'g6 is the engine\'s choice here.');
  assert.equal(best.takeBack, false);
  const good = moveComment({ fen: SCHOLAR, uci: 'd8e7', before, after: { lines: [{ ucis: ['b1c3'], score: cp(-30) }] } });
  assert.equal(good.grade, 'good');
  assert.equal(good.text, 'Qe7 is a good move.');
  assert.ok(good.why.includes('The engine\'s first choice was g6.'));
});

test('losing material is said only when the engine\'s reply takes it and the score agrees', () => {
  // White to move: Qd1-d5?? walks into ...Nxd5? No: the black knight on f6 takes it.
  const fen = 'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 2 3';
  const b = { lines: [{ ucis: ['b1c3', 'b8c6'], score: cp(30) }] };
  const c = moveComment({ fen, uci: 'd1h5', before: b, after: { lines: [{ ucis: ['f6h5'], score: cp(-850) }] } });
  assert.equal(c.grade, 'blunder');
  assert.equal(c.text, 'Qh5 is a blunder: it lets ...Nxh5 win the queen on h5.');
  // The same move with an engine score that does not lose the queen: no claim about the queen, only the numbers.
  const unsure = moveComment({ fen, uci: 'd1h5', before: b, after: { lines: [{ ucis: ['f6h5'], score: cp(-150) }] } });
  assert.ok(!/queen/.test(unsure.text));
  assert.match(unsure.text, /\+0\.3 with the best move, -1\.5 after Qh5/);
});

test('checkmate is said as checkmate; nothing is said without both searches or for an illegal move', () => {
  const mate = moveComment({ fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', uci: 'a1a8', before: null });
  assert.equal(mate.text, 'Ra8# is checkmate.');
  assert.equal(moveComment({ fen: SCHOLAR, uci: 'g8f6', before, after: null }), null);
  assert.equal(moveComment({ fen: SCHOLAR, uci: 'g8f6', before: null, after: { lines: [{ ucis: ['h5f7'], score: cp(0) }] } }), null);
  assert.equal(moveComment({ fen: SCHOLAR, uci: 'e2e4', before, after: null }), null);
});

test('a capture that is only a trade, or costs the taker, is never "lets X win the piece" (#345 review)', () => {
  // 3...Nd4?: 4.Nxd4 exd4 is an even trade; the engine's plus comes later in its line.
  const italian = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const nd4 = moveComment({
    fen: italian, uci: 'c6d4',
    before: { lines: [{ ucis: ['g8f6', 'd2d3'], score: cp(30) }] },
    after: { lines: [{ ucis: ['f3d4', 'e5d4', 'd1h5', 'd8e7', 'c4f7', 'e8d8'], score: cp(120) }] },
  });
  assert.doesNotMatch(nd4.text, /win the/);
  assert.equal(nd4.text, 'Nd4 is an inaccuracy: +0.3 with the best move, +1.2 after Nd4.');
  assert.ok(nd4.why.every((s) => !/win the knight/.test(s)));
  assert.ok(nd4.why.some((s) => /^Later in the engine.s line it costs/.test(s)));
  // 2...f6?: 3.Nxe5 fxe5 gives a knight for a pawn; the engine's +1.8 comes from 4.Qh5+ afterwards.
  const f6 = moveComment({
    fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', uci: 'f7f6',
    before: { lines: [{ ucis: ['b8c6', 'f1b5'], score: cp(30) }] },
    after: { lines: [{ ucis: ['f3e5', 'f6e5', 'd1h5', 'e8e7', 'h5e5', 'e7f7', 'f1c4', 'd7d5', 'c4d5', 'c8e6', 'd5e6'], score: cp(180) }] },
  });
  assert.doesNotMatch(f6.text, /win the/);
  assert.equal(f6.text, 'f6 is a mistake: +0.3 with the best move, +1.8 after f6.');
  assert.ok(f6.why.includes("The engine's answer: 3.Nxe5 fxe5 4.Qh5+ Ke7."));
  // A reply that really wins by exchange is still named (Qh5?? Nxh5 above keeps its sentence).
});
