// One analysis per position for the replay page (#292).
//
// The best move shown, the moves accepted as answers and the choice of which positions to ask
// about all come from the searches kept here, so the page cannot tell the player one thing and
// judge another. Each search runs once and is remembered; the engine starts every search from a
// clean hash table (docs/site/stockfish.md), so the same position and limits give the same
// numbers whatever was searched before. Limits are depth or nodes, never time.
//
//   const analysis = createAnalysis(({fen, nodes, multipv}) => engine.analyse({fen, nodes, multipv}));
//   const p = await analysis.prepare(moment);   // {best, line, gap, loss, critical}
//   await analysis.judge(fen, best, answer);     // {accepted, loss}
//   await analysis.alsoGood(fen, best, [answer]) // ['g1f3', 'd2d4']
//   await analysis.evaluate(fen, answer)         // {points, cp, mate, line}: what a move is worth, and the line after it
//   await analysis.rank(fen)                     // the candidates with their values, best first
//
// The page keeps two: a quick one (NODES) that screens which positions are worth asking about, and a
// deep one (DEEP_LIMIT: the grading depth) for the positions that are asked. Everything the player is told
// about such a position (best move, verdict, evaluations, lines) comes from the deep one.
//
// Every move is valued by the site's one grading rule (../engine/grade.js, #347): like with like, inside one
// search of the position itself (its lines, or a search of just the best move and the move tried, at the same
// depth). So the engine's first choice is always the best move here, and a move the page shows is judged by
// the search that showed it. The deep analysis grades at depth 18, deeper where a verdict is close.

import { expectedPoints, classifyLoss, secondBestGap } from '../engine/score.js';
import { createGrader, GRADE_DEPTH } from '../engine/grade.js';

/** Nodes per search when screening which positions are worth asking about (a quick look, not a grade). */
export const NODES = 20000;
/** The search for a position that is asked: the best move, the verdict and the lines shown (#311, depth since #347). */
export const DEEP_LIMIT = Object.freeze({ depth: GRADE_DEPTH });
/** Lines of the search of the position itself: the best move and its closest rivals. */
export const MULTIPV = 5;
/**
 * The same for the deep search: the best move and up to two other good moves to show. As many as the explorer and the
 * coach ask for, so the three are one search (#385).
 */
export const DEEP_MULTIPV = 3;
/** A deep search skips a candidate the root search rates this far (expected points) below its best: it cannot be the best move. */
export const PRUNE_LOSS = 0.15;
/** A move is correct when it gives up no more than this much expected score against the best move ("good" or better). */
export const GOOD_LOSS = 0.05;
/** Ask about a position when the best move is better than the second by at least this much. */
export const CRITICAL_GAP = 0.10;

const EPS = 1e-9;

/** A loss in expected points as points to show, one decimal, rounded up so a rejected move never reads as 5 or less. */
export const costPoints = (loss) => Math.ceil(loss * 1000 - 1e-6) / 10;

/**
 * `nodes` is the node count of a quick (screening) analysis; `limit` ({depth}, like DEEP_LIMIT) makes it a grading
 * one, adaptive from that depth (../engine/grade.js). `limit` wins when both are given.
 */
