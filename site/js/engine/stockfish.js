// Stockfish in a Web Worker, behind the promise API the site's analysis code already uses (#285).
//
//   import { StockfishEngine } from './js/engine/stockfish.js';
//   const engine = new StockfishEngine();              // starts the worker
//   await engine.ready;
//   const r = await engine.analyse({ fen, nodes: 30000 });             // or { depth: 12 }
//   const top3 = await engine.analyse({ fen, depth: 10, multipv: 3 });
//   engine.terminate();
//
// It is a drop-in for ChessbotEngine (core/wasm/engine-worker.js): analyse() resolves to
//   { bestmove, score, mate, depth, nodes, pv, lines, engine, engineBestmove }
// where `score` is centipawns and `mate` moves to mate (negative: the side to move is mated;
// 0: it is mated now), both from the side to move, exactly one of them null, and `bestmove`
// and `pv` are UCI. On top of that, `lines` holds the best `multipv` lines, best first:
//   [{ multipv: 1, score, mate, depth, nodes, pv: ['e2e4', ...] }, ...]
// All lines come from the same finished iteration (one depth), best first with distinct first moves,
// and `bestmove` is always lines[0].pv[0]. `engineBestmove` is Stockfish's own bestmove line, which a
// node limit can take from an iteration that was not finished. `nodes` is the whole search's count as of
// the last report, so it can be a little under a node limit. The top-level fields are those of lines[0]. A position with fewer legal moves than `multipv`
// returns fewer lines; a finished position returns bestmove null, no lines, score 0. `tops` is the first line's
// move and score at every finished depth, shallow first (the grading rule, grade.js, reads it).
//
// Two more request fields serve grading (#347): `searchmoves` searches only the moves given (the score of a
// move played, at the same depth as the best move's), and `until` is asked as each iteration finishes and
// may end the search there. Its answer is that iteration, the same as a search to that depth: adaptive
// depth stays a depth limit, decided by the engine's own numbers, never by a clock.
//
// Limits are depth or node counts, never time (AGENTS.md fair-play rules). A request must give
// at least one of them; with both, the search stops at whichever is reached first. Nothing here
// reads a clock. Every request starts from `ucinewgame` (which clears the hash table), runs
// single-threaded, and so gives the same answer for the same position and limits, in any order
// and on any machine. Requests are queued: a worker never runs two searches at once.
//
// With a `memory` (memory.js, #385; startStockfish gives every engine of a page the same one) a request whose
// iterations are already known is answered from them, exactly as the search would answer it, without a search.
//
// The build is the lite single-threaded WebAssembly of the `stockfish` npm package, fetched by
// scripts/fetch_stockfish.sh into site/engine-sf/ (docs/site/stockfish.md). It needs no special
// headers. Stockfish is GPL-3.0: the licence file is kept next to the engine and credited in the
// site's footer.

import { addStockfishCredit } from './credit.js';
import { memoryKey, sharedMemory, SearchMemory } from './memory.js';

/** Where the fetched engine lives, relative to this file (site/engine-sf/stockfish.js). */
export const STOCKFISH_URL = new URL('../../engine-sf/stockfish.js', import.meta.url).href;

/** Hash table size in MB. Small on purpose: it is cleared for every request. */
export const HASH_MB = 16;

/** Highest multipv a request may ask for. */
export const MAX_MULTIPV = 16;

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' });

/**
 * parseInfo: one UCI `info` line as {depth, multipv, score, mate, bound, nodes, pv}, or null
 * when it carries no score (currmove, string, refutation lines and so on).
 * `bound` is 'lower' or 'upper' for an unfinished iteration's fail-high or fail-low, else null.
 */
