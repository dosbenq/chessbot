// The real import adapter (CB-26, #229): chess.com and Lichess in the browser,
// or a PGN file, analysed by Stockfish (WebAssembly in a worker, #285) game by game.
// It follows the contract in adapter.js; the mock (mock-adapter.js) stays for
// ?dev=1 and the tests of the shell.
//
// Extra events beyond the contract (the shell uses them, others may ignore them):
//   {type: 'loaded', games}   games just downloaded, for the picture to show while
//                             the rest comes in: [{index, white, black, moves (SAN), result}]
//   {type: 'game', game}      one game finished: {index, total, white, black, color,
//                             result, records (MoveRecord.public()), flagged}. The live
//                             view plays these records out.
//   'analyse' events also carry recheck: {done, total} while a game's flagged moves are
//                             looked at again (its `game.ply` is then the move in question).
//
// Each game is analysed in two steps by the same worker: a quick first pass over every move
// (NODES_PER_POSITION), then a second look at depth RECHECK_DEPTH at the moves it flagged (recheck.js,
// #356). A game is announced ('game', 'finding') only after its second look, so a mistake that does
// not hold up is never shown, counted or stored: nothing has to be taken back.
//
// run() options beyond the contract: pgnText (site 'pgn'). The constructor takes
// injectable parts, for tests: fetch, sleep, engine, storage, timer, nodes.
//
// The analysis uses analyseGames from site/js/gaps/ over StockfishEngine (site/js/engine/). A search is
// limited by a node count (NODES_PER_POSITION) or a depth (RECHECK_DEPTH); the clock is read in
// calibrate() alone, to tell the visitor how long a run will take, never by the search.

import { Chess } from '../../vendor/chess.js/chess.js';
import { analyseGames, parsePgn } from '../gaps/index.js';
import { playerColor } from '../gaps/analyse.js';
import { AdapterError, GAP_TYPES } from './adapter.js';
import { NODES_PER_POSITION, FIRST_PASS_SEARCHES, RECHECK_SEARCHES, SEARCHES_PER_GAME } from './depth.js';
import { recheckGame } from './recheck.js';
import { startStockfish, FETCH_COMMAND } from '../engine/stockfish.js';
import { importChessCom, importLichess, importPgnText, mostCommonPlayer, sleep } from './importers.js';
import { buildResults, saveResults, tally } from './results.js';

const aborted = () => new AdapterError('aborted', 'Stopped.');

/** Start one more engine worker (Stockfish, same files and options as every other). */
export async function startEngine() {
  try {
    return await startStockfish();
  } catch (err) {
    throw new AdapterError('no-engine', err?.code === 'engine-start' ? `${err.message} Developers: run ${FETCH_COMMAND} and reload.` : err?.message || 'The analysis engine is not here.');
  }
}

let enginePromise = null;

