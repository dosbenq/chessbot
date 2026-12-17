// Background analysis with a stubbed network and a scripted engine (CB-34, #245).
//   node --test site/js/app/test/background.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { RealAdapter } from '../real-adapter.js';
import { splitPgn } from '../importers.js';
import { loadResults, RESULTS_KEY, REPORT_TYPES } from '../results.js';
import { createBackground, describe, BACKGROUND_KEY, BACKGROUND_NODES } from '../background.js';
import { NODES_PER_POSITION } from '../depth.js';
import { SECTIONS } from '../../nav/nav.js';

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
const fakeDoc = () => {
  const l = new Map();
  return {
    visibilityState: 'visible',
    addEventListener: (t, f) => l.set(t, f), removeEventListener: (t) => l.delete(t),
    dispatchEvent: () => true,
    set(v) { this.visibilityState = v; l.get('visibilitychange')?.(); },
  };
};

/** Stored results of a first run over the newest `n` games, as the start page leaves them. */
async function firstRun(storage, n = 4, site = 'chesscom') {
  const fetch = chesscomFetch([]);
  const adapter = new RealAdapter({ fetch, sleep: async () => {}, engine: scriptedEngine(), storage });
  if (site === 'pgn') await adapter.run({ site, username: ME, limit: n, pgnText: GAMES.join('\n\n') }, () => {});
  else await adapter.run({ site, username: ME, limit: n }, () => {});
  return loadResults(storage);
}
const noSleep = async () => {};

test('adds the games beyond those analysed, newest first, at a lower node budget, and rebuilds the report', async () => {
  const storage = memoryStorage();
  const before = await firstRun(storage, 4);
  assert.equal(before.games.length, 4);
  const log = [];
  const engine = scriptedEngine();
  const bg = createBackground({ storage, fetch: chesscomFetch(log), engine, sleep: noSleep, document: fakeDoc() });
  const phases = [];
  bg.subscribe((s) => phases.push(`${s.phase}:${s.done}/${s.total}`));
  await bg.start();
  const after = loadResults(storage);
  assert.equal(after.games.length, 12, 'all twelve games');
  assert.equal(after.report.games.analysed, 12);
  assert.deepEqual(after.games.slice(0, 4), before.games, 'stored games untouched');
  assert.equal(new Set(after.games.map((g) => g.index)).size, 12, 'unique indices');
  assert.ok(after.savedAt > before.savedAt);
  assert.ok(phases.includes('running:3/8'), phases.join(' '));
  assert.equal(bg.state.phase, 'done');
  assert.equal(bg.state.games, 12);
  assert.equal(describe(bg.state).text, 'Your path now uses 12 games');
  assert.ok(engine.nodes.has(BACKGROUND_NODES) && !engine.nodes.has(NODES_PER_POSITION));
  assert.ok(BACKGROUND_NODES < NODES_PER_POSITION);
  // contract: same keys, report shape, positions point at existing games
  assert.deepEqual(Object.keys(after.report).sort(), [...Object.keys(before.report), ].sort());
  const idx = new Set(after.games.map((g) => g.index));
  assert.ok(after.report.positions.every((p) => idx.has(p.game.index)));
  for (const t of Object.keys(after.report.gaps)) assert.ok(REPORT_TYPES.includes(t) && after.report.gaps[t].measured >= before.report.gaps[t]?.measured);
  assert.ok(log.some((u) => u.endsWith('/games/archives')));
});

test('progress is saved after each game and a new runner resumes without fetching again', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const log = [];
  const engine = scriptedEngine();
  const bg = createBackground({ storage, fetch: chesscomFetch(log), engine, sleep: noSleep, document: fakeDoc() });
  let games = 0;
  // stop the first runner after two games have been merged
  engine.onCall = () => { if (loadResults(storage).games.length >= 6) bg.stop(); };
  await bg.start();
  const mid = loadResults(storage);
  assert.ok(mid.games.length >= 6 && mid.games.length < 12, `stopped part way (${mid.games.length})`);
  const saved = JSON.parse(storage.getItem(BACKGROUND_KEY));
  assert.equal(saved.done, saved.total - saved.queue.length);
  const fetchesBefore = log.length;
  const again = createBackground({ storage, fetch: chesscomFetch(log), engine: scriptedEngine(), sleep: noSleep, document: fakeDoc() });
  await again.start();
  assert.equal(log.length, fetchesBefore, 'the queue was kept: nothing fetched again');
  assert.equal(loadResults(storage).games.length, 12);
  assert.equal(new Set(loadResults(storage).games.map((g) => g.pgn)).size, 12, 'no game twice');
  // a finished job stays quiet on the next page
  const third = createBackground({ storage, fetch: chesscomFetch(log), engine: scriptedEngine(), sleep: noSleep, document: fakeDoc() });
  await third.start();
  assert.equal(third.state.phase, 'idle');
  assert.equal(log.length, fetchesBefore);
  void games;
});

