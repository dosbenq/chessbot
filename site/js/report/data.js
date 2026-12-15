// The report's arithmetic (#201 stage 1, story CB-9). No DOM, so Node can test it.
//
// A report is shaped like site/js/report/sample.js.

import { GAPS } from './copy.js';

/** Rate per 100 measured games, rounded to a whole number for display. */
export const per100 = (n, of) => (of ? Math.round((n / of) * 100) : 0);

/**
 * Every gap type with the player's rate, the current and next band's rates,
 * and the distance to the next band. Sorted: largest distance first.
 */
export function rankGaps(report) {
  const { band, nextBand } = report.player;
  const rows = Object.keys(GAPS).filter((t) => report.gaps[t]).map((type) => {
    const g = report.gaps[type];
    const you = per100(g.games, g.measured);
    const next = report.norms[nextBand][type];
    const now = report.norms[band][type];
    return { type, ...g, you, next, now, distance: you - next, positions: report.positions.filter((p) => p.gap.label === type) };
  });
  return rows.sort((a, b) => b.distance - a.distance || Object.keys(GAPS).indexOf(a.type) - Object.keys(GAPS).indexOf(b.type));
}

/** The top of the scale shared by every gap: the largest rate, rounded up to tens, at least 50. */
export function scaleMax(rows) {
  const most = Math.max(...rows.flatMap((r) => [r.you, r.next]));
  return Math.max(50, Math.ceil(most / 10) * 10);
}

