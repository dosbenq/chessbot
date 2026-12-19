// The coach's searches (#332): the engine's view of a position, and of the same position with the other
// side to move (the threat). Node counts only, never time, so the same position gives the same words.
//
//   const ce = createCoachEngine((req) => engine.analyse(req));   // req: {fen, nodes, multipv, signal}
//   const view = await ce.view(fen);       // {fen, lines: [{ucis, score}], depth}, White's side, best first
//   const threat = await ce.threat(fen);   // the same for the pass position, or null (in check, game over)
//
// Each answer is remembered by position, so asking again (the next level, a comment after the move) costs
// nothing. Searches go one at a time through the page's own engine.

import { Position, moveFromUci } from '../gaps/board.js';
import { whiteScore } from '../puzzles/evalbar.js';
import { passFen } from '../analysis/helpers.js';

/** Positions searched for the coach's view of a position: about a second in the browser. */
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

export function createCoachEngine(analyse, { nodes = GUIDE_NODES, threatNodes = THREAT_NODES, limit = 200 } = {}) {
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
      return remember(views, fen, Promise.resolve(analyse({ fen, nodes, multipv: GUIDE_MULTIPV })).then((r) => toView(r, fen)));
    },
    threat(fen) {
      const hit = threats.get(fen);
      if (hit) return hit;
      const pass = passFen(fen);
      if (!pass) return Promise.resolve(null);
      return remember(threats, fen, Promise.resolve(analyse({ fen: pass, nodes: threatNodes, multipv: 1 })).then((r) => toView(r, pass)));
    },
  };
}
