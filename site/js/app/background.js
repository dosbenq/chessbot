// Background analysis (CB-34, #245): while the player practises, fetch more of their
// games and analyse them one at a time, so the learning path gets deeper.
//
// How it works
//   * Only results that came from a chess.com or Lichess account have more to fetch
//     (report.player.site and .username, already stored by the start page). A PGN
//     upload has nothing more: the runner says so once, quietly.
//   * The games are fetched newest first up to the "deep" depth (200) with the start
//     page's importers; the ones already stored are left out. The rest is the queue,
//     kept in localStorage with the progress, so leaving a page and coming back resumes.
//   * Each game is analysed alone, in the engine worker, at BACKGROUND_NODES per
//     position (a node count, never time), then merged into the stored results with
//     mergeResults and saved: progress is durable after every game.
//   * Every engine search first waits at a gate: paused, or the page hidden, or another
//     open page holding the lock. Nothing is cancelled; the work picks up where it was.
//   * Only one open page works at a time (a lock in localStorage with a short expiry).
//
// The runner is DOM-free: it takes the page's `document` (for visibility) and `storage`
// as options so tests can drive it with fakes. The pill that shows it is nav/background-pill.js.

import { AdapterError } from './adapter.js';
import { importChessCom, importLichess, sleep as realSleep } from './importers.js';
import { loadResults, saveResults, mergeResults } from './results.js';
import { PRESETS } from './depth.js';

export const BACKGROUND_KEY = 'gapfinder.background.v1';
export const LOCK_KEY = 'gapfinder.background.lock';
/** Lower than the foreground run (depth.js NODES_PER_POSITION, 20000): this work must stay out of the way. */
export const BACKGROUND_NODES = 8000;
/** How many games the path may grow to: the "deep" depth. */
export const BACKGROUND_LIMIT = PRESETS.deep.limit;
/** A lock not refreshed for this long is taken to be left by a closed page (ms). */
const LOCK_TTL = 15000;
/** Pause between games, so the page stays responsive and the device is not pinned (ms). */
const BREATH = 150;

