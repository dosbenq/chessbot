// The memory of earlier reports and the comparison with the last one (#357). No browser.
//   node --test site/js/app/test/history.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildResults, mergeResults, saveResults, loadResults, RESULTS_KEY } from '../results.js';
import { HISTORY_KEY, flagsOf, gameId, lastReport, rowOf, showed, measurable } from '../history.js';
import { compareReports, clearlyDiffers } from '../../report/data.js';
import { sinceLast } from '../../report/since.js';
import { withCauses } from '../../report/causes.js';
import { recordOf } from '../../report/test/records.mjs';
import { entryIsSafe } from '../../settings/check.js';

function memory({ fail = () => false } = {}) {
  const m = new Map();
  return {
    m,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { if (fail(k, v)) throw new Error('quota'); m.set(k, v); },
    removeItem: (k) => { m.delete(k); },
  };
}

// Game number n is played on day n of a long calendar; `hung` says whether a piece hung in it.
const day = (n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10).replace(/-/g, '.');
const play = (n, index, hung) => {
  const gap = { label: 'opening_trouble', reason: '' }; // the classifier's own label: the counts do not come from it
  const record = hung ? recordOf('hung_piece', { drop: 0.3 }) : { ply: 10, drop: 0, severity: null, expected_before: 0.5, clock: null, initial_clock: null };
  return {
    index, headers: { White: 'Me', Black: 'them', Result: '1-0', Date: day(n), Link: `https://www.chess.com/game/live/${100000 + n}`, WhiteElo: '1500' },
    color: 'white', moves: [record], gaps: hung ? [{ gap, record }] : [],
  };
};
/** A report on games `from`..`to` (numbers); `hung(n)` picks the ones with the gap. */
function results(from, to, hung, { username = 'Me', site = 'chesscom', at = to } = {}) {
  const games = [];
  for (let n = to; n >= from; n -= 1) games.push(play(n, games.length, hung(n)));
  const positions = games.flatMap((g) => g.gaps.map((x) => ({ game: { index: g.index }, ...x })));
  return buildResults({ username, site, pgns: games.map(() => '1. e4 *'), analysis: { nodes: 1000, games, positions }, savedAt: new Date(Date.UTC(2026, 0, 1 + at, 12)).toISOString() });
}
const compared = (r, storage) => sinceLast({ ...withCauses(r), savedAt: r.savedAt }, storage)?.diff ?? null;
const half = (n) => n % 2 === 0;

test('the first report has nothing to compare with; the second is compared with the first', () => {
  const s = memory();
  const one = results(1, 40, half);
  saveResults(one, s);
  assert.equal(lastReport(one.report.player, one.savedAt, s), null);
  const two = results(41, 80, (n) => n % 10 === 0);
  saveResults(two, s);
  const { last } = lastReport(two.report.player, two.savedAt, s);
  assert.deepEqual([last.games, last.rating, last.savedAt, last.gaps.hung_piece], [40, 1500, one.savedAt, { measured: 40, games: 20, cost: 0.3 }]);
  const d = compared(two, s);
  assert.deepEqual([d.fresh, d.shared, d.older], [40, 0, 0]);
  assert.deepEqual(d.gaps, [{ type: 'hung_piece', then: { measured: 40, games: 20, cost: 0.3, rate: 50 }, now: { measured: 40, games: 4, rate: 10 }, verdict: 'less' }]);
});

test('a game in both reports counts once, in the last one', () => {
  const s = memory();
  saveResults(results(1, 40, half), s);
  const two = results(21, 75, (n) => n <= 40 && half(n)); // 20 shared with the gap in 10, 35 new without
  saveResults(two, s);
  const d = compared(two, s);
  assert.deepEqual([d.fresh, d.shared, d.older], [35, 20, 0]);
  assert.deepEqual([d.gaps[0].now.games, d.gaps[0].now.measured, d.gaps[0].verdict], [0, 35, 'less']);
});

