// The engine behind side lines (#333): one search per side-line position at the review's own limit (the grading
// depth, GRADE_DEPTH of ../engine/grade.js, and MULTIPV of analyse.js, since #347), so a side-line position is
// searched like a game position. Searches run one at a time; the position on the board goes to the front of the
// queue. Depth only, never time. The position on the board is searched by the page's own live search, which seeds its
// answer here (#416), so nothing is searched twice at the same time.
//
//   const evals = new SideEvals({ engine: () => startStockfish(), onEval: (fen, e) => redraw(), onResult: (fen, r) => grader.offer(fen, r) });
//   evals.seed(fen, evaluation);    // a position the review already searched
//   evals.get(fen);                 // the evaluation, or undefined
//   evals.want(fen, { first });     // search it when its turn comes

import { Position } from '../gaps/board.js';
import { terminalEvaluation } from './classify.js';
import { compact, MULTIPV } from './analyse.js';
import { GRADE_DEPTH } from '../engine/grade.js';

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
   * @param {(fen: string, result: object) => void} [o.onResult]  the engine's whole answer (its lines), before it is compacted
   * @param {number} [o.depth]  depth of each search
   * @param {string|Function} [o.priority]  passed on with each search, for a pool (../engine/pool.js)
   */
  constructor({ engine, onEval = () => {}, onFail = () => {}, onResult = () => {}, depth = GRADE_DEPTH, priority }) {
    Object.assign(this, { startEngine: engine, onEval, onFail, onResult, depth, priority });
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
        const raw = await this.engine.analyse({ fen, depth: this.depth, multipv: MULTIPV, ...(this.priority ? { priority: this.priority } : {}) });
        this.onResult(fen, raw);
        const r = compact(raw);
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

// ---------------------------------------------------------------- the lines shown under the board

/** A number that orders scores {cp, mate} from White's point of view: higher is better for White, a quicker mate more so. */
export function whiteOrder(s) {
  if (!s) return 0;
  if (s.mate !== null && s.mate !== undefined) return s.mate > 0 ? 1e6 - s.mate : -1e6 - s.mate;
  return s.cp ?? 0;
}

/** `lines` ({score} from White's point of view) best first for the side to move in `fen`; equal ones keep their order. */
export function bestFirst(lines, fen) {
  const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
  return lines.map((l, i) => ({ l, i })).sort((a, b) => sign * (whiteOrder(b.l.score) - whiteOrder(a.l.score)) || a.i - b.i).map((x) => x.l);
}

const rank = (u) => (u.over ? 2 : u.final ? 1 : 0);

/**
 * One result per position for the bar and the engine lines (#335): the deepest search seen for it, its lines
 * best first. It gets better while a search goes on (#416); a search no deeper than the kept one does not replace it,
 * so coming back to a position shows the same numbers in the same order.
 */
export class DeepestLines {
  constructor() { this.kept = new Map(); }

  /** Offer an update {fen, score, lines, depth, final, over}; returns the one kept for its position. */
  offer(u) {
    const key = fenKey(u.fen);
    const old = this.kept.get(key);
    if (old && (rank(u) < rank(old) || (rank(u) === rank(old) && (old.final || old.over || u.depth <= old.depth)))) return old;
    const lines = bestFirst(u.lines || [], u.fen);
    const kept = { ...u, lines, score: lines[0]?.score ?? u.score };
    this.kept.set(key, kept);
    return kept;
  }

  get(fen) { return this.kept.get(fenKey(fen)); }
}
