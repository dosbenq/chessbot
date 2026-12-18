// Plain-words explanations come from the line, never guessed (#311).
//   node --test site/js/replay/test/explain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtEval, standing, playLine, netMaterial, materialBalance, forcingPart, materialWords, bestWhy, wrongWhy, numberedLine, headline } from '../explain.js';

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

test('material is counted over the forcing part of a line only', () => {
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
  assert.match(wrongWhy({ steps: slip, ev: { cp: -30, mate: null }, evBest: { cp: 120, mate: null } }), /^Kd1 is rated -0\.3 here, while the best move keeps \+1\.2\.$/);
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

// Real positions from the sample games (Stockfish 19, 500k nodes), where the first version of these texts got the chess wrong (#311).
const KNIGHT_FEN = 'r2q1rk1/ppp2ppp/5n2/1B2p3/P3P1b1/2B2n2/1PP2PPP/R2Q1RK1 w - - 0 12'; // Black's knight stands on f3, White is a piece down
const ROOK_FEN = 'r5k1/pp5p/3B1p2/8/1Ppn3P/8/P1P2P2/R5K1 w - - 3 27'; // Nd4-f3+ is threatened

const GXF3 = ['g2f3', 'd8d1', 'f1d1', 'g4f3', 'd1e1', 'a7a6', 'b5d3', 'f8e8', 'e1e3', 'f3g4'];
const KH1 = ['g1h1', 'd8d1', 'a1d1', 'f3d4', 'f2f3', 'g4e6', 'h1g1', 'a7a6', 'b5d3', 'c7c5'];
const RE1 = ['a1e1', 'd4f3', 'g1f1', 'f3e1', 'f1e1', 'a8e8', 'e1d2', 'e8d8', 'd2c3', 'd8d6'];

test('the material balance of a position, and the forcing part of a line', () => {
  assert.equal(materialBalance(KNIGHT_FEN, 'w'), -3);
  assert.equal(materialBalance(KNIGHT_FEN, 'b'), 3);
  assert.deepEqual(forcingPart(playLine(KNIGHT_FEN, GXF3)).map((s) => s.san), ['gxf3', 'Qxd1', 'Rfxd1', 'Bxf3']);
  assert.deepEqual(forcingPart(playLine(ROOK_FEN, RE1)).map((s) => s.san), ['Re1', 'Nf3+', 'Kf1', 'Nxe1', 'Kxe1', 'Re8+']);
  assert.equal(netMaterial(playLine(ROOK_FEN, RE1)), -2, 'a rook for a knight, and the pawn far down the line is not counted');
});

test('a recapture takes back, it does not win', () => {
  const steps = playLine(KNIGHT_FEN, GXF3);
  const text = bestWhy({ steps, ev: { cp: -43, mate: null }, fen: KNIGHT_FEN });
  assert.equal(text, 'gxf3 takes back the knight.');
  assert.doesNotMatch(text, /wins|two pawns/);
});

test('a wrong move is compared with the best line', () => {
  const text = wrongWhy({
    steps: playLine(KNIGHT_FEN, KH1), ev: { cp: -558, mate: null }, evBest: { cp: -43, mate: null },
    bestSteps: playLine(KNIGHT_FEN, GXF3), fen: KNIGHT_FEN,
  });
  assert.equal(text, 'Kh1 leaves the knight on f3 alive: Black stays a piece up (-5.6 against -0.4).');
});

test('a lost exchange is counted over the exchange, not over the whole line', () => {
  const text = wrongWhy({
    steps: playLine(ROOK_FEN, RE1), ev: { cp: -543, mate: null }, evBest: { cp: 31, mate: null },
    bestSteps: playLine(ROOK_FEN, ['d6c5', 'a8d8']), fen: ROOK_FEN,
  });
  assert.equal(text, 'Re1 loses the exchange: Nf3+ starts it.');
  assert.doesNotMatch(text, /pawn/);
});

test('the side is named, not "the side to move"', () => {
  const quiet = playLine('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', ['e2e4']);
  assert.match(bestWhy({ steps: quiet, ev: { cp: 120, mate: null } }), /clearly better for White\.$/);
  const black = playLine('4k3/4p3/8/8/8/8/8/4K3 b - - 0 1', ['e7e5']);
  assert.match(bestWhy({ steps: black, ev: { cp: -120, mate: null } }), /clearly worse for Black\.$/);
});
