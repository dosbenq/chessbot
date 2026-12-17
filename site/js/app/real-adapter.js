// The real import adapter (CB-26, #229): chess.com and Lichess in the browser,
// or a PGN file, analysed by the engine (WebAssembly in a worker) game by game.
// It follows the contract in adapter.js; the mock (mock-adapter.js) stays for
// ?dev=1 and the tests of the shell.
//
// Extra events beyond the contract (the shell uses them, others may ignore them):
//   {type: 'loaded', games}   games just downloaded, for the picture to show while
//                             the rest comes in: [{index, white, black, moves (SAN), result}]
//   {type: 'game', game}      one game finished: {index, total, white, black, color,
//                             result, records (MoveRecord.public()), flagged}. The live
//                             view plays these records out.
//
// run() options beyond the contract: pgnText (site 'pgn'). The constructor takes
// injectable parts, for tests: fetch, sleep, engine, storage, timer, nodes.
//
// The analysis uses analyseGames from site/js/gaps/ over ChessbotEngine. The only
// limit on a search is a node count (NODES_PER_POSITION); the clock is read in
// calibrate() alone, to tell the visitor how long a run will take, never by the search.

import { Chess } from '../../vendor/chess.js/chess.js';
import { analyseGames, parsePgn } from '../gaps/index.js';
import { playerColor } from '../gaps/analyse.js';
import { AdapterError, GAP_TYPES } from './adapter.js';
import { NODES_PER_POSITION } from './depth.js';
import { BUILD_COMMAND } from './config.js';
import { importChessCom, importLichess, importPgnText, mostCommonPlayer, sleep } from './importers.js';
import { buildResults, saveResults, tally } from './results.js';

const aborted = () => new AdapterError('aborted', 'Stopped.');

/** Where the built engine may live: the build script's output folder, or the prebuilt copy's subfolder. */
const ENGINE_FOLDERS = ['engine/', 'engine/rva-engine/'];


let enginePromise = null;

function injectScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.append(s);
  });
}

/** Start (once) the engine worker from the site's engine folder. Rejects with 'no-engine' when it is not there. */
export function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      let url = null;
      for (const folder of ENGINE_FOLDERS) {
        const candidate = new URL(`${folder}engine-worker.js`, document.baseURI).href;
        try {
          const res = await fetch(candidate);
          if (res.ok && (await res.text()).includes('ChessbotEngine')) { url = candidate; break; }
        } catch { /* try the next folder */ }
      }
      if (!url) throw new AdapterError('no-engine', `The analysis engine is not built here. Developers: run ${BUILD_COMMAND} and reload.`);
      await injectScript(url);
      try {
        const engine = new window.ChessbotEngine({ url });
        await engine.ready;
        return engine;
      } catch (err) {
        throw new AdapterError('no-engine', `The analysis engine would not start (${err?.message || err}). Developers: run ${BUILD_COMMAND} and reload.`);
      }
    })();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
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
      const c = new Chess(m.fen);
      c.move({ from: m.move.slice(0, 2), to: m.move.slice(2, 4), promotion: m.move[4] });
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
/** Engine searches in a typical game: one per move of the player, plus the lines spelled out for mistakes. */
const SEARCHES_PER_GAME = 55;

export class RealAdapter {
  constructor({ fetch = globalThis.fetch?.bind(globalThis), sleep: wait = sleep, engine = null, storage, timer = () => performance.now(), nodes = NODES_PER_POSITION } = {}) {
    this.fetch = fetch;
    this.sleep = wait;
    this.injected = engine;
    this.storage = storage === undefined ? (() => { try { return globalThis.localStorage; } catch { return null; } })() : storage;
    this.timer = timer;
    this.nodes = nodes;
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
      return { msPerGame: Math.max(1, (total / CALIBRATION_FENS.length) * SEARCHES_PER_GAME) };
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

    // ---- analyse, one game at a time
    const analysis = { username: name, engine: '', nodes: this.nodes, games: [], positions: [] };
    let skipped = 0;
    const counts = new Map();
    for (let i = 0; i < pgns.length; i += 1) {
      if (signal?.aborted) throw aborted();
      const info = summaries[i];
      const parsed = parsePgn(pgns[i]);
      const color = parsed ? playerColor(parsed, name) : null;
      if (!info || color === null) { skipped += 1; emit({ type: 'analyse', done: i + 1, total: pgns.length }); continue; }

      const expected = Math.max(1, Math.ceil(info.moves.length / 2)) + 1;
      let searches = 0;
      const scores = new Map();
      const watched = {
        analyse: async (args) => {
          if (signal?.aborted) throw aborted();
          searches += 1;
          const frac = Math.min(0.97, searches / expected);
          emit({
            type: 'analyse',
            done: i + frac,
            total: pgns.length,
            game: { index: i, white: info.white, black: info.black, ply: Math.round(frac * info.moves.length), plies: info.moves.length, moves: info.moves },
          });
          try {
            const r = await engine.analyse(args);
            scores.set(keyOf(args.fen), r);
            return r;
          } catch (err) {
            if (signal?.aborted) throw aborted();
            throw Object.assign(new AdapterError('engine', `The engine stopped: ${err?.message || err}`), { fromEngine: true });
          }
        },
      };
      let one;
      try {
        one = await analyseGames({ games: [pgns[i]], username: name, engine: watched, nodes: this.nodes, signal });
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'aborted') throw aborted();
        if (err?.fromEngine) throw err;
        skipped += 1; // a game we cannot read is left out, not fatal
        emit({ type: 'analyse', done: i + 1, total: pgns.length });
        continue;
      }
      analysis.engine = one.engine;
      const g = one.games[0];
      if (!g) { skipped += 1; emit({ type: 'analyse', done: i + 1, total: pgns.length }); continue; }
      g.index = i;
      analysis.games.push(g);
      for (const p of one.positions) analysis.positions.push({ ...p, game: { index: i } });

      emit({
        type: 'game',
        game: { index: i, total: pgns.length, white: info.white, black: info.black, color: g.color, result: g.result, records: forLiveView(g, scores), flagged: g.moves.filter((m) => m.severity).length },
      });
      for (const { gap, record } of g.gaps) {
        counts.set(gap.label, (counts.get(gap.label) || 0) + 1);
        emit({ type: 'finding', finding: { type: gap.label, label: GAP_TYPES[gap.label]?.label || gap.label, game: i, ply: record.ply, san: record.san } });
      }
      emit({ type: 'analyse', done: i + 1, total: pgns.length });
    }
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