export function parseInfo(line) {
  const t = line.trim().split(/\s+/);
  if (t[0] !== 'info' || t[1] === 'string') return null;
  const out = { depth: 0, multipv: 1, score: null, mate: null, bound: null, nodes: null, pv: [] };
  let seen = false;
  for (let i = 1; i < t.length; i += 1) {
    switch (t[i]) {
      case 'depth': out.depth = Number(t[++i]); break;
      case 'multipv': out.multipv = Number(t[++i]); break;
      case 'nodes': out.nodes = Number(t[++i]); break;
      case 'score': {
        const kind = t[++i];
        const value = Number(t[++i]);
        if (kind === 'cp') out.score = value; else if (kind === 'mate') out.mate = value; else return null;
        seen = true;
        if (t[i + 1] === 'lowerbound') { out.bound = 'lower'; i += 1; } else if (t[i + 1] === 'upperbound') { out.bound = 'upper'; i += 1; }
        break;
      }
      case 'pv': out.pv = t.slice(i + 1); i = t.length; break;
      default: break;
    }
  }
  return seen ? out : null;
}

/** parseBestmove: the move of a `bestmove` line in UCI, or null for "(none)" (a finished position). */
export function parseBestmove(line) {
  const m = /^bestmove\s+(\S+)/.exec(line.trim());
  if (!m) return undefined;
  return m[1] === '(none)' || m[1] === '0000' ? null : m[1];
}

/** An exact `info` line as a line of an answer. */
const lineFrom = (x) => ({ multipv: x.multipv, score: x.mate === null ? x.score : null, mate: x.mate, depth: x.depth, nodes: x.nodes, pv: x.pv });

/**
 * The lines of a finished search from the `info` lines seen, best first, all from ONE finished
 * iteration: the deepest depth at which every line has an exact score (no bound) at that same depth.
 * Stockfish prints such a block at the end of each iteration; a search stopped by its node limit
 * mid-iteration leaves a partial one behind, which must not be mixed with the last full one (the
 * same move in two lines, lines out of score order). When no depth is complete, the depth with the
 * most leading lines is used (the deepest of those).
 */
function collectLines(infos, multipv, maxDepth = Infinity) {
  const wanted = Math.min(multipv, infos.reduce((m, x) => Math.max(m, x.multipv), 0));
  const byDepth = new Map(); // depth -> Map(multipv -> exact info), the later report wins
  for (const x of infos) {
    if (x.bound !== null || x.multipv > multipv || x.depth > maxDepth) continue;
    if (!byDepth.has(x.depth)) byDepth.set(x.depth, new Map());
    byDepth.get(x.depth).set(x.multipv, x);
  }
  let best = null; // {depth, count, complete}
  for (const [depth, block] of byDepth) {
    let count = 0;
    while (block.has(count + 1)) count += 1;
    if (!count) continue;
    const complete = count >= wanted;
    let wins;
    if (!best) wins = true;
    else if (complete !== best.complete) wins = complete;
    else if (complete) wins = depth > best.depth;
    else wins = count > best.count || (count === best.count && depth > best.depth);
    if (wins) best = { depth, count, complete };
  }
  if (!best) return [];
  const block = byDepth.get(best.depth);
  const lines = [];
  for (let k = 1; k <= best.count; k += 1) {
    lines.push(lineFrom(block.get(k)));
  }
  return lines;
}

/**
 * The finished iterations in `infos`, shallow first and with no depth missing: [{depth, lines}], for the memory.
 * An iteration counts as it stood when the next one began (a later report of an older depth is an unsearched line of
 * a newer iteration). `to` is the deepest that may be used; `cutShort` says that the engine was stopped by a node limit
 * or by the caller, so the last iteration it reported may be half done and is left out.
 */
export function iterationsOf(infos, multipv, { to = Infinity, cutShort = false } = {}) {
  const blocks = []; // {depth, lines by number}, one per depth in the order they were begun
  for (const x of infos) {
    if (x.multipv > multipv || x.depth > to) continue;
    let block = blocks.at(-1);
    if (!block || x.depth > block.depth) blocks.push(block = { depth: x.depth, lines: new Map() });
    if (x.depth === block.depth && x.bound === null && x.pv.length) block.lines.set(x.multipv, x);
  }
  if (cutShort) blocks.pop();
  const wanted = Math.min(multipv, infos.reduce((m, x) => Math.max(m, x.multipv), 0));
  const its = [];
  for (const { depth, lines } of blocks) {
    if (depth !== its.length + 1 || lines.size !== wanted) break;
    its.push({ depth, lines: Array.from({ length: wanted }, (_, i) => lineFrom(lines.get(i + 1))) });
  }
  return its;
}

