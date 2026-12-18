// Scoring helpers for Stockfish evaluations (#285): win probability, expected points, move and
// game accuracy, and the chess.com-style classes by expected-points loss. Pure functions, no DOM,
// no engine. The game review (#291) and find-the-move (#292) build on them.
//
// Every evaluation here is an object with `score` (or `cp`) in centipawns and/or `mate` (moves to
// mate), the shape StockfishEngine.analyse() returns, and is **from the point of view of the side
// to move in the position it was searched in**, as the engine reports it. A function that needs
// the other side's view says so; flip with `1 - expectedPoints(e)` or `100 - winPercent(e)`.
//
// This is deliberately a different curve from the gap finder's (site/js/gaps/analyse.js, a 400-point
// logistic with its own thresholds, kept in step with the Python): that one decides what the report
// flags, this one is for the review and find-the-move pages.

/** Lichess's constant: win% = 50 + 50 * (2 / (1 + exp(-K * cp)) - 1). */
export const WIN_K = 0.00368208;
/** Lichess clamps centipawns to this before the formula, so a huge lead is not read as a bigger one. */
export const CP_CLAMP = 1000;

/** Loss classes by expected-points loss (chess.com style), best first. `max` is inclusive. */
export const LOSS_CLASSES = [
  { id: 'excellent', max: 0.02 },
  { id: 'good', max: 0.05 },
  { id: 'inaccuracy', max: 0.10 },
  { id: 'mistake', max: 0.20 },
  { id: 'blunder', max: Infinity },
];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const has = (x) => x !== null && x !== undefined;

/** The centipawn number of an evaluation: `score`, else `cp`, else 0. */
const cpOf = (e) => (has(e.score) ? e.score : has(e.cp) ? e.cp : 0);

/** winPercentFromCp: Lichess's win probability, 0 to 100, of the side the centipawns are for. */
export function winPercentFromCp(cp) {
  const c = clamp(cp, -CP_CLAMP, CP_CLAMP);
  return 50 + 50 * (2 / (1 + Math.exp(-WIN_K * c)) - 1);
}

/**
 * winPercent: win probability, 0 to 100, for the side the evaluation is from. Like Lichess
 * (WinPercent.fromMate), a mate is worth +-1000 centipawns: 97.54 for the side mating, 2.46 for the
 * side mated (mate 0, mated now, included), not 100 and 0.
 */
export function winPercent(evaluation) {
  if (has(evaluation.mate)) return winPercentFromCp(evaluation.mate > 0 ? CP_CLAMP : -CP_CLAMP);
  return winPercentFromCp(cpOf(evaluation));
}

/** expectedPoints: winPercent / 100, a score between 0 and 1 (a draw is not modelled: 0.5 is "even"). */
export const expectedPoints = (evaluation) => winPercent(evaluation) / 100;

/**
 * expectedPointsLoss: what the move played cost the mover, in expected points, never below 0.
 * `before` is the engine's evaluation of the position before the move (the mover to move),
 * `after` of the position after it (the opponent to move), so the second is flipped here.
 */
export function expectedPointsLoss(before, after) {
  return Math.max(0, expectedPoints(before) - (1 - expectedPoints(after)));
}

/** classifyLoss: 'excellent', 'good', 'inaccuracy', 'mistake' or 'blunder' for an expected-points loss. */
export function classifyLoss(loss) {
  for (const c of LOSS_CLASSES) if (loss <= c.max) return c.id;
  return 'blunder';
}

/**
 * classifyMove: the class of a move played.
 *   played    the move (UCI); bestmove  the engine's top move in the position before it
 *   before    evaluation of the position before the move; after  of the position after it
 * 'best' when it is the engine's top move, else classifyLoss of its loss. Book, great, brilliant and
 * miss are decided by the review page from `secondBestGap` and `materialBalance` below.
 * Returns {class, loss}.
 */
export function classifyMove({ played, bestmove, before, after }) {
  const loss = expectedPointsLoss(before, after);
  if (has(played) && played === bestmove) return { class: 'best', loss };
  return { class: classifyLoss(loss), loss };
}

/**
 * secondBestGap: how much better the top line is than the second, in expected points (0 to 1), from
 * a multipv result's `lines` (or the result itself). Large means there is only one good move; null
 * with fewer than two lines. The review uses it to find "great" moves.
 */
