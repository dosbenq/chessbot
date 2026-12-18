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
//
// Every move is valued the same way: the expected points of the side that moves it, from a
// search of the position after it (so the best move and an answer are compared like with like).
// The root search with several lines only picks the best move, the candidates and the gap.

import { Chess } from '../../vendor/chess.js/chess.js';
import { expectedPoints, classifyLoss, secondBestGap } from '../engine/score.js';

/** Nodes per search. */
export const NODES = 20000;
/** Lines of the search of the position itself: the best move and its closest rivals. */
export const MULTIPV = 5;
/** A move is correct when it gives up no more than this much expected score against the best move ("good" or better). */
export const GOOD_LOSS = 0.05;
/** Ask about a position when the best move is better than the second by at least this much. */
export const CRITICAL_GAP = 0.10;

const EPS = 1e-9;

/** A loss in expected points as points to show, one decimal, rounded up so a rejected move never reads as 5 or less. */
export const costPoints = (loss) => Math.ceil(loss * 1000 - 1e-6) / 10;

const parseUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined });

export function createAnalysis(analyse, { nodes = NODES, multipv = MULTIPV } = {}) {
  const roots = new Map();
  const values = new Map();

  /** The search of the position itself, with its best lines. */
  const root = (fen) => {
    if (!roots.has(fen)) roots.set(fen, analyse({ fen, nodes, multipv }));
    return roots.get(fen);
  };

  /** Expected points for the side that plays ``uci`` in ``fen``, from a search of the position after it. */
  const value = (fen, uci) => {
    const key = `${fen}|${uci}`;
    if (!values.has(key)) {
      values.set(key, (async () => {
        const chess = new Chess(fen);
        chess.move(parseUci(uci));
        if (chess.isCheckmate()) return 1;
        if (chess.isDraw() || chess.isStalemate()) return 0.5;
        return 1 - expectedPoints(await analyse({ fen: chess.fen(), nodes }));
      })());
    }
    return values.get(key);
  };

  /** What it costs to play ``uci`` rather than ``best`` in ``fen``: expected points, never below 0. */
  const lossOf = async (fen, best, uci) => (uci === best ? 0 : Math.max(0, (await value(fen, best)) - (await value(fen, uci))));

  /** The line of ``best`` as the engine reports it (the candidate line that starts with it), starting with the best move. */
  const lineOf = (r, best) => {
    const own = r.lines?.find((l) => l.pv?.[0] === best)?.pv;
    if (own?.length) return own;
    return r.pv?.[0] === best && r.pv.length ? r.pv : [best];
  };

  return {
    root,
    value,
    lossOf,

    /**
     * What the page needs to know about a flagged moment before it asks: the engine's best move and
     * line, how far the best move stands out, what the move played cost, and whether this is a
     * critical position (one clear best move, or a Mistake or Blunder was played).
     */
    async prepare(moment) {
      const { fen, move } = moment.record;
      const r = await root(fen);
      // The best move is the highest valued candidate (every move is valued the same way, from the
      // search after it), so the move shown is never one that another candidate beats. Ties keep the engine's choice.
      const cands = [...new Set([r.bestmove, ...(r.lines || []).map((l) => l.pv?.[0])])].filter(Boolean);
      const vals = await Promise.all(cands.map(async (u) => ({ u, v: await value(fen, u) })));
      const top = vals.reduce((b, c) => (c.v > b.v + EPS ? c : b), vals[0]);
      const best = top.u;
      const rest = vals.filter((c) => c.u !== best).map((c) => c.v).sort((a, b) => b - a);
      const gap = rest.length ? Math.max(0, top.v - rest[0]) : secondBestGap(r);
      const loss = await lossOf(fen, best, move);
      const cls = classifyLoss(loss);
      const clear = gap !== null && gap >= CRITICAL_GAP - EPS;
      const wrong = cls === 'mistake' || cls === 'blunder';
      return { best, line: lineOf(r, best), gap, loss, critical: clear || wrong, why: clear && wrong ? 'both' : clear ? 'gap' : wrong ? 'loss' : null };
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
