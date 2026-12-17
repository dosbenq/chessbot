// The real adapter with a stubbed network and a scripted engine (CB-26, #229).
// No browser and no network:  node --test site/js/app/test/real-adapter.test.mjs
// The live network path (api.chess.com, lichess.org) is exercised by the browser
// test in real.test.mjs through intercepted requests, and by hand on a real account.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { RealAdapter } from '../real-adapter.js';
import { importChessCom, importLichess, importPgnText, splitPgn, mostCommonPlayer } from '../importers.js';
import { RESULTS_KEY, saveResults, loadResults, dateRange } from '../results.js';
import { SAMPLE } from '../../report/sample.js';
import { createAdapter, wantsMock } from '../adapter.js';

const PGN = readFileSync(new URL('./fixtures/games.pgn', import.meta.url), 'utf8');
const GAMES = splitPgn(PGN); // 12 games, newest first, player kestrel_fan
const ME = 'kestrel_fan';

/** A scripted engine: a two-ply material search (my move, their best reply), so hung pieces show. Counts calls. */
function scriptedEngine() {
  const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const material = (c) => { let bal = 0; for (const row of c.board()) for (const p of row) if (p) bal += (p.color === 'w' ? 1 : -1) * VAL[p.type]; return bal; };
  const engine = {
    calls: 0,
    async analyse({ fen, nodes }) {
      engine.calls += 1;
      const c = new Chess(fen);
      const side = c.turn() === 'w' ? 1 : -1;
      let best = null;
      let bestScore = -Infinity;
      const base = side * material(c);
      for (const m of c.moves({ verbose: true })) {
        c.move(m);
        // what I gain by the move, less the biggest capture they then have (no recapture: cheap and good enough here)
        const gain = m.captured ? VAL[m.captured] : 0;
        const replies = c.moves({ verbose: true });
        const loss = replies.reduce((n, r) => Math.max(n, r.captured ? VAL[r.captured] : 0), 0);
        const score = c.isCheckmate() ? 100 : base + gain - loss;
        c.undo();
        if (score > bestScore) { bestScore = score; best = m; }
      }
      return { bestmove: best ? best.from + best.to + (best.promotion || '') : '0000', score: Number.isFinite(bestScore) ? bestScore * 100 : 0, mate: null, nodes, depth: 2, pv: best ? [best.from + best.to + (best.promotion || '')] : [] };
    },
  };
  return engine;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const memoryStorage = (quota = Infinity) => {
  const m = new Map();
  return { m, setItem(k, v) { if (String(v).length > quota) throw new Error('QuotaExceededError'); m.set(k, String(v)); }, getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) };
};

/** chess.com with three monthly archives of 4 games each (12 in all), oldest month first in the list. */
function chesscomFetch(log, overrides = {}) {
  const month = (k) => ({ games: GAMES.slice(k * 4, k * 4 + 4).reverse().map((pgn, i) => ({ pgn, rules: i === 0 && k === 2 ? 'chess960' : 'chess', url: `u${k}${i}` })) });
  return async (url) => {
    log.push(url);
    if (overrides[url]) return overrides[url]();
    if (url.endsWith('/games/archives')) return json({ archives: ['https://api.chess.com/pub/player/x/games/2026/10', 'https://api.chess.com/pub/player/x/games/2026/11', 'https://api.chess.com/pub/player/x/games/2026/12'] });
    const m = /games\/2026\/(\d\d)$/.exec(url);
    return m ? json(month(2 - (Number(m[1]) - 10))) : new Response('no', { status: 404 });
  };
}

test('chess.com: archives first, months newest first one at a time, stops at the limit', async () => {
  const log = [];
  const events = [];
  const games = await importChessCom({ username: 'Kestrel_Fan', limit: 6, emit: (e) => events.push(e), fetch: chesscomFetch(log), sleep: async () => {} });
  assert.equal(log[0], 'https://api.chess.com/pub/player/kestrel_fan/games/archives');
  assert.deepEqual(log.slice(1), ['https://api.chess.com/pub/player/x/games/2026/12', 'https://api.chess.com/pub/player/x/games/2026/11']);
  assert.equal(games.length, 6);
  assert.deepEqual(games, GAMES.slice(0, 6), 'newest game of the newest month first');
  assert.deepEqual(events.map((e) => e.type), ['checking', 'found', 'fetch', 'fetch', 'fetch']);
  const fetches = events.filter((e) => e.type === 'fetch');
  assert.ok(fetches.every((e, i) => i === 0 || e.done >= fetches[i - 1].done), 'done never goes backwards');
  assert.equal(fetches.at(-1).done, fetches.at(-1).total, 'the last event is complete');
  assert.equal(fetches.at(-1).games, 6);
});