test('few new games are an early signal, however large the change', () => {
  const s = memory();
  saveResults(results(1, 100, () => true), s);
  const two = results(1, 129, (n) => n <= 100);
  saveResults(two, s);
  const [g] = compared(two, s).gaps;
  assert.deepEqual([g.then.rate, g.now.rate, g.now.measured, g.verdict], [100, 0, 29, 'early']);
});

test('enough games but a small difference is no clear change', () => {
  assert.equal(clearlyDiffers({ measured: 40, games: 20 }, { measured: 40, games: 16 }), false);
  assert.equal(clearlyDiffers({ measured: 40, games: 20 }, { measured: 40, games: 4 }), true);
  const s = memory();
  saveResults(results(1, 40, half), s);
  const two = results(41, 80, (n) => half(n) && n > 48);
  saveResults(two, s);
  assert.equal(compared(two, s).gaps[0].verdict, 'unclear');
});

test('a deeper import adds games older than the last report: they are left out, not called new', () => {
  const s = memory();
  saveResults(results(51, 60, half), s);
  const two = results(1, 60, half, { at: 61 });
  saveResults(two, s);
  const d = compared(two, s);
  assert.deepEqual([d.fresh, d.shared, d.older, d.gaps.length], [0, 10, 50, 0]);
});

test('games of one day, or without a date, are new only when they come before the last report\'s games', () => {
  for (const newest of [20260301, 0]) {
    const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => [`game ${to - i}`, newest, 1]); // newest first, the gap in every one
    const last = { ids: rows(81, 130).map((r) => r[0]), newest, partial: false, gaps: { hung_piece: { measured: 50, games: 0, cost: null } } };
    const deeper = compareReports({ current: { rows: rows(1, 130) }, last }, { showed, measurable });
    assert.deepEqual([deeper.fresh, deeper.shared, deeper.older, deeper.gaps], [0, 50, 80, []], `${newest}: a deeper import holds nothing new`);
    const later = compareReports({ current: { rows: rows(81, 135) }, last }, { showed, measurable });
    assert.deepEqual([later.fresh, later.shared, later.older], [5, 50, 0], `${newest}: games played later the same day are new`);
  }
});

test('importing the same games, or fewer of them, does not lose the report to compare with', () => {
  const s = memory();
  saveResults(results(1, 40, half), s);
  const again = results(1, 40, half, { at: 41 });
  saveResults(again, s);
  assert.equal(compared(again, s), null, 'the same report twice is still the first');
  const fewer = results(31, 40, half, { at: 42 });
  saveResults(fewer, s);
  assert.deepEqual([compared(fewer, s).fresh, compared(fewer, s).shared], [0, 10]);
  const more = results(1, 50, half);
  saveResults(more, s);
  const d = compared(more, s);
  assert.deepEqual([d.fresh, d.shared, d.gaps[0].then.measured], [10, 40, 40]);
});

test('each player and site has its own history, whoever was looked at in between', () => {
  const s = memory();
  saveResults(results(1, 40, half), s);
  const other = results(1, 40, half, { site: 'lichess', at: 41 });
  saveResults(other, s);
  assert.equal(compared(other, s), null);
  const mine = results(41, 80, half, { username: 'mE' });
  saveResults(mine, s);
  assert.equal(compared(mine, s).fresh, 40);
});

test('a report saved before there was a history is kept too', () => {
  const s = memory();
  s.m.set(RESULTS_KEY, JSON.stringify(results(1, 40, half)));
  const two = results(31, 80, half);
  saveResults(two, s);
  const d = compared(two, s);
  assert.deepEqual([d.fresh, d.shared, d.gaps[0].then.games], [40, 10, 20]);
});

