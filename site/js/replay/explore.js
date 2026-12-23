// The explorer behind the find-the-move page (#325): once a position has its verdict the board is free,
// and every position the player reaches is searched for the evaluation bar and the top engine lines.
//
// The pure parts (lines from a search result, numbering, seeding a line of moves) are plain functions;
// ExploreSearch is the thin piece that runs the searches. Limits are depth (or node counts), never time, so the
// same position gives the same lines. Since #347 the lines are grading searches (../engine/grade.js): depth 18,
// deepening to 22, so a move the lines suggest is graded by the very search that suggested it.
//
//   const search = new ExploreSearch({ analyse: (req) => engine.search(req), onStart, onUpdate, onUnavailable });
//   search.explore(fen);   // stops the search of the position before; calls onUpdate({fen, score, lines, depth, final})
//   search.stop();

import { spellLine } from './session.js';
import { whiteScore, terminalScore } from '../puzzles/evalbar.js';
import { evalText } from '../analysis/depth.js';
import { GRADE_DEPTH, MAX_DEPTH } from '../engine/grade.js';

/** Lines shown under the board. */
export const EXPLORE_LINES = 3;
/** Plies of an engine line kept for display and for playing on the board. */
export const EXPLORE_PLIES = 8;
/** The first depth shown while the grading depth is on its way: there at once, and corrected as it deepens (#385, #416). */
export const EARLY_DEPTH = 8;
/**
 * Searched in turn while the position stays. A step is a node count or a limit {depth, report, early}: one search to
 * `depth` whose finished iterations from `report` on are shown as they come (the grading depth first, then deeper).
 * Those from `early` on are shown before that as `provisional`: right to look at and to play, but nothing is graded by them.
 */
export const EXPLORE_STEPS = Object.freeze([Object.freeze({ depth: MAX_DEPTH, report: GRADE_DEPTH, early: EARLY_DEPTH })]);

/**
 * The lines of a finished search, from White's point of view.
 * @returns {{score: {cp, mate}, text: string, ucis: string[], steps: object[]}[]} best first
 */
export function linesFromResult(result, fen) {
  const raw = result?.lines?.length ? result.lines : [result];
  return raw.slice(0, EXPLORE_LINES).filter((l) => l && l.pv?.length).map((l) => {
    const score = whiteScore(l, fen);
    const steps = spellLine(fen, l.pv.slice(0, EXPLORE_PLIES));
    return { score, text: evalText(score), ucis: steps.map((s) => s.uci), steps };
  }).filter((l) => l.steps.length);
}

/**
 * A line as labelled moves: "14.Nf3", then "Nf6", "15.Bc4"; a line that starts with Black's move starts with "14...Nf6".
 * @returns {{label: string, san: string, uci: string}[]}
 */
export function numberLine(fen, steps) {
  const [, turn = 'w', , , , full = '1'] = fen.split(' ');
  let number = Number.parseInt(full, 10) || 1;
  let white = turn !== 'b';
  return steps.map((s, k) => {
    const label = white ? `${number}.${s.san}` : (k === 0 ? `${number}...${s.san}` : s.san);
    if (!white) number += 1;
    white = !white;
    return { label, san: s.san, uci: s.uci };
  });
}

/** Make ``line`` (a FreeLine) hold ``steps`` (from spellLine), standing after the first ``k`` of them. */
export function seedLine(line, steps, k = steps.length) {
  line.moves = steps.map((s) => ({ uci: s.uci, san: s.san, fen: s.fen }));
  line.index = Math.max(0, Math.min(line.moves.length, k));
  return line;
}

/** Play the first ``upTo + 1`` moves of an engine line on ``line``, from the position it stands at. Returns the new index. */
export function playEngineLine(line, engineLine, upTo) {
  for (const s of engineLine.steps.slice(0, upTo + 1)) line.push({ uci: s.uci, san: s.san, fen: s.fen });
  return line.index;
}

export class ExploreSearch {
  /**
   * @param {object} o
   * @param {(req: {fen: string, nodes?: number, depth?: number, multipv: number, until?: Function, signal: AbortSignal}) => Promise<object>} o.analyse
   * @param {(number|{depth: number, report?: number})[]} [o.steps]
   * @param {number} [o.multipv]  lines searched and shown
   * @param {(fen: string) => void} [o.onStart]  a search begins for this position
   * @param {(u: {fen, score, lines, depth, final, over, provisional, result}) => void} [o.onUpdate]  numbers are known;
   *                                    `result` is the engine's own answer ({depth, lines}), for a grader to grade by
   *                                    (none while `provisional`: not deep enough to grade by)
   * @param {(error: Error) => void} [o.onUnavailable]
   */
  constructor({ analyse, steps = EXPLORE_STEPS, multipv = EXPLORE_LINES, onStart, onUpdate, onUnavailable }) {
    Object.assign(this, { analyse, steps, multipv, onStart, onUpdate, onUnavailable });
    this.run = 0;
    this.ctrl = null;
  }

  stop() {
    this.run += 1;
    this.ctrl?.abort();
    this.ctrl = null;
  }

  /** Search ``fen``; resolves when the last step is done, or when another position took over. */
  async explore(fen) {
    this.stop();
    const run = this.run;
    const ctrl = (this.ctrl = new AbortController());
    this.onStart?.(fen);
    const over = terminalScore(fen);
    if (over) {
      this.onUpdate?.({ fen, score: over, lines: [], depth: 0, final: true, over: true });
      return;
    }
    const tell = (r, final, provisional = false) => {
      const lines = linesFromResult(r, fen);
      if (!lines.length) return false;
      const depth = r.lines?.[0]?.depth ?? r.depth;
      this.onUpdate?.({ fen, score: lines[0].score, lines, depth, final, over: false, provisional, ...(provisional ? {} : { result: { depth, lines: r.lines } }) });
      return true;
    };
    for (let i = 0; i < this.steps.length; i += 1) {
      if (run !== this.run) return;
      const step = typeof this.steps[i] === 'number' ? { nodes: this.steps[i] } : this.steps[i];
      const { report, early = report, ...limit } = step;
      const last = i === this.steps.length - 1;
      // the iterations before the last are shown as they finish (never asked to stop the search)
      const until = report ? (v) => { if (run === this.run && v.depth >= early && v.depth < limit.depth) tell(v, false, v.depth < report); return false; } : undefined;
      let r;
      try {
        r = await this.analyse({ fen, ...limit, multipv: this.multipv, signal: ctrl.signal, ...(until ? { until } : {}) });
      } catch (error) {
        if (error?.name !== 'AbortError' && run === this.run) this.onUnavailable?.(error);
        return;
      }
      if (run !== this.run) return;
      if (!tell(r, last)) return;
    }
  }
}