test('chess.com: variants are skipped', async () => {
  const log = [];
  const games = await importChessCom({ username: 'x', limit: 100, emit: () => {}, fetch: chesscomFetch(log), sleep: async () => {} });
  assert.equal(games.length, 11); // one chess960 game in the oldest month
});

test('chess.com: 404 is an unknown user; a 429 waits and retries once; two 429s explain; network errors and abort', async () => {
  const noUser = () => new Response('', { status: 404 });
  await assert.rejects(importChessCom({ username: 'nobody', limit: 10, emit: () => {}, fetch: async () => noUser(), sleep: async () => {} }), { code: 'unknown-user' });

  let waited = [];
  let first = true;
  const log = [];
  const f = chesscomFetch(log, { 'https://api.chess.com/pub/player/x/games/archives': () => json({ archives: [] }) });
  const limited = async (url, o) => {
    if (url.endsWith('/games/archives') && first) { first = false; return new Response('', { status: 429, headers: { 'retry-after': '2' } }); }
    return f(url, o);
  };
  await assert.rejects(importChessCom({ username: 'x', limit: 10, emit: () => {}, fetch: limited, sleep: async (ms) => { waited.push(ms); } }), { code: 'no-games' });
  assert.deepEqual(waited, [2000], 'waited the site\'s Retry-After once, then went on');

  waited = [];
  await assert.rejects(importChessCom({ username: 'x', limit: 10, emit: () => {}, fetch: async () => new Response('', { status: 429 }), sleep: async (ms) => { waited.push(ms); } }), { code: 'rate-limit' });
  assert.equal(waited.length, 1, 'retried once only');

  await assert.rejects(importChessCom({ username: 'x', limit: 10, emit: () => {}, fetch: async () => { throw new TypeError('Failed to fetch'); }, sleep: async () => {} }), { code: 'network' });
  await assert.rejects(importChessCom({ username: 'x', limit: 10, emit: () => {}, fetch: async () => new Response('', { status: 500 }), sleep: async () => {} }), { code: 'network' });

  const c = new AbortController();
  c.abort();
  await assert.rejects(importChessCom({ username: 'x', limit: 10, signal: c.signal, emit: () => {}, fetch: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }, sleep: async () => {} }), { code: 'aborted' });
});

test('Lichess: one streamed request, games used as they arrive, Accept header and max', async () => {
  let seen;
  const enc = new TextEncoder();
  const text = GAMES.slice(0, 5).join('\n\n\n') + '\n\n\n';
  const chunks = [];
  for (let i = 0; i < text.length; i += 777) chunks.push(enc.encode(text.slice(i, i + 777)));
  const body = new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); } });
  const events = [];
  const games = await importLichess({
    username: 'Kestrel_Fan', limit: 4, emit: (e) => events.push(e), sleep: async () => {},
    fetch: async (url, o) => { seen = { url, o }; return new Response(body, { status: 200 }); },
  });
  assert.match(seen.url, /^https:\/\/lichess\.org\/api\/games\/user\/Kestrel_Fan\?max=4&pgnInJson=false/);
  assert.equal(seen.o.headers.Accept, 'application/x-chess-pgn');
  assert.equal(games.length, 4);
  assert.deepEqual(games.map((g) => g.split('\n')[0]), GAMES.slice(0, 4).map((g) => g.split('\n')[0]));
  assert.ok(events.filter((e) => e.type === 'fetch').length >= 3, 'progress while streaming');
  await assert.rejects(importLichess({ username: 'nobody', limit: 4, emit: () => {}, fetch: async () => new Response('', { status: 404 }), sleep: async () => {} }), { code: 'unknown-user' });
  await assert.rejects(importLichess({ username: 'x', limit: 4, emit: () => {}, fetch: async () => new Response('', { status: 200 }), sleep: async () => {} }), { code: 'no-games' });
});

test('PGN text: split, newest first by Date, limit, the name that plays most', () => {
  assert.equal(splitPgn(PGN).length, 12);
  const games = importPgnText({ text: [...GAMES].reverse().join('\n\n'), limit: 5, emit: () => {} });
  assert.equal(games.length, 5);
  assert.equal(games[0], GAMES[0], 'the newest by date, even when the file runs oldest first');
  assert.equal(mostCommonPlayer(GAMES), ME);
  assert.throws(() => importPgnText({ text: 'hello', limit: 5, emit: () => {} }), { code: 'no-games' });
});