/** What the site before #366 left in the browser: counts and flags by the classifier's labels. */
function before366(r, storage) {
  const old = structuredClone(r);
  old.report.gaps = { hung_piece: { measured: 40, games: 3 }, opening_trouble: { measured: 40, games: 20 } };
  storage.setItem(RESULTS_KEY, JSON.stringify(old));
  const rows = old.games.map((g) => rowOf(g, flagsOf([])));
  const { savedAt, report } = old;
  storage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, players: { 'chesscom:me': {
    current: { savedAt, games: 40, from: '', to: '', rating: 1500, nodes: 1000, newest: rows[0][1], partial: false, gaps: report.gaps, rows }, past: [],
  } } }));
}

test('the first import after the change of rules compares like with like: the old report is counted again by cause (#366)', () => {
  const s = memory();
  before366(results(1, 40, half), s);
  const two = results(41, 80, (n) => n % 10 === 0);
  saveResults(two, s);
  const since = sinceLast({ ...withCauses(two), savedAt: two.savedAt }, s);
  assert.equal(since.same, true);
  assert.deepEqual(since.last.gaps.hung_piece, { measured: 40, games: 20, cost: 0.3 });
  assert.equal(since.last.gaps.opening_trouble, undefined);
  assert.deepEqual(since.diff.gaps.map((g) => [g.type, g.verdict]), [['hung_piece', 'less']]);
});

test('when the browser had kept only a part of the old games, the new count is of that part and says so', () => {
  const s = memory();
  const one = results(1, 40, half);
  before366(one, s);
  const old = JSON.parse(s.getItem(RESULTS_KEY));
  old.games = old.games.slice(0, 10);
  s.setItem(RESULTS_KEY, JSON.stringify(old));
  const two = results(41, 80, (n) => n % 10 === 0);
  saveResults(two, s);
  const { last } = lastReport(two.report.player, two.savedAt, s);
  assert.deepEqual([last.games, last.counted, last.gaps.hung_piece.measured], [40, 10, 10]);
  assert.equal(entryIsSafe(HISTORY_KEY, s.getItem(HISTORY_KEY)), true, 'a backup takes it');
  // A report that was counted by cause when it was made keeps its own counts, whatever was dropped since.
  const whole = memory();
  saveResults(one, whole);
  const less = JSON.parse(whole.getItem(RESULTS_KEY));
  less.games = less.games.slice(0, 10);
  whole.setItem(RESULTS_KEY, JSON.stringify(less));
  saveResults(two, whole);
  const kept = lastReport(two.report.player, two.savedAt, whole).last;
  assert.deepEqual([kept.counted, kept.gaps.hung_piece.measured], [undefined, 40]);
});

test('two reports that were both saved before the change are not compared by the new causes', () => {
  const s = memory();
  before366(results(1, 40, half), s);
  const history = JSON.parse(s.getItem(HISTORY_KEY));
  const entry = history.players['chesscom:me'];
  const two = results(41, 80, half);
  const { rows, ...last } = entry.current;
  entry.past = [{ ...last, ids: rows.map((r) => r[0]) }];
  entry.current = { ...entry.current, savedAt: two.savedAt, rows: two.games.map((g) => rowOf(g, 1)) };
  s.setItem(HISTORY_KEY, JSON.stringify(history));
  const since = sinceLast({ ...withCauses(two), savedAt: two.savedAt }, s);
  assert.equal(since.same, false);
  assert.equal(since.diff.fresh, 40);
  assert.deepEqual(since.diff.gaps, []);
});

test('games added to a report do not make a new one, and count in the comparison', () => {
  const s = memory();
  saveResults(results(1, 40, half), s);
  saveResults(results(41, 60, half), s);
  const merged = mergeResults(loadResults(s), { pgns: ['1. d4 *'], analysis: { nodes: 1000, games: [play(61, 0, true)], positions: [] }, savedAt: '2026-03-05T00:00:00.000Z' });
  saveResults(merged, s);
  const d = compared(merged, s);
  assert.deepEqual([d.fresh, d.gaps[0].now.games, d.gaps[0].then.measured], [21, 11, 40]);
});

