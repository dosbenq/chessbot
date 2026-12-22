// The engine side of the replay page (#213), Stockfish since #285. Optional: if site/engine-sf/ is
// not fetched (sh scripts/fetch_stockfish.sh), loadEngine() resolves to null and the page uses
// the recorded answers.
//
// Node or depth limits, never time. All judging goes through one analysis per position (analysis.js):
// ``analysis`` is the quick one that screens positions (NODES), ``deep`` the one behind every verdict (#311),
// a grading search to DEEP_LIMIT's depth and deeper when the verdict is close (#347). Several workers share the
// searches (../engine/pool.js, #385): the ones made ahead of the player ('low') never hold up the one they wait for.

import { createPool } from '../engine/pool.js';
import { createAnalysis, NODES, DEEP_LIMIT, DEEP_MULTIPV } from './analysis.js';

export { NODES, DEEP_LIMIT };

/** Start the engine, or resolve to null when it is not there. */
export async function loadEngine() {
  try {
    const pool = await createPool().ready;
    const send = (req) => pool.analyse(req);
    return {
      nodes: NODES,
      deepLimit: DEEP_LIMIT,
      analysis: createAnalysis(send),
      deep: createAnalysis(send, { limit: DEEP_LIMIT, multipv: DEEP_MULTIPV, prune: true }),
      /** One raw search for the explorer (#325): {fen, depth, multipv, signal}; goes before any prefetch. */
      search: send,
      /** The player has moved on: searches whose priority is a function are looked at again. */
      wake: () => pool.wake(),
      terminate: () => pool.terminate(),
    };
  } catch {
    return null;
  }
}
