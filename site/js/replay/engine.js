// The engine side of the replay page (#213). Optional: if site/engine/ is not
// built, loadEngine() resolves to null and the page uses the recorded answers.
//
// Node limits only, never time (docs/site/wasm.md). The best score of a moment
// is searched once and kept; an answer is searched in the position after it.

import { Chess } from '../../vendor/chess.js/chess.js';
import { MARGIN, expectedOf, parseUci } from './session.js';

export const NODES = 20000;
const WORKER = new URL('../../engine/engine-worker.js', import.meta.url).href;

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => fail(new Error('engine files not found'));
    document.head.appendChild(s);
  });
}

/** Expected score for the mover after ``uci``, from a search of the position after it (the same kind of search for every move). */
async function scoreAfter(analyse, fen, uci, nodes) {
  const chess = new Chess(fen);
  chess.move(parseUci(uci));
  if (chess.isCheckmate()) return 1;
  if (chess.isDraw() || chess.isStalemate()) return 0.5;
  return 1 - expectedOf(await analyse(chess.fen(), nodes));
}

/**
 * The judge for a given analyse(fen, nodes) function. Accepts the recorded best
 * move and the engine's own best move always, and any other move whose score
 * is within MARGIN of the best. Both sides of that comparison are searched the
 * same way, in the position after the move, so they are comparable.
 */
export function makeJudge(analyse, nodes = NODES) {
  const roots = new Map();
  const bars = new Map();
  return async function judge(moment, uci) {
    const { fen, best: recorded } = moment.record;
    if (!roots.has(fen)) roots.set(fen, analyse(fen, nodes));
    const root = await roots.get(fen);
    const isBest = uci === root.bestmove;
    if (uci === recorded || isBest) return { accepted: true, best: true, engine: true };
    if (!bars.has(fen)) bars.set(fen, scoreAfter(analyse, fen, root.bestmove || recorded, nodes));
    const best = await bars.get(fen);
    const mine = await scoreAfter(analyse, fen, uci, nodes);
    return { accepted: best - mine <= MARGIN, best: false, engine: true, expected: mine, bestExpected: best };
  };
}

/** Start the engine, or resolve to null when it is not there. */
export async function loadEngine() {
  try {
    if (!window.ChessbotEngine) await loadScript(WORKER);
    const engine = new window.ChessbotEngine();
    await engine.ready;
    return { nodes: NODES, judge: makeJudge((fen, nodes) => engine.analyse({ fen, nodes })), terminate: () => engine.terminate() };
  } catch {
    return null;
  }
}
