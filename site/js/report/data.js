// The report's arithmetic (#201 stage 1, story CB-9; #287). No DOM, so Node can test it.
//
// A report is shaped like site/js/report/sample.js. Gaps are ranked on the
// player's own rates and costs only: there is no band data to compare with.

import { GAPS, EARLY_GAMES } from './copy.js';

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
 * The ranking of the report and of the plan. Every gap type with the player's own rate and what it cost, ranked by
 * impact = rate x cost: how often it happened (per game analysed) times how
 * much of the position it gave away each time. Nothing is compared with other
 * players. Gaps that never happened come last (impact 0). Ties keep the order
 * of GAPS. Moves without a proven cause are not a gap and are never ranked. ``positions`` of a row are
 * its flagged positions, biggest drop first.
 */
export function rankByImpact(report) {
  const threshold = report.engine?.threshold ?? 0.15;
  const order = Object.keys(GAPS);
  const rows = order.filter((t) => report.gaps[t]).map((type) => {
    const g = report.gaps[type];
    const positions = report.positions.filter((p) => p.gap.label === type).sort((a, b) => b.record.drop - a.record.drop);
    // Per game analysed, so the gaps are comparable ("how often per 100 games"). A wins-only count
    // (``measured`` = games that were won) would inflate wins let slip; time trouble, measured only
    // where clocks exist, keeps its own base.
    const base = GAPS[type].unit === 'wins' ? report.games?.analysed ?? g.measured : g.measured;
    const rate = base ? g.games / base : 0;
    const cost = costOf(positions, threshold);
    return { type, ...g, you: per100(g.games, g.measured), cost, impact: rate * cost, positions };
  });
  return rows.sort((a, b) => b.impact - a.impact || order.indexOf(a.type) - order.indexOf(b.type));
}

/** The small label under the band: "now", plus the rating only when there is one, with its time control when known. */
export function nowLabel(player) {
  if (!Number.isFinite(player.rating)) return 'now';
  return `now · ${player.timeClass ? `${player.timeClass.toLowerCase()} ` : ''}rating ${player.rating}`;
}

/** "Your last N games on Site" with the date span only when both dates are known. */
export function gamesSpan(games, site) {
  const dates = games.from && games.to ? `, from ${games.from} to ${games.to},` : '';
  return `Your last ${games.analysed} games on ${site}${dates}`;
}

/**
 * Whether two rates differ by more than chance: the 95% interval of the difference (Agresti and
 * Caffo: one success and one failure added to each side) leaves out zero.
 */
export function clearlyDiffers(a, b) {
  const pa = (a.games + 1) / (a.measured + 2);
  const pb = (b.games + 1) / (b.measured + 2);
  const se = Math.sqrt((pa * (1 - pa)) / (a.measured + 2) + (pb * (1 - pb)) / (b.measured + 2));
  return Math.abs(pa - pb) > 1.96 * se;
}

/**
 * This report against the last one (#357), from the summaries of js/app/history.js. Each game counts
 * once: a game in both reports belongs to the last one, so ``now`` is only the games that are new
 * since. Games older than the last report are not "since" it and are left out. Dates are whole days, so
 * for a game of the last report's newest day, or without a date, the order decides: imports list the
 * newest game first, so it is new only when it comes before every game of the last report. When the
 * games are not in that order it is left out, because nothing shows that it is new.
 *
 * ``verdict`` of a gap: 'early' when either side has fewer than EARLY_GAMES games, else 'less' or
 * 'more' when the rates differ by more than chance, else 'unclear'.
 *
 * @param {{current: object, last: object}} pair
 * @param {{showed: Function, measurable: Function}} flags  the readers of a row's flags (history.js)
 * @returns {{fresh: number, shared: number, older: number, gaps: object[]}|null}  null when it cannot be told which games are new
 */
export function compareReports({ current, last }, { showed, measurable }) {
  const had = new Set(last.ids);
  const games = [...new Map(current.rows.map((r) => [r[0], r])).values()];
  // Some of the last report's games are unknown: only the dates can tell, so every game needs one.
  if (last.partial && (!last.newest || games.some((r) => !r[1]))) return null;
  const unseen = games.filter((r) => !had.has(r[0]));
  const days = games.map((r) => r[1]).filter(Boolean);
  const newestFirst = days.every((d, i) => i === 0 || d <= days[i - 1]);
  const firstShared = games.findIndex((r) => had.has(r[0]));
  const leads = new Set(firstShared < 0 ? games : newestFirst ? games.slice(0, firstShared) : []);
  const fresh = unseen.filter((r) => (r[1] && last.newest && r[1] !== last.newest ? r[1] > last.newest : leads.has(r)));
  const gaps = [];
  for (const type of Object.keys(GAPS)) {
    const then = last.gaps[type];
    const base = fresh.filter((r) => measurable(r[2], type));
    const now = { measured: base.length, games: base.filter((r) => showed(r[2], type)).length };
    if (!then?.measured || !now.measured || !(then.games || now.games)) continue;
    const early = Math.min(then.measured, now.measured) < EARLY_GAMES;
    const verdict = early ? 'early' : !clearlyDiffers(then, now) ? 'unclear' : now.games / now.measured < then.games / then.measured ? 'less' : 'more';
    gaps.push({ type, then: { ...then, rate: per100(then.games, then.measured) }, now: { ...now, rate: per100(now.games, now.measured) }, verdict });
  }
  return { fresh: fresh.length, shared: games.length - unseen.length, older: unseen.length - fresh.length, gaps };
}