/** Start (once) the engine worker from the site's engine-sf folder. Rejects with 'no-engine' when it is not there. */
export function loadEngine() {
  if (!enginePromise) {
    enginePromise = startEngine();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
}

/** How many engine workers a run uses: one core is left to the page, at most four, two when the count is unknown. */
export function poolSize(cores) {
  if (!Number.isFinite(cores) || cores < 1) return 2;
  return Math.min(4, Math.max(1, Math.floor(cores) - 1));
}

/** The moves of a PGN in SAN, for the picture; null when the text is not a game. */
function summarise(pgn, index) {
  const c = new Chess();
  try { c.loadPgn(pgn); } catch { return null; }
  const h = c.getHeaders();
  const moves = c.history();
  return moves.length ? { index, white: h.White || '?', black: h.Black || '?', moves, result: h.Result || '*' } : null;
}

/** A position without its move counters and en passant square: what the engine's answer depends on. */
const keyOf = (fen) => fen.split(' ').slice(0, 3).join(' ');

/** The position after the move of a record. */
function positionAfter(m) {
  const c = new Chess(m.fen);
  c.move({ from: m.move.slice(0, 2), to: m.move.slice(2, 4), promotion: m.move[4] });
  return c;
}

/**
 * The records of a game for the live view: each carries the engine's score for the
 * position after the move (``cp`` or ``mate``, from White's side, which the view
 * shows as a number rather than a bare win) and, when flagged, its gap {label, reason}.
 * ``scores`` maps keyOf(fen) to the engine's answer for the side to move there.
 */
function forLiveView(g, scores) {
  const byPly = new Map(g.gaps.map((x) => [x.record.ply, x.gap]));
  return g.moves.map((m) => {
    const out = { ...m };
    try {
      const c = positionAfter(m);
      const r = scores.get(keyOf(c.fen()));
      if (r) {
        const sign = c.turn() === 'w' ? 1 : -1; // the engine scores for the side to move
        if (r.mate !== null && r.mate !== undefined) out.mate = sign * r.mate; else out.cp = sign * r.score;
      }
    } catch { /* the view recovers the score from expected_after */ }
    if (byPly.has(m.ply)) out.gap = { label: byPly.get(m.ply).label, reason: byPly.get(m.ply).reason };
    return out;
  });
}

/** Fixed positions timed by calibrate(): the start, a middlegame and a sparse ending. */
const CALIBRATION_FENS = [
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 9',
  '8/5pk1/6p1/3R4/5P2/6P1/5K2/3r4 w - - 0 45',
];
/** The first pass's part of a game's bar; the rest is the second look, in proportion to what each costs. */
const FIRST_SHARE = FIRST_PASS_SEARCHES / (FIRST_PASS_SEARCHES + RECHECK_SEARCHES);

export class RealAdapter {
  // workers: how many engines search at once. Left out, it is poolSize() for the built engine and 1 for an
  // injected `engine`. createEngine() starts each extra worker (tests pass a fake; it needs analyse() and may have terminate()).
  constructor({ fetch = globalThis.fetch?.bind(globalThis), sleep: wait = sleep, engine = null, storage, timer = () => performance.now(), nodes = NODES_PER_POSITION, workers, createEngine = startEngine } = {}) {
    this.fetch = fetch;
    this.sleep = wait;
    this.injected = engine;
    this.storage = storage === undefined ? (() => { try { return globalThis.localStorage; } catch { return null; } })() : storage;
    this.timer = timer;
    this.nodes = nodes;
    this.workers = Math.max(1, Math.floor(workers ?? (engine ? 1 : poolSize(globalThis.navigator?.hardwareConcurrency))));
    this.createEngine = createEngine;
  }

  now() { return this.timer(); }

  async _engine() {
    return this.injected || loadEngine();
  }

  /** Time a few fixed-node searches on this device and scale to one game. */
  async calibrate({ signal } = {}) {
    if (signal?.aborted) throw aborted();
    let engine;
    try { engine = await this._engine(); } catch (err) {
      throw err instanceof AdapterError ? err : new AdapterError('unavailable', 'No engine to time.');
    }
    try {
      await engine.analyse({ fen: CALIBRATION_FENS[0], nodes: 2000 }); // warm up: first call compiles and fills tables
      let total = 0;
      for (const fen of CALIBRATION_FENS) {
        if (signal?.aborted) throw aborted();
        const t0 = this.timer();
        await engine.analyse({ fen, nodes: this.nodes });
        total += this.timer() - t0;
      }
      // the pool searches that many games at once, each at the speed just timed
      return { msPerGame: Math.max(1, (total / CALIBRATION_FENS.length) * SEARCHES_PER_GAME / this.workers) };
    } catch (err) {
      if (err instanceof AdapterError) throw err;
      throw new AdapterError('unavailable', 'The engine could not be timed.');
    }
  }

  async run({ site, username, limit = 100, signal, pgnText = '' }, onEvent) {
    const emit = (e) => { if (!signal?.aborted) onEvent(e); };
    const started = this.timer();
    if (signal?.aborted) throw aborted();

    // The engine first: no point downloading games we cannot read.
    const engine = await this._engine();
    if (signal?.aborted) throw aborted();

    // The pool: this engine plus workers started now, while the games download. A worker that
    // will not start just makes the pool smaller. The extras are ended when the run ends or is stopped.
    const extras = [];
    const extrasReady = Promise.all(Array.from({ length: this.workers - 1 }, async () => {
      try { extras.push(await this.createEngine()); } catch { /* fewer workers */ }
    }));
    try {
      return await this._run({ site, username, limit, signal, pgnText }, onEvent, { engine, extras, extrasReady, started });
    } finally {
      await extrasReady;
      for (const e of extras) { try { e.terminate?.(); } catch { /* already gone */ } }
    }
  }

  async _run({ site, username, limit, signal, pgnText }, onEvent, { engine, extras, extrasReady, started }) {
    const emit = (e) => { if (!signal?.aborted) onEvent(e); };

    // ---- download (or read the file)
    let loadedCount = 0;
    const relay = (e) => {
      if (e.type === 'fetch' && e.fresh) {
        const { fresh, ...rest } = e;
        emit(rest);
        const list = fresh.map((pgn, k) => summarise(pgn, loadedCount + k)).filter(Boolean);
        loadedCount += fresh.length;
        if (list.length) emit({ type: 'loaded', games: list });
      } else {
        emit(e);
      }
    };
    let pgns;
    if (site === 'chesscom') pgns = await importChessCom({ username, limit, signal, emit: relay, fetch: this.fetch, sleep: this.sleep });
    else if (site === 'lichess') pgns = await importLichess({ username, limit, signal, emit: relay, fetch: this.fetch, sleep: this.sleep });
    else if (site === 'pgn') pgns = importPgnText({ text: pgnText, limit, emit: relay });
    else throw new AdapterError('network', `Unknown source ${site}.`);
    if (signal?.aborted) throw aborted();

    const name = (site === 'pgn' && !username ? mostCommonPlayer(pgns) : username) || username;
    const summaries = pgns.map((p, i) => summarise(p, i));
    emit({ type: 'fetched', games: pgns.length });

    // ---- analyse: games go to the workers in order, finished games are handled in game order
    await extrasReady;
    if (signal?.aborted) throw aborted();
    const pool = [engine, ...extras];
    const analysis = { username: name, engine: '', nodes: this.nodes, games: [], positions: [] };
    let skipped = 0;
    const counts = new Map();
    const total = pgns.length;
    const outcomes = new Array(total); // by game index: {skip} or {one, g, scores, info}
    const inflight = new Map(); // game index -> fraction searched
    let completed = 0; // games finished, in any order
    let flushed = 0; // games handled so far, in order
    let sent = 0;
    const progress = (extra = {}) => {
      let done = completed;
      for (const f of inflight.values()) done += f;
      sent = Math.max(sent, Math.min(done, total));
      emit({ type: 'analyse', done: sent, total, ...extra });
    };
    const flush = () => {
      while (flushed < total && outcomes[flushed]) {
        const i = flushed;
        const o = outcomes[i];
        outcomes[i] = null;
        flushed += 1;
        if (o.skip) { skipped += 1; continue; }
        const { one, g, scores, info } = o;
        analysis.engine = one.engine;
        analysis.games.push(g);
        for (const p of one.positions) analysis.positions.push({ ...p, game: { index: i } });
        emit({
          type: 'game',
          game: { index: i, total, white: info.white, black: info.black, color: g.color, result: g.result, records: forLiveView(g, scores), flagged: g.moves.filter((m) => m.severity).length },
        });
        for (const { gap, record } of g.gaps) {
          counts.set(gap.label, (counts.get(gap.label) || 0) + 1);
          emit({ type: 'finding', finding: { type: gap.label, label: GAP_TYPES[gap.label]?.label || gap.label, game: i, ply: record.ply, san: record.san } });
        }
      }
      progress();
    };

    const stop = new AbortController(); // ends every search under way, when one worker fails or the visitor cancels
    const cancel = () => stop.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    let failure = null;
    const stopped = () => signal?.aborted || stop.signal.aborted;
    let next = 0;

    const analyseOne = async (i, worker) => {
      const info = summaries[i];
      const parsed = parsePgn(pgns[i]);
      const color = parsed ? playerColor(parsed, name) : null;
      if (!info || color === null) return { skip: true };
      const expected = Math.max(1, Math.ceil(info.moves.length / 2)) + 1;
      let searches = 0;
      const scores = new Map();
      const show = (frac, ply, extra) => {
        inflight.set(i, frac);
        progress({ game: { index: i, white: info.white, black: info.black, ply, plies: info.moves.length, moves: info.moves }, ...extra });
      };
      const ask = async (args) => {
        if (stopped()) throw aborted();
        try {
          return await worker.analyse({ ...args, signal: args?.signal ?? stop.signal }); // Cancel ends the search at once
        } catch (err) {
          if (stopped()) throw aborted();
          throw Object.assign(new AdapterError('engine', `The engine stopped: ${err?.message || err}`), { fromEngine: true });
        }
      };
      const watched = {
        engine: worker.engine, // its name, for the report
        analyse: async (args) => {
          if (stopped()) throw aborted();
          searches += 1;
          const frac = Math.min(0.97, searches / expected);
          show(frac * FIRST_SHARE, Math.round(frac * info.moves.length));
          const r = await ask(args);
          scores.set(keyOf(args.fen), r);
          return r;
        },
      };
      let one;
      try {
        one = await analyseGames({ games: [pgns[i]], username: name, engine: watched, nodes: this.nodes, signal: stop.signal });
        // the second look, before anyone sees the game: flagged moves again at depth 18, those that do not hold up dropped
        const second = await recheckGame(one, {
          analyse: ask, signal: stop.signal,
          onStep: ({ done, total: of, ply }) => show(FIRST_SHARE + (0.99 - FIRST_SHARE) * (done / of), ply + 1, { recheck: { done: Math.floor(done), total: of } }),
        });
        one = second.one;
        for (const m of one.games[0]?.moves ?? []) { // the live view's number after such a move: the deeper one
          const e = second.evals.get(m.ply); // from the mover's side; the map holds the other side's
          if (e) scores.set(keyOf(positionAfter(m).fen()), { score: e.mate === null ? -e.score : null, mate: e.mate === null ? null : -e.mate });
        }
      } catch (err) {
        if (stopped() || err?.name === 'AbortError' || err?.code === 'aborted') throw aborted();
        if (err?.fromEngine) throw err;
        return { skip: true }; // a game we cannot read is left out, not fatal
      }
      const g = one.games[0];
      if (!g) return { skip: true };
      g.index = i;
      return { one, g, scores, info };
    };

    const lane = async (worker) => {
      while (!stopped() && next < total) {
        const i = next;
        next += 1;
        try {
          outcomes[i] = await analyseOne(i, worker);
        } catch (err) {
          if (!failure && !(signal?.aborted)) failure = err;
          stop.abort();
          return;
        } finally {
          inflight.delete(i);
        }
        completed += 1;
        flush();
      }
    };
    try {
      await Promise.all(pool.map(lane));
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
    if (signal?.aborted) throw aborted();
    if (failure) throw failure.code === 'aborted' ? aborted() : failure;

    if (!analysis.games.length) {
      throw new AdapterError('no-games', site === 'pgn'
        ? `We could not find ${name ? `games played by ${name}` : 'any playable games'} in that PGN. Check the name matches the White or Black tag.`
        : `None of ${username}'s games could be read.`);
    }

    // ---- results
    const results = buildResults({ username: name, site, pgns, analysis });
    const saved = this.storage ? saveResults(results, this.storage) : { ok: false, level: -1 };
    const findings = tally(analysis)
      .map((t) => ({ ...t, label: GAP_TYPES[t.type]?.label || t.type }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return {
      site, username: name, games: analysis.games.length, skipped,
      moves: analysis.games.reduce((n, g) => n + g.moves.length, 0),
      findings, elapsedMs: this.timer() - started, results, saved,
    };
  }
}
