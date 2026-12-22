// What the engine has already worked out, kept so that no position is searched twice (#385).
//
// A Stockfish search deepens one iteration at a time, and every search here starts from a clean hash table on one
// thread. So the iterations of a position are always the same ones, whatever limit the search was given: a search to
// depth 18 is the first 18 iterations of a search to depth 22. This keeps the finished iterations of each position
// (with the number of lines and the moves searched), and answers a later request for a depth from them exactly as a
// fresh search would, or says how far they reach. A search that a node limit ends stops in the middle of an iteration,
// and Stockfish may answer from that half, so such an answer is kept as it is and serves the same node limit only.
//
// Two layers: this page's memory, and IndexedDB for the searches that took a while, so the next page and the next
// visit have them too. Only positions and the engine's lines are stored, in the visitor's own browser. A browser
// without IndexedDB (or with it blocked) just searches again.

import { STOCKFISHJS_VERSION } from './credit.js';

/** Positions kept in the page's memory, and in the browser. */
export const KEEP = 500;
export const KEEP_STORED = 1200;
/** A search smaller than this many nodes is not stored or looked up in the browser: running it is as quick. */
export const STORE_NODES = 60000;

const DB_NAME = 'gapfinder.engine';
const STORE = 'searches';

/** What decides the iterations: the engine's version, the position with its history, the number of lines, and the moves searched. */
export const memoryKey = ({ fen, moves = [], multipv = 1, searchmoves }) => [STOCKFISHJS_VERSION, multipv, (searchmoves ?? []).join(','), fen, moves.join(' ')].join('|');

/** Iteration `i` as an answer. A search ended by `until` counts the nodes of its first line, one that ran out those of its last (stockfish.js). */
const viewOf = (its, i, ended = false) => ({
  depth: its[i].depth,
  nodes: (ended ? its[i].lines.at(-1) : its[i].lines[0]).nodes,
  lines: its[i].lines,
  tops: its.slice(0, i + 1).map((it) => ({ depth: it.depth, move: it.lines[0].pv[0], score: it.lines[0].score, mate: it.lines[0].mate })),
});

/**
 * Answer a request for `depth` from the finished iterations `its` (shallow first, no depth missing): {view} is the
 * iteration a fresh search would end with, or null when they do not reach that far; {asked} is the deepest iteration
 * shown to the request's `until` so far.
 */
export function answerFrom(its, { depth = Infinity, until }, asked = 0) {
  for (let i = 0; i < its.length && its[i].depth <= depth; i += 1) {
    const it = its[i];
    if (until && it.depth > asked) {
      asked = it.depth;
      let enough = false;
      try { enough = !!until(viewOf(its, i)); } catch { enough = false; }
      if (enough) return { view: viewOf(its, i), asked };
    }
    if (it.depth === depth) return { view: viewOf(its, i, true), asked };
  }
  return { view: null, asked };
}

// ---------------------------------------------------------------- the browser's store

const ask = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** A small key and value store over IndexedDB whose every call resolves, to null when the browser says no. */
export function browserStore(idb = globalThis.indexedDB, { keep = KEEP_STORED } = {}) {
  let opening = null;
  const open = () => (opening ??= new Promise((resolve) => {
    try {
      const request = idb.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('at', 'at');
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
        prune(db).catch(() => {});
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  }));

  /** Drop the oldest entries when there are too many. */
  async function prune(db) {
    const extra = (await ask(db.transaction(STORE).objectStore(STORE).count())) - keep;
    if (extra <= 0) return;
    let left = extra + Math.floor(keep / 10);
    const cursor = db.transaction(STORE, 'readwrite').objectStore(STORE).index('at').openCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c || left <= 0) return;
      left -= 1;
      c.delete();
      c.continue();
    };
  }

  return {
    async get(key) {
      try {
        const db = await open();
        return db ? (await ask(db.transaction(STORE).objectStore(STORE).get(key))) ?? null : null;
      } catch { return null; }
    },
    async put(key, entry) {
      try {
        const db = await open();
        if (db) await ask(db.transaction(STORE, 'readwrite').objectStore(STORE).put({ key, ...entry, at: Date.now() }));
      } catch { /* full or blocked: it is searched again next time */ }
    },
  };
}

// ---------------------------------------------------------------- the memory

/** No answer from the browser's store for this long (ms): carry on without it. It decides whether to search, never what the answer is. */
const STORE_PATIENCE = 400;

const nodesId = ({ nodes, depth }) => `${nodes}|${depth ?? ''}`;

export class SearchMemory {
  constructor({ store = null, keep = KEEP } = {}) {
    this.store = store;
    this.keep = keep;
    this.known = new Map(); // key -> {its: finished iterations, byNodes: {limit: answer}}
    this.looked = new Set(); // keys the browser's store has been asked for
  }

  /** Is a request long enough for the browser's store to be worth asking? */
  static worthStoring = ({ nodes, depth }) => (nodes ?? Infinity) >= STORE_NODES && (depth ?? Infinity) >= 12;

  /** The answer to `request` from this page's memory: {view, asked}, see answerFrom. */
  recall(key, request, asked = 0) {
    const entry = this.known.get(key);
    if (!entry) return { view: null, asked };
    this.known.delete(key); // the most recently used goes last
    this.known.set(key, entry);
    if (request.nodes === undefined) return answerFrom(entry.its, request, asked);
    // `until` hears of the iterations that fit the limit first: it may end the search at one of them
    const fits = entry.its.filter((it) => it.lines.at(-1).nodes <= request.nodes);
    const early = answerFrom(fits, request, asked);
    return early.view ? early : { view: entry.byNodes[nodesId(request)] ?? null, asked: early.asked };
  }

  /** Bring what the browser has kept for `key` into the page's memory. */
  async load(key) {
    if (!this.store || this.looked.has(key)) return;
    this.looked.add(key);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, STORE_PATIENCE, null); });
    const kept = await Promise.race([this.store.get(key), late]);
    clearTimeout(timer);
    if (Array.isArray(kept?.its)) this._merge(key, { its: kept.its, byNodes: kept.byNodes ?? {} });
  }

  /** Remember the finished iterations of a search that went to `searched` nodes. */
  save(key, its, searched) {
    if (this._merge(key, { its, byNodes: {} }) && searched >= STORE_NODES) this._put(key);
  }

  /** Remember the answer of a search that had a node limit. */
  saveNodes(key, request, view) {
    this._merge(key, { its: [], byNodes: { [nodesId(request)]: view } });
    if (SearchMemory.worthStoring(request)) this._put(key);
  }

  _put(key) { this.store?.put(key, this.known.get(key)); }

  /** Add to what is known: of two runs of iterations the longer holds the shorter. True when there is something new in them. */
  _merge(key, { its, byNodes }) {
    const old = this.known.get(key) ?? { its: [], byNodes: {} };
    const deeper = its.length > old.its.length;
    this.known.delete(key);
    this.known.set(key, { its: deeper ? its : old.its, byNodes: { ...old.byNodes, ...byNodes } });
    if (this.known.size > this.keep) this.known.delete(this.known.keys().next().value);
    return deeper;
  }
}

let shared = null;
/** The one memory of the page: every engine on it reads and fills the same one. */
export const sharedMemory = () => (shared ??= new SearchMemory({ store: globalThis.indexedDB ? browserStore() : null }));
