// The coach's searches (#332): the engine's view of a position, and of the same position with the other
// side to move (the threat). Depth or node counts, never time, so the same position gives the same words.
//
//   const ce = createCoachEngine((req) => engine.analyse(req));   // req: {fen, depth | nodes, multipv, ...}
//   const view = await ce.view(fen);       // {fen, lines: [{ucis, score}], depth}, White's side, best first
//   const threat = await ce.threat(fen);   // the same for the pass position, or null (in check, game over)
//   const grade = await ce.grade(fen, uci); // the shared rule's grade of a move (../engine/grade.js, #347)
//   const first = await ce.look(fen, uci);  // the same rule at a first, shallow look (#416): shown until the grade is there
//   ce.offer(fen, result);                 // a deeper search the page ran (its explorer lines): grades go by it
//   ce.keepTo([fen, ...]);                 // the player has moved on: searches of any other position are stopped
//
// The view is the grading search (depth 18, three lines), so the move the coach suggests is the move it then
// calls best. An engine wrapper that only passes node limits (it rejects a depth request) gets GUIDE_NODES.
//
// Each answer is remembered by position, so asking again (the next level, a comment after the move) costs
// nothing. Searches go one at a time through the page's own engine.

import { Position, moveFromUci } from '../gaps/board.js';
import { whiteScore } from '../puzzles/evalbar.js';
import { passFen } from '../analysis/helpers.js';
import { createGrader, createLook, GRADE_DEPTH } from '../engine/grade.js';

/** Depth of the coach's view of a position: the grading depth, so the coach suggests what it grades best. */
export const GUIDE_DEPTH = GRADE_DEPTH;
/** Nodes of the view for an engine that takes node limits only. */
export const GUIDE_NODES = 400000;
/** Lines asked for: enough to tell one good move from several. */
export const GUIDE_MULTIPV = 3;
/** Positions searched for the threat (the pass position). */
export const THREAT_NODES = 200000;
/** Plies kept of each line. */
export const KEEP_PLIES = 10;

/** A search result as a view: legal first moves, each once, White's side. */
export function toView(result, fen) {
  const board = Position.fromFen(fen);
  const raw = result?.lines?.length ? result.lines : (result?.pv?.length ? [result] : []);
  const seen = new Set();
  const lines = [];
  for (const l of raw) {
    const first = l?.pv?.[0];
    if (!first || seen.has(first)) continue;
    let move;
    try { move = moveFromUci(first); } catch { continue; }
    if (!board.isLegal(move)) continue;
    seen.add(first);
    lines.push({ ucis: l.pv.slice(0, KEEP_PLIES), score: whiteScore(l, fen) });
  }
  return { fen, lines, depth: result?.depth ?? null };
}

/** A request a node-only engine wrapper refused (it dropped the depth): ask again with nodes. */
const refusedDepth = (error) => error instanceof RangeError && /never limited by time/.test(error.message);

export function createCoachEngine(analyse, { depth = GUIDE_DEPTH, maxDepth, nodes = GUIDE_NODES, threatNodes = THREAT_NODES, limit = 200 } = {}) {
  let nodesOnly = false;
  const going = new Set(); // searches in flight: {fen, control}
  /** One search that keepTo() can stop. */
  const search = async (req, fen = req.fen) => {
    const job = { fen, control: new AbortController() };
    going.add(job);
    try { return await analyse({ ...req, signal: job.control.signal }); } finally { going.delete(job); }
  };
  const run = async (req) => {
    if (nodesOnly) return search({ ...req, depth: undefined, until: undefined, nodes });
    try {
      return await search(req);
    } catch (error) {
      if (!refusedDepth(error)) throw error;
      nodesOnly = true;
      return search({ ...req, depth: undefined, until: undefined, nodes });
    }
  };
  const grader = createGrader(run, { multipv: GUIDE_MULTIPV, limit: { depth, maxDepth } });
  const looker = createLook((req) => search({ ...req, priority: 'first' }), { multipv: GUIDE_MULTIPV });
  const views = new Map();
  const threats = new Map();
  const remember = (map, key, promise) => {
    if (map.size >= limit) map.delete(map.keys().next().value);
    map.set(key, promise);
    promise.catch(() => { if (map.get(key) === promise) map.delete(key); });
    return promise;
  };
  return {
    view(fen) {
      const hit = views.get(fen);
      if (hit) return hit;
      const board = Position.fromFen(fen);
      if (board.isGameOver()) return Promise.resolve({ fen, lines: [], depth: 0 });
      return remember(views, fen, grader.root(fen).then((r) => toView(r, fen)));
    },
    /** The grade of `uci` in `fen` by the shared rule, from the same search as the view (deeper when it needs to be). */
    grade(fen, uci) {
      return grader.grade(fen, uci);
    },
    /** A first look at `uci`, or null when this engine cannot give one (node limits only). */
    look(fen, uci) {
      return nodesOnly ? Promise.resolve(null) : looker.grade(fen, uci);
    },
    /** A search the page already ran for `fen` (the explorer's lines): moves are graded by the deepest one. */
    offer(fen, result) {
      grader.offer(fen, result);
    },
    /**
     * Stop the searches of every position but these: nobody waits for their words any more, and a queue of them would
     * hold up the ones about the position on the board.
     */
    keepTo(fens) {
      for (const job of going) {
        if (fens.includes(job.fen)) continue;
        views.delete(job.fen);
        threats.delete(job.fen);
        job.control.abort();
      }
    },
    threat(fen) {
      const hit = threats.get(fen);
      if (hit) return hit;
      const pass = passFen(fen);
      if (!pass) return Promise.resolve(null);
      return remember(threats, fen, search({ fen: pass, nodes: threatNodes, multipv: 1 }, fen).then((r) => toView(r, pass)));
    },
  };
}
