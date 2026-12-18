// One analysis per position for the replay page (#292).
//
// The best move shown, the moves accepted as answers and the choice of which positions to ask
// about all come from the searches kept here, so the page cannot tell the player one thing and
// judge another. Each search runs once and is remembered; the engine starts every search from a
// clean hash table (docs/site/stockfish.md), so the same position and limits give the same
// numbers whatever was searched before. Limits are nodes, never time.
//
//   const analysis = createAnalysis(({fen, nodes, multipv}) => engine.analyse({fen, nodes, multipv}));
//   const p = await analysis.prepare(moment);   // {best, line, gap, loss, critical}
//   await analysis.judge(fen, best, answer);     // {accepted, loss}
//   await analysis.alsoGood(fen, best, [answer]) // ['g1f3', 'd2d4']
//   await analysis.evaluate(fen, answer)         // {points, cp, mate, line}: what a move is worth, and the line after it
//   await analysis.rank(fen)                     // the candidates with their values, best first
//
// The page keeps two: a quick one (NODES) that screens which positions are worth asking about, and a
// deep one (DEEP_NODES) for the positions that are asked. Everything the player is told about such a
// position (best move, verdict, evaluations, lines) comes from the deep one.
//
// Every move is valued the same way: the expected points of the side that moves it, from a
// search of the position after it (so the best move and an answer are compared like with like).
// The root search with several lines only picks the best move, the candidates and the gap.

import { Chess } from '../../vendor/chess.js/chess.js';
import { expectedPoints, classifyLoss, secondBestGap } from '../engine/score.js';

/** Nodes per search when screening which positions are worth asking about. */
export const NODES = 20000;
/** Nodes per search for a position that is asked: the best move, the verdict and the lines shown (#311). */
export const DEEP_NODES = 500000;
/** Lines of the search of the position itself: the best move and its closest rivals. */
export const MULTIPV = 5;
/** The same for the deep search: the best move and up to three other good moves to show. */
export const DEEP_MULTIPV = 4;
/**
 * Nodes of the search after each candidate move of a deep search. Lower than DEEP_NODES so a position is ready in a few
 * seconds on a phone; every move of that position (the best, the answer, a try) is valued with this same search, so
 * they are still compared like with like.
 */
export const DEEP_AFTER_NODES = 200000;
/** A deep search skips a candidate the root search rates this far (expected points) below its best: it cannot be the best move. */
export const PRUNE_LOSS = 0.15;
/** A move is correct when it gives up no more than this much expected score against the best move ("good" or better). */
export const GOOD_LOSS = 0.05;
/** Ask about a position when the best move is better than the second by at least this much. */
export const CRITICAL_GAP = 0.10;

const EPS = 1e-9;

/** A loss in expected points as points to show, one decimal, rounded up so a rejected move never reads as 5 or less. */
export const costPoints = (loss) => Math.ceil(loss * 1000 - 1e-6) / 10;

const parseUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined });

export function createAnalysis(analyse, { nodes = NODES, multipv = MULTIPV, afterNodes = nodes, prune = false } = {}) {
  const roots = new Map();
  const afters = new Map();

  /** The search of the position itself, with its best lines. ``priority`` ('low' for a prefetch) only orders the queue. */
  const root = (fen, priority) => {
    if (!roots.has(fen)) roots.set(fen, analyse({ fen, nodes, multipv, priority }));
    return roots.get(fen);
  };

  /** The search of the position after ``uci`` (or what ends the game there): {terminal, result, fen}. Run once. */
  const after = (fen, uci, priority) => {
    const key = `${fen}|${uci}`;
    if (!afters.has(key)) {
      afters.set(key, (async () => {
        const chess = new Chess(fen);
        chess.move(parseUci(uci));
        if (chess.isCheckmate()) return { terminal: 'mate', fen: chess.fen() };
        if (chess.isDraw() || chess.isStalemate()) return { terminal: 'draw', fen: chess.fen() };
        return { terminal: null, fen: chess.fen(), result: await analyse({ fen: chess.fen(), nodes: afterNodes, priority }) };
      })());
    }
    return afters.get(key);
  };

  /** Expected points for the side that plays ``uci`` in ``fen``, from a search of the position after it. */
  const value = async (fen, uci, priority) => {
    const a = await after(fen, uci, priority);
    if (a.terminal === 'mate') return 1;
    if (a.terminal === 'draw') return 0.5;
    return 1 - expectedPoints(a.result);
  };

  /**
   * What the move is worth, for the side that plays it: {points, cp, mate, line}. ``cp`` is centipawns
   * (null with a mate), ``mate`` is K when the mover mates in K of their own moves (this one included)
   * and -K when the mover is mated after K moves of the opponent; ``line`` is the move and the line
   * the engine expects after it (UCI).
   */
  const evaluate = async (fen, uci, priority) => {
    const a = await after(fen, uci, priority);
    if (a.terminal === 'mate') return { points: 1, cp: null, mate: 1, line: [uci] };
    if (a.terminal === 'draw') return { points: 0.5, cp: 0, mate: null, line: [uci] };
    const r = a.result;
    const line = [uci, ...(r.pv || [])];
    const points = 1 - expectedPoints(r);
    if (r.mate !== null && r.mate !== undefined) return { points, cp: null, mate: r.mate <= 0 ? -r.mate + 1 : -r.mate, line };
    return { points, cp: -r.score, mate: null, line };
  };

  /** What it costs to play ``uci`` rather than ``best`` in ``fen``: expected points, never below 0. */
  const lossOf = async (fen, best, uci, priority) => (uci === best ? 0 : Math.max(0, (await value(fen, best, priority)) - (await value(fen, uci, priority))));

  /** The line of ``best`` as the engine reports it (the candidate line that starts with it), starting with the best move. */
  const lineOf = (r, best) => {
    const own = r.lines?.find((l) => l.pv?.[0] === best)?.pv;
    if (own?.length) return own;
    return r.pv?.[0] === best && r.pv.length ? r.pv : [best];
  };

  /**
   * The candidates of a position, best valued first: [{uci, points, cp, mate, line}]. Ties keep the engine's order.
   * ``onProgress({done, total})`` is called as the searches finish (the root search, then one per candidate).
   */
  const rank = async (fen, priority, onProgress) => {
    const tell = (done, total) => { try { onProgress?.({ done, total }); } catch { /* progress is only shown */ } };
    tell(0, 0);
    const r = await root(fen, priority);
    let cands = [...new Set([r.bestmove, ...(r.lines || []).map((l) => l.pv?.[0])])].filter(Boolean);
    if (prune && r.lines?.length > 1) {
      const top = expectedPoints(r.lines[0]);
      const far = new Set(r.lines.filter((l) => top - expectedPoints(l) > PRUNE_LOSS + EPS).map((l) => l.pv?.[0]));
      cands = cands.filter((u) => u === r.bestmove || !far.has(u));
    }
    let done = 0;
    tell(1, cands.length + 1);
    done = 1;
    const vals = await Promise.all(cands.map(async (uci) => {
      const e = await evaluate(fen, uci, priority);
      done += 1;
      tell(done, cands.length + 1);
      return { uci, points: e.points, cp: e.cp, mate: e.mate, line: lineOf(r, uci) };
    }));
    return vals.map((v, i) => ({ v, i })).sort((x, y) => (Math.abs(y.v.points - x.v.points) > EPS ? y.v.points - x.v.points : x.i - y.i)).map((x) => x.v);
  };

  return {
    root,
    value,
    evaluate,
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
      // The best move is the highest valued candidate (every move is valued the same way, from the
      // search after it), so the move shown is never one that another candidate beats.
      const ranked = await rank(fen, priority, onProgress);
      const top = ranked[0];
      const best = top.uci;
      const gap = ranked.length > 1 ? Math.max(0, top.points - ranked[1].points) : secondBestGap(r);
      // ``skipLoss``: the deep pass already knows the position is asked; it does not need to value the move played.
      const loss = skipLoss ? null : await lossOf(fen, best, move, priority);
      const cls = loss === null ? null : classifyLoss(loss);
      const clear = gap !== null && gap >= CRITICAL_GAP - EPS;
      const wrong = cls === 'mistake' || cls === 'blunder';
      return { best, line: top.line, gap, loss, ranked, critical: clear || wrong, why: clear && wrong ? 'both' : clear ? 'gap' : wrong ? 'loss' : null };
    },

    /** Is ``uci`` correct in ``fen``? The best move always is; any other when it is within GOOD_LOSS of it. */
    async judge(fen, best, uci) {
      if (uci === best) return { accepted: true, best: true, loss: 0, engine: true };
      const loss = await lossOf(fen, best, uci);
      return { accepted: loss <= GOOD_LOSS + EPS, best: false, loss, engine: true };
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
