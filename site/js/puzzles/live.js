// The live evaluation behind the bar (#318): search the position on the board, deepen while it stays.
//
// Limits are node counts, never time, so the same position gives the same number. A new position
// stops the search of the old one. Positions that are over (mate, draw) are not searched.

import { whiteScore, terminalScore } from './evalbar.js';

/** Nodes of the search: it goes on this far while the position stays. */
export const LIVE_NODES = 1000000;
/** The first finished depth whose number is shown (#385): there within a few hundredths of a second, and close to the last. */
export const LIVE_FROM = 10;

export class LiveEval {
  /**
   * @param {object} o
   * @param {() => Promise<{analyse: Function}>} o.getEngine  resolves to an engine with analyse({fen, nodes, signal})
   * @param {number} [o.nodes]
   * @param {(fen: string) => void} [o.onStart]   a search begins for this position
   * @param {(u: {score, fen, depth, final}) => void} [o.onScore]  a number is known
   * @param {(error: Error) => void} [o.onUnavailable]  the engine could not be used
   */
  constructor({ getEngine, nodes = LIVE_NODES, onStart, onScore, onUnavailable }) {
    this.getEngine = getEngine;
    this.nodes = nodes;
    this.onStart = onStart;
    this.onScore = onScore;
    this.onUnavailable = onUnavailable;
    this.run = 0;
    this.ctrl = null;
  }

  /** Stop whatever is being searched. */
  stop() {
    this.run += 1;
    this.ctrl?.abort();
    this.ctrl = null;
  }

  /**
   * Evaluate ``fen``. Resolves to the first score (a shallow one), or null when nothing came of it
   * (another position took over, or there is no engine). The search goes on after that, and each depth is told.
   */
  evaluate(fen) {
    this.stop();
    const run = this.run;
    const ctrl = (this.ctrl = new AbortController());
    this.onStart?.(fen);
    const over = terminalScore(fen);
    if (over) {
      this.onScore?.({ score: over, fen, depth: 0, final: true });
      return Promise.resolve(over);
    }
    return new Promise((resolve) => {
      let first = null;
      const give = (v) => { if (first === null) { first = v; resolve(v); } };
      (async () => {
        let engine;
        try { engine = await this.getEngine(); } catch (error) {
          if (run === this.run) this.onUnavailable?.(error);
          return;
        }
        const tell = (line, depth, final) => {
          if (run !== this.run) return;
          const score = whiteScore(line, fen);
          give(score);
          this.onScore?.({ score, fen, depth, final });
        };
        const until = (v) => { if (v.depth >= LIVE_FROM) tell(v.lines[0], v.depth, false); return false; }; // only watching
        if (run !== this.run) return;
        try {
          const r = await engine.analyse({ fen, nodes: this.nodes, until, priority: 'first', signal: ctrl.signal });
          tell(r, r.depth, true);
        } catch (error) {
          if (error?.name !== 'AbortError' && run === this.run) this.onUnavailable?.(error);
        }
      })().finally(() => { give(null); });
    });
  }
}
