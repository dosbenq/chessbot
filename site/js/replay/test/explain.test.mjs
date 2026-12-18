// Plain-words explanations come from the line, never guessed (#311).
//   node --test site/js/replay/test/explain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtEval, standing, playLine, netMaterial, materialWords, bestWhy, wrongWhy, numberedLine, headline } from '../explain.js';

test('evaluations read like +1.2, and mates like +M3', () => {
  assert.equal(fmtEval({ cp: 120, mate: null }), '+1.2');
  assert.equal(fmtEval({ cp: -45, mate: null }), '-0.5');
  assert.equal(fmtEval({ cp: 0, mate: null }), '0.0');
  assert.equal(fmtEval({ cp: 4, mate: null }), '0.0');
  assert.equal(fmtEval({ cp: null, mate: 3 }), '+M3');
  assert.equal(fmtEval({ cp: null, mate: -2 }), '-M2');
  assert.equal(standing({ cp: 350, mate: null }), 'winning');
  assert.equal(standing({ cp: -10, mate: null }), 'about equal');
  assert.equal(standing({ cp: null, mate: -1 }), 'lost');
});

test('playLine stops at an illegal move and reports captures, check and mate', () => {
  const steps = playLine('4k3/8/8/8/8/8/8/R3K3 w - - 0 1', ['a1a8', 'e8d7', 'a8a1', 'zz']);
  assert.deepEqual(steps.map((s) => s.san), ['Ra8+', 'Kd7', 'Ra1']);
  assert.equal(steps[0].check, true);
  const mate = playLine('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', ['a1a8']);
  assert.equal(mate[0].mate, true);
});

test('material is counted up to the last capture', () => {
  // Bxc6 dxc6 Qxc6+: White wins a pawn net
  const fen = 'r1bqkbnr/ppp2ppp/2np4/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
  const steps = playLine(fen, ['b5c6', 'b7c6', 'f3e5', 'd6e5', 'd1d8']);
  assert.ok(steps.length >= 3);
  assert.equal(netMaterial(playLine(fen, ['b5c6', 'b7c6'])), 0);
  assert.equal(netMaterial([]), 0);
  assert.equal(materialWords(3), 'a piece');
  assert.equal(materialWords(-9), 'a queen');
  assert.equal(materialWords(7), '7 points of material');
});

test('the best move is explained by what it does', () => {
  const win = playLine('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1', ['d1d5']);
  assert.equal(bestWhy({ steps: win, ev: { cp: 900, mate: null } }), 'Rxd5 wins a queen.');
  const mate = playLine('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', ['a1a8']);
  assert.equal(bestWhy({ steps: mate, ev: { cp: null, mate: 1 } }), 'Ra8# is checkmate.');
  const quiet = playLine('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', ['e2e4']);
  assert.match(bestWhy({ steps: quiet, ev: { cp: 120, mate: null } }), /^e4 keeps the best evaluation here \(\+1\.2\), clearly better/);
  assert.equal(bestWhy({ steps: [], ev: null }), '');
  assert.equal(bestWhy({ steps: quiet, ev: null }), '', 'nothing checkable to say without an evaluation');
  assert.match(bestWhy({ steps: quiet, ev: { cp: 40, mate: null }, rank: 'good' }), /keeps almost the same evaluation \(\+0\.4\)/);
});

test('a wrong move is explained from the reply, and never names the best move', () => {
  // the queen goes to d5 where the pawn on e6 takes it
  const fen = '4k3/8/4p3/8/8/8/8/3QK3 w - - 0 1';
  const steps = playLine(fen, ['d1d5', 'e6d5']);
  const text = wrongWhy({ steps, ev: { cp: -800, mate: null }, evBest: { cp: 0, mate: null } });
  assert.equal(text, 'Qd5 drops the queen on d5: exd5 takes it and it cannot be taken back.');
  const mate = playLine('6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1', ['g1h1']);
  assert.match(wrongWhy({ steps: mate, ev: { cp: null, mate: -2 }, evBest: { cp: 0, mate: null } }), /^Kh1 allows mate in 2/);
  const slip = playLine('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', ['e1d1', 'e8d8']);
  assert.match(wrongWhy({ steps: slip, ev: { cp: -30, mate: null }, evBest: { cp: 120, mate: null } }), /^Kd1 is rated -0\.3 here, while the best move keeps \+1\.2: Kd8 is the answer to it\.$/);
});

test('a trade that is not good is called a trade', () => {
  // Nf3-e5?? dxe5 and Qxd8 would trade, here a knight is taken and taken back
  const fen = '4k3/8/3p4/8/8/8/8/3RK1N1 w - - 0 1';
  const steps = playLine(fen, ['g1e2', 'd6d5']);
  assert.ok(wrongWhy({ steps, ev: { cp: -50, mate: null }, evBest: { cp: 100, mate: null } }).startsWith('Ne2'));
});

test('lines are numbered from the right ply, and headlines are fixed words', () => {
  const steps = playLine('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', ['e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(numberedLine(steps, 1).map((s) => s.label), ['1... e5', '2. Nf3', 'Nc6']);
  assert.equal(headline('best'), 'Best move!');
  assert.equal(headline('equal'), 'Good move, also strong');
});
