// The real import adapter (CB-26, #229): chess.com and Lichess in the browser,
// or a PGN file, analysed by Stockfish (WebAssembly in a worker, #285) game by game.
// It follows the contract in adapter.js; the mock (mock-adapter.js) stays for
// ?dev=1 and the tests of the shell.
//
// Extra events beyond the contract (the shell uses them, others may ignore them):
//   {type: 'loaded', games}   games just downloaded, for the picture to show while
//                             the rest comes in: [{index, white, black, moves (SAN), result}]
//   {type: 'game', game}      one game has had its first pass: {index, total, white, black, color,
//                             result, records (MoveRecord.public()), flagged, confirmed}. The live
//                             view plays these records out. While `confirmed` is false the moves in doubt
//                             carry no mark and `flagged` is null; when the second look is done the same
//                             object gets its marks and its count, and its onConfirmed(), which the view may
//                             set, is called (also, still unconfirmed, for a game that is left out after all).
//   'analyse' events also carry recheck: {done, total} while a game's flagged moves are
//                             looked at again (its `game.ply` is then the move in question).
//
// Each game is analysed in two steps: a quick first pass over every move (NODES_PER_POSITION), by one worker, then
// a second look at depth RECHECK_DEPTH at the moves it flagged (recheck.js, #356), its searches spread over all the
// workers and taken before the next game's first pass. A game is shown after its first pass; a mistake is marked,
// counted ('finding') and stored only after its second look, so nothing has to be taken back. Results are saved
// once, when every game has had both: a run that is stopped or left saves nothing.
//
// run() options beyond the contract: pgnText (site 'pgn') and timeClass ('all', 'bullet', 'blitz' or
// 'rapid'; chess.com and Lichess only). The summary adds level (results.js levelFrom), timeClass (the
// choice), found and wanted (games downloaded and asked for), capped (older months were not read) and
// interrupted (the download broke off, so there may be more games). The constructor takes
// injectable parts, for tests: fetch, sleep, engine, storage, timer, nodes.
//
// The analysis uses analyseGames from site/js/gaps/ over StockfishEngine (site/js/engine/). A search is
// limited by a node count (NODES_PER_POSITION) or a depth (RECHECK_DEPTH); the clock is read in
// calibrate() alone, to tell the visitor how long a run will take, never by the search.

import { Chess } from '../../vendor/chess.js/chess.js';
import { analyseGames, parsePgn } from '../gaps/index.js';
import { playerColor } from '../gaps/analyse.js';
import { AdapterError, GAP_TYPES } from './adapter.js';
import { causeOf, gapOf, withCauses } from '../report/causes.js';
import { NODES_PER_POSITION, FIRST_PASS_SEARCHES, RECHECK_SEARCHES, SEARCHES_PER_GAME } from './depth.js';
import { recheckGame } from './recheck.js';
import { startStockfish, FETCH_COMMAND } from '../engine/stockfish.js';
import { importChessCom, importLichess, importPgnText, mostCommonPlayer, sleep } from './importers.js';
import { buildResults, levelFrom, prepareSave, saveResultsSoon, tally } from './results.js';
import { browser, CAUSES_KEY, RESULTS_KEY, SHUT } from './store.js';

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

/** Workers at most, on a computer with cores to spare, and on a phone or tablet (memory, heat). */
const MAX_WORKERS = 6;
const MAX_WORKERS_TOUCH = 4;

/**
 * How many engine workers a run uses: one core is left to the page up to four workers, two cores beyond that.
 * Two when the count is unknown.
 */
export function poolSize(cores, { touch = false } = {}) {
  if (!Number.isFinite(cores) || cores < 1) return 2;
  const c = Math.floor(cores);
  const few = Math.min(MAX_WORKERS_TOUCH, Math.max(1, c - 1));
  return touch ? few : Math.max(few, Math.min(MAX_WORKERS, c - 2));
}

