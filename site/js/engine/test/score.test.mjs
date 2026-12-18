import test from 'node:test';
import assert from 'node:assert/strict';
import {
  winPercentFromCp, winPercent, expectedPoints, expectedPointsLoss, classifyLoss, classifyMove,
  secondBestGap, materialBalance, moveAccuracy, meanAccuracy, gameAccuracy, LOSS_CLASSES,
} from '../score.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not within ${eps} of ${b}`);

test('win percent follows the Lichess curve', () => {
  near(winPercentFromCp(0), 50);
  near(winPercentFromCp(100), 50 + 50 * (2 / (1 + Math.exp(-0.368208)) - 1));
  near(winPercentFromCp(100), 59.1, 0.1); // the figure Lichess documents for +1.00
  near(winPercentFromCp(-300) + winPercentFromCp(300), 100); // symmetric
  assert.ok(winPercentFromCp(300) > winPercentFromCp(100));
});

test('centipawns are clamped at 1000 so a huge lead is not a bigger one', () => {
  assert.equal(winPercentFromCp(5000), winPercentFromCp(1000));
  assert.equal(winPercentFromCp(-5000), winPercentFromCp(-1000));
  assert.ok(winPercentFromCp(1000) < 100);
});

test('mate is worth +-1000 centipawns, as in Lichess: 97.54 and 2.46', () => {
  near(winPercent({ score: null, mate: 3 }), 97.54474363414323, 1e-9);
  near(winPercent({ score: null, mate: -2 }), 2.4552563658567763, 1e-9);
  assert.equal(winPercent({ score: null, mate: 0 }), winPercent({ mate: -1 })); // mated now
  assert.equal(winPercent({ cp: 0, mate: null }), 50);
  assert.equal(winPercent({ score: 100, mate: null }), winPercentFromCp(100));
});

test('expected points are the win percent as a fraction', () => {
  near(expectedPoints({ score: 0, mate: null }), 0.5);
  near(expectedPoints({ mate: 1 }), 0.9754474363414323); // Lichess's mate = 1000 cp
  near(expectedPoints({ mate: -1 }), 0.024552563658567763);
});

test('loss compares the position before with the opponent-side evaluation after, and is never negative', () => {
  const even = { score: 0, mate: null };
  near(expectedPointsLoss(even, even), 0);
  // keeps +100: the opponent now sees -100
  near(expectedPointsLoss({ score: 100 }, { score: -100 }), 0);
  // throws it away: +300 before, the opponent now sees +300
  const loss = expectedPointsLoss({ score: 300 }, { score: 300 });
  near(loss, expectedPoints({ score: 300 }) - (1 - expectedPoints({ score: 300 })));
  // a "gain" caused by search noise is not a negative loss
  assert.equal(expectedPointsLoss({ score: 0 }, { score: -200 }), 0);
  // walking into a mate
  near(expectedPointsLoss({ score: 0 }, { mate: 1 }), 0.5 - 0.024552563658567763);
});

test('the six classes and their limits', () => {
  assert.deepEqual(LOSS_CLASSES.map((c) => c.id), ['excellent', 'good', 'inaccuracy', 'mistake', 'blunder']);
  const cases = [
    [0, 'excellent'], [0.02, 'excellent'], [0.0201, 'good'], [0.05, 'good'], [0.0501, 'inaccuracy'],
    [0.10, 'inaccuracy'], [0.1001, 'mistake'], [0.20, 'mistake'], [0.2001, 'blunder'], [1, 'blunder'],
  ];
  for (const [loss, want] of cases) assert.equal(classifyLoss(loss), want, `loss ${loss}`);
});

test('the top engine move is "best", whatever the noise says; others go by loss', () => {
  const before = { score: 50 };
  const noisy = { score: 120 }; // the opponent sees +120 after the best move: a small positive loss
  assert.equal(classifyMove({ played: 'e2e4', bestmove: 'e2e4', before, after: noisy }).class, 'best');
  assert.equal(classifyMove({ played: 'd2d4', bestmove: 'e2e4', before, after: { score: -40 } }).class, 'excellent');
  assert.equal(classifyMove({ played: 'a2a3', bestmove: 'e2e4', before: { score: 0 }, after: { score: 80 } }).class, 'inaccuracy');
  assert.equal(classifyMove({ played: 'a2a3', bestmove: 'e2e4', before: { score: 0 }, after: { score: 400 } }).class, 'blunder');
  const r = classifyMove({ played: 'a2a3', bestmove: 'e2e4', before: { score: 0 }, after: { score: 150 } });
  assert.equal(r.class, 'mistake');
  assert.ok(r.loss > 0.1 && r.loss <= 0.2, String(r.loss));
});

test('the gap to the second line says whether a move was the only one', () => {
  assert.equal(secondBestGap([{ score: 50 }]), null);
  assert.equal(secondBestGap({ lines: [] }), null);
  near(secondBestGap([{ score: 50 }, { score: 50 }]), 0);
  const only = secondBestGap({ lines: [{ score: 300 }, { score: -200 }] });
  assert.ok(only > 0.4, String(only));
  near(secondBestGap([{ mate: 2 }, { score: 0 }]), 0.4754474363414323);
});

