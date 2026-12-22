// Choosing which time controls to read, and naming the level's one (#367). No browser, no network.
//   node --test site/js/app/test/timecontrol.test.mjs
// api.chess.com cannot be reached from where this is developed: the stubs below have the shape its
// published API documents (archives list; months oldest game first; ``rules`` and ``time_class``).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importChessCom, importLichess, timeClassOf, FILTER_MONTHS } from '../importers.js';
import { RealAdapter } from '../real-adapter.js';
import { buildResults, mergeResults, levelFrom, loadResults, RESULTS_KEY } from '../results.js';
import { entryIsSafe } from '../../settings/check.js';

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const pgn = (id) => `[White "me"]\n[Black "them"]\n[Round "${id}"]\n\n1. e4 e5 *`;

/** chess.com with one month per entry of ``months`` (newest first), each a list of time classes. */
function chesscom(months, log = []) {
  const url = (k) => `https://api.chess.com/pub/player/me/games/m/${k}`;
  return async (u) => {
    log.push(u);
    if (u.endsWith('/archives')) return json({ archives: months.map((_, k) => url(k)).reverse() });
    const k = Number(u.split('/').pop());
    return json({ games: months[k].map((time_class, i) => ({ pgn: pgn(`${k}-${i}`), rules: 'chess', time_class })).reverse() });
  };
}

test('chess.com: only the chosen time_class is read, from older months until there are enough', async () => {
  const log = [];
  const events = [];
  const months = [['bullet', 'bullet'], ['blitz', 'rapid', 'daily'], ['bullet'], ['rapid', 'rapid'], ['rapid']];
  const games = await importChessCom({ username: 'me', limit: 3, timeClass: 'rapid', emit: (e) => events.push(e), fetch: chesscom(months, log) });
  assert.deepEqual(games, [pgn('1-1'), pgn('3-0'), pgn('3-1')]);
  assert.equal(log.length, 1 + 4, 'stops at the month that completes the count');
  assert.ok(!events.some((e) => e.capped));
});

test('chess.com: a filtered read stops at the month limit and says so; All does not', async () => {
  const months = [['rapid'], ...Array.from({ length: FILTER_MONTHS + 5 }, () => ['bullet'])];
  months[FILTER_MONTHS] = ['rapid']; // one month past the limit
  const log = [];
  const events = [];
  const games = await importChessCom({ username: 'me', limit: 10, timeClass: 'rapid', emit: (e) => events.push(e), fetch: chesscom(months, log) });
  assert.deepEqual(games, [pgn('0-0')]);
  assert.equal(log.length, 1 + FILTER_MONTHS);
  assert.equal(events.at(-1).capped, true);
  const all = await importChessCom({ username: 'me', limit: 100, emit: () => {}, fetch: chesscom(months) });
  assert.equal(all.length, months.length);
});

test('chess.com: none of the chosen time control says how far it looked', async () => {
  const run = (months) => importChessCom({ username: 'me', limit: 5, timeClass: 'blitz', emit: () => {}, fetch: chesscom(months) });
  await assert.rejects(run([['rapid']]), { code: 'no-games', message: 'me has no finished blitz games on chess.com.' });
  await assert.rejects(run(Array.from({ length: FILTER_MONTHS + 1 }, () => ['rapid'])),
    { code: 'no-games', message: `We found no blitz games in the last ${FILTER_MONTHS} months me played on chess.com. We did not look further back.` });
});

test('Lichess: the choice is the perfType parameter', async () => {
  for (const [timeClass, perf] of [['all', 'bullet,blitz,rapid,classical'], ['bullet', 'bullet'], ['blitz', 'blitz'], ['rapid', 'rapid']]) {
    let asked = '';
    await importLichess({ username: 'me', limit: 5, timeClass, emit: () => {}, fetch: async (u) => { asked = u; return new Response(`${pgn(1)}\n\n`); } });
    assert.equal(new URL(asked).searchParams.get('perfType'), perf);
  }
  await assert.rejects(importLichess({ username: 'me', limit: 5, timeClass: 'rapid', emit: () => {}, fetch: async () => new Response('') }),
    { code: 'no-games', message: 'me has no finished rapid games on Lichess.' });
});

test('the TimeControl tag is read by the rule of the site the game was played on', () => {
  const of = (TimeControl, site, Site) => timeClassOf({ TimeControl, Site }, site);
  const table = [
    // tag, chess.com, Lichess
    ['15+0', 'bullet', 'ultraBullet'], ['60', 'bullet', 'bullet'], ['179', 'bullet', 'bullet'], ['180', 'blitz', 'blitz'],
    ['300+5', 'blitz', 'rapid'], ['479', 'blitz', 'blitz'], ['480', 'blitz', 'rapid'], ['600', 'rapid', 'rapid'],
    ['120+12', 'rapid', 'rapid'], ['1800', 'rapid', 'classical'],
  ];
  for (const [tag, a, b] of table) {
    assert.equal(of(tag, 'chesscom'), a, `chess.com ${tag}`);
    assert.equal(of(tag, 'lichess'), b, `Lichess ${tag}`);
  }
  assert.equal(of('1/86400', 'chesscom'), 'daily');
  assert.equal(of('-', 'lichess'), 'daily');
  assert.equal(of('600', 'pgn', 'Chess.com'), 'rapid');
  assert.equal(of('480', 'pgn', 'https://lichess.org/abcd1234'), 'rapid');
  assert.equal(of('600', 'pgn', 'Oslo'), null);
  assert.equal(of('40/7200', 'pgn', 'Chess.com'), null);
  assert.equal(of(undefined, 'chesscom'), null);
});

