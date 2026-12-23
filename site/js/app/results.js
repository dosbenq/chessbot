// The finished analysis, in the shape the report and the plan read (CB-26, #229).
//
// Stored in the browser's database (store.js) under RESULTS_KEY as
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
// ``report.gaps`` counts the groups of ../report/names.js, by the cause of each move (../report/causes.js, #366);
// results stored before that count the classifier's labels instead. ``gap`` in ``positions`` still holds the
// classifier's label and reason, the shape backups are checked against: every page that reads the results asks
// causes.js, never that label.

import { SAMPLE } from '../report/sample.js';
import { bandFor, costOf } from '../report/data.js';
import { causeOf, countGaps, countedByCause, dropCauses, keepCauses, notePrevious, prepareCauses, withCauses } from '../report/causes.js';
import { WON } from '../gaps/diagnose.js';
import { GROUPS, UNNAMED } from '../report/names.js';
import { flagsOf, rowOf, note, noted, plan, write } from './history.js';
import { timeClassOf } from './importers.js';
import { browser, RESULTS_KEY, CAUSES_KEY } from './store.js';

export { RESULTS_KEY };

/** The labels the classifier stores with a position, but for its "other". The pages show the groups of names.js instead. */
export const REPORT_TYPES = ['hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'time_trouble'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const POSITIONS_PER_GROUP = 12;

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
  notePrevious(analysis.positions);
  const { rating, timeClass } = levelFrom(analysis.games, { site, filter });
  const bands = bandFor(rating);
  const n = games.length;

  const report = {
    player: { username, site, rating, timeClass, filter, ...bands },
    games: { analysed: n, ...(({ from, to }) => ({ from, to }))(dateRange(analysis.games.map((g) => g.headers))) },
    engine: { nodes: analysis.nodes, threshold: 0.15 },
    gaps: {}, // counted below
    norms: SAMPLE.norms,
    normsSample: true,
    positions: costliest(analysis.positions),
  };
  // Per game, for the comparison with the next report (history.js); not part of what is returned.
  const rows = analysis.games.map((g, i) => rowOf(games[i], flagsOf(g.gaps.map((x) => causeOf(x.record).parent), {
    won: g.moves.some((m) => m.expected_before >= WON),
    clock: g.moves.some((m) => m.clock !== null && m.initial_clock),
  })));
  return note(counted({ version: 1, savedAt, report, games }), rows);
}

/** The costliest flagged positions of each group, by game and ply; all of them for the games in ``whole``. */
function costliest(positions, whole = []) {
  const all = new Set(whole.map((g) => g.index));
  const kept = [...Object.keys(GROUPS), UNNAMED].flatMap((group) => positions.filter((p) => causeOf(p.record).parent === group)
    .sort((a, b) => b.record.drop - a.record.drop).filter((p, i) => i < POSITIONS_PER_GROUP || all.has(p.game.index)));
  return kept.sort((a, b) => a.game.index - b.game.index || a.record.ply - b.record.ply);
}

/** The results with their gaps counted as every page counts them. */
const counted = (results) => ({ ...results, report: { ...results.report, gaps: countGaps(results) } });

/** The counts for the done screen: [{type, count, games}], where type is a group of names.js or "other". */
export function tally(analysis) {
  const by = new Map();
  for (const g of analysis.games) {
    for (const { record } of g.gaps) {
      const type = causeOf(record).parent;
      const t = by.get(type) || { type, count: 0, games: new Set() };
      t.count += 1;
      t.games.add(g.index);
      by.set(type, t);
    }
  }
  return [...by.values()].map((t) => ({ type: t.type, count: t.count, games: t.games.size }));
}

/**
 * Write the results to ``storage``, localStorage or something like it. saveResultsSoon() is the way into the browser's
 * database; this one is for a browser without. localStorage keeps a few megabytes per site, so when the full
 * thing does not fit, the stored games are slimmed down step by step: first the
 * records of moves that were not flagged go, then games are dropped from the
 * end (half at a time) until the rest fit. Every stored game keeps its PGN
 * text, as the contract requires; the report is never slimmed. Returns
 * {ok, level, games} (level 0 full, 1 flagged records only, 2 fewer games,
 * games = how many were stored) or {ok: false, level: -1} when not even the
 * report with one game fits; then nothing is stored. A summary of the report
 * that is replaced is kept for the next comparison (history.js), written last so
 * that it never costs the report any space; it does not change what is returned. The causes of
 * the moves (../report/causes.js) are kept for the pages to come, last of all and only if there is room.
 */