const read = (storage, key) => { try { return JSON.parse(storage.getItem(key)); } catch { return null; } };
const write = (storage, key, value) => { try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

/** What the pill shows for a runner state: {text, short, progress (0..1 or null), toggle ('pause'|'resume'|null), dismiss, visible}. */
export function describe(s) {
  if ((s.phase === 'running' || s.phase === 'elsewhere') && !s.total) s = { ...s, phase: 'checking' };
  const of = `${s.done} of ${s.total}`;
  const frac = s.total ? Math.min(1, s.done / s.total) : null;
  switch (s.phase) {
    case 'checking': return { visible: true, text: 'Looking for more of your games', short: '\u2026', progress: null, toggle: 'pause', dismiss: false };
    case 'running': return { visible: true, text: `Analysing more games: ${of}`, short: `${s.done}/${s.total}`, progress: frac, toggle: 'pause', dismiss: false };
    case 'elsewhere': return { visible: true, text: `Analysing more games: ${of}`, short: `${s.done}/${s.total}`, progress: frac, toggle: 'pause', dismiss: false };
    case 'paused': return { visible: true, text: `Paused: ${of}`, short: `${s.done}/${s.total}`, progress: frac, toggle: 'resume', dismiss: false };
    case 'done': return { visible: true, text: `Your path now uses ${s.games} games`, short: `${s.games} games`, progress: 1, toggle: null, dismiss: true };
    case 'nothing': return { visible: true, text: 'A PGN file has no more games to fetch', short: 'PGN', progress: null, toggle: null, dismiss: true };
    case 'error': return { visible: true, text: 'Could not fetch more games just now', short: 'Offline', progress: null, toggle: null, dismiss: true };
    default: return { visible: false, text: '', short: '', progress: null, toggle: null, dismiss: false };
  }
}

/**
 * Create the runner.
 * @param {object} [o]
 * @param {Storage} [o.storage]  localStorage by default
 * @param {typeof fetch} [o.fetch]
 * @param {{analyse: Function}} [o.engine]  default: the page's engine worker (loaded only when there is work)
 * @param {Document} [o.document]  for visibility; without one the page counts as visible
 * @param {() => number} [o.now]  for the lock's expiry only
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [o.sleep]
 * @param {number} [o.nodes]
 * @param {number} [o.limit]
 * @param {boolean} [o.passive]  show the stored progress but never fetch or analyse (the start page runs its own analysis)
 */
export function createBackground({
  storage = (() => { try { return globalThis.localStorage; } catch { return null; } })(),
  fetch = globalThis.fetch?.bind(globalThis), engine = null, document: doc = globalThis.document, now = () => Date.now(),
  sleep = realSleep, nodes = BACKGROUND_NODES, limit = BACKGROUND_LIMIT, passive = false,
} = {}) {
  const id = Math.random().toString(36).slice(2);
  const listeners = new Set();
  const abort = new AbortController();
  let view = { phase: 'idle', done: 0, total: 0, games: 0, note: '' };
  let wake = null;
  let started = false;
  let job = null; // the stored progress, mirrored here

  const visible = () => !doc || doc.visibilityState !== 'hidden';
  const set = (patch) => { view = { ...view, ...patch }; for (const f of listeners) f(view); };
  const poke = () => { const w = wake; wake = null; w?.(); };
  const waitForChange = (ms = 0) => new Promise((resolve) => {
    wake = resolve;
    if (ms) realSleep(ms, abort.signal).then(poke, () => {});
  });
  const saveJob = () => {
    if (!storage || !job) return;
    if (!write(storage, BACKGROUND_KEY, job)) write(storage, BACKGROUND_KEY, { ...job, queue: null }); // no room for the queue: refetch on resume
  };

  // ---- the lock: one open page works at a time
  const lockHeld = () => {
    if (!storage) return true;
    const l = read(storage, LOCK_KEY);
    return !l || l.id === id || now() - l.t > LOCK_TTL;
  };
  const takeLock = () => { if (storage && lockHeld()) write(storage, LOCK_KEY, { id, t: now() }); };
  const dropLock = () => {
    if (storage && read(storage, LOCK_KEY)?.id === id) { try { storage.removeItem(LOCK_KEY); } catch { /* ignore */ } }
  };

  /** Wait until this page may work: not paused, visible, holding the lock. Throws when stopped. */
  async function gate() {
    for (;;) {
      if (abort.signal.aborted) throw new AdapterError('aborted', 'Stopped.');
      if (job?.paused) { dropLock(); if (view.phase !== 'paused') set({ phase: 'paused' }); await waitForChange(); continue; }
      if (!visible()) { dropLock(); await waitForChange(); continue; }
      if (!lockHeld()) { if (view.phase !== 'elsewhere') set({ phase: 'elsewhere' }); await waitForChange(2000); continue; }
      takeLock();
      if (view.phase !== 'running') set({ phase: 'running' });
      return;
    }
  }

  const progress = () => ({ done: job.done, total: job.total });

  async function fetchMore(results) {
    const { site, username } = results.report.player;
    const have = new Set(results.games.map((g) => g.pgn.trim()));
    const importer = site === 'chesscom' ? importChessCom : importLichess;
    const pgns = await importer({ username, limit, signal: abort.signal, emit: () => {}, fetch, sleep });
    return pgns.filter((p) => !have.has(p.trim()));
  }

  async function run() {
    const { analyseGames } = await import('../gaps/index.js');
    let results = loadResults(storage);
    if (!results) return;
    const gated = {
      analyse: async (args) => {
        await gate();
        const e = engine || (engine = await (await import('./real-adapter.js')).loadEngine());
        return e.analyse(args);
      },
    };
    const { username } = results.report.player;
    while (job.queue?.length) {
      await gate();
      results = loadResults(storage);
      if (!results || results.savedAt !== job.stamp) { job = null; return; } // replaced by a new analysis: this job is void
      const pgn = job.queue[0];
      let analysis = null;
      try {
        analysis = await analyseGames({ games: [pgn], username, engine: gated, nodes, signal: abort.signal });
      } catch (err) {
        if (err instanceof AdapterError || err?.name === 'AbortError' || abort.signal.aborted) throw err;
        if (err?.code === 'no-engine') throw err;
        analysis = null; // a game that cannot be read is skipped, not fatal
      }
      job.queue.shift();
      job.done += 1;
      if (analysis?.games.length) {
        let stamp = new Date().toISOString();
        if (stamp <= results.savedAt) stamp = new Date(Date.parse(results.savedAt) + 1).toISOString();
        const merged = mergeResults(results, { pgns: [pgn], analysis, savedAt: stamp });
        const saved = saveResults(merged, storage);
        if (!saved.ok) throw new AdapterError('storage', 'No room to keep more games.');
        job.stamp = saved.games === merged.games.length ? merged.savedAt : (loadResults(storage)?.savedAt ?? merged.savedAt);
        job.added = (job.added || 0) + 1;
        if (saved.games < merged.games.length) { job.queue = []; job.note = 'space'; } // the browser keeps no more: stop here
        try { doc?.dispatchEvent?.(new CustomEvent('gf:results', { detail: { games: saved.games } })); } catch { /* no DOM */ }
        set({ games: saved.games });
      }
      saveJob();
      set(progress());
      if (job.queue.length) await sleep(BREATH, abort.signal);
    }
    job.finished = true;
    job.shown = job.added > 0; // the pill on this page says so; later pages stay quiet
    saveJob();
    dropLock();
    const games = loadResults(storage)?.games.length ?? 0;
    if (job.added > 0) set({ phase: 'done', games });
    else set({ phase: 'idle' });
  }

  async function begin() {
    if (!storage) return;
    const results = loadResults(storage);
    if (!results) return;
    const { site, username } = results.report.player;
    const games = results.games.length;
    set({ games });
    const saved = read(storage, BACKGROUND_KEY);
    const same = saved && saved.version === 1 && saved.site === site && saved.username === username && saved.stamp === results.savedAt;

    if (site !== 'chesscom' && site !== 'lichess') {
      if (same && saved.noticed) return;
      write(storage, BACKGROUND_KEY, { version: 1, site, username, stamp: results.savedAt, finished: true, noticed: true });
      set({ phase: 'nothing' });
      return;
    }
    if (same) {
      job = saved;
      if (job.finished) {
        if (job.added > 0 && !job.shown) { job.shown = true; saveJob(); set({ phase: 'done', games }); }
        return;
      }
      set({ ...progress(), phase: 'checking' });
    } else {
      job = { version: 1, site, username, stamp: results.savedAt, queue: null, total: 0, done: 0, added: 0, paused: false, finished: false };
      set({ done: 0, total: 0, phase: 'checking' });
    }
    if (passive) { set({ phase: job.finished ? 'idle' : (job.paused ? 'paused' : 'running') }); return; }

    if (!job.queue) {
      await gate();
      const fresh = await fetchMore(results);
      const kept = job.queue === null ? fresh : job.queue;
      job.queue = kept;
      job.total = job.done + kept.length;
      saveJob();
      set(progress());
    }
    if (!job.queue.length) { job.finished = true; job.announced = true; saveJob(); dropLock(); set({ phase: 'idle' }); return; }
    set({ ...progress(), phase: 'running' });
    await run();
  }

  const onVisibility = () => poke();
  const onStorage = (e) => {
    if (e && e.key && e.key !== LOCK_KEY && e.key !== BACKGROUND_KEY) return;
    if (passive || view.phase === 'elsewhere') {
      const s = read(storage, BACKGROUND_KEY);
      if (s && job && s.stamp !== undefined) { job.done = s.done ?? job.done; job.total = s.total ?? job.total; set(progress()); }
    }
    poke();
  };

  return {
    get state() { return view; },
    subscribe(fn) { listeners.add(fn); fn(view); return () => listeners.delete(fn); },
    /** Begin (once). Resolves when the work is finished, stopped or failed; it never rejects. */
    start() {
      if (started) return Promise.resolve();
      started = true;
      doc?.addEventListener?.('visibilitychange', onVisibility);
      globalThis.addEventListener?.('storage', onStorage);
      globalThis.addEventListener?.('pagehide', dropLock);
      return begin().catch((err) => {
        if (err?.code === 'aborted' || abort.signal.aborted) return;
        set({ phase: 'error', note: err?.message || String(err) });
        dropLock();
      });
    },
    pause() { if (job && !job.finished) { job.paused = true; saveJob(); set({ phase: 'paused' }); poke(); } },
    resume() {
      if (job && !job.finished) { job.paused = false; saveJob(); set({ phase: view.phase === 'paused' ? 'running' : view.phase }); poke(); }
    },
    /** Stop for good (leaving the page in tests); progress stays stored. */
    stop() {
      abort.abort();
      doc?.removeEventListener?.('visibilitychange', onVisibility);
      globalThis.removeEventListener?.('storage', onStorage);
      globalThis.removeEventListener?.('pagehide', dropLock);
      dropLock();
      poke();
    },
    dismiss() { set({ phase: 'idle' }); },
  };
}