test('only while visible: hidden pauses at the next search, visible carries on; one game at a time', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 8);
  const doc = fakeDoc();
  const engine = scriptedEngine();
  let running = 0; let overlap = 0;
  engine.onCall = async () => { running += 1; overlap = Math.max(overlap, running); await Promise.resolve(); running -= 1; };
  const bg = createBackground({ storage, fetch: chesscomFetch([]), engine, sleep: noSleep, document: doc });
  let hid = false;
  const base = engine.analyse;
  engine.analyse = async (a) => { if (!hid && loadResults(storage).games.length >= 9) { hid = true; doc.set('hidden'); } return base(a); };
  const p = bg.start();
  await new Promise((r) => setTimeout(r, 50));
  const calls = engine.calls;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(engine.calls, calls, 'no searches while hidden');
  assert.ok(loadResults(storage).games.length < 12);
  doc.set('visible');
  await p;
  assert.equal(loadResults(storage).games.length, 12);
  assert.equal(overlap, 1, 'searches never overlap');
});

test('pause and resume from the pill', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 6);
  const engine = scriptedEngine();
  const bg = createBackground({ storage, fetch: chesscomFetch([]), engine, sleep: noSleep, document: fakeDoc() });
  const base = engine.analyse;
  let paused = false;
  engine.analyse = async (a) => { if (!paused) { paused = true; bg.pause(); } return base(a); };
  const p = bg.start();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(bg.state.phase, 'paused');
  assert.equal(describe(bg.state).toggle, 'resume');
  assert.equal(JSON.parse(storage.getItem(BACKGROUND_KEY)).paused, true, 'the pause is remembered');
  const n = engine.calls;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(engine.calls, n);
  bg.resume();
  await p;
  assert.equal(loadResults(storage).games.length, 12);
  assert.equal(describe({ phase: 'running', done: 14, total: 60, games: 0 }).text, 'Analysing more games: 14 of 60');
});

test('a PGN upload has nothing to fetch: one quiet note, then nothing', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4, 'pgn');
  let fetched = 0;
  const bg = createBackground({ storage, fetch: async () => { fetched += 1; return json({}); }, engine: scriptedEngine(), sleep: noSleep, document: fakeDoc() });
  await bg.start();
  assert.equal(bg.state.phase, 'nothing');
  assert.equal(fetched, 0);
  assert.equal(loadResults(storage).games.length, 4);
  const again = createBackground({ storage, fetch: async () => { fetched += 1; }, engine: scriptedEngine(), sleep: noSleep, document: fakeDoc() });
  await again.start();
  assert.equal(again.state.phase, 'idle', 'said once only');
});

test('no stored results, network trouble and another page holding the lock', async () => {
  const empty = memoryStorage();
  const none = createBackground({ storage: empty, fetch: async () => { throw new Error('x'); }, sleep: noSleep });
  await none.start();
  assert.equal(none.state.phase, 'idle');

  const storage = memoryStorage();
  const before = await firstRun(storage, 4);
  const bad = createBackground({ storage, fetch: async () => { throw new TypeError('Failed to fetch'); }, engine: scriptedEngine(), sleep: noSleep, document: fakeDoc() });
  await bad.start();
  assert.equal(bad.state.phase, 'error');
  assert.deepEqual(loadResults(storage), before, 'results untouched');

  // another page holds a fresh lock: this one waits and does not search
  let t = 1000;
  storage.setItem('gapfinder.background.lock', JSON.stringify({ id: 'other', t }));
  const engine = scriptedEngine();
  const waiting = createBackground({ storage, fetch: chesscomFetch([]), engine, sleep: noSleep, document: fakeDoc(), now: () => t });
  waiting.start();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(engine.calls, 0);
  assert.equal(waiting.state.phase, 'elsewhere');
  waiting.stop();
});

test('a new analysis on the start page voids the old job', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const bg = createBackground({ storage, fetch: chesscomFetch([]), engine: scriptedEngine(), sleep: noSleep, document: fakeDoc(), passive: true });
  await bg.start();
  assert.equal(bg.state.phase, 'running', 'passive: shows progress, does not work');
  assert.equal(JSON.parse(storage.getItem(RESULTS_KEY)).games.length, 4);
});

test('the Practice menu lists the course pages next to Replay, Puzzles and Play it out', () => {
  const practice = SECTIONS.find((s) => s.id === 'practice');
  assert.deepEqual(practice.children.map((c) => c.href), ['replay.html', 'puzzles.html', 'play.html', 'openings.html', 'middlegame.html', 'endgames.html']);
});
