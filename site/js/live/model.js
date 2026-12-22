// The pure parts of the live view (#211, story CB-18): no DOM, so Node can test them.
//
// Scores here are always from White's side. A record from chessbot/gaps/analyse.py
// (MoveRecord.public()) carries the mover's expected score before and after the
// move (the logistic of the centipawn score, 0 to 1). It may also carry the
// engine's own white-side numbers, `cp` (centipawns) or `mate` (moves to mate,
// positive when White mates), for the position after the move. When it does, the
// bar and the label use them; when it does not, they are recovered from the
// expected score.

/** The logistic the Elo system uses, same as chessbot/gaps/analyse.py: centipawns to expected score. */
export function expected(cp) {
  return 1 / (1 + Math.pow(10, -cp / 400));
}

/** The inverse: an expected score (strictly between 0 and 1) back to centipawns. */
export function centipawns(e) {
  return 400 * Math.log10(e / (1 - e));
}

/** A forced mate (or a finished game) comes through as 0 or 1: a winning position, not a result. */
const DECIDED = 1e-4;

/**
 * The position after the move in `record`, as {white, cp, mate, decided}:
 *   white    White's expected score, 0 to 1
 *   cp       centipawns for White, or null when mate or decided
 *   mate     moves to mate (positive: White mates), or null
 *   decided  true when only the expected score is known and it is 0 or 1
 */
export function recordScore(record) {
  if (record && Number.isFinite(record.mate) && record.mate !== 0) {
    return { white: record.mate > 0 ? 1 : 0, cp: null, mate: record.mate, decided: false };
  }
  if (record && Number.isFinite(record.cp)) {
    return { white: expected(record.cp), cp: record.cp, mate: null, decided: false };
  }
  const mover = record && record.color === 'black' ? 'black' : 'white';
  const e = clamp01(record && Number.isFinite(record.expected_after) ? record.expected_after : 0.5);
  const white = mover === 'white' ? e : 1 - e;
  if (white <= DECIDED || white >= 1 - DECIDED) return { white: Math.round(white), cp: null, mate: null, decided: true };
  return { white, cp: centipawns(white), mate: null, decided: false };
}

/** The position before the move, from the mover's expected score before it (never a mate). */
export function recordScoreBefore(record) {
  const mover = record && record.color === 'black' ? 'black' : 'white';
  const e = clamp01(record && Number.isFinite(record.expected_before) ? record.expected_before : 0.5);
  const white = mover === 'white' ? e : 1 - e;
  if (white <= DECIDED || white >= 1 - DECIDED) return { white: Math.round(white), cp: null, mate: null, decided: true };
  return { white, cp: centipawns(white), mate: null, decided: false };
}

/** How far a bar may show an ordinary score: the ends are kept for mate, so that mate never looks like "+9". */
export const BAR_LIMIT = 0.03;

/**
 * The share of the bar that is White's, 0 to 1. An ordinary score is the
 * expected score squeezed into [BAR_LIMIT, 1 - BAR_LIMIT]; only a mate (or a
 * decided game) fills the bar. So +30 pawns and mate in 3 are told apart.
 */
export function barShare(score) {
  if (score.mate !== null || score.decided) return score.white >= 0.5 ? 1 : 0;
  return Math.min(1 - BAR_LIMIT, Math.max(BAR_LIMIT, score.white));
}

/** The words on the bar: "+1.4", "-0.6", "0.0", "M3", "-M2" (a minus sign, not a hyphen), or "+M" / "\u2212M" for a winning position known only from the expected score. */
export function scoreLabel(score) {
  if (score.mate !== null) return `${score.mate < 0 ? '\u2212' : ''}M${Math.abs(score.mate)}`;
  if (score.decided) return score.white >= 0.5 ? '+M' : '\u2212M';
  const pawns = score.cp / 100;
  const rounded = Math.round(Math.abs(pawns) * 10) / 10;
  if (rounded === 0) return '0.0';
  const text = rounded >= 10 ? String(Math.round(rounded)) : rounded.toFixed(1);
  return `${pawns < 0 ? '\u2212' : '+'}${text}`;
}

/** Within this many centipawns (0.3 pawns) neither side is called better. */
export const LEVEL_CP = 30;

/** The same in a sentence for the live view and a screen reader: who is better and by how much. */
export function scoreSpeech(score) {
  if (score.mate !== null) return `${score.mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(score.mate)}`;
  if (score.decided) return score.white >= 0.5 ? 'White has a winning position' : 'Black has a winning position';
  const pawns = Math.abs(score.cp) / 100;
  if (Math.abs(score.cp) <= LEVEL_CP) return 'Level';
  return `${score.cp > 0 ? 'White' : 'Black'} is better by ${pawns >= 10 ? Math.round(pawns) : pawns.toFixed(1)} pawns`;
}

/** Which colour the bar's label sits with (the side that is ahead), so it can sit on that side's end. */
export function labelSide(score) {
  return score.white >= 0.5 ? 'white' : 'black';
}

/**
 * The points of the evaluation graph. `series` is [{ply, white}] in play order,
 * `white` White's expected score (0 to 1). The graph is `width` by `height`
 * units, White's win at the top. The x axis covers `minSpan` plies at least, so
 * a game that has just begun does not stretch across the whole graph and a long
 * one never overflows it.
 * Returns {points: [{x, y, ply, white}], mid, line, area} where `mid` is the y of
 * an even position and `line` and `area` are SVG path data.
 */
export function graphPoints(series, width, height, { minSpan = 40, pad = 0 } = {}) {
  const span = Math.max(minSpan, series.length ? series[series.length - 1].ply : 0);
  const w = width - 2 * pad;
  const h = height - 2 * pad;
  const num = (v) => Math.round(v * 100) / 100;
  const points = series.map((s) => ({
    x: num(pad + (s.ply / span) * w),
    y: num(pad + (1 - clamp01(s.white)) * h),
    ply: s.ply,
    white: s.white,
  }));
  const mid = num(pad + h / 2);
  if (!points.length) return { points, mid, line: '', area: '' };
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');
  const last = points[points.length - 1];
  const first = points[0];
  const area = `${line} L${last.x} ${num(pad + h)} L${first.x} ${num(pad + h)} Z`;
  return { points, mid, line, area };
}

/** The nearest point of the graph to an x position (for hover and touch), or -1 when there are none. */
export function nearestPoint(points, x) {
  let best = -1;
  let gap = Infinity;
  points.forEach((p, i) => {
    const d = Math.abs(p.x - x);
    if (d < gap) { gap = d; best = i; }
  });
  return best;
}

export const GAP_NAMES = {
  time_trouble: 'Time trouble',
  hung_piece: 'Hung piece',
  missed_tactic: 'Missed tactic',
  king_safety: 'King safety',
  threw_away_win: 'Threw away a win',
  opening_trouble: 'Opening trouble',
  other: 'Other',
};

/** A gap label from chessbot/gaps/classify.py in words; an unknown label is humanised, never dropped. */
export function gapName(label) {
  if (!label) return '';
  if (GAP_NAMES[label]) return GAP_NAMES[label];
  const s = String(label).replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The cost of a move as the card shows it: "-18" for a drop of 0.18 of the expected score, in points of 100. */
export function dropPoints(drop) {
  return Math.round(Math.max(0, drop) * 100);
}

/** "17. Rxf5" for White, "17... Rxf5" for Black. */
export function moveLabel(record) {
  return `${record.move_number}${record.color === 'black' ? '...' : '.'} ${record.san}`;
}

function clamp01(v) { return Math.min(1, Math.max(0, v)); }
