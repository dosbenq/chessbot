// More of the player's games, analysed on request (#273).
//
// Nothing here runs by itself. The Replay page asks for the list of the player's other recent
// games, and analyses one of them only when the player clicks it.
//
//   * loadMoreGames: for a chess.com or Lichess import (report.player.site and .username, stored by
//     the start page) fetch the newest games up to the "deep" depth (200) with the start page's
//     importers and keep them in localStorage with a timestamp (MORE_KEY). A cached list younger than
//     MORE_TTL is used as it is, so a visit does not fetch again; `force` refreshes. The list holds only
//     the time control chosen for the import (report.player.filter), a cached list counts only for that
//     choice, and a filtered chess.com read goes back MORE_MONTHS months at most. The games already
//     stored are left out each time the list is read, so the cache stays right after one is analysed.
//     A PGN upload has no more games: the list is empty and nothing is fetched.
//   * createAnalyser: analyses one chosen game in the engine worker at NODES_PER_POSITION (the
//     foreground node count, a node count and never time), merges it into the stored results with
//     mergeResults and writes them once with saveResultsSoon. Only one game runs at a time.
//
// DOM-free, with storage, fetch, engine and the clock as options, so tests drive it with fakes.

import { AdapterError } from './adapter.js';
import { importChessCom, importLichess, sleep as realSleep } from './importers.js';
import { loadResults, saveResultsSoon, mergeResults, RESULTS_KEY } from './results.js';
import { browser, CAUSES_KEY, SHUT } from './store.js';
import { PRESETS, NODES_PER_POSITION } from './depth.js';
import { analyseGames, parsePgn } from '../gaps/index.js';
import { resultOfPgn, outcomeFor } from '../gamelist/result.js';

export const MORE_KEY = 'gapfinder.more.v1';
/** A cached list older than this is fetched again (ms). */
export const MORE_TTL = 60 * 60 * 1000;
/** How many of the newest games the list holds at most: the "deep" depth. */
export const MORE_LIMIT = PRESETS.deep.limit;
/** With a time control chosen, the most chess.com months this list reads: opening Replay stays light. */
export const MORE_MONTHS = 6;
/** The node count of a click-to-analyse run: the same as the start page's. */
export const ANALYSE_NODES = NODES_PER_POSITION;

const tagOf = (pgn, tag) => new RegExp(`^\\[${tag}\\s+"([^"]*)"\\]`, 'm').exec(pgn)?.[1] ?? '';
const fold = (s) => String(s).trim().toLowerCase();

/** What a row shows for a game: {pgn, date, opponent, color, result ('win'|'loss'|'draw'|'unknown'), link}. Reads the tags, and the moves only when no tag says how the game ended. */
export function describeGame(pgn, username) {
  const white = tagOf(pgn, 'White');
  const black = tagOf(pgn, 'Black');
  const color = fold(white) === fold(username) ? 'white' : fold(black) === fold(username) ? 'black' : null;
  const result = { won: 'win', lost: 'loss', drawn: 'draw', unknown: 'unknown' }[outcomeFor(resultOfPgn(pgn), color)];
  const date = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(tagOf(pgn, 'Date'));
  const link = tagOf(pgn, 'Link') || tagOf(pgn, 'Site');
  return {
    pgn,
    date: date ? `${date[1]}-${date[2]}-${date[3]}` : '',
    opponent: (color === 'white' ? black : white) || '?',
    color,
    result,
    link: /^https:\/\//.test(link) ? link : '',
  };
}

const readJson = (storage, key) => { try { return JSON.parse(storage.getItem(key)); } catch { return null; } };

/**
 * The player's other recent games, newest first, minus those already stored.
 * @param {object} [o]
 * @param {Storage} [o.storage]
 * @param {typeof fetch} [o.fetch]
 * @param {() => number} [o.now]  only to age the cache
 * @param {boolean} [o.force]  fetch even when the cached list is fresh
 * @param {AbortSignal} [o.signal]
 * @returns {Promise<{applicable: boolean, games: object[], fetchedAt: number|null, cached: boolean, stale: boolean}>}
 *   applicable false: no stored results or a PGN upload (nothing to list, nothing fetched).
 *   stale true: the fetch failed and an older cached list is shown instead.
 *   Throws the importer's AdapterError when the fetch fails and there is no cached list.
 */
