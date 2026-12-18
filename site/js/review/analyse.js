// Running the engine over a whole game, and keeping the answers (#291).
//
// One search per position of the game (the position after a move is also the one before the next, so
// every position is searched once), the best two lines each, at a fixed node count: never time, so a
// game reviews to the same result on any machine. The answers are kept per game in localStorage under
// `gapfinder.review.v2.<engine>.<nodes>n.<lines>l.<gameId>`, so reopening a review is instant and shows the same numbers.

import { Position, moveFromUci } from '../gaps/board.js';
import { terminalEvaluation } from './classify.js';

/** Nodes per position. Two lines share them. At this size the chain of evaluations is steady enough that a
 *  move the engine picked is not then "refuted" by the next search (about a tenth of a second a position). */
export const NODES = 40000;
export const MULTIPV = 2;
/** Moves of each line that are kept (the board facts read a short line). */
export const KEEP_PLIES = 8;
/** The engine the page fetches (scripts/fetch_stockfish.sh pins this version). It is part of the cache key, so a
 *  review made by another engine version or at another limit is never shown as this one. */
export const ENGINE_ID = 'stockfish-19.0.2-lite';
export const CACHE_PREFIX = `gapfinder.review.v2.${ENGINE_ID}.${NODES}n.${MULTIPV}l.`;
const VERSION = 2;

export const cacheKey = (gameId) => `${CACHE_PREFIX}${gameId}`;

/** The positions of a game, the start first: {fen, san (of the move that led there), terminal (the evaluation where nobody can move, else null)}. */
export function walk(moves) {
  let board = Position.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const out = [{ fen: board.fen(), san: null, terminal: terminalEvaluation(board) }];
  for (const uci of moves) {
    const move = moveFromUci(uci);
    const san = board.san(move);
    board = board.pushed(move);
    out.push({ fen: board.fen(), san, terminal: terminalEvaluation(board) });
  }
  return out;
}

/** What is kept of one search. */
export function compact(result) {
  return {
    score: result.score ?? null,
    mate: result.mate ?? null,
    bestmove: result.bestmove ?? null,
    pv: (result.pv || []).slice(0, KEEP_PLIES),
    lines: (result.lines || []).slice(0, MULTIPV).map((l) => ({ score: l.score ?? null, mate: l.mate ?? null, pv: (l.pv || []).slice(0, KEEP_PLIES) })),
  };
}

// ------------------------------------------------------------------ the cache

/** The kept evaluations of this game, or null (nothing kept, another game's, another limit, or damaged). */
export function readCache(gameId, moves, storage = globalThis.localStorage) {
  try {
    const data = JSON.parse(storage.getItem(cacheKey(gameId)));
    if (!data || data.v !== VERSION || data.nodes !== NODES || data.multipv !== MULTIPV) return null;
    if (data.moves !== moves.join(' ') || !Array.isArray(data.positions) || data.positions.length !== moves.length + 1) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeCache(gameId, moves, positions, engine, storage = globalThis.localStorage) {
  const data = { v: VERSION, nodes: NODES, multipv: MULTIPV, engine, moves: moves.join(' '), positions };
  try {
    storage.setItem(cacheKey(gameId), JSON.stringify(data));
    return true;
  } catch {
    return false; // no room: the review still shows, it is just searched again next time
  }
}

// ------------------------------------------------------------------ the run

/**
 * reviewGame: the evaluation of every position of a game.
 *   gameId, moves     the game (UCI moves from the start)
 *   engines           one or more engines with analyse({fen, nodes, multipv, signal}); positions are shared out
 *   onProgress(done, total)
 *   signal            an AbortSignal
 * Resolves to {positions, engine, cached, stored} (`stored` is false when the browser had no room to keep it). `positions[k]` is the search of the position after k plies
 * ({score, mate, bestmove, pv, lines}, from the side to move) or its terminal evaluation.
 */
export async function reviewGame({ gameId, moves, engines, onProgress = () => {}, signal, storage = globalThis.localStorage }) {
  const cached = readCache(gameId, moves, storage);
  const total = moves.length + 1;
  if (cached) {
    onProgress(total, total);
    return { positions: cached.positions, engine: cached.engine, cached: true, stored: true };
  }
  const list = Array.isArray(engines) ? engines : [engines];
  const where = walk(moves);
  const positions = new Array(total);
  let next = 0;
  let done = 0;
  async function worker(engine) {
    while (next < total) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const k = next;
      next += 1;
      const { fen, terminal } = where[k];
      if (terminal) positions[k] = terminal;
      else positions[k] = compact(await engine.analyse({ fen, nodes: NODES, multipv: MULTIPV, signal }));
      done += 1;
      onProgress(done, total);
    }
  }
  await Promise.all(list.map(worker));
  const engine = list[0]?.engine || 'Stockfish';
  const stored = writeCache(gameId, moves, positions, engine, storage);
  return { positions, engine, cached: false, stored };
}
