// Lines played out for the replay page (#311).
//   node --test site/js/replay/test/explain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playLine, materialBalance, numberedLine } from '../explain.js';

test('playLine stops at an illegal move and reports captures, check and mate', () => {
  const steps = playLine('4k3/8/8/8/8/8/8/R3K3 w - - 0 1', ['a1a8', 'e8d7', 'a8a1', 'zz']);
  assert.deepEqual(steps.map((s) => s.san), ['Ra8+', 'Kd7', 'Ra1']);
  assert.equal(steps[0].check, true);
  const mate = playLine('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', ['a1a8']);
  assert.equal(mate[0].mate, true);
});

test('lines are numbered from the right ply', () => {
  const steps = playLine('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', ['e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(numberedLine(steps, 1).map((s) => s.label), ['1... e5', '2. Nf3', 'Nc6']);
});

test('the material balance of a position', () => {
  const fen = 'r2q1rk1/ppp2ppp/5n2/1B2p3/P3P1b1/2B2n2/1PP2PPP/R2Q1RK1 w - - 0 12';
  assert.equal(materialBalance(fen, 'w'), -3);
  assert.equal(materialBalance(fen, 'b'), 3);
});