export async function loadMoreGames({
  storage = browser,
  fetch = globalThis.fetch?.bind(globalThis), now = () => Date.now(), force = false, signal, sleep = realSleep, limit = MORE_LIMIT,
} = {}) {
  const none = { applicable: false, games: [], fetchedAt: null, cached: false, stale: false };
  await storage?.load?.(RESULTS_KEY, CAUSES_KEY);
  const results = storage ? loadResults(storage) : null;
  if (!results) return none;
  const { site, username, filter = 'all' } = results.report.player;
  if (site !== 'chesscom' && site !== 'lichess') return none;

  const have = new Set(results.games.map((g) => g.pgn.trim()));
  const rows = (pgns) => pgns.filter((p) => !have.has(p.trim())).map((p) => describeGame(p, username));
  const c = readJson(storage, MORE_KEY);
  const mine = c && c.version === 1 && c.site === site && fold(c.username) === fold(username)
    && (c.filter || 'all') === filter && Array.isArray(c.pgns) ? c : null;
  if (mine && !force && now() - mine.fetchedAt < MORE_TTL && now() >= mine.fetchedAt) {
    return { applicable: true, games: rows(mine.pgns), fetchedAt: mine.fetchedAt, cached: true, stale: false };
  }
  const importer = site === 'chesscom' ? importChessCom : importLichess;
  let pgns;
  let interrupted = false;
  const emit = (e) => { if (e.interrupted) interrupted = true; };
  try {
    pgns = await importer({ username, limit, timeClass: filter, months: MORE_MONTHS, signal, emit, fetch, sleep });
  } catch (err) {
    // Nothing of the chosen time control in the months read is an empty list, not a failure.
    if (filter !== 'all' && err?.code === 'no-games') pgns = [];
    else if (mine && !signal?.aborted) return { applicable: true, games: rows(mine.pgns), fetchedAt: mine.fetchedAt, cached: true, stale: true };
    else throw err;
  }
  const fetchedAt = now();
  // No room for the list is not an error: it is fetched again next time.
  // A list cut off by a dropped download is shown but not kept, so the next visit asks again.
  if (!interrupted) {
    try { storage.setItem(MORE_KEY, JSON.stringify({ version: 1, site, username, filter, fetchedAt, pgns })); } catch { /* quota or blocked */ }
  }
  return { applicable: true, games: rows(pgns), fetchedAt, cached: false, stale: false };
}

/** The default engine: the page's engine worker, loaded when a game is first clicked. */
async function defaultEngine() {
  if (globalThis.window?.ChessbotEngine) { // another script on the page already loaded the worker code: do not add it twice
    const e = new globalThis.window.ChessbotEngine();
    await e.ready;
    return e;
  }
  return (await import('./real-adapter.js')).loadEngine();
}

/**
 * Keep the merged results without losing a game that was stored. Resolves to 'saved', to 'changed' when another tab
 * saved since they were read, to 'shut' when the stored results cannot be got at, or to 'space'. The database takes all of it or leaves the old results; localStorage may have to
 * drop games to fit (or store nothing), and then what it held before is put back.
 */
async function persist(merged, storage) {
  const slim = storage.save ? storage.fallback : storage; // where games may be dropped
  const prev = slim?.getItem(RESULTS_KEY) ?? null;
  const saved = await saveResultsSoon(merged, storage, { ifSame: true });
  if (saved.why === 'changed' || saved.why === 'shut') return saved.why;
  if (saved.ok && saved.games === merged.games.length) return 'saved';
  try {
    if (prev !== null) slim.setItem(RESULTS_KEY, prev); // it fitted before
    else if (storage.save) slim?.removeItem(RESULTS_KEY); // the database still has the old results
  } catch { /* blocked */ }
  await storage.load?.(RESULTS_KEY, CAUSES_KEY);
  return 'space';
}

