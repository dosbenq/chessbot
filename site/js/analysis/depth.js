// How deep the analysis board searches, and how a result is written (#310). Pure: no page, no engine,
// no clock. Limits are node counts only, so the same position and the same step give the same answer.

/**
 * The search steps, in nodes. Each step is a fresh search of the position (the engine clears its
 * table for every request), so a step's answer never depends on the steps before it. On the lite
 * single-threaded build these reach about depth 13, 17, 22 and 26 from the start position.
 */
export const STEPS = Object.freeze([100000, 500000, 2000000, 8000000]);

/**
 * The number on the evaluation bar (#341): no sign (the fill it sits on says whose it is), one decimal under ten
 * pawns and none from ten on, mates as "M3". At most four characters, so it fits the narrowest bar at 12 px.
 */
export function barText(score) {
  if (score?.winner) return score.winner === 'white' ? '1-0' : '0-1';
  if (score?.mate !== null && score?.mate !== undefined) return `M${Math.abs(score.mate)}`;
  const pawns = Math.abs(score?.cp ?? 0) / 100;
  return pawns >= 9.95 ? String(Math.round(pawns)) : pawns.toFixed(1);
}

/** The step whose answer the threat and the "why" are searched at: the second, or the only one. */
export const SIDE_STEP = 1;

/** Steps from an address like "100000,500000": whole numbers, ascending, between 1 and 64 million. null when it is not that. */
export function parseSteps(text) {
  if (!text) return null;
  const list = String(text).split(',').map((s) => Number(s.trim()));
  if (!list.length || list.length > 8) return null;
  if (!list.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 64000000 && (i === 0 || n > list[i - 1]))) return null;
  return list;
}

/**
 * The evaluation as the person reads it, from White's point of view (as Lichess and chess.com do):
 * "+1.4", "-0.6", "0.0", "M3" (White mates in 3), "-M2" (Black mates in 2), "1-0" and "0-1" once it is over.
 * `score` is {cp, mate} or {winner}, white's side.
 */
export function evalText(score) {
  if (score.winner) return score.winner === 'white' ? '1-0' : '0-1';
  if (score.mate !== null && score.mate !== undefined) return score.mate === 0 ? '0-1' : `${score.mate < 0 ? '-' : ''}M${Math.abs(score.mate)}`;
  const tenths = Math.round(score.cp / 10);
  if (tenths === 0) return '0.0';
  return `${tenths > 0 ? '+' : '-'}${(Math.abs(tenths) / 10).toFixed(1)}`;
}

/** The same in a sentence for a screen reader: "plus 1.4 for White", "mate in 3 for Black". */
export function evalSpoken(score) {
  if (score.winner) return `${score.winner === 'white' ? 'White' : 'Black'} has won`;
  if (score.mate !== null && score.mate !== undefined) return score.mate === 0 ? 'Black has won' : `mate in ${Math.abs(score.mate)} for ${score.mate > 0 ? 'White' : 'Black'}`;
  const text = evalText(score);
  if (text === '0.0') return 'level';
  return `${text.slice(1)} pawns for ${score.cp > 0 ? 'White' : 'Black'}`;
}

/** "depth 22" */
export const depthText = (depth) => `depth ${depth}`;

/** "2,000,000 nodes" (a fixed locale, so the text is the same everywhere). */
export const nodesText = (n) => `${Number(n).toLocaleString('en-US')} nodes`;

/**
 * Where the search is, for the status line. `index` is the step just finished (0-based), `total` the steps.
 * "Looking deeper" while there are more steps, "Done" on the last (the depth reached is beside the score).
 */
export function progressText({ index, total }) {
  return index + 1 < total ? 'Looking deeper' : 'Done';
}

/** A line's evaluation for the person who moves: the engine's `score` is for the side to move, this is White's. */
export function whiteView(line, whiteToMove) {
  const sign = whiteToMove ? 1 : -1;
  const isMate = line.mate !== null && line.mate !== undefined;
  return { cp: isMate ? null : sign * line.score, mate: isMate ? sign * line.mate : null };
}
