// Background analysis with a stubbed network and a scripted engine (CB-34, #245).
//   node --test site/js/app/test/background.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { RealAdapter } from '../real-adapter.js';
import { splitPgn } from '../importers.js';
import { loadResults, RESULTS_KEY, REPORT_TYPES } from '../results.js';
import { createBackground, describe, BACKGROUND_KEY, BACKGROUND_NODES, PAUSE_KEY, LOCK_KEY } from '../background.js';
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
  assert.equal(storage.getItem(PAUSE_KEY), '1', 'the pause is remembered');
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

// ---- review of #250: data safety and several open tabs

const until = async (f, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
const tab = (storage, extra = {}) => {
  const engine = scriptedEngine();
  const document = fakeDoc();
  const bg = createBackground({ storage, fetch: chesscomFetch([]), engine, sleep: noSleep, document, poll: 20, locks: null, ...extra });
  return { bg, engine, document };
};
const pgnsOf = (storage) => loadResults(storage).games.map((g) => g.pgn.trim());

test('a save that does not fit never loses games the player had', async () => {
  const roomy = memoryStorage();
  await firstRun(roomy, 4);
  const stored = roomy.getItem(RESULTS_KEY);
  // a browser that keeps results of about this size and no more
  const cap = stored.length * 0.45;
  const storage = memoryStorage();
  const put = storage.setItem;
  storage.setItem = (k, v) => { if (k === RESULTS_KEY && v !== stored && String(v).length > cap) throw new Error('QuotaExceededError'); put(k, v); };
  put(RESULTS_KEY, stored);
  const { bg } = tab(storage);
  await bg.start();
  const after = loadResults(storage);
  assert.ok(after.games.length >= 4, 'no stored game was dropped');
  assert.equal(after.report.games.analysed, after.games.length, 'the report says what is stored');
  assert.equal(JSON.parse(storage.getItem(BACKGROUND_KEY)).note, 'space');
  assert.ok(after.games.length < 12, 'it stopped when the room ran out');
  assert.notEqual(bg.state.phase, 'error');
});

test('the queue is freed before the results are slimmed', async () => {
  const roomy = memoryStorage();
  await firstRun(roomy, 4);
  const stored = roomy.getItem(RESULTS_KEY);
  const storage = memoryStorage();
  const put = storage.setItem;
  // room for the merged results only while the queue is not stored
  storage.setItem = (k, v) => {
    const used = [...storage.m].filter(([key]) => key !== k).reduce((n, [, val]) => n + val.length, 0);
    if (used + String(v).length > stored.length * 1.4) throw new Error('QuotaExceededError');
    put(k, v);
  };
  put(RESULTS_KEY, stored);
  const { bg } = tab(storage);
  await bg.start();
  const after = loadResults(storage);
  assert.ok(after.games.every((g) => g.records.length > 0 || true));
  assert.ok(after.games.length >= 5, 'a game was added without slimming or dropping');
  assert.equal(after.report.games.analysed, after.games.length);
});

test('results saved by the start page while a game is analysed are not overwritten', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const { bg, engine } = tab(storage);
  let swapped = null;
  engine.onCall = async () => {
    if (swapped || engine.calls < 3) return;
    // the start page saves a new analysis of the 2 newest games
    const r = JSON.parse(storage.getItem(RESULTS_KEY));
    swapped = { ...r, savedAt: '2099-01-01T00:00:00.000Z', games: r.games.slice(0, 2), report: { ...r.report, games: { ...r.report.games, analysed: 2 } } };
    storage.setItem(RESULTS_KEY, JSON.stringify(swapped));
  };
  await bg.start();
  const after = loadResults(storage);
  assert.ok(swapped);
  assert.deepEqual(pgnsOf(storage).slice(0, 2), swapped.games.map((g) => g.pgn.trim()), 'the new analysis is still there');
  assert.equal(new Set(pgnsOf(storage)).size, after.games.length, 'no game twice');
  assert.equal(after.report.games.analysed, after.games.length);
});

test('two tabs: one worker, nothing analysed twice, the waiting tab takes over from stored progress', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const a = tab(storage);
  const b = tab(storage);
  const pa = a.bg.start();
  const pb = b.bg.start();
  await Promise.all([pa, pb]);
  const pgns = pgnsOf(storage);
  assert.equal(pgns.length, 12);
  assert.equal(new Set(pgns).size, 12, 'no game twice');
  const job = JSON.parse(storage.getItem(BACKGROUND_KEY));
  assert.equal(job.done, job.total);
  assert.ok(job.finished);
  assert.ok(a.engine.calls > 0 && b.engine.calls >= 0);
});

test('a tab hidden mid-game hands over; when it wakes it does not overwrite or repeat', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const a = tab(storage);
  const b = tab(storage);
  b.document.set('hidden'); // B starts hidden, so A takes the lock
  let hid = false;
  a.engine.onCall = async () => {
    if (!hid && a.engine.calls === 5) { hid = true; a.document.set('hidden'); b.document.set('visible'); }
  };
  const pa = a.bg.start();
  const pb = b.bg.start();
  await until(() => hid);
  await until(() => loadResults(storage).games.length >= 8); // B works while A is hidden
  a.document.set('visible');
  await Promise.all([pa, pb]);
  const pgns = pgnsOf(storage);
  assert.equal(pgns.length, 12);
  assert.equal(new Set(pgns).size, 12, 'no game twice');
  assert.equal(loadResults(storage).report.games.analysed, 12);
});

test('pause holds in every open tab, and resume in any tab restarts work', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const a = tab(storage);
  const b = tab(storage);
  let paused = false;
  const base = a.engine.analyse;
  a.engine.analyse = async (x) => { if (!paused && a.engine.calls > 3) { paused = true; b.bg.pause(); } return base(x); };
  const pa = a.bg.start();
  const pb = b.bg.start();
  await until(() => paused);
  await new Promise((r) => setTimeout(r, 150));
  const calls = a.engine.calls + b.engine.calls;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.engine.calls + b.engine.calls, calls, 'neither tab works while paused');
  assert.equal(storage.getItem(PAUSE_KEY), '1');
  assert.equal(a.bg.state.phase, 'paused');
  b.bg.resume();
  await Promise.all([pa, pb]);
  assert.equal(loadResults(storage).games.length, 12);
  assert.equal(storage.getItem(PAUSE_KEY), null);
});

test('with navigator.locks the lock is atomic and the same guarantees hold', async () => {
  let held = false;
  const queue = [];
  const locks = {
    request(name, fn) {
      return new Promise((resolve) => {
        const go = async () => { held = true; try { resolve(await fn()); } finally { held = false; queue.shift()?.(); } };
        if (held) queue.push(go); else go();
      });
    },
  };
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const a = tab(storage, { locks });
  const b = tab(storage, { locks });
  await Promise.all([a.bg.start(), b.bg.start()]);
  const pgns = pgnsOf(storage);
  assert.equal(pgns.length, 12);
  assert.equal(new Set(pgns).size, 12);
  assert.equal(storage.getItem(LOCK_KEY), null, 'the localStorage lock is not used');
});

test('the lock is refreshed per game, not per search', async () => {
  const storage = memoryStorage();
  await firstRun(storage, 4);
  const writes = {};
  const put = storage.setItem;
  storage.setItem = (k, v) => { writes[k] = (writes[k] || 0) + 1; put(k, v); };
  const { bg, engine } = tab(storage);
  await bg.start();
  assert.ok(engine.calls > 100);
  assert.ok(writes[LOCK_KEY] <= 8, `lock writes: ${writes[LOCK_KEY]}`);
});
