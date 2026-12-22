// Background analysis with a stubbed network and a scripted engine (CB-34, #245).
//   node --test site/js/app/test/background.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_KEY } from '../history.js';
import { CAUSES_KEY } from '../../report/causes.js';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { RealAdapter } from '../real-adapter.js';
import { splitPgn } from '../importers.js';
import * as resultsModule from '../results.js';
import { loadResults, RESULTS_KEY, REPORT_TYPES } from '../results.js';
import { loadMoreGames, createAnalyser, describeGame, MORE_KEY, MORE_TTL, ANALYSE_NODES } from '../background.js';
import { NODES_PER_POSITION } from '../depth.js';

const GAMES = splitPgn(readFileSync(new URL('./fixtures/games.pgn', import.meta.url), 'utf8'));
const ME = 'kestrel_fan';

function scriptedEngine() {
  const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const material = (c) => { let bal = 0; for (const row of c.board()) for (const p of row) if (p) bal += (p.color === 'w' ? 1 : -1) * VAL[p.type]; return bal; };
  const engine = {
    calls: 0, nodes: new Set(), onCall: null,
    async analyse({ fen, nodes }) {
      engine.calls += 1; engine.nodes.add(nodes);
      await engine.onCall?.();
      // cheap and deterministic: the biggest capture, else the first move; the score is the material balance
      const c = new Chess(fen);
      const side = c.turn() === 'w' ? 1 : -1;
      const moves = c.moves({ verbose: true });
      let best = moves[0] ?? null;
      for (const m of moves) if (m.captured && (!best?.captured || VAL[m.captured] > VAL[best.captured])) best = m;
      const bestScore = side * material(c) * 1;
      const uci = best ? best.from + best.to + (best.promotion || '') : '0000';
      return { bestmove: uci, score: bestScore * 100, mate: null, nodes, depth: 2, pv: best ? [uci] : [] };
    },
  };
  return engine;
}

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const memoryStorage = () => {
  const m = new Map();
  return { m, setItem: (k, v) => m.set(k, String(v)), getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) };
};
function chesscomFetch(log) {
  const month = (k) => ({ games: GAMES.slice(k * 4, k * 4 + 4).reverse().map((pgn) => ({ pgn, rules: 'chess' })) });
  return async (url) => {
    log.push(url);
    if (url.endsWith('/games/archives')) return json({ archives: [10, 11, 12].map((m) => `https://api.chess.com/pub/player/x/games/2026/${m}`) });
    const m = /games\/2026\/(\d\d)$/.exec(url);
    return m ? json(month(2 - (Number(m[1]) - 10))) : new Response('', { status: 404 });
  };
}

async function firstRun(storage, n = 4, site = 'chesscom') {
  const adapter = new RealAdapter({ fetch: chesscomFetch([]), sleep: async () => {}, engine: scriptedEngine(), storage });
  if (site === 'pgn') await adapter.run({ site, username: ME, limit: n, pgnText: GAMES.join('\n\n') }, () => {});
  else await adapter.run({ site, username: ME, limit: n }, () => {});
  return loadResults(storage);
}
const noSleep = async () => {};
const countingStorage = () => {
  const s = memoryStorage();
  s.writes = [];
  const set = s.setItem;
  s.setItem = (k, v) => { s.writes.push(k); set(k, v); };
  return s;
};

test('describeGame reads the row from the tags: date, opponent, colour, result', () => {
  const g = describeGame('[White "Kestrel_Fan"]\n[Black "rook_ie"]\n[Result "0-1"]\n[Date "2026.12.03"]\n\n1. e4 *', ME);
  assert.deepEqual({ ...g, pgn: undefined }, { pgn: undefined, date: '2026-12-03', opponent: 'rook_ie', color: 'white', result: 'loss', link: '' });
  assert.equal(describeGame('[White "a"]\n[Black "kestrel_fan"]\n[Result "0-1"]\n\n1. e4', ME).result, 'win');
  assert.equal(describeGame('[White "a"]\n[Black "kestrel_fan"]\n[Result "1/2-1/2"]\n\n1. e4', ME).result, 'draw');
});