/** Without the stored results the added game would replace them by an older copy, so it is not added. */
const shut = () => new AdapterError('shut', `${SHUT} Reload the page and try again.`);

/** How often to start again when other tabs keep saving in between. */
const TRIES = 5;

/**
 * The runner for one game at a time.
 * @param {object} [o]
 * @param {Storage} [o.storage]
 * @param {{analyse: Function}|null} [o.engine]  default: the engine worker, loaded on the first click
 * @param {number} [o.nodes]
 */
export function createAnalyser({
  storage = browser,
  engine = null, nodes = ANALYSE_NODES,
} = {}) {
  let busy = false;
  const listeners = new Set();
  let view = { phase: 'idle', pgn: null, done: 0, total: 0 };
  const set = (patch) => { view = { ...view, ...patch }; for (const f of listeners) f(view); };

  return {
    get state() { return view; },
    get busy() { return busy; },
    subscribe(fn) { listeners.add(fn); fn(view); return () => listeners.delete(fn); },
    /**
     * Analyse ``pgn`` (one of the listed games) and add it to the stored results. Resolves with
     * {index, games, flagged}: the game's index in the stored results, how many are stored now and
     * how many moments were flagged. Rejects with code 'busy' while another game runs, 'no-results',
     * 'shut' (they cannot be got at just now), 'unreadable' (the PGN has no moves of the player's), 'space' (the browser keeps no more) or the engine's error.
     */
    async analyse(pgn, { signal } = {}) {
      if (busy) throw new AdapterError('busy', 'Another game is being analysed.');
      busy = true;
      try {
        await storage?.load?.(RESULTS_KEY, CAUSES_KEY);
        if (storage?.shut) throw shut();
        const results = storage ? loadResults(storage) : null;
        if (!results) throw new AdapterError('no-results', 'There are no stored results to add this game to.');
        const { username } = results.report.player;
        let total = 1;
        try { total = Math.max(1, Math.ceil(parsePgn(pgn).moves.length / 2)); } catch { /* the analysis reports it */ }
        set({ phase: 'running', pgn, done: 0, total });
        engine ||= await defaultEngine();
        // The engine is asked about positions in move order: the move number of the latest one is the progress.
        const counting = {
          analyse: async (args) => {
            const r = await engine.analyse(args);
            const n = Number(String(args.fen).split(' ')[5]);
            if (n > view.done) set({ done: Math.min(n, total) });
            return r;
          },
        };
        const analysis = await analyseGames({ games: [pgn], username, engine: counting, nodes, signal });
        if (!analysis.games.length) throw new AdapterError('unreadable', 'That game could not be read.');
        // Another tab may have saved meanwhile: merge into what is stored now, and again if one saves in between.
        let merged;
        let kept = 'changed';
        for (let i = 0; i < TRIES && kept === 'changed'; i += 1) {
          await storage.load?.(RESULTS_KEY, CAUSES_KEY);
          const fresh = loadResults(storage) || results;
          let savedAt = new Date().toISOString();
          if (savedAt <= fresh.savedAt) savedAt = new Date(Date.parse(fresh.savedAt) + 1).toISOString();
          merged = mergeResults(fresh, { pgns: [pgn], analysis, savedAt });
          kept = await persist(merged, storage);
        }
        if (kept === 'shut') throw shut();
        if (kept !== 'saved') throw new AdapterError('space', 'The browser has no room left to keep another game.');
        set({ phase: 'done', done: total });
        return { index: merged.games[merged.games.length - 1].index, games: merged.games.length, flagged: analysis.positions.length };
      } catch (err) {
        set({ phase: 'idle', pgn: null, done: 0, total: 0 });
        throw err;
      } finally {
        busy = false;
        if (view.phase === 'done') set({ phase: 'idle', pgn: null });
      }
    },
  };
}