test('the end to end run: events, the contract shape of the stored results, deterministic', async () => {
  const run = async (engine = scriptedEngine()) => {
    const storage = memoryStorage();
    const adapter = new RealAdapter({ fetch: chesscomFetch([]), sleep: async () => {}, engine, storage });
    const events = [];
    const summary = await adapter.run({ site: 'chesscom', username: ME, limit: 5 }, (e) => events.push(e));
    return { summary, events, storage, engine };
  };
  const { summary, events, storage, engine } = await run();

  // events in the contract's order
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'checking');
  assert.ok(types.indexOf('found') < types.indexOf('fetched') && types.indexOf('fetched') < types.indexOf('analyse'));
  assert.ok(events.some((e) => e.type === 'loaded' && e.games.every((g) => g.moves.length && g.white && g.black)), 'loaded games for the picture');
  const analyse = events.filter((e) => e.type === 'analyse');
  assert.ok(analyse.every((e, i) => i === 0 || e.done >= analyse[i - 1].done), 'done never goes backwards');
  assert.equal(analyse.at(-1).done, 5);
  assert.equal(events.filter((e) => e.type === 'game').length, summary.games);
  assert.ok(engine.calls > 100, 'the engine really did the work');

  // the stored shape
  const stored = JSON.parse(storage.getItem(RESULTS_KEY));
  assert.equal(stored.version, 1);
  assert.match(stored.savedAt, /^\d{4}-\d\d-\d\dT/);
  const { sample, sampleNote, ...sampleShape } = SAMPLE;
  assert.deepEqual(Object.keys(stored.report).filter((k) => k !== 'normsSample').sort(), Object.keys(sampleShape).sort());
  assert.equal(stored.report.normsSample, true);
  assert.equal('sample' in stored.report, false);
  assert.deepEqual(Object.keys(stored.report.player), Object.keys(SAMPLE.player));
  assert.equal(stored.report.player.username, ME);
  assert.equal(stored.report.player.site, 'chesscom');
  assert.ok(stored.report.player.rating >= 1380);
  assert.equal(stored.report.games.analysed, summary.games);
  assert.match(stored.report.games.from, /\d+ (November|December)/);
  assert.equal(stored.report.engine.nodes, 20000);
  assert.deepEqual(stored.report.norms, SAMPLE.norms);
  for (const g of Object.values(stored.report.gaps)) assert.ok(g.games <= g.measured && g.measured <= summary.games);
  assert.ok(stored.report.gaps.time_trouble, 'the fixtures carry clocks');
  assert.equal(stored.games.length, summary.games);
  const g0 = stored.games[0];
  assert.deepEqual(Object.keys(g0), ['index', 'headers', 'color', 'pgn', 'records']);
  assert.deepEqual(Object.keys(g0.headers), ['White', 'Black', 'Result', 'Date', 'Link']);
  assert.ok(['white', 'black'].includes(g0.color));
  assert.ok(g0.pgn.includes('[White "'));
  const sampleRecordKeys = Object.keys(SAMPLE.positions[0].record).filter((k) => !['cp', 'mate', 'gap'].includes(k));
  for (const k of sampleRecordKeys) assert.ok(k in g0.records[0], `record has ${k}`);
  for (const p of stored.report.positions) {
    assert.ok(p.record.severity && p.gap.label, 'every position is a flagged, labelled move');
    assert.equal(typeof p.game.index, 'number');
    assert.equal(stored.games.some((g) => g.index === p.game.index), true);
  }
  assert.ok(stored.report.positions.length > 0, 'the scripted engine finds mistakes in these games');
  assert.ok(summary.saved.ok && summary.saved.level === 0);
  assert.deepEqual(loadResults(storage).report, stored.report);

  // same games, same engine answers: same results
  const again = await run();
  assert.deepEqual(JSON.parse(again.storage.getItem(RESULTS_KEY)).report, stored.report);
});

