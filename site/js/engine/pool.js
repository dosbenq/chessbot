// Several Stockfish workers behind one analyse(), for the pages where a person waits for an answer (#385).
//
//   const pool = createPool();
//   await pool.ready;                                        // the first worker is up (rejects like startStockfish)
//   await pool.analyse({ fen, depth: 18 });                   // now: somebody is waiting for it
//   await pool.analyse({ fen, depth: 18, priority: 'low' });  // ahead of time, for a position not reached yet
//
// 'high' (the default) goes before 'low', and 'first' (the numbers of the position on the board) before both. Searches
// made ahead of time never use the last free worker, and when every worker is busy a less urgent one is stopped for a
// more urgent one, and starts again later. So what the player asks for never waits behind what they may ask for, and the
// numbers of the board never wait behind words about an earlier move. A priority may be a function, asked each time it
// matters, so a search ahead of time moves up when the player arrives at its position. Order inside a priority is the
// order of the calls.
//
// Which worker runs a search never changes its answer: every search starts clean (stockfish.js). No clock here.

import { startStockfish } from './stockfish.js';

/** Workers for one page: a core is left to the page, at most three (memory), at least two so a long search holds up nothing. */
export function poolSize(cores = globalThis.navigator?.hardwareConcurrency) {
  if (!Number.isFinite(cores) || cores < 1) return 2;
  return Math.min(3, Math.max(2, Math.floor(cores) - 1));
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' });
const RANK = { low: 0, high: 1, first: 2 };
const rankOf = (job) => RANK[typeof job.priority === 'function' ? job.priority() : job.priority] ?? RANK.high;

export function createPool({ size = poolSize(), start = startStockfish } = {}) {
  const jobs = []; // waiting, in order
  const workers = []; // {engine, job}
  let limit = Math.max(1, size);
  let starting = 0;
  let ended = false;

  async function addWorker() {
    starting += 1;
    try {
      const engine = await start();
      if (ended) { engine.terminate?.(); return; }
      workers.push({ engine, job: null });
    } catch (error) {
      limit = Math.max(1, workers.length); // the browser will not give more: go on with what there is
      if (!workers.length) {
        for (const job of jobs.splice(0)) job.reject(error);
        throw error;
      }
    } finally {
      starting -= 1;
    }
    pump();
  }

  const ready = addWorker().then(() => pool);
  ready.catch(() => {});

  /** The next job that may start on a free worker, or null. */
  function take() {
    const ranks = jobs.map(rankOf);
    const top = Math.max(...ranks);
    if (top === RANK.low) {
      const ahead = workers.filter((w) => w.job && rankOf(w.job) === RANK.low).length;
      if (limit > 1 && ahead >= limit - 1) return null; // one worker stays free for the player
    }
    return jobs.splice(ranks.indexOf(top), 1)[0] ?? null;
  }

  function pump() {
    if (ended) return;
    for (const w of workers) {
      if (w.job || !jobs.length) continue;
      const job = take();
      if (!job) break;
      run(w, job);
    }
    if (!jobs.length) return;
    if (workers.length + starting < limit) { addWorker().catch(() => {}); return; }
    // every worker is busy: one less urgent search is stopped for each that waits, the least urgent first
    let coming = workers.filter((w) => w.job && (w.job.yielding || w.job.done)).length; // these are stopping already
    for (const rank of jobs.map(rankOf).sort((a, b) => b - a)) {
      if (coming > 0) { coming -= 1; continue; }
      let give = null;
      for (const w of workers) {
        if (!w.job || w.job.yielding || w.job.done || rankOf(w.job) >= rank) continue;
        if (!give || rankOf(w.job) <= rankOf(give.job)) give = w;
      }
      if (!give) break;
      give.job.yielding = true;
      give.job.control.abort();
    }
  }

  async function run(w, job) {
    w.job = job;
    job.yielding = false;
    job.control = new AbortController();
    const { priority, signal, ...req } = job.req;
    try {
      const answer = await w.engine.analyse({ ...req, signal: job.control.signal });
      job.resolve(answer);
    } catch (error) {
      if (w.engine.dead && !ended) { // the worker crashed: another takes its place, and the search gets one more go
        workers.splice(workers.indexOf(w), 1);
        w.engine.terminate?.();
        if (!job.done && !job.retried) { job.retried = true; jobs.unshift(job); } else job.reject(error);
      } else if (job.yielding && error?.name === 'AbortError' && !job.done) jobs.unshift(job); // it had to make room: again later
      else job.reject(error);
    }
    w.job = null;
    pump();
  }

  const pool = {
    ready,
    get name() { return workers[0]?.engine.name ?? 'Stockfish'; },
    /** The name again, as StockfishEngine has it: a pool can stand where an engine is expected. */
    get engine() { return pool.name; },
    analyse(req) {
      const { signal } = req;
      if (ended) return Promise.reject(Object.assign(new Error('the engine was ended'), { code: 'terminated' }));
      if (signal?.aborted) return Promise.reject(abortError());
      const known = workers[0]?.engine.recall?.(req); // already searched on this page: nobody waits, no worker is needed
      if (known) return Promise.resolve(known);
      return new Promise((resolve, reject) => {
        const job = { req, priority: req.priority ?? 'high', control: null, yielding: false, done: false };
        const onAbort = () => {
          const i = jobs.indexOf(job);
          if (i >= 0) jobs.splice(i, 1); else job.control?.abort();
          job.reject(abortError());
        };
        const settle = (how) => (value) => {
          if (job.done) return;
          job.done = true;
          signal?.removeEventListener('abort', onAbort);
          how(value);
        };
        job.resolve = settle(resolve);
        job.reject = settle(reject);
        signal?.addEventListener('abort', onAbort, { once: true });
        jobs.push(job);
        pump();
      });
    },
    /** Look at the waiting searches again: a priority given as a function has changed. */
    wake: pump,
    terminate() {
      ended = true;
      const error = Object.assign(new Error('the engine was ended'), { code: 'terminated' });
      for (const job of jobs.splice(0)) job.reject(error);
      for (const w of workers) w.engine.terminate?.();
    },
  };
  return pool;
}