export function secondBestGap(lines) {
  const list = Array.isArray(lines) ? lines : lines?.lines;
  if (!list || list.length < 2) return null;
  return Math.max(0, expectedPoints(list[0]) - expectedPoints(list[1]));
}

const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/**
 * materialBalance: material in pawns (pawn 1, knight 3, bishop 3, rook 5, queen 9) from a FEN, white
 * minus black. With `color` ('w' or 'b' or 'white' or 'black'), from that side's point of view. Compare
 * the balance before and after a move and its reply to see a sacrifice (for "brilliant").
 */
export function materialBalance(fen, color = 'w') {
  let balance = 0;
  for (const ch of fen.split(' ')[0]) {
    const v = VALUES[ch.toLowerCase()];
    if (v) balance += ch === ch.toLowerCase() ? -v : v;
  }
  return String(color)[0].toLowerCase() === 'b' ? -balance : balance;
}

// ------------------------------------------------------------------ accuracy

/**
 * moveAccuracy: Lichess's accuracy of one move (AccuracyPercent.fromWinPercents), 0 to 100, from the
 * mover's win% before the move and after it (the mover's point of view both times, so
 * after = 100 - the opponent's win%). 100 when the win% did not drop; otherwise
 * 103.1668100711649 * exp(-0.04354415386753951 * drop) - 3.166924740191411 + 1, where the +1 is Lichess's
 * "uncertainty bonus", clamped to 0..100.
 */
export function moveAccuracy(winBefore, winAfter) {
  if (winAfter >= winBefore) return 100;
  const drop = winBefore - winAfter;
  return clamp(103.1668100711649 * Math.exp(-0.04354415386753951 * drop) - 3.166924740191411 + 1, 0, 100);
}

/** meanAccuracy: the plain mean of move accuracies; null for none. */
export function meanAccuracy(accuracies) {
  return accuracies.length ? accuracies.reduce((a, b) => a + b, 0) / accuracies.length : null;
}

const stdev = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

/**
 * gameAccuracy: one side's accuracy over a game, 0 to 100 (null when it made no move).
 *   whiteWinPercents  white's win% in every position of the game, from the start (length plies + 1)
 *   color             'white' or 'black' (or 'w' or 'b')
 *   weighted          true (default): Lichess's method, the mean of the move accuracies weighted by how
 *                     volatile the position was and the harmonic mean, averaged; false: the plain mean
 */
export function gameAccuracy(whiteWinPercents, color, { weighted = true } = {}) {
  const moves = whiteWinPercents.length - 1;
  if (moves < 1) return null;
  const white = String(color)[0].toLowerCase() === 'w';
  const mine = (ply) => (ply % 2 === 0) === white; // ply 0 is white's first move
  const pov = (w) => (white ? w : 100 - w);

  const accuracies = [];
  const plies = [];
  for (let ply = 0; ply < moves; ply += 1) {
    if (!mine(ply)) continue;
    accuracies.push(moveAccuracy(pov(whiteWinPercents[ply]), pov(whiteWinPercents[ply + 1])));
    plies.push(ply);
  }
  if (!accuracies.length) return null;
  if (!weighted) return meanAccuracy(accuracies);

  // one window per move: the first windows repeat the opening one, then it slides
  const size = clamp(Math.floor(moves / 10), 2, 8); // moves = plies played, as in Lichess
  const windows = [];
  for (let i = 0; i < Math.min(whiteWinPercents.length, size) - 2; i += 1) windows.push(whiteWinPercents.slice(0, size));
  if (whiteWinPercents.length < size) windows.push(whiteWinPercents); // a short game: one window of everything
  for (let i = 0; i + size <= whiteWinPercents.length; i += 1) windows.push(whiteWinPercents.slice(i, i + size));
  const weights = plies.map((ply) => clamp(stdev(windows[Math.min(ply, windows.length - 1)]), 0.5, 12));

  const weightedMean = accuracies.reduce((s, a, i) => s + a * weights[i], 0) / weights.reduce((a, b) => a + b, 0);
  const harmonic = accuracies.length / accuracies.reduce((s, a) => s + 1 / Math.max(1, a), 0);
  return (weightedMean + harmonic) / 2;
}
