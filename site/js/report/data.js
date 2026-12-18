// The report's arithmetic (#201 stage 1, story CB-9; #287). No DOM, so Node can test it.
//
// A report is shaped like site/js/report/sample.js. Gaps are ranked on the
// player's own rates and costs only: there is no band data to compare with.

import { GAPS } from './copy.js';

/** Rate per 100 measured games, rounded to a whole number for display. */
export const per100 = (n, of) => (of ? Math.round((n / of) * 100) : 0);

/**
 * The band a rating sits in and the one to aim at: the hundred below the
 * rating, and two hundred above that (1710 -> 1700, aiming at 1900). With no
 * usable rating there is no band, and none is made up.
 * @returns {{band: number|null, nextBand: number|null}}
 */
export function bandFor(rating) {
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating <= 0) return { band: null, nextBand: null };
  const band = Math.floor(rating / 100) * 100;
  return { band, nextBand: band + 200 };
}

/** What a gap costs when it happens: the mean drop in expected score over its flagged positions (the threshold when there are none). */
export function costOf(positions, threshold) {
  if (!positions.length) return threshold;
  return positions.reduce((sum, p) => sum + p.record.drop, 0) / positions.length;
}

/**
 * The report page's ranking. Every gap type with the player's own rate and what it cost, ranked by
 * impact = rate x cost: how often it happened (per game measured) times how
 * much of the position it gave away each time. Nothing is compared with other
 * players. Gaps that never happened come last (impact 0). Ties keep the order
 * of GAPS. ``positions`` of a row are its flagged positions, biggest drop first.
 */
export function rankByImpact(report) {
  const threshold = report.engine?.threshold ?? 0.15;
  const order = Object.keys(GAPS);
  const rows = order.filter((t) => report.gaps[t]).map((type) => {
    const g = report.gaps[type];
    const positions = report.positions.filter((p) => p.gap.label === type).sort((a, b) => b.record.drop - a.record.drop);
    const rate = g.measured ? g.games / g.measured : 0;
    const cost = costOf(positions, threshold);
    return { type, ...g, you: per100(g.games, g.measured), cost, impact: rate * cost, positions };
  });
  return rows.sort((a, b) => b.impact - a.impact || order.indexOf(a.type) - order.indexOf(b.type));
}

/**
 * The older ranking by distance to the next band's sample rate. The report no
 * longer uses it; the plan page (js/plan/build.js) still does, on the sample
 * figures kept in the stored ``norms``.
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

/** The top of the scale shared by every gap (plan page): the largest rate, rounded up to tens, at least 50. */
export function scaleMax(rows) {
  const most = Math.max(...rows.flatMap((r) => [r.you, r.next]));
  return Math.max(50, Math.ceil(most / 10) * 10);
}

/** The small label under the band: "now", plus the rating only when there is one. */
export function nowLabel(player) {
  return Number.isFinite(player.rating) ? `now · rating ${player.rating}` : 'now';
}

/** "Your last N games on Site" with the date span only when both dates are known. */
export function gamesSpan(games, site) {
  const dates = games.from && games.to ? `, from ${games.from} to ${games.to},` : '';
  return `Your last ${games.analysed} games on ${site}${dates}`;
}