test('the list: games beyond the stored ones, newest first, fetched once and then cached', async () => {
  const storage = memoryStorage();
  const before = await firstRun(storage, 4);
  const log = [];
  let t = 1000;
  const a = await loadMoreGames({ storage, fetch: chesscomFetch(log), now: () => t, sleep: noSleep });
  assert.equal(a.applicable, true);
  assert.equal(a.cached, false);
  assert.equal(a.games.length, 8, 'the 12 fetched minus the 4 stored');
  const stored = new Set(before.games.map((g) => g.pgn.trim()));
  assert.ok(a.games.every((g) => !stored.has(g.pgn.trim())));
  assert.deepEqual(a.games.map((g) => g.pgn), GAMES.filter((p) => !stored.has(p.trim())), 'newest first, as fetched');
  assert.ok(a.games.every((g) => g.opponent && g.color && g.result));
  assert.ok(JSON.parse(storage.getItem(MORE_KEY)).fetchedAt === 1000);
  const fetched = log.length;
  assert.ok(fetched > 0);
  // a visit within the hour reads the cache
  t += MORE_TTL - 1;
  const b = await loadMoreGames({ storage, fetch: chesscomFetch(log), now: () => t, sleep: noSleep });
  assert.equal(b.cached, true);
  assert.equal(log.length, fetched, 'no request');
  assert.deepEqual(b.games, a.games);
  // older than an hour: fetched again
  t += 2;
  const c = await loadMoreGames({ storage, fetch: chesscomFetch(log), now: () => t, sleep: noSleep });
  assert.equal(c.cached, false);
  assert.ok(log.length > fetched);
  // Refresh forces it
  const n = log.length;
  await loadMoreGames({ storage, fetch: chesscomFetch(log), now: () => t + 1, force: true, sleep: noSleep });
  assert.ok(log.length > n);
});

test('the list leaves out a game once it is stored, without fetching', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const log = [];
  const a = await loadMoreGames({ storage, fetch: chesscomFetch(log), sleep: noSleep });
  const an = createAnalyser({ storage, engine: scriptedEngine() });
  await an.analyse(a.games[0].pgn);
  const n = log.length;
  const b = await loadMoreGames({ storage, fetch: chesscomFetch(log), sleep: noSleep });
  assert.equal(b.games.length, a.games.length - 1);
  assert.equal(log.length, n);
});

test('a failed refresh keeps showing the older list; with none it fails', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const down = async () => new Response('', { status: 500 });
  await assert.rejects(loadMoreGames({ storage, fetch: down, sleep: noSleep }));
  await loadMoreGames({ storage, fetch: chesscomFetch([]), now: () => 0, sleep: noSleep });
  const r = await loadMoreGames({ storage, fetch: down, now: () => MORE_TTL * 3, sleep: noSleep });
  assert.equal(r.stale, true);
  assert.equal(r.games.length, 8);
});

test('a PGN upload has nothing more and nothing is fetched; no results, same', async () => {
  const storage = memoryStorage();
  assert.equal((await loadMoreGames({ storage, fetch: async () => { throw new Error('no'); } })).applicable, false);
  await firstRun(storage, 4, 'pgn');
  const log = [];
  const r = await loadMoreGames({ storage, fetch: chesscomFetch(log), sleep: noSleep });
  assert.deepEqual([r.applicable, r.games.length, log.length], [false, 0, 0]);
  assert.equal(storage.getItem(MORE_KEY), null);
});

