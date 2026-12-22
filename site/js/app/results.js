// The finished analysis, in the shape the report and the plan read (CB-26, #229).
//
// Stored in localStorage under RESULTS_KEY as
//   {version: 1, savedAt, report, games: [{index, headers, color, pgn, records}]}
// where ``report`` has exactly the shape of SAMPLE in site/js/report/sample.js
// (without sample: true) and ``records`` are MoveRecord.public() for the
// player's moves. It never leaves the visitor's browser. ``player.band`` and
// ``player.nextBand`` come from the rating (bandFor): the hundred below it and
// two hundred above that, or null with no rating. ``norms`` are still the sample
// figures (normsSample: true), keyed 1450/1600 as before, so nothing relabels them
// as the player's own band; the report page shows none of them.
// ``player.filter`` is the time control chosen before the import ('all', 'bullet',
// 'blitz' or 'rapid') and ``player.timeClass`` the one ``player.rating`` comes
// from (null when the games do not say). Results stored before #367 have neither.

import { SAMPLE } from '../report/sample.js';
import { bandFor } from '../report/data.js';
import { flagsOf, rowOf, note, noted, plan, write } from './history.js';
import { timeClassOf } from './importers.js';

export const RESULTS_KEY = 'gapfinder.results.v1';

/** The gap types the report knows (the classifier's names); anything else is not reported as a gap. */
export const REPORT_TYPES = ['hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'time_trouble'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const POSITIONS_PER_TYPE = 12;
const WINNING = 0.85; // as classify.js: a position this good counts as "winning"

/** "2026.12.12" -> Date parts, or null when the tag is missing or partial. */
function parseDate(tag) {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(tag || '');
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}

/** The date range of the games, in the report's words: "14 September" to "12 December 2026". */
export function dateRange(headersList) {
  const dates = headersList.map((h) => parseDate(h.Date)).filter(Boolean)
    .sort((a, b) => a.y - b.y || a.m - b.m || a.d - b.d);
  if (!dates.length) return { from: '', to: '' };
  const a = dates[0];
  const b = dates[dates.length - 1];
  const text = (x, year) => `${x.d} ${MONTHS[x.m - 1]}${year ? ` ${x.y}` : ''}`;
  return { from: text(a, a.y !== b.y), to: text(b, true) };
}

/** The player's rating in a game and the game's date, or null when it has no rating. */
function ratingIn(g) {
  const rating = Number(g.headers[g.color === 'white' ? 'WhiteElo' : 'BlackElo']);
  return Number.isFinite(rating) && rating > 0 ? { rating, date: g.headers.Date || '' } : null;
}

/** The newest rating among ``games`` (they come newest first, so a tie of dates goes to the earlier one). */
function newestRating(games) {
  let best = null;
  games.forEach((g, order) => {
    const r = ratingIn(g);
    if (r && (!best || r.date > best.date)) best = { ...r, order };
  });
  return best;
}

/**
 * The player's level: which rating, and from which time control.
 *   With a time control chosen, the newest rating among the games read.
 *   With 'all', the newest rating of the most played time control that has one. A tie goes to
 *   the one whose newest rated game is newer. When no game with a known time control has a
 *   rating, the newest rating of any game, with no time control named.
 * @returns {{rating: number|null, timeClass: string|null, games: number, total: number,
 *   tied: string[], unrated: string[]}} ``games`` of ``total`` are of that time control; ``tied``
 *   names others played as often, ``unrated`` those played as often or more but with no rating.
 */
export function levelFrom(games, { site, filter = 'all' } = {}) {
  const total = games.length;
  const none = { games: 0, total, tied: [], unrated: [] };
  if (filter !== 'all') return { ...none, rating: newestRating(games)?.rating ?? null, timeClass: filter, games: total };
  const by = new Map();
  for (const g of games) {
    const c = timeClassOf(g.headers, site);
    if (c) by.set(c, [...(by.get(c) || []), g]);
  }
  const classes = [...by].map(([timeClass, list]) => ({ timeClass, n: list.length, best: newestRating(list), first: games.indexOf(list[0]) }));
  const rated = classes.filter((c) => c.best).sort((a, b) => b.n - a.n
    || (a.best.date < b.best.date ? 1 : a.best.date > b.best.date ? -1 : a.first - b.first));
  const top = rated[0];
  if (!top) return { ...none, rating: newestRating(games)?.rating ?? null, timeClass: null };
  return {
    rating: top.best.rating,
    timeClass: top.timeClass,
    games: top.n,
    total,
    tied: rated.slice(1).filter((c) => c.n === top.n).map((c) => c.timeClass),
    unrated: classes.filter((c) => !c.best && c.n >= top.n).map((c) => c.timeClass),
  };
}


/**
 * Build the stored results from the output of analyseGames.
 * @param {object} p
 * @param {string} p.username  the player's name as it appears in the games
 * @param {string} p.site      'chesscom', 'lichess' or 'pgn'
 * @param {string[]} p.pgns    the games analysed, indexed as ``analysis.games[].index``
 * @param {object} p.analysis  {engine, nodes, games, positions} from analyseGames (indices in ``pgns``)
 * @param {string} [p.filter]  the time control chosen before the import
 */
export function buildResults({ username, site, pgns, analysis, filter = 'all', savedAt = new Date().toISOString() }) {
  const games = analysis.games.map((g) => ({
    index: g.index,
    headers: { White: g.headers.White ?? '', Black: g.headers.Black ?? '', Result: g.headers.Result ?? '*', Date: g.headers.Date ?? '', Link: g.headers.Link || g.headers.Site || '' },
    color: g.color,
    pgn: pgns[g.index] ?? '',
    records: g.moves,
  }));
  const { rating, timeClass } = levelFrom(analysis.games, { site, filter });
  const bands = bandFor(rating);
  const n = games.length;

  const gaps = {};
  for (const t of REPORT_TYPES) {
    const inGames = new Set(analysis.games.filter((g) => g.gaps.some((x) => x.gap.label === t)).map((g) => g.index));
    let measured = n;
    if (t === 'threw_away_win') {
      measured = analysis.games.filter((g) => inGames.has(g.index) || g.moves.some((m) => m.expected_before >= WINNING)).length;
    } else if (t === 'time_trouble') {
      measured = analysis.games.filter((g) => g.moves.some((m) => m.clock !== null && m.initial_clock)).length;
      if (!measured) continue; // no clocks in these games: nothing to say about time trouble
    }
    gaps[t] = { measured, games: inGames.size };
  }

  const positions = [];
  for (const t of REPORT_TYPES) {
    positions.push(...analysis.positions.filter((p) => p.gap.label === t).sort((a, b) => b.record.drop - a.record.drop).slice(0, POSITIONS_PER_TYPE));
  }
  positions.sort((a, b) => a.game.index - b.game.index || a.record.ply - b.record.ply);

  const report = {
    player: { username, site, rating, timeClass, filter, ...bands },
    games: { analysed: n, ...(({ from, to }) => ({ from, to }))(dateRange(analysis.games.map((g) => g.headers))) },
    engine: { nodes: analysis.nodes, threshold: 0.15 },
    gaps,
    norms: SAMPLE.norms,
    normsSample: true,
    positions,
  };
  // Per game, for the comparison with the next report (history.js); not part of what is returned.
  const rows = analysis.games.map((g, i) => rowOf(games[i], flagsOf(g.gaps.map((x) => x.gap.label), {
    won: g.moves.some((m) => m.expected_before >= WINNING),
    clock: g.moves.some((m) => m.clock !== null && m.initial_clock),
  })));
  return note({ version: 1, savedAt, report, games }, rows);
}

/** The per-type counts for the done screen: [{type, label, count, games}], most first. */
export function tally(analysis) {
  const by = new Map();
  for (const g of analysis.games) {
    for (const { gap } of g.gaps) {
      const t = by.get(gap.label) || { type: gap.label, count: 0, games: new Set() };
      t.count += 1;
      t.games.add(g.index);
      by.set(gap.label, t);
    }
  }
  return [...by.values()].map((t) => ({ type: t.type, count: t.count, games: t.games.size }));
}

/**
 * Write the results. Browsers keep a few megabytes per site, so when the full
 * thing does not fit, the stored games are slimmed down step by step: first the
 * records of moves that were not flagged go, then games are dropped from the
 * end (half at a time) until the rest fit. Every stored game keeps its PGN
 * text, as the contract requires; the report is never slimmed. Returns
 * {ok, level, games} (level 0 full, 1 flagged records only, 2 fewer games,
 * games = how many were stored) or {ok: false, level: -1} when not even the
 * report with one game fits; then nothing is stored. A summary of the report
 * that is replaced is kept for the next comparison (history.js), written last so
 * that it never costs the report any space; it does not change what is returned.
 */
export function saveResults(results, storage = globalThis.localStorage) {
  const history = plan(results, storage); // while the old report is still there
  const saved = store(results, storage);
  // Games added to a report are only kept when all of them fit (background.js puts the old report back).
  if (!history?.added || (saved.ok && saved.games === results.games.length)) write(history, storage);
  return saved;
}

function store(results, storage) {
  const flagged = (r) => ({ ...r, games: r.games.map((g) => ({ ...g, records: g.records.filter((m) => m.severity) })) });
  const attempts = [[0, results], [1, flagged(results)]];
  for (let n = Math.floor(results.games.length / 2); n >= 1; n = Math.floor(n / 2)) {
    attempts.push([2, { ...flagged(results), games: flagged(results).games.slice(0, n) }]);
  }
  for (const [level, attempt] of attempts) {
    try {
      storage.setItem(RESULTS_KEY, JSON.stringify(attempt));
      return { ok: true, level, games: attempt.games.length };
    } catch { /* quota, blocked or private mode: try smaller */ }
  }
  try { storage.removeItem(RESULTS_KEY); } catch { /* ignore */ }
  return { ok: false, level: -1 };
}

/** Read the results back; null when missing, blocked or damaged. */
export function loadResults(storage = globalThis.localStorage) {
  try {
    const r = JSON.parse(storage.getItem(RESULTS_KEY));
    if (r && r.version === 1 && r.report && r.report.player && Array.isArray(r.games)) return r;
  } catch { /* fall through */ }
  return null;
}

/**
 * Add more analysed games to stored results and rebuild the report (CB-34, #245).
 * ``analysis`` is the output of analyseGames over ``pgns`` (indices local to this batch);
 * its games get the next free indices after the stored ones. The batch's report is built
 * by buildResults, then folded into the stored one: counts add up, the flagged positions
 * are chosen again from both (the biggest drops per type), the date range and the game
 * count follow the merged games. The shape stays the one in the header of this file;
 * ``engine.backgroundNodes`` is the one extra field (the budget the added games were read at).
 */
export function mergeResults(stored, { pgns, analysis, savedAt = new Date().toISOString() }) {
  const base = stored.games.reduce((n, g) => Math.max(n, g.index + 1), 0);
  const shift = (i) => base + i;
  const sparse = [];
  pgns.forEach((p, i) => { sparse[shift(i)] = p; });
  const moved = {
    ...analysis,
    games: analysis.games.map((g) => ({ ...g, index: shift(g.index) })),
    positions: analysis.positions.map((p) => ({ ...p, game: { ...p.game, index: shift(p.game.index) } })),
  };
  const { player } = stored.report;
  const batch = buildResults({ username: player.username, site: player.site, pgns: sparse, analysis: moved, savedAt });

  const games = [...stored.games, ...batch.games];
  const gaps = {};
  for (const t of REPORT_TYPES) {
    const a = stored.report.gaps?.[t];
    const b = batch.report.gaps[t];
    if (a || b) gaps[t] = { measured: (a?.measured || 0) + (b?.measured || 0), games: (a?.games || 0) + (b?.games || 0) };
  }
  const all = [...(stored.report.positions || []), ...batch.report.positions];
  const positions = [];
  for (const t of REPORT_TYPES) {
    positions.push(...all.filter((p) => p.gap.label === t).sort((x, y) => y.record.drop - x.record.drop).slice(0, POSITIONS_PER_TYPE));
  }
  positions.sort((a, b) => a.game.index - b.game.index || a.record.ply - b.record.ply);

  const { from, to } = dateRange(games.map((g) => g.headers));
  // The level stays the one the import chose; an added game only fills a missing rating, and never
  // from another time control than the one asked for.
  let { rating, timeClass } = player;
  if (rating === null || rating === undefined) {
    const added = batch.report.player;
    if (!player.filter || player.filter === 'all' || added.timeClass === player.filter) ({ rating, timeClass } = added);
  }
  const bands = bandFor(rating);
  const report = {
    ...stored.report,
    player: { ...player, rating, ...(timeClass !== undefined && { timeClass }), ...bands },
    games: { analysed: games.length, from, to },
    engine: { ...stored.report.engine, backgroundNodes: analysis.nodes },
    gaps,
    positions,
  };
  return note({ ...stored, savedAt, report, games }, noted(batch).rows, stored.savedAt);
}
