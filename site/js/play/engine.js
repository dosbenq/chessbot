// Loading the engine for the play page (#215, #300).
//
// The opponent is Stockfish (site/js/engine/stockfish.js, #285). `?engine=chessbot` still plays
// our own WebAssembly engine, for future use; it is not in the page's interface.
//
// `loadEngine(kind)` resolves to {kind, name, analyse, terminate}, or rejects with an Error whose
// `code` is 'missing' (the engine files were never fetched or built) or 'failed' (they are there
// but did not start). The page must work, and say so politely, in both cases.
//
// Stockfish's strength options (Skill Level, UCI_Elo) are set here, not in site/js/engine/: the
// shared module has no way to set an option, so this wraps it. `analyse` takes `options`, a list of
// [name, value] pairs (levels.js), and sends them before the search. Searches are chained one after
// the other, so an option is never sent while a search runs. Without `options` a search is at full
// strength, so the page's scores never depend on the opponent's level.
//
// With `opponent` (a function that starts another engine) the searches with options run there, so the reply never
// waits for a score or for the coach's look at the position (#385). That engine has no memory of finished searches:
// a weakened answer must not be taken for a real one.

import { startStockfish, FETCH_COMMAND } from '../engine/stockfish.js';
import { FULL_STRENGTH, optionCommands } from './levels.js';

export { FETCH_COMMAND };
export const BUILD_COMMAND = 'sh scripts/build_wasm.sh site/engine';

/** Wrap a ready StockfishEngine so that each search can carry strength options. */
export function withOptions(engine, opponent = null) {
  let second = null; // the opponent's own engine, wrapped, started with its first move
  let chain = Promise.resolve();
  let applied = null; // the commands last sent, so an unchanged level sends nothing
  return {
    kind: 'stockfish',
    get name() { return engine.name; },
    analyse(asked) {
      if (asked.options && opponent) {
        second ??= Promise.resolve(opponent()).then((e) => withOptions(e));
        return second.then((e) => e.analyse(asked), () => { // no room for a second engine: take turns on this one
          opponent = null;
          engine.memory = null;
          return this.analyse(asked);
        });
      }
      const { options = FULL_STRENGTH, ...request } = asked;
      const commands = optionCommands(options);
      const key = commands.join('\n');
      const run = chain.then(async () => {
        await engine.ready;
        if (key !== applied) {
          for (const c of commands) engine.worker.postMessage(c);
          applied = key;
        }
        return engine.analyse(request);
      });
      chain = run.catch(() => {});
      return run;
    },
    terminate: () => { engine.terminate(); second?.then((e) => e.terminate(), () => {}); },
  };
}

async function loadStockfish() {
  try {
    return withOptions(await startStockfish(), () => startStockfish({ memory: null }));
  } catch (e) {
    throw fail(e.code === 'no-engine' ? 'missing' : 'failed', e.message);
  }
}

const BASE = new URL('../../engine/', import.meta.url);

function addScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('script did not load'));
    document.head.appendChild(s);
  });
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function loadChessbot() {
  let present = false;
  try {
    present = (await fetch(new URL('engine-worker.js', BASE), { method: 'HEAD' })).ok;
  } catch { /* offline or blocked: treated as missing below */ }
  if (!present) throw fail('missing', 'The engine files are not here.');
  if (typeof Worker === 'undefined') throw fail('failed', 'This browser cannot run web workers.');
  try {
    // A classic script: it defines ChessbotEngine and finds its own folder from its address.
    if (!window.ChessbotEngine) await addScript(new URL('engine-worker.js', BASE).href);
    const engine = new window.ChessbotEngine();
    await engine.ready;
    return {
      kind: 'chessbot',
      name: 'Our engine',
      /** {fen, moves?: [uci], nodes} -> {bestmove, score, mate, ...}. Nodes only, never time. */
      analyse: ({ options, ...request }) => engine.analyse(request), // our engine has no strength options
      terminate: () => engine.terminate(),
    };
  } catch (e) {
    throw fail('failed', (e && e.message) || 'The engine did not start.');
  }
}

/** @param {'stockfish'|'chessbot'} kind */
export function loadEngine(kind = 'stockfish') {
  return kind === 'chessbot' ? loadChessbot() : loadStockfish();
}
