// The engine side of the replay page (#213), Stockfish since #285. Optional: if site/engine-sf/ is
// not fetched (sh scripts/fetch_stockfish.sh), loadEngine() resolves to null and the page uses
// the recorded answers.
//
// Node limits only, never time. All judging goes through one analysis per position (analysis.js).

import { startStockfish } from '../engine/stockfish.js';
import { createAnalysis, NODES } from './analysis.js';

export { NODES };

/** Start the engine, or resolve to null when it is not there. */
export async function loadEngine() {
  try {
    const engine = await startStockfish();
    return { nodes: NODES, analysis: createAnalysis((req) => engine.analyse(req)), terminate: () => engine.terminate() };
  } catch {
    return null;
  }
}