/**
 * The engine's first choice at every finished depth up to `maxDepth`: [{depth, move, score, mate}], shallow first.
 * The grading rule (grade.js) reads it to see whether a move was the top line at a shallower depth.
 */
export function topsOf(infos, maxDepth = Infinity) {
  const byDepth = new Map();
  for (const x of infos) {
    if (x.bound !== null || x.multipv !== 1 || !x.pv.length || x.depth > maxDepth) continue;
    byDepth.set(x.depth, { depth: x.depth, move: x.pv[0], score: x.mate === null ? x.score : null, mate: x.mate });
  }
  return [...byDepth.values()].sort((a, b) => a.depth - b.depth);
}

/** Check a request and return the `go` command for it. Throws RangeError for anything but depth or nodes. */
export function goCommand({ nodes, depth, searchmoves }) {
  const parts = [];
  if (nodes !== undefined && nodes !== null) {
    if (!Number.isInteger(nodes) || nodes < 1) throw new RangeError('nodes must be a whole number of at least 1');
    parts.push(`nodes ${nodes}`);
  }
  if (depth !== undefined && depth !== null) {
    if (!Number.isInteger(depth) || depth < 1 || depth > 99) throw new RangeError('depth must be a whole number from 1 to 99');
    parts.push(`depth ${depth}`);
  }
  if (!parts.length) throw new RangeError('give a nodes or depth limit: searches are never limited by time');
  if (searchmoves !== undefined && searchmoves !== null) {
    if (!Array.isArray(searchmoves) || !searchmoves.length || !searchmoves.every((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))) {
      throw new RangeError('searchmoves must be a list of UCI moves');
    }
    parts.push(`searchmoves ${searchmoves.join(' ')}`);
  }
  return `go ${parts.join(' ')}`;
}

export class StockfishEngine {
  /**
   * @param {object} [o]
   * @param {string} [o.url]            the engine script; default STOCKFISH_URL
   * @param {Function} [o.createWorker] (url) => worker; anything with postMessage, terminate and onmessage/onerror
   *                                    properties. For tests; default `new Worker(url)`.
   * @param {number} [o.hash]           hash table in MB
   * @param {SearchMemory} [o.memory]   finished searches to answer from and add to (memory.js); none by default
   */
  constructor({ url = STOCKFISH_URL, createWorker = (u) => new Worker(u), hash = HASH_MB, memory = null } = {}) {
    this.url = url;
    this.memory = memory;
    this.name = 'Stockfish';
    this.queue = [];
    this.current = null; // {resolve, reject, infos, multipv, ...} of the search in flight
    this.dead = null; // an Error once the worker has failed or been ended
    this.waiting = []; // {test, resolve} for lines the protocol waits on (uciok, readyok)

    this.worker = createWorker(url);
    this.worker.onmessage = (event) => this._line(event?.data);
    this.worker.onerror = (event) => this._fail(new Error(event?.message || `could not start ${url}`));

    this.ready = (async () => {
      this._send('uci');
      const lines = await this._expect((l) => l === 'uciok', 'collect');
      const id = lines.find((l) => l.startsWith('id name '));
      if (id) this.name = id.slice('id name '.length);
      this._send('setoption name Threads value 1');
      this._send(`setoption name Hash value ${hash}`);
      await this._sync();
      return this;
    })();
    this.ready.catch(() => {}); // callers see the failure through their own await
  }

  /** The engine's name and version from its `uci` answer, e.g. "Stockfish 19 (lite)". */
  get engine() { return this.name; }

