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

/** The judge for a given analyse(fen, nodes) function: accepts moves within MARGIN of the best. */
export function makeJudge(analyse, nodes = NODES) {
  const roots = new Map();
  return async function judge(moment, uci) {
    const { fen } = moment.record;
    if (!roots.has(fen)) roots.set(fen, analyse(fen, nodes));
    const root = await roots.get(fen);
    const best = expectedOf(root);
    const chess = new Chess(fen);
    chess.move(parseUci(uci));
    let mine;
    if (chess.isCheckmate()) mine = 1;
    else if (chess.isDraw() || chess.isStalemate()) mine = 0.5;
    else mine = 1 - expectedOf(await analyse(chess.fen(), nodes));
    return { accepted: best - mine <= MARGIN, best: uci === root.bestmove, engine: true, expected: mine, bestExpected: best };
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