/** A chess.com game of mine: time control, my rating (null: none), date. */
const game = (TimeControl, elo, Date = '2026.12.01', index = 0) => ({
  index, color: 'white', moves: [], gaps: [],
  headers: { White: 'me', Black: 'them', Result: '1-0', Date, TimeControl, ...(elo !== null && { WhiteElo: String(elo) }) },
});
const level = (games, filter) => levelFrom(games, { site: 'chesscom', filter });

test('All: the level is the newest rating of the most played time control, not of the newest game', () => {
  const l = level([game('60', 900, '2026.12.09'), game('600', 1500, '2026.12.08'), game('600', 1480, '2026.12.02'), game('600', 1300, '2026.11.01')]);
  assert.deepEqual([l.rating, l.timeClass, l.games, l.total], [1500, 'rapid', 3, 4]);
});

test('All: a tie goes to the time control with the newer rated game', () => {
  const l = level([game('180', 1200, '2026.12.09'), game('600', 1500, '2026.12.08')]);
  assert.deepEqual([l.rating, l.timeClass, l.tied], [1200, 'blitz', ['rapid']]);
});

test('All: a most played time control with no rating gives way, and is named', () => {
  const l = level([game('60', null), game('60', null), game('600', 1500)]);
  assert.deepEqual([l.rating, l.timeClass, l.unrated], [1500, 'rapid', ['bullet']]);
});

test('All: with no rating there is none; with no known time control none is named', () => {
  assert.equal(level([game('600', null)]).rating, null);
  const l = level([game(undefined, 1400, '2026.11.01'), game(undefined, 1450, '2026.12.01')]);
  assert.deepEqual([l.rating, l.timeClass], [1450, null]);
});

test('with a filter the level is the newest rating among the games read, under that name', () => {
  const l = level([game('600', 1500), game('600', 1400, '2026.11.01')], 'rapid');
  assert.deepEqual([l.rating, l.timeClass], [1500, 'rapid']);
});

const build = (filter, ...games) => buildResults({ username: 'me', site: 'chesscom', pgns: games.map((_, i) => pgn(i)), filter, analysis: { nodes: 1000, games, positions: [] } });
const storageOf = (text) => ({ getItem: (k) => (k === RESULTS_KEY ? text : null) });

test('the time control and the choice are stored, and a backup keeps them', () => {
  const results = build('blitz', game('180', 1200));
  assert.deepEqual([results.report.player.timeClass, results.report.player.filter, results.report.player.rating, results.report.player.band], ['blitz', 'blitz', 1200, 1200]);
  const text = JSON.stringify(results);
  assert.ok(entryIsSafe(RESULTS_KEY, text));
  assert.equal(loadResults(storageOf(text)).report.player.timeClass, 'blitz');
  assert.ok(entryIsSafe(RESULTS_KEY, JSON.stringify(build('all', game(undefined, null)))), 'a null time control too');
});

test('an added game never changes the level, and another time control never fills a missing one', () => {
  const batch = { nodes: 1000, games: [game('60', 900, '2026.12.20')], positions: [] };
  const merge = (stored) => mergeResults(stored, { pgns: [pgn(9)], analysis: batch }).report.player;
  const kept = merge(build('all', game('600', 1500)));
  assert.deepEqual([kept.rating, kept.timeClass], [1500, 'rapid']);
  const empty = merge(build('rapid', game('600', null)));
  assert.deepEqual([empty.rating, empty.timeClass], [null, 'rapid']);
  const filled = merge(build('all', game('600', null)));
  assert.deepEqual([filled.rating, filled.timeClass], [900, 'bullet']);
});

test('results stored before the time control was kept still load and grow', () => {
  const old = build('all', game('600', 1500));
  delete old.report.player.timeClass;
  delete old.report.player.filter;
  const loaded = loadResults(storageOf(JSON.stringify(old)));
  assert.equal(loaded.report.player.rating, 1500);
  const merged = mergeResults(loaded, { pgns: [pgn(9)], analysis: { nodes: 1000, games: [game('60', 900)], positions: [] } });
  assert.equal(merged.report.player.rating, 1500);
  assert.ok(!('timeClass' in merged.report.player));
});

test('a filtered run reads only that time control and reports the level and how many it found', async () => {
  const mine = (elo, id) => `[White "me"]\n[Black "them"]\n[Date "2026.12.0${id}"]\n[TimeControl "180"]\n[WhiteElo "${elo}"]\n\n1. e4 e5 2. Nf3 Nc6 *`;
  const fetch = async (u) => (u.endsWith('/archives')
    ? json({ archives: ['https://api.chess.com/pub/player/me/games/2026/12'] })
    : json({ games: [{ pgn: mine(900, 1), rules: 'chess', time_class: 'bullet' }, { pgn: mine(1250, 2), rules: 'chess', time_class: 'blitz' }] }));
  const engine = { async analyse() { return { bestmove: '0000', score: 0, mate: null, depth: 1, pv: [] }; } };
  const summary = await new RealAdapter({ fetch, engine, storage: null }).run({ site: 'chesscom', username: 'me', limit: 50, timeClass: 'blitz' }, () => {});
  assert.deepEqual([summary.games, summary.found, summary.wanted, summary.timeClass, summary.capped], [1, 1, 50, 'blitz', false]);
  assert.deepEqual([summary.level.rating, summary.level.timeClass], [1250, 'blitz']);
  assert.equal(summary.results.report.player.filter, 'blitz');
});