  /**
   * Search one position.
   * @param {object} request
   * @param {string} request.fen
   * @param {number} [request.nodes]    node limit
   * @param {number} [request.depth]    depth limit (give nodes, depth or both)
   * @param {number} [request.multipv]  how many lines, default 1
   * @param {string[]} [request.moves]  UCI moves played from `fen` before the search
   * @param {string[]} [request.searchmoves]  search only these first moves (UCI), at the same limits
   * @param {(view: {depth, lines, tops}) => boolean} [request.until]  asked as each iteration finishes (its depth,
   *                                    its lines, the top move at every depth so far); true ends the search there,
   *                                    and the answer is that iteration's, exactly what a search to that depth gives
   * @param {AbortSignal} [request.signal]  aborting ends the search (the engine is stopped) and rejects with an AbortError
   */
  analyse({ fen, nodes, depth, multipv = 1, moves = [], searchmoves, until, signal } = {}) {
    let go;
    try {
      if (typeof fen !== 'string' || !fen.trim()) throw new TypeError('fen is required');
      if (!Number.isInteger(multipv) || multipv < 1 || multipv > MAX_MULTIPV) throw new RangeError(`multipv must be a whole number from 1 to ${MAX_MULTIPV}`);
      if (until !== undefined && typeof until !== 'function') throw new TypeError('until must be a function');
      go = goCommand({ nodes, depth, searchmoves });
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.dead) return Promise.reject(this.dead);
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const job = { fen: fen.trim(), moves, multipv, go, until, resolve, reject, signal, infos: [], started: false, open: 0, asked: 0, cut: null,
        want: Math.min(multipv, searchmoves?.length || multipv),
        request: { depth: depth ?? undefined, nodes: nodes ?? undefined, until },
        memory: this.memory, key: this.memory ? memoryKey({ fen: fen.trim(), moves, multipv, searchmoves }) : null }; // the job keeps its memory: the engine's may be taken away meanwhile
      if (this._recall(job)) return; // known on this page already: no turn in the queue
      if (signal) {
        job.onAbort = () => this._abort(job);
        signal.addEventListener('abort', job.onAbort, { once: true });
      }
      this.queue.push(job);
      this._pump();
    });
  }

  /** End the worker. Searches in flight and queued reject. */
  terminate() {
    this._fail(Object.assign(new Error('the engine was ended'), { code: 'terminated' }));
    try { this.worker.terminate(); } catch { /* already gone */ }
  }

  // ---------------------------------------------------------------- protocol

  _send(command) { this.worker.postMessage(command); }

  /** Wait for a line matching `test`; with 'collect', resolve to every line from now up to and including it. */
  _expect(test, mode) {
    return new Promise((resolve, reject) => {
      if (this.dead) { reject(this.dead); return; }
      this.waiting.push({ test, resolve, reject, collect: mode === 'collect' ? [] : null });
    });
  }

  async _sync() {
    const done = this._expect((l) => l === 'readyok');
    this._send('isready');
    await done;
  }

  _line(data) {
    if (typeof data !== 'string') return; // download progress and other objects are not UCI
    const line = data.trim();
    if (!line) return;
    const wait = this.waiting[0];
    if (wait) {
      wait.collect?.push(line);
      if (wait.test(line)) {
        this.waiting.shift();
        wait.resolve(wait.collect ?? line);
      }
      return;
    }
    const job = this.current;
    if (!job) return;
    if (line.startsWith('info')) {
      const info = parseInfo(line);
      if (!info) return;
      if (job.cut) return; // the search is being stopped: the rest is the next iteration's
      // A report of a deeper iteration means the one before it is finished...
      if (job.until && info.depth > job.open) {
        const closed = job.open;
        job.open = info.depth;
        if (closed > job.asked) this._closed(job, closed);
      }
      job.infos.push(info);
      // ...and so does the last line of an iteration: Stockfish prints line k at depth d, exact, only once
      // every line of that iteration is searched (an unsearched line is reported at the depth before).
      if (job.until && !job.cut && info.bound === null && info.multipv === job.want && info.depth > job.asked) this._closed(job, info.depth);
      return;
    }
    const best = parseBestmove(line);
    if (best !== undefined) this._finish(job, best);
  }

  _pump() {
    if (this.current || this.dead || !this.queue.length) return;
    const job = this.queue.shift();
    this.current = job;
    this._run(job).catch((error) => this._settle(job, error));
  }

  /** The answer to a request (the fields of analyse) from this page's memory, or null when it takes a search. */
  recall({ fen, nodes, depth, multipv = 1, moves = [], searchmoves, until } = {}) {
    if (!this.memory || typeof fen !== 'string') return null;
    const { view } = this.memory.recall(memoryKey({ fen: fen.trim(), moves, multipv, searchmoves }), { depth: depth ?? undefined, nodes: nodes ?? undefined, until });
    return view && this._answer(view);
  }

  _answer(view) {
    const [top] = view.lines;
    return { bestmove: top.pv[0] ?? null, engineBestmove: top.pv[0] ?? null, score: top.score, mate: top.mate, depth: view.depth, nodes: view.nodes, pv: top.pv, lines: view.lines, tops: view.tops, engine: this.name };
  }

  /** Answer `job` from the memory when it can be. */
  _recall(job) {
    if (!job.key) return false;
    const { view, asked } = job.memory.recall(job.key, job.request, job.asked);
    job.asked = asked; // iterations already shown to `until` are not shown again
    if (view) this._settle(job, null, this._answer(view));
    return !!view;
  }

  async _run(job) {
    if (job.key && SearchMemory.worthStoring(job.request)) {
      await job.memory.load(job.key);
      if (job.aborted) { this._settle(job, abortError()); return; }
    }
    if (this._recall(job)) return; // the browser had it, or another engine of the page has searched it meanwhile
    await this.ready;
    if (job.aborted) { this._settle(job, abortError()); return; }
    this._send('ucinewgame'); // clears the hash table: the answer depends on the position and the limits only
    this._send(`setoption name MultiPV value ${job.multipv}`);
    this._send(`position fen ${job.fen}${job.moves.length ? ` moves ${job.moves.join(' ')}` : ''}`);
    await this._sync();
    if (job.aborted) { this._settle(job, abortError()); return; }
    job.started = true;
    this._send(job.go);
  }

  /** Iteration `depth` has finished: end the search there when the caller's `until` says it is enough. */
  _closed(job, depth) {
    job.asked = depth;
    const lines = collectLines(job.infos, job.multipv, depth);
    if (!lines.length || lines[0].depth !== depth) return;
    let enough = false;
    try { enough = !!job.until({ depth, lines, tops: topsOf(job.infos, depth) }); } catch { enough = false; }
    if (!enough) return;
    job.cut = { depth, lines }; // later reports belong to the next iteration, which is not used
    this._send('stop');
  }

  _finish(job, bestmove) {
    const { nodes } = job.request;
    // Also for a search that was stopped: what it finished is right, and coming back to the position starts from it.
    if (job.key) {
      job.memory.save(job.key, iterationsOf(job.infos, job.multipv, job.cut
        ? { to: job.cut.depth } : { cutShort: job.aborted || nodes !== undefined }), job.infos.at(-1)?.nodes ?? 0);
    }
    if (job.aborted) { this._settle(job, abortError()); return; }
    const lines = job.cut ? job.cut.lines : collectLines(job.infos, job.multipv);
    const top = lines[0];
    if (job.key && nodes !== undefined && !job.cut && top) job.memory.saveNodes(job.key, job.request, { depth: top.depth, nodes: job.infos.at(-1).nodes ?? 0, lines, tops: topsOf(job.infos, top.depth) });
    const last = job.infos.length ? job.infos[job.infos.length - 1] : null;
    this._settle(job, null, bestmove === null && !top
      ? { bestmove: null, engineBestmove: null, score: 0, mate: null, depth: 0, nodes: 0, pv: [], lines: [], engine: this.name }
      : {
        bestmove: top?.pv[0] ?? bestmove ?? null, // always the first move of the first line
        engineBestmove: bestmove, // Stockfish's own word: after a node-limited search it can come from the unfinished iteration
        score: top ? top.score : 0,
        mate: top ? top.mate : null,
        depth: top ? top.depth : 0,
        nodes: job.cut ? (top?.nodes ?? 0) : (last?.nodes ?? 0),
        pv: top ? top.pv : [],
        lines,
        tops: topsOf(job.infos, top ? top.depth : 0),
        engine: this.name,
      });
  }

  _settle(job, error, result) {
    if (job.done) return;
    job.done = true;
    job.signal?.removeEventListener('abort', job.onAbort);
    if (this.current === job) this.current = null;
    if (error) job.reject(error); else job.resolve(result);
    this._pump();
  }

  _abort(job) {
    if (job.done) return;
    const index = this.queue.indexOf(job);
    if (index >= 0) { // not started: just leave the queue
      this.queue.splice(index, 1);
      this._settle(job, abortError());
      return;
    }
    // Running. The engine answers `stop` with a bestmove, which ends the job; one still being set up
    // is ended when its setup is done. Either way the next job starts only after this one has ended.
    job.aborted = true;
    if (job.started) this._send('stop');
  }

  _fail(error) {
    if (this.dead) return;
    this.dead = error;
    for (const w of this.waiting.splice(0)) w.reject(error);
    for (const job of [this.current, ...this.queue.splice(0)]) if (job) this._settle(job, error);
  }
}