/** Is a finger the main pointer here: a phone or a tablet? */
const touchDevice = () => !!globalThis.matchMedia?.('(pointer: coarse)')?.matches;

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
 * shows as a number rather than a bare win) and, when flagged, its gap {label, reason}:
 * the shared name of its group (names.js), which the view prints as it is, and what the board shows.
 * ``scores`` maps keyOf(fen) to the engine's answer for the side to move there.
 */
function forLiveView(g, scores) {
  const byPly = new Map(g.gaps.map((x) => [x.record.ply, x]));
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
    if (byPly.has(m.ply)) {
      const { label, reason } = gapOf(byPly.get(m.ply).record);
      out.gap = { label: GAP_TYPES[label].label, reason };
    }
    return out;
  });
}

/** The same records before the second look: a move in doubt looks like any other. */
const unmarked = (records) => records.map(({ gap, ...m }) => (m.severity ? { ...m, severity: null, best_line: [], reply_line: [] } : m));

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
    this.storage = storage === undefined ? browser : storage;
    this.timer = timer;
    this.nodes = nodes;
    this.workers = Math.max(1, Math.floor(workers ?? (engine ? 1 : poolSize(globalThis.navigator?.hardwareConcurrency, { touch: touchDevice() }))));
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

  async run({ site, username, limit = 100, timeClass = 'all', signal, pgnText = '' }, onEvent) {
    const emit = (e) => { if (!signal?.aborted) onEvent(e); };
    const started = this.timer();
    if (signal?.aborted) throw aborted();

    // An analysis that is there but cannot be opened is not replaced unseen: the player tries again, or first chooses to go on
    // without it (the notice of ../nav/nav.js).
    await this.storage?.load?.(RESULTS_KEY, CAUSES_KEY);
    if (this.storage?.unread) throw new AdapterError('shut', SHUT);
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
      return await this._run({ site, username, limit, timeClass: site === 'pgn' ? 'all' : timeClass, signal, pgnText }, onEvent, { engine, extras, extrasReady, started });
    } finally {
      await extrasReady;
      for (const e of extras) { try { e.terminate?.(); } catch { /* already gone */ } }
    }
  }

  async _run({ site, username, limit, timeClass, signal, pgnText }, onEvent, { engine, extras, extrasReady, started }) {
    const emit = (e) => { if (!signal?.aborted) onEvent(e); };

    // ---- download (or read the file)
    let loadedCount = 0;
    let capped = false;
    let interrupted = false;
    const relay = (e) => {
      if (e.capped) capped = true;
      if (e.interrupted) interrupted = true;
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
    if (site === 'chesscom') pgns = await importChessCom({ username, limit, timeClass, signal, emit: relay, fetch: this.fetch, sleep: this.sleep });
    else if (site === 'lichess') pgns = await importLichess({ username, limit, timeClass, signal, emit: relay, fetch: this.fetch, sleep: this.sleep });
    else if (site === 'pgn') pgns = importPgnText({ text: pgnText, limit, emit: relay });
    else throw new AdapterError('network', `Unknown source ${site}.`);
    if (signal?.aborted) throw aborted();

    const name = (site === 'pgn' && !username ? mostCommonPlayer(pgns) : username) || username;
    const summaries = pgns.map((p, i) => summarise(p, i));
    emit({ type: 'fetched', games: pgns.length });

    // ---- analyse: games go to the workers in order, and are shown and counted in game order
    await extrasReady;
    if (signal?.aborted) throw aborted();
    const pool = [engine, ...extras];
    const analysis = { username: name, engine: '', nodes: this.nodes, games: [], positions: [] };
    let skipped = 0;
    const total = pgns.length;
    const shown = new Array(total); // by game index, after its first pass: the 'game' event's game, or {skip}
    const finals = new Array(total); // by game index, after its second look: {one, g}, or {skip}
    const inflight = new Map(); // game index -> fraction done
    let completed = 0; // games finished, in any order
    let announced = 0; // games shown so far, in order
    let settled = 0; // games counted so far, in order
    let sent = 0;
    const progress = (extra = {}) => {
      let done = completed;
      for (const f of inflight.values()) done += f;
      sent = Math.max(sent, Math.min(done, total));
      emit({ type: 'analyse', done: sent, total, ...extra });
    };
    const flush = () => {
      for (; announced < total && shown[announced]; announced += 1) {
        if (!shown[announced].skip) emit({ type: 'game', game: shown[announced] });
      }
      for (; settled < announced && finals[settled]; settled += 1) {
        const i = settled;
        const { skip, one, g } = finals[i];
        if (skip) { skipped += 1; continue; }
        analysis.engine = one.engine;
        analysis.games.push(g);
        for (const p of one.positions) analysis.positions.push({ ...p, game: { index: i } });
        for (const { record } of g.gaps) {
          const type = causeOf(record).parent;
          emit({ type: 'finding', finding: { type, label: GAP_TYPES[type].label, game: i, ply: record.ply, san: record.san } });
        }
      }
    };

    const stop = new AbortController(); // ends every search under way, when one worker fails or the visitor cancels
    const cancel = () => stop.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const stopped = () => signal?.aborted || stop.signal.aborted;
    let failure = null;
    const fail = (err) => {
      if (!failure && !stopped()) failure = err;
      stop.abort();
    };

    // Workers with nothing to do wait here for a search of a second look, or for the end.
    const idle = [];
    const wake = () => { for (const go of idle.splice(0)) go(); };
    const deep = []; // searches of second looks not started yet: {i, args, resolve, reject}
    stop.signal.addEventListener('abort', () => {
      for (const job of deep.splice(0)) job.reject(aborted());
      wake();
    }, { once: true });

    const ask = async (worker, args) => {
      if (stopped()) throw aborted();
      try {
        return await worker.analyse({ ...args, signal: args?.signal ?? stop.signal }); // Cancel ends the search at once
      } catch (err) {
        if (stopped()) throw aborted();
        throw Object.assign(new AdapterError('engine', `The engine stopped: ${err?.message || err}`), { fromEngine: true });
      }
    };
    const askAny = (i, args) => new Promise((resolve, reject) => {
      if (stopped()) { reject(aborted()); return; }
      deep.push({ i, args, resolve, reject });
      wake();
    });
    /** The next search of a second look: the earliest game's first, so games are finished in order. */
    const takeDeep = () => {
      let k = 0;
      for (let j = 1; j < deep.length; j += 1) if (deep[j].i < deep[k].i) k = j;
      return deep.splice(k, 1)[0];
    };

    const show = (i, frac, ply, extra) => {
      const info = summaries[i];
      inflight.set(i, frac);
      progress({ game: { index: i, white: info.white, black: info.black, ply, plies: info.moves.length, moves: info.moves }, ...extra });
    };
    /** Game `i` is finished: `final` is {one, g} or {skip: true}. */
    const settle = (i, final) => {
      shown[i] ??= { skip: true };
      finals[i] = final;
      inflight.delete(i);
      completed += 1;
      flush();
      progress();
      if (completed === total) wake();
    };

    /** The first pass of game `i`: {one, g, scores}, or null for a game we cannot read, which is left out, not fatal. */
    const firstPass = async (i, worker) => {
      const info = summaries[i];
      const parsed = parsePgn(pgns[i]);
      const color = parsed ? playerColor(parsed, name) : null;
      if (!info || color === null) return null;
      const expected = Math.max(1, Math.ceil(info.moves.length / 2)) + 1;
      let searches = 0;
      const scores = new Map();
      const watched = {
        engine: worker.engine, // its name, for the report
        analyse: async (args) => {
          if (stopped()) throw aborted();
          searches += 1;
          const frac = Math.min(0.97, searches / expected);
          show(i, frac * FIRST_SHARE, Math.round(frac * info.moves.length));
          const r = await ask(worker, args);
          scores.set(keyOf(args.fen), r);
          return r;
        },
      };
      try {
        const one = await analyseGames({ games: [pgns[i]], username: name, engine: watched, nodes: this.nodes, signal: stop.signal });
        const g = one.games[0];
        return g ? { one, g, scores } : null;
      } catch (err) {
        if (stopped() || err?.name === 'AbortError' || err?.code === 'aborted') throw aborted();
        if (err?.fromEngine) throw err;
        return null;
      }
    };

    /** The second look at game `i`, already on show: its marks and count are filled in when every move in doubt has been looked at. */
    const secondLook = async (i, { one: first, scores }) => {
      let second;
      try {
        second = await recheckGame(first, {
          analyse: (args) => askAny(i, args), signal: stop.signal,
          onStep: ({ done, total: of, ply }) => show(i, FIRST_SHARE + (0.99 - FIRST_SHARE) * (done / of), ply + 1, { recheck: { done: Math.floor(done), total: of } }),
        });
      } catch (err) {
        if (stopped()) return;
        if (err?.fromEngine) fail(err); else { settle(i, { skip: true }); shown[i].onConfirmed?.(); }
        return;
      }
      if (stopped()) return;
      const { one, evals } = second;
      const g = one.games[0];
      g.index = i;
      for (const m of g.moves) { // the live view's number after such a move: the deeper one
        const e = evals.get(m.ply); // from the mover's side; the map holds the other side's
        if (e) scores.set(keyOf(positionAfter(m).fen()), { score: e.mate === null ? -e.score : null, mate: e.mate === null ? null : -e.mate });
      }
      const marked = forLiveView(g, scores);
      shown[i].records.forEach((m, k) => {
        delete m.cp; // the deeper answer may be a mate where the first was a score, or the other way round
        delete m.mate;
        Object.assign(m, marked[k]);
      });
      Object.assign(shown[i], { flagged: g.gaps.length, confirmed: true });
      settle(i, { one, g });
      shown[i].onConfirmed?.();
    };

    let next = 0;
    const lane = async (worker) => {
      while (!stopped() && completed < total) {
        if (deep.length) {
          const job = takeDeep();
          await ask(worker, job.args).then(job.resolve, job.reject);
        } else if (next < total) {
          const i = next;
          next += 1;
          let first;
          try {
            first = await firstPass(i, worker);
          } catch (err) {
            fail(err);
            return;
          }
          if (!first) { settle(i, { skip: true }); continue; }
          const { g, scores } = first;
          const { white, black } = summaries[i];
          const open = g.gaps.length > 0;
          const records = forLiveView(g, scores);
          shown[i] = { index: i, total, white, black, color: g.color, result: g.result, records: open ? unmarked(records) : records, flagged: open ? null : 0, confirmed: !open };
          g.index = i;
          if (open) { flush(); secondLook(i, first).catch(fail); } else settle(i, first);
        } else {
          await new Promise((go) => { idle.push(go); });
        }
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
    // The causes are known by now: each game's were worked out as it was finished (flush).
    const results = buildResults({ username: name, site, pgns, analysis, filter: timeClass });
    if (this.storage) await prepareSave(results, this.storage);
    if (signal?.aborted) throw aborted();
    // Resolves when the browser has them, so the finish screen can say so and the player can go on at once.
    const saved = this.storage ? await saveResultsSoon(results, this.storage, { signal }) : { ok: false, level: -1 };
    if (saved.why === 'aborted') throw aborted();
    const findings = tally(analysis)
      .map((t) => ({ ...t, label: GAP_TYPES[t.type].label }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return {
      site, username: name, games: analysis.games.length, skipped,
      moves: analysis.games.reduce((n, g) => n + g.moves.length, 0),
      findings, elapsedMs: this.timer() - started, results: withCauses(results), saved,
      level: levelFrom(analysis.games, { site, filter: timeClass }),
      timeClass, found: pgns.length, wanted: limit, capped, interrupted,
    };
  }
}