export function createAnalysis(analyse, { nodes = NODES, limit = null, multipv = MULTIPV, prune = false } = {}) {
  const grader = createGrader(analyse, { multipv, limit: limit ? { ...limit } : { nodes } });

  /** The search of the position itself, with its best lines. ``priority`` ('low' for a prefetch) only orders the queue. */
  const root = (fen, priority) => grader.root(fen, { priority });

  /** The grade of ``uci`` in ``fen`` (../engine/grade.js): class, loss, line and score, like with like. */
  const gradeOf = (fen, uci, priority) => grader.grade(fen, uci, { priority });

  /** Expected points for the side that plays ``uci`` in ``fen``, inside the grading search. */
  const value = async (fen, uci, priority) => expectedPoints((await gradeOf(fen, uci, priority)).eval);

  /**
   * What the move is worth, for the side that plays it: {points, cp, mate, line}. ``cp`` is centipawns
   * (null with a mate), ``mate`` is K when the mover mates in K of their own moves (this one included)
   * and -K when the mover is mated after K moves of the opponent; ``line`` is the move and the line
   * the engine expects after it (UCI).
   */
  const evaluate = async (fen, uci, priority) => {
    const g = await gradeOf(fen, uci, priority);
    const e = g.eval;
    return { points: expectedPoints(e), cp: e.mate === null ? e.score : null, mate: e.mate, line: g.line.length ? g.line : [uci] };
  };

  /** What it costs to play ``uci`` rather than the engine's best move in ``fen``: expected points, never below 0. */
  const lossOf = async (fen, best, uci, priority) => (uci === best ? 0 : (await gradeOf(fen, uci, priority)).loss);

  /**
   * The candidates of a position, best first: [{uci, points, cp, mate, line}], the lines of the grading search in
   * its own order. ``onProgress({done, total})`` is called as the search finishes.
   */
  const rank = async (fen, priority, onProgress) => {
    const tell = (done, total) => { try { onProgress?.({ done, total }); } catch { /* progress is only shown */ } };
    tell(0, 0);
    const r = await root(fen, priority);
    tell(1, 1);
    let lines = (r.lines || []).filter((l) => l?.pv?.length);
    if (prune && lines.length > 1) {
      const top = expectedPoints(lines[0]);
      lines = lines.filter((l, i) => i === 0 || top - expectedPoints(l) <= PRUNE_LOSS + EPS);
    }
    return lines.map((l) => ({
      uci: l.pv[0], points: expectedPoints(l), cp: l.mate === null || l.mate === undefined ? (l.score ?? 0) : null, mate: l.mate ?? null, line: l.pv.slice(),
    }));
  };

  return {
    root,
    value,
    evaluate,
    grade: gradeOf,
    offer: (fen, result) => grader.offer(fen, result),
    rank,
    lossOf,

    /**
     * What the page needs to know about a flagged moment before it asks: the engine's best move and
     * line, how far the best move stands out, what the move played cost, and whether this is a
     * critical position (one clear best move, or a Mistake or Blunder was played). ``ranked`` is
     * every candidate with its value. ``priority: 'low'`` only lets other searches go first.
     */
    async prepare(moment, { priority, skipLoss = false, onProgress } = {}) {
      const { fen, move } = moment.record;
      const r = await root(fen, priority);
      // The best move is the grading search's first line: what the engine suggests is what it calls best.
      const ranked = await rank(fen, priority, onProgress);
      const top = ranked[0];
      const best = top.uci;
      const gap = ranked.length > 1 ? Math.max(0, top.points - ranked[1].points) : secondBestGap(r);
      // ``skipLoss``: the deep pass already knows the position is asked; it does not need to value the move played.
      const played = skipLoss ? null : await gradeOf(fen, move, priority);
      const loss = played ? played.loss : null;
      const cls = played ? (played.class === 'best' ? classifyLoss(0) : played.class) : null;
      const clear = gap !== null && gap >= CRITICAL_GAP - EPS;
      const wrong = cls === 'mistake' || cls === 'blunder';
      return { best, line: top.line, gap, loss, ranked, critical: clear || wrong, why: clear && wrong ? 'both' : clear ? 'gap' : wrong ? 'loss' : null };
    },

    /**
     * Is ``uci`` correct in ``fen``? The best move always is; any other when it is within GOOD_LOSS of it. A move that
     * is far off is told so before its grade is finished (``early``): the grading search goes on for its numbers.
     */
    async judge(fen, best, uci) {
      if (uci === best) return { accepted: true, best: true, loss: 0, engine: true };
      const g = await Promise.race([gradeOf(fen, uci), grader.farOff(fen, uci)]);
      if (g.farOff) return { accepted: false, best: false, loss: g.loss, engine: true, early: true };
      if (g.class === 'best') return { accepted: true, best: true, loss: 0, engine: true }; // the engine's own first choice
      return { accepted: g.loss <= GOOD_LOSS + EPS, best: false, loss: g.loss, engine: true };
    },

    /**
     * The other good moves of a position, best first: the engine's candidate lines that are within
     * GOOD_LOSS of the best move, plus any ``extra`` moves (answers) that are too. Never the best move.
     */
    async alsoGood(fen, best, extra = []) {
      const r = await root(fen);
      const candidates = [...new Set([...(r.lines || []).map((l) => l.pv?.[0]), ...extra])].filter((u) => u && u !== best);
      const scored = await Promise.all(candidates.map(async (uci) => ({ uci, loss: await lossOf(fen, best, uci) })));
      return scored.filter((s) => s.loss <= GOOD_LOSS + EPS).sort((a, b) => a.loss - b.loss || (a.uci < b.uci ? -1 : 1)).map((s) => s.uci);
    },
  };
}