// ------------------------------------------------------------------ starting it on a page

/** The command that fetches the engine, for messages to developers. */
export const FETCH_COMMAND = 'sh scripts/fetch_stockfish.sh';

const checks = new Map(); // url -> promise of a check that found the files: asked once a page

/** Are the engine's script and its .wasm (the loader finds it under the same name) on the server? */
function filesHere(url) {
  if (checks.has(url)) return checks.get(url);
  const check = Promise.all([url, url.replace(/\.js$/, '.wasm')].map((u) => fetch(u, { method: 'HEAD' })))
    .then((answers) => answers.every((a) => a.ok), () => false)
    .then((here) => { if (!here) checks.delete(url); return here; });
  checks.set(url, check);
  return check;
}

/**
 * startStockfish: a ready StockfishEngine, or a rejection whose `code` says why not:
 *   'no-engine'     the engine files are not on this server (or the page is open from disk)
 *   'engine-start'  the files are there but the worker would not start
 * The message names FETCH_COMMAND, so a developer sees what to run.
 * The GPL credit line goes in the page's footer, or in `creditIn` (an element) for a page without one.
 */
export async function startStockfish({ url = STOCKFISH_URL, creditIn, memory = sharedMemory(), ...options } = {}) {
  const missing = (why) => Object.assign(new Error(`${why} Developers: run ${FETCH_COMMAND} and reload.`), { code: 'no-engine' });
  if (globalThis.location?.protocol === 'file:') throw missing('Stockfish cannot start from a file: open the site over http, because a Web Worker does not start from disk.');
  // The worker starts at once and the files are checked meanwhile: the check only says why a start failed.
  let engine = null;
  let problem = null;
  try { engine = new StockfishEngine({ url, memory, ...options }); } catch (error) { problem = error; }
  if (!(await filesHere(url))) {
    engine?.terminate();
    throw missing('The Stockfish files are not here.');
  }
  try {
    if (problem) throw problem;
    await engine.ready;
    addStockfishCredit(globalThis.document, creditIn); // GPL-3.0 software: say so on the page that uses it
    return engine;
  } catch (error) {
    throw Object.assign(new Error(`Stockfish would not start (${error?.message || error}).`), { code: 'engine-start' });
  }
}