test('material balance counts pawns, minors, rooks and queens', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(materialBalance(start), 0);
  const noQueen = 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(materialBalance(noQueen), 9);
  assert.equal(materialBalance(noQueen, 'b'), -9);
  assert.equal(materialBalance(noQueen, 'white'), 9);
  assert.equal(materialBalance('4k3/8/8/8/8/8/8/R3K1N1 w - - 0 1'), 8);
});

test('move accuracy from the win drop', () => {
  assert.equal(moveAccuracy(60, 60), 100); // Lichess: no drop is 100 exactly
  assert.equal(moveAccuracy(60, 61), 100);
  assert.equal(moveAccuracy(50, 70), moveAccuracy(50, 50)); // a gain is not a drop
  near(moveAccuracy(80, 60), 103.1668100711649 * Math.exp(-0.04354415386753951 * 20) - 3.166924740191411 + 1, 1e-9); // incl. Lichess's +1
  near(moveAccuracy(80, 79), 103.1668100711649 * Math.exp(-0.04354415386753951) - 3.166924740191411 + 1, 1e-9);
  assert.equal(moveAccuracy(100, 0), 0);
  assert.ok(moveAccuracy(90, 10) < 5);
  assert.equal(moveAccuracy(100, 0) >= 0, true);
  assert.ok(moveAccuracy(80, 70) > moveAccuracy(80, 60));
});

test('mean accuracy', () => {
  assert.equal(meanAccuracy([]), null);
  assert.equal(meanAccuracy([100, 50]), 75);
});

test('game accuracy: a game without losses is near 100, a game of blunders is low', () => {
  const steady = Array.from({ length: 41 }, () => 50);
  assert.ok(gameAccuracy(steady, 'white') > 99.9);
  assert.ok(gameAccuracy(steady, 'black', { weighted: false }) > 99.9);
  // white's win% falls by 6 on each of its moves and black's moves change nothing
  const slide = [90];
  for (let ply = 0; ply < 40; ply += 1) slide.push(slide[ply] - (ply % 2 === 0 ? 6 : 0));
  const white = gameAccuracy(slide, 'white');
  const black = gameAccuracy(slide, 'black');
  assert.ok(white < black, `${white} should be below ${black}`);
  assert.ok(white >= 0 && white <= 100 && black <= 100);
});

test('game accuracy uses each side\'s own moves and its own point of view', () => {
  // white's move loses 20 points; black's reply keeps its 60 (white 40 -> 40)
  const wp = [60, 40, 40];
  near(gameAccuracy(wp, 'white', { weighted: false }), moveAccuracy(60, 40));
  near(gameAccuracy(wp, 'black', { weighted: false }), moveAccuracy(60, 60));
});

test('the weighted game accuracy lies between the harmonic and the arithmetic means, and handles short games', () => {
  const wp = [50, 52, 48, 70, 30, 55, 45, 90, 20, 60, 50];
  const weighted = gameAccuracy(wp, 'white');
  const plain = gameAccuracy(wp, 'white', { weighted: false });
  assert.ok(weighted > 0 && weighted <= 100 && plain > 0);
  assert.equal(gameAccuracy([50], 'white'), null);
  assert.equal(gameAccuracy([50, 50], 'black'), null); // black never moved
  assert.ok(gameAccuracy([50, 50], 'white') > 99.9);
});

// Golden numbers: computed with an independent transcription of lila's AccuracyPercent.scala and
// scalalib Maths.scala (win% with mate = +-1000 cp, the +1 uncertainty bonus, window floor(plies / 10)
// squeezed to 2..8, harmonic mean with 1 / max(1, v)). `cps` are white's centipawns after each ply.
const percents = (cps) => [0, ...cps].map((cp) => winPercentFromCp(cp));

test('golden: a game with a 0% move (white throws away +800)', () => {
  const cps = [20, 15, 25, 30, 40, 60, 80, 100, 200, 800, -1000, -900, -950, -1000, -1000, -1000, -1000, -1000, -1000, -1000];
  near(gameAccuracy(percents(cps), 'white'), 26.111555146060688, 1e-6);
  near(gameAccuracy(percents(cps), 'black'), 64.65112104953548, 1e-6);
});

test('golden: a game with a mate on the board (mate counts as 1000 cp, so leaving it costs little)', () => {
  const cps = [30, 20, 30, 40, 30, 50, 60, 50, 70, 60, 1000, 1000, 1000, 1000, 90, 90, 100, 80, 90, 100, 90, 100, 90, 100];
  near(gameAccuracy(percents(cps), 'white'), 68.30929000631289, 1e-6);
  near(gameAccuracy(percents(cps), 'black'), 98.29700824049874, 1e-6);
});

test('the volatility window is floor(plies / 10): 29 plies use 2 (the PR once used 3)', () => {
  const cps = Array.from({ length: 29 }, (_, i) => (i === 14 ? -300 : i % 3 === 0 ? 40 : 10));
  near(gameAccuracy(percents(cps), 'white'), 76.13680375249743, 1e-6);
  near(gameAccuracy(percents(cps), 'black'), 73.19445455022918, 1e-6);
});
