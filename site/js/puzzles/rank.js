// How hard a position from the player's own games is, from what was checked (#240, story CB-29).
//
// Four things, all read off the stored record and the board:
//   * the length of the engine's winning line (more moves to see = harder)
//   * whether the best move is a capture or a check (forcing moves are easier to spot)
//   * the size of the swing (a big drop is plain to see, a small one is subtle)
//   * nothing else: no engine is run here.
// Pure apart from chess.js, which gives the move's flags.

import { Chess } from '../../vendor/chess.js/chess.js';

export const HARD_AT = 2;
export const ABOVE = 1600; // players above this rating get the harder positions first

/** {score, quick, forcing, plies, drop} for one own item (see own.js). */
export function difficulty(o) {
  let forcing = false;
  try {
    const m = new Chess(o.fen).move({ from: o.best.slice(0, 2), to: o.best.slice(2, 4), promotion: o.best[4] });
    forcing = /[x+#]/.test(m.san);
  } catch { /* an unreadable position is ranked as not forcing */ }
  const plies = Array.isArray(o.bestLine) ? o.bestLine.length : 1;
  const drop = Number.isFinite(o.drop) ? o.drop : 0;
  let score = plies >= 4 ? 2 : plies >= 2 ? 1 : 0;
  score += forcing ? -1 : 1;
  score += drop < 0.2 ? 1 : drop >= 0.35 ? -1 : 0;
  return { score, hard: score >= HARD_AT, forcing, plies, drop };
}

export const labelOf = (d) => (d.hard ? 'Harder' : 'Quick check');

/**
 * The items with ``difficulty`` and ``label`` added, in teaching order: quick
 * checks first for players up to ABOVE, the harder ones first above it (a
 * missing rating counts as up to). Ties keep the biggest swing first, then the input order.
 */
export function rankOwn(items, rating) {
  const lead = Number.isFinite(rating) && rating > ABOVE ? -1 : 1;
  return items
    .map((o, i) => { const d = difficulty(o); return { o: { ...o, difficulty: d, label: labelOf(d) }, i, d }; })
    .sort((a, b) => lead * (a.d.score - b.d.score) || b.d.drop - a.d.drop || a.i - b.i)
    .map(({ o }) => o);
}