test('cancel: the run stops at the next search and nothing arrives after', async () => {
  const engine = scriptedEngine();
  const controller = new AbortController();
  const adapter = new RealAdapter({ fetch: chesscomFetch([]), sleep: async () => {}, engine, storage: memoryStorage() });
  const events = [];
  let after = 0;
  const done = adapter.run({ site: 'chesscom', username: ME, limit: 12, signal: controller.signal }, (e) => {
    if (controller.signal.aborted) after += 1;
    events.push(e);
    if (e.type === 'analyse' && e.done > 1.3) controller.abort();
  });
  await assert.rejects(done, { code: 'aborted' });
  const calls = engine.calls;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(engine.calls, calls, 'the engine is not asked again');
  assert.equal(after, 0);
  assert.equal(events.some((e) => e.type === 'game' && e.game.index > 3), false);
});

test('PGN paste: the name is found from the games when none is given; a name with no games says so', async () => {
  const adapter = new RealAdapter({ engine: scriptedEngine(), storage: memoryStorage() });
  const summary = await adapter.run({ site: 'pgn', username: '', limit: 2, pgnText: PGN }, () => {});
  assert.equal(summary.username, ME);
  assert.equal(summary.games, 2);
  assert.equal(summary.results.report.player.site, 'pgn');
  await assert.rejects(adapter.run({ site: 'pgn', username: 'someone_else', limit: 3, pgnText: PGN }, () => {}), { code: 'no-games' });
});

test('an engine failure is reported as such, not as a network problem', async () => {
  const broken = { async analyse() { throw new Error('boom'); } };
  const adapter = new RealAdapter({ engine: broken, storage: memoryStorage() });
  await assert.rejects(adapter.run({ site: 'pgn', username: ME, limit: 2, pgnText: PGN }, () => {}), { code: 'engine' });
});

test('calibrate times a small search and scales it to a game', async () => {
  let t = 0;
  const engine = { async analyse() { t += 40; return { bestmove: 'e2e4', score: 0, mate: null, nodes: 1 }; } };
  const adapter = new RealAdapter({ engine, timer: () => t, storage: null });
  const { msPerGame } = await adapter.calibrate({});
  assert.equal(msPerGame, 40 * 55 + 0 * 0);
  await assert.rejects(new RealAdapter({ engine: { async analyse() { throw new Error('x'); } } }).calibrate({}), { code: 'unavailable' });
});

test('saving slims the stored games when storage is small, never the report; load survives damage', async () => {
  const adapter = new RealAdapter({ engine: scriptedEngine(), storage: memoryStorage() });
  const { results } = await adapter.run({ site: 'pgn', username: ME, limit: 6, pgnText: PGN }, () => {});
  const full = JSON.stringify(results).length;
  const flagged = JSON.stringify({ ...results, games: results.games.map((g) => ({ ...g, records: g.records.filter((m) => m.severity) })) }).length;
  const s1 = memoryStorage(flagged + 10);
  assert.deepEqual(saveResults(results, s1), { ok: true, level: 1, games: results.games.length });
  assert.ok(flagged < full);
  const s2 = memoryStorage(flagged - 1);
  const r2 = saveResults(results, s2);
  assert.equal(r2.ok, true);
  assert.equal(r2.level, 2);
  assert.ok(r2.games >= 1 && r2.games < results.games.length);
  const back = loadResults(s2);
  assert.equal(back.report.player.username, ME);
  assert.equal(back.games.length, r2.games);
  assert.ok(back.games.every((g) => typeof g.pgn === 'string' && g.pgn.length > 0), 'no stored game has an empty pgn');
  assert.deepEqual(saveResults(results, memoryStorage(100)), { ok: false, level: -1 });
  const bad = memoryStorage();
  bad.setItem(RESULTS_KEY, '{nope');
  assert.equal(loadResults(bad), null);
  assert.equal(loadResults({ getItem() { throw new Error('blocked'); } }), null);
});

test('date ranges read as the report writes them; the real adapter is the default, the mock is for dev', async () => {
  assert.deepEqual(dateRange([{ Date: '2026.09.14' }, { Date: '2026.12.12' }, { Date: '????.??.??' }]), { from: '14 September', to: '12 December 2026' });
  assert.deepEqual(dateRange([{ Date: '2025.12.30' }, { Date: '2026.01.02' }]), { from: '30 December 2025', to: '2 January 2026' });
  assert.deepEqual(dateRange([{}]), { from: '', to: '' });
  assert.equal(wantsMock('?dev=1'), true);
  assert.equal(wantsMock('?state=done'), true);
  assert.equal(wantsMock(''), false);
  assert.equal((await createAdapter({ mock: false, storage: null })).constructor.name, 'RealAdapter');
  assert.equal((await createAdapter({ mock: true })).constructor.name, 'MockAdapter');
});
