// How hard a position from the player's own games is, from what was checked (#240, story CB-29).
//
// Four things, all read off the stored record and the board:
//   * how soon the engine's line pays off: the first ply at which the side to
//     move is ahead in material or has given mate (never within the line = hardest)
//   * whether the best move is a capture or a check (forcing moves are easier to spot)
//   * the size of the swing (a big drop is plain to see, a small one is subtle)
//   * nothing else: no engine is run here.
// Pure apart from chess.js, which gives the move's flags.

import { Chess } from '../../vendor/chess.js/chess.js';

export const HARD_AT = 2;
export const ABOVE = 1600; // players above this rating get the harder positions first

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const balance = (chess, side) => {
  let n = 0;
  for (const row of chess.board()) for (const sq of row) if (sq) n += (sq.color === side ? 1 : -1) * VALUE[sq.type];
  return n;
};

/**
 * The 1-based ply of the line at which the side to move is first ahead of
 * where it started in material, or mates; null if that never happens in the
 * line (a quiet or positional idea) or the line cannot be played.
 */
export function payoffPly(fen, line) {
  try {
    const chess = new Chess(fen);
    const side = chess.turn();
    const start = balance(chess, side);
    for (let i = 0; i < line.length; i++) {
      const u = line[i];
      chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      if (chess.isCheckmate() || balance(chess, side) > start) return i + 1;
    }
  } catch { /* an unreadable position or line has no payoff */ }
  return null;
}

/** {score, hard, forcing, payoff, plies, drop} for one own item (see own.js). */
export function difficulty(o) {
  let forcing = false;
  try {
    const m = new Chess(o.fen).move({ from: o.best.slice(0, 2), to: o.best.slice(2, 4), promotion: o.best[4] });
    forcing = /[x+#]/.test(m.san);
  } catch { /* an unreadable position is ranked as not forcing */ }
  const line = Array.isArray(o.bestLine) && o.bestLine.length ? o.bestLine : [o.best];
  const plies = line.length;
  const payoff = payoffPly(o.fen, line);
  const drop = Number.isFinite(o.drop) ? o.drop : 0;
  let score = payoff === null ? 2 : payoff >= 3 ? 1 : 0;
  score += forcing ? -1 : 1;
  score += drop < 0.2 ? 1 : drop >= 0.35 ? -1 : 0;
  return { score, hard: score >= HARD_AT, forcing, payoff, plies, drop };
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
