// The engine behind side lines (#333): one search per side-line position at the review's own limit (NODES,
// MULTIPV of analyse.js), so a side-line move is marked by the same numbers as the game's moves. Searches run
// one at a time; the position on the board goes to the front of the queue. Node counts only, never time.
//
//   const evals = new SideEvals({ engine: () => startStockfish(), onEval: (fen, e) => redraw() });
//   evals.seed(fen, evaluation);    // a position the review already searched
//   evals.get(fen);                 // the evaluation, or undefined
//   evals.want(fen, { first });     // search it when its turn comes

import { Position } from '../gaps/board.js';
import { terminalEvaluation } from './classify.js';
import { compact, NODES, MULTIPV } from './analyse.js';

/** The evaluation of a position nobody can move in, or null. */
export function terminalOf(fen) {
  try {
    return terminalEvaluation(Position.fromFen(fen));
  } catch {
    return null;
  }
}

/** Positions are the same for a search when the board, the side to move, castling and en passant are. */
export const fenKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

export class SideEvals {
  /**
   * @param {object} o
   * @param {() => Promise<{analyse: Function}>} o.engine  starts the engine, once, when the first search is wanted
   * @param {(fen: string, evaluation: object) => void} [o.onEval]
   * @param {(error: Error) => void} [o.onFail]  the engine could not start or stopped
   */
  constructor({ engine, onEval = () => {}, onFail = () => {} }) {
    Object.assign(this, { startEngine: engine, onEval, onFail });
    this.known = new Map();
    this.queue = [];
    this.running = false;
    this.engine = null;
    this.failed = null;
  }

  seed(fen, evaluation) { if (evaluation) this.known.set(fenKey(fen), evaluation); }

  get(fen) { return this.known.get(fenKey(fen)); }

  /** Ask for `fen`; `first` puts it at the front of the queue. */
  want(fen, { first = false } = {}) {
    const key = fenKey(fen);
    if (this.known.has(key)) return;
    const over = terminalOf(fen);
    if (over) { this.known.set(key, over); this.onEval(fen, over); return; }
    if (this.failed) return;
    this.queue = this.queue.filter((f) => fenKey(f) !== key);
    if (first) this.queue.unshift(fen); else this.queue.push(fen);
    this.pump();
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const fen = this.queue.shift();
        if (this.known.has(fenKey(fen))) continue;
        if (!this.engine) this.engine = await this.startEngine();
        const r = compact(await this.engine.analyse({ fen, nodes: NODES, multipv: MULTIPV }));
        this.known.set(fenKey(fen), r);
        this.onEval(fen, r);
      }
    } catch (error) {
      this.failed = error;
      this.queue = [];
      this.onFail(error);
    } finally {
      this.running = false;
    }
  }

  terminate() { this.engine?.terminate?.(); this.engine = null; }
}