test('clicking a game analyses just that one at the foreground node count, merges and saves once', async () => {
  const storage = countingStorage();
  const before = await firstRun(storage, 4);
  const list = await loadMoreGames({ storage, fetch: chesscomFetch([]), sleep: noSleep });
  const engine = scriptedEngine();
  const an = createAnalyser({ storage, engine });
  const phases = [];
  an.subscribe((s) => phases.push(`${s.phase}:${s.done}/${s.total}`));
  storage.writes.length = 0;
  const pick = list.games[2];
  const r = await an.analyse(pick.pgn);
  const after = loadResults(storage);
  assert.equal(after.games.length, 5, 'one game added');
  assert.equal(r.games, 5);
  assert.equal(after.games[4].pgn, pick.pgn);
  assert.equal(after.games[4].index, r.index);
  assert.deepEqual(after.games.slice(0, 4), before.games, 'stored games untouched');
  assert.equal(after.report.games.analysed, 5);
  assert.ok(after.savedAt > before.savedAt);
  assert.deepEqual(storage.writes, [RESULTS_KEY, HISTORY_KEY, CAUSES_KEY], 'one write of the results, one of their summary and one of the causes, nothing else');
  assert.deepEqual([...engine.nodes], [ANALYSE_NODES]);
  assert.equal(ANALYSE_NODES, NODES_PER_POSITION);
  const total = Number(phases.find((p) => p.startsWith('running')).split('/')[1]);
  assert.ok(total > 1);
  assert.ok(phases.includes(`running:${total}/${total}`) || phases.some((p) => /^running:\d+/.test(p) && Number(p.split(':')[1].split('/')[0]) > 1), phases.join(' '));
  const seen = phases.filter((p) => p.startsWith('running')).map((p) => Number(p.split(':')[1].split('/')[0]));
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b), 'progress never goes back');
  assert.equal(an.state.phase, 'idle');
  const idx = new Set(after.games.map((g) => g.index));
  assert.ok(after.report.positions.every((p) => idx.has(p.game.index)));
});

test('saveResults is called once per analysed game', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const real = storage.setItem;
  let sets = 0;
  storage.setItem = (k, v) => { if (k === RESULTS_KEY) sets += 1; real(k, v); };
  const list = await loadMoreGames({ storage, fetch: chesscomFetch([]), sleep: noSleep });
  const an = createAnalyser({ storage, engine: scriptedEngine() });
  await an.analyse(list.games[0].pgn);
  assert.equal(sets, 1);
  await an.analyse(list.games[1].pgn);
  assert.equal(sets, 2);
});

test('a second click while one runs is refused, never run beside it', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const list = await loadMoreGames({ storage, fetch: chesscomFetch([]), sleep: noSleep });
  const engine = scriptedEngine();
  let running = 0; let overlap = 0; let release;
  const gate = new Promise((r) => { release = r; });
  engine.onCall = async () => { running += 1; overlap = Math.max(overlap, running); await gate; running -= 1; };
  const an = createAnalyser({ storage, engine });
  const first = an.analyse(list.games[0].pgn);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(an.busy, true);
  await assert.rejects(an.analyse(list.games[1].pgn), { code: 'busy' });
  release();
  await first;
  assert.equal(overlap, 1);
  assert.equal(an.busy, false);
  assert.equal(loadResults(storage).games.length, 5);
  await an.analyse(list.games[1].pgn);
  assert.equal(loadResults(storage).games.length, 6);
});

test('when the browser has no room the stored games are left as they were', async () => {
  const storage = memoryStorage();
  const before = await firstRun(storage, 4);
  const list = await loadMoreGames({ storage, fetch: chesscomFetch([]), sleep: noSleep });
  const raw = storage.getItem(RESULTS_KEY);
  const set = storage.setItem;
  storage.setItem = (k, v) => { if (k === RESULTS_KEY && v !== raw) throw new Error('quota'); set(k, v); };
  const an = createAnalyser({ storage, engine: scriptedEngine() });
  await assert.rejects(an.analyse(list.games[0].pgn), { code: 'space' });
  assert.equal(loadResults(storage).games.length, before.games.length);
  assert.equal(an.busy, false);
});

test('an engine that fails leaves the results alone and frees the runner', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const list = await loadMoreGames({ storage, fetch: chesscomFetch([]), sleep: noSleep });
  const an = createAnalyser({ storage, engine: { analyse: async () => { throw new Error('boom'); } } });
  await assert.rejects(an.analyse(list.games[0].pgn));
  assert.equal(loadResults(storage).games.length, 4);
  assert.equal(an.busy, false);
});

test('nothing starts on its own: importing the module touches neither storage nor the network', async () => {
  const storage = countingStorage();
  await firstRun(storage, 4);
  storage.writes.length = 0;
  createAnalyser({ storage, engine: scriptedEngine() });
  assert.deepEqual(storage.writes, []);
});
