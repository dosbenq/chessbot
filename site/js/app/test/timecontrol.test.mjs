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
import { saveResults } from '../results.js';
import { lastReport, HISTORY_KEY } from '../history.js';
import { loadMoreGames, MORE_KEY, MORE_MONTHS, MORE_TTL } from '../background.js';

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

test('All: a time control with no rating played as often as the rated one is named, not passed over', () => {
  const l = level([game('60', null), game('60', null), game('600', 1500), game('600', 1480)]);
  assert.deepEqual([l.timeClass, l.tied, l.unrated], ['rapid', [], ['bullet']]);
});

/** A Lichess reply that breaks after ``text``. */
const broken = (text) => async () => {
  let sent = false;
  return new Response(new ReadableStream({
    pull(c) {
      if (sent) c.error(new TypeError('network error'));
      else c.enqueue(new TextEncoder().encode(text));
      sent = true;
    },
  }));
};

test('Lichess: a dropped download keeps the whole games, drops the half one, and says it was cut off', async () => {
  const events = [];
  const run = (text) => importLichess({ username: 'me', limit: 50, timeClass: 'rapid', emit: (e) => events.push(e), fetch: broken(text) });
  const games = await run(`${pgn(1)}\n\n${pgn(2)}\n\n[White "me"]\n[Black "them"]\n\n1. e4 e5 2. N`);
  assert.deepEqual(games, [pgn(1), pgn(2)]);
  assert.equal(events.at(-1).interrupted, true);
  await assert.rejects(run('[White "me"]\n\n1. e4 '), { code: 'network' });
  events.length = 0;
  await importLichess({ username: 'me', limit: 50, emit: (e) => events.push(e), fetch: async () => new Response(pgn(1)) });
  assert.ok(!events.some((e) => e.interrupted), 'a short but complete reply is not one');
});

test('a run over a dropped download reports it', async () => {
  const engine = { async analyse() { return { bestmove: '0000', score: 0, mate: null, depth: 1, pv: [] }; } };
  const fetch = broken('[White "me"]\n[Black "them"]\n\n1. e4 e5 2. Nf3 Nc6 *\n\n[White "me"]');
  const summary = await new RealAdapter({ fetch, engine, storage: null }).run({ site: 'lichess', username: 'me', limit: 50 }, () => {});
  assert.deepEqual([summary.found, summary.interrupted], [1, true]);
});

test('chess.com: a filtered walk says which month it is reading', async () => {
  const events = [];
  await importChessCom({ username: 'me', limit: 1, timeClass: 'rapid', emit: (e) => events.push(e), fetch: chesscom([['bullet'], ['bullet'], ['rapid']]) });
  assert.deepEqual(events.filter((e) => e.month).map((e) => [e.month, e.months]), [[1, 3], [2, 3], [3, 3]]);
});

const memory = () => {
  const m = new Map();
  return { setItem: (k, v) => m.set(k, String(v)), getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) };
};

test('the list of more games keeps to the chosen time control, a few months back, and caches per choice', async () => {
  const storage = memory();
  saveResults(build('rapid', game('600', 1500)), storage);
  const months = Array.from({ length: 30 }, () => ['bullet']);
  months[1] = ['rapid', 'blitz'];
  const log = [];
  const more = (now = 1000) => loadMoreGames({ storage, fetch: chesscom(months, log), now: () => now });
  const first = await more();
  assert.deepEqual(first.games.map((g) => g.pgn), [pgn('1-0')]);
  assert.equal(log.length, 1 + MORE_MONTHS);
  assert.ok(entryIsSafe(MORE_KEY, storage.getItem(MORE_KEY)));
  assert.equal((await more()).cached, true);
  saveResults(build('blitz', game('180', 1200)), storage);
  const other = await more();
  assert.equal(other.cached, false, 'a list of another time control is not shown');
  assert.deepEqual(other.games.map((g) => g.pgn), [pgn('1-1')]);
  // none of the chosen one in the months read: an empty list, not an error
  saveResults(build('rapid', game('600', 1500)), storage);
  months[1] = ['bullet'];
  assert.deepEqual((await more(MORE_TTL * 3)).games, []);
});

/** Two reports of one player, saved in turn; the comparison the report page would get. */
function compared(storage, ...reports) {
  reports.forEach(([filter, TimeControl, ids], i) => {
    const games = ids.map((id, k) => ({ ...game(TimeControl, 1500, '2026.12.01', k), headers: { ...game(TimeControl, 1500).headers, White: 'me', Black: `them${id}` } }));
    saveResults(buildResults({ username: 'me', site: 'chesscom', filter, pgns: games.map((_, k) => pgn(ids[k])), analysis: { nodes: 1000, games, positions: [] }, savedAt: `2026-12-0${i + 1}T10:00:00.000Z` }), storage);
  });
  const now = loadResults(storage);
  return lastReport(now.report.player, now.savedAt, storage);
}

test('reports of another choice or time control are not compared; the same ones are', () => {
  assert.ok(compared(memory(), ['rapid', '600', [1, 2]], ['rapid', '600', [3]]));
  assert.equal(compared(memory(), ['all', '600', [1, 2]], ['rapid', '600', [3]]), null, 'All against rapid');
  assert.equal(compared(memory(), ['all', '600', [1, 2]], ['all', '180', [3]]), null, 'another level');
  // an All report does not stop two later rapid ones from being compared, though it holds their games
  const pair = compared(memory(), ['all', '600', [1, 2, 3]], ['rapid', '600', [1]], ['rapid', '600', [4]]);
  assert.equal(pair?.last.filter, 'rapid');
});

test('a summary from before the time control was kept is still compared, and a backup takes both', () => {
  const storage = memory();
  compared(storage, ['all', '600', [1]]);
  const history = JSON.parse(storage.getItem(HISTORY_KEY));
  const [entry] = Object.values(history.players);
  assert.deepEqual([entry.current.filter, entry.current.timeClass], ['all', 'rapid']);
  assert.ok(entryIsSafe(HISTORY_KEY, JSON.stringify(history)));
  delete entry.current.filter;
  delete entry.current.timeClass;
  storage.setItem(HISTORY_KEY, JSON.stringify(history));
  storage.removeItem(RESULTS_KEY);
  assert.ok(compared(storage, ['rapid', '600', [2]]));
  entry.current.filter = '<img>';
  assert.equal(entryIsSafe(HISTORY_KEY, JSON.stringify(history)), false);
});