export function saveResults(results, storage = globalThis.localStorage) {
  return saveWith(remember(results, storage), results, storage); // while the old report is still there
}

/** saveResults() once the history is worked out. */
function saveWith(history, results, storage) {
  dropCauses(storage);
  const saved = store(results, storage);
  // Games added to a report are only kept when all of them fit (background.js puts the old report back).
  const whole = saved.ok && saved.games === results.games.length;
  if (!history?.added || whole) write(history, storage);
  if (saved.ok && (whole || !history?.added)) keepCauses({ ...results, games: results.games.slice(0, saved.games) }, storage);
  return saved;
}

/**
 * Write the results to the browser's database, in full, and resolve when the browser has them: whatever the player does next
 * cannot lose them. When the database does not take them (none, blocked, no room) they go to localStorage as saveResults()
 * writes them, slimmed if need be. Resolves to what saveResults() returns. A database that did not take them still has the old report.
 *   ifSame   only when the stored results are still those this page loaded; {ok: false, why: 'changed'} when another tab saved
 *   signal   stops a save that is not complete yet: {ok: false, why: 'aborted'}
 * {ok: false, why: 'shut'} when an earlier analysis is in a database that does not open: nothing is written then.
 * A ``storage`` without save() (tests) is written with saveResults().
 */
export async function saveResultsSoon(results, storage = browser, { ifSame = false, signal } = {}) {
  if (!storage.save) return saveResults(results, storage);
  const history = remember(results, storage);
  const state = await storage.save(RESULTS_KEY, JSON.stringify(results), { ifSame, signal });
  if (state === 'saved') {
    write(history, storage);
    keepCauses(results, storage);
    return { ok: true, level: 0, games: results.games.length };
  }
  // 'shut' (store.js): there is an analysis in the database that this page never got to see. Nothing is kept beside it.
  if (state !== 'failed' || !storage.fallback) return { ok: false, level: -1, why: state };
  const saved = saveWith(history, results, storage.fallback);
  await storage.load(RESULTS_KEY, CAUSES_KEY); // so that this page reads what was kept
  return saved;
}

/** Do the slow part of saveResults() first, in short slices, so that saving does not hold the page up. */
export async function prepareSave(results, storage) {
  try {
    await storage.load?.(RESULTS_KEY, CAUSES_KEY); // the report before, for the comparison
    await prepareCauses(results, storage);
    const old = loadResults(storage);
    if (old && !countedByCause(old.report.gaps)) await prepareCauses(old, storage); // remember() counts it again
  } catch { /* saveResults() then does it itself */ }
}

/**
 * The history with these results added (history.js). It keeps counts by cause, for the new report and for the one it
 * replaces, so the next comparison is of like with like even when the old report was counted by the rules before #366.
 */
function remember(results, storage) {
  try {
    const seen = withCauses(results);
    const facts = noted(results);
    const old = loadResults(storage);
    const planned = plan(facts ? note(seen, facts.rows, facts.base) : seen, storage);
    const last = planned?.players[planned.key].past[0];
    if (last && old && last.savedAt === old.savedAt && !countedByCause(last.gaps)) {
      const { report: { gaps, positions }, games } = withCauses(old);
      // The browser may have had room for a part of its games only: then the new counts are of that part, and the page says so.
      if (games.length && games.length < last.games) last.counted = games.length;
      last.gaps = Object.fromEntries(Object.entries(gaps).map(([type, g]) => {
        const moves = positions.filter((p) => p.gap.label === type);
        return [type, { ...g, cost: moves.length ? Math.round(costOf(moves, 0) * 1e4) / 1e4 : null }];
      }));
    }
    return planned;
  } catch {
    return null; // a comparison is never worth the report itself
  }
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

/** Read the results back; null when missing, blocked or damaged. The browser's own must have been loaded (store.js). */
export function loadResults(storage = browser) {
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
 * by buildResults, then folded into the stored one: the gaps are counted again over all the games, the flagged
 * positions are chosen again from both (the biggest drops per group), the date range and the game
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
    // Every flagged move of the added games is kept: the replay page asks here what a game just added holds.
    positions: costliest([...(stored.report.positions || []), ...moved.positions], batch.games),
  };
  return note(counted({ ...stored, savedAt, report, games }), noted(batch).rows, stored.savedAt);
}
