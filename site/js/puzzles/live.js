// The live evaluation behind the bar (#318): search the position on the board, deepen while it stays.
//
// Limits are node counts, never time, so the same position gives the same number. A new position
// stops the search of the old one. Positions that are over (mate, draw) are not searched.

import { whiteScore, terminalScore } from './evalbar.js';

/** Searched in turn: a quick look first, then a deeper one while the position stays. */
export const LIVE_STEPS = Object.freeze([100000, 1000000]);

export class LiveEval {
  /**
   * @param {object} o
   * @param {() => Promise<{analyse: Function}>} o.getEngine  resolves to an engine with analyse({fen, nodes, signal})
   * @param {number[]} [o.steps]
   * @param {(fen: string) => void} [o.onStart]   a search begins for this position
   * @param {(u: {score, fen, depth, final}) => void} [o.onScore]  a number is known
   * @param {(error: Error) => void} [o.onUnavailable]  the engine could not be used
   */
  constructor({ getEngine, steps = LIVE_STEPS, onStart, onScore, onUnavailable }) {
    this.getEngine = getEngine;
    this.steps = steps;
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
   * Evaluate ``fen``. Resolves to the first score (the quick look), or null when nothing came of it
   * (another position took over, or there is no engine). The deeper searches go on after that.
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
        for (let i = 0; i < this.steps.length; i += 1) {
          if (run !== this.run) return;
          let r;
          try { r = await engine.analyse({ fen, nodes: this.steps[i], signal: ctrl.signal }); } catch (error) {
            if (error?.name !== 'AbortError' && run === this.run) this.onUnavailable?.(error);
            return;
          }
          if (run !== this.run) return;
          const score = whiteScore(r, fen);
          give(score);
          this.onScore?.({ score, fen, depth: r.depth, final: i === this.steps.length - 1 });
        }
      })().finally(() => { give(null); });
    });
  }
}