test('the stored results keep their shape and are the same with or without a history', () => {
  const s = memory();
  saveResults(results(1, 40, half), s);
  const two = results(21, 60, half);
  const saved = saveResults(two, s);
  assert.deepEqual(saved, { ok: true, level: 0, games: 40 });
  const stored = JSON.parse(s.getItem(RESULTS_KEY));
  assert.deepEqual(Object.keys(stored), ['version', 'savedAt', 'report', 'games']);
  assert.deepEqual(Object.keys(stored.report), ['player', 'games', 'engine', 'gaps', 'norms', 'normsSample', 'positions']);
  assert.deepEqual(Object.keys(stored.games[0]), ['index', 'headers', 'color', 'pgn', 'records']);
});

test('full, blocked or damaged storage never stops the save, and never throws', () => {
  const full = memory({ fail: (k) => k === HISTORY_KEY });
  saveResults(results(1, 40, half), full);
  const two = results(41, 80, half);
  assert.equal(saveResults(two, full).ok, true);
  assert.equal(compared(two, full), null);

  const blocked = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  assert.deepEqual(saveResults(two, blocked), { ok: false, level: -1 });
  assert.equal(lastReport(two.report.player, two.savedAt, blocked), null);

  const key = 'chesscom:me';
  for (const bad of ['{', 'null', '[]', '{"version":2}', '{"version":1,"players":null}', JSON.stringify({ version: 1, players: { [key]: { current: { savedAt: 'x' }, past: 3 } } }),
    JSON.stringify({ version: 1, players: { [key]: { current: { savedAt: 'x', games: 1, newest: 0, gaps: { hung_piece: null } }, past: [null] } } })]) {
    const s = memory();
    s.m.set(HISTORY_KEY, bad);
    s.m.set(RESULTS_KEY, bad);
    assert.equal(lastReport(two.report.player, two.savedAt, s), null, bad);
    assert.equal(saveResults(results(1, 40, half), s).ok, true, bad);
    saveResults(two, s);
    assert.equal(compared(two, s).fresh, 40, bad);
  }
});

test('when the results themselves do not fit, the old report is still remembered', () => {
  let on = false;
  const s = memory({ fail: (k) => on && k === RESULTS_KEY });
  saveResults(results(1, 40, half), s);
  on = true;
  assert.equal(saveResults(results(41, 80, half), s).ok, false);
  on = false;
  const three = results(41, 90, half);
  saveResults(three, s);
  assert.ok(compared(three, s).fresh > 0);
});

test('the history stays small: 200 games are under 10 KB per report, and old reports drop their ids', () => {
  const s = memory();
  for (let i = 0; i < 10; i += 1) saveResults(results(i * 200 + 1, (i + 1) * 200, half), s);
  const text = s.getItem(HISTORY_KEY);
  assert.ok(text.length < 20000, `${text.length} characters`);
  const { past } = JSON.parse(text).players['chesscom:me'];
  assert.equal(past.length, 6);
  assert.deepEqual(past.map((p) => !!p.ids), [true, false, false, false, false, false]);
});

test('a game without a link is known by its players, date and moves, whatever its clocks and comments', () => {
  const g = (pgn, over) => ({ headers: { White: 'a', Black: 'b', Date: '2026.01.01', Result: '1-0', Link: 'Chess.com', ...over }, pgn });
  const id = gameId(g('[Event "x"]\n\n1. e4 { [%clk 0:09:51.5] } 1... e5 2. Nf3! *'));
  assert.equal(gameId(g('1. e4 e5 2. Nf3 *')), id);
  assert.notEqual(gameId(g('1. e4 e5 2. Nc3 *')), id);
  assert.notEqual(gameId(g('1. e4 e5 2. Nf3 *', { Date: '2026.01.02' })), id);
  assert.notEqual(gameId({ headers: { Link: 'https://www.chess.com/game/live/123456' } }), gameId({ headers: { Link: 'https://www.chess.com/game/live/123457' } }));
});
