// Running the engine over a whole game, and keeping the answers (#291, depth since #347).
//
// One grading search per position of the game (the position after a move is also the one before the next,
// so every position is searched once), the best two lines each, at depth GRADE_DEPTH and deeper where the
// move played there needs it (../engine/grade.js). The move played from each position is graded there,
// like with like: from that search's lines, or from one more search of just the best move and it. Depth,
// never time, so a game reviews to the same result on any machine.
//
// A first review starts with a quick look: every position at QUICK_DEPTH (a few seconds for a whole game),
// graded by the same rule inside its own search, reported as provisional and never kept. Then the grading
// searches run, and each final grade replaces its quick one. Both passes are depth only.
//
// Positions are searched in game order, a few engines at once, and each one is reported as it is done,
// so the page can show the review move by move. The answers are kept per game in localStorage under
// `gapfinder.review.v3.<engine>.d<min>-<max>.<lines>l.<gameId>`, also halfway: a review that was left
// goes on from where it stopped, and one that is done opens at once.

import { Position, moveFromUci } from '../gaps/board.js';
import { terminalEvaluation } from './classify.js';
import { createGrader, compactGrade, GRADE_DEPTH, MAX_DEPTH, GRADE_MULTIPV } from '../engine/grade.js';

/** Nodes per search of a quick look (side lines while their grading search runs, and older callers). Not a grade. */
export const NODES = 40000;
export const MULTIPV = GRADE_MULTIPV;
export { GRADE_DEPTH, MAX_DEPTH };
/** Moves of each line that are kept (the board facts read a short line). */
export const KEEP_PLIES = 8;
/** Depth of the quick look that comes before the grading searches. Its grades are provisional and never kept. */
export const QUICK_DEPTH = 12;
/** The engine the page fetches (scripts/fetch_stockfish.sh pins this version). It is part of the cache key, so a
 *  review made by another engine version or at another limit is never shown as this one. */
export const ENGINE_ID = 'stockfish-19.0.2-lite';
export const CACHE_PREFIX = `gapfinder.review.v3.${ENGINE_ID}.d${GRADE_DEPTH}-${MAX_DEPTH}.${MULTIPV}l.`;
/** Reviews kept under older keys (shallow node-limited grades): removed when a review is kept, never shown. */
export const OLD_PREFIXES = ['gapfinder.review.v2.'];
const VERSION = 3;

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
    depth: result.lines?.[0]?.depth ?? result.depth ?? null,
    pv: (result.pv || []).slice(0, KEEP_PLIES),
    lines: (result.lines || []).slice(0, MULTIPV).map((l) => ({ score: l.score ?? null, mate: l.mate ?? null, depth: l.depth ?? null, pv: (l.pv || []).slice(0, KEEP_PLIES) })),
  };
}

// ------------------------------------------------------------------ the cache

/**
 * The kept evaluations of this game, or null (nothing kept, another game's, another limit, or damaged).
 * `done` is false for a review that was left halfway: its missing positions and grades are null.
 */
export function readCache(gameId, moves, storage = globalThis.localStorage) {
  try {
    const data = JSON.parse(storage.getItem(cacheKey(gameId)));
    if (!data || data.v !== VERSION || data.depth !== GRADE_DEPTH || data.maxDepth !== MAX_DEPTH || data.multipv !== MULTIPV) return null;
    if (data.moves !== moves.join(' ') || !Array.isArray(data.positions) || data.positions.length !== moves.length + 1) return null;
    if (!Array.isArray(data.grades) || data.grades.length !== moves.length) return null;
    return { ...data, done: data.positions.every(Boolean) && data.grades.every(Boolean) };
  } catch {
    return null;
  }
}

/** Forget reviews kept under an older key: they were graded by a shallower search and are never shown. */
export function dropOld(storage = globalThis.localStorage) {
  try {
    const stale = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (OLD_PREFIXES.some((p) => k?.startsWith(p))) stale.push(k);
    }
    for (const k of stale) storage.removeItem(k);
  } catch { /* a storage without keys(), or blocked */ }
}

export function writeCache(gameId, moves, positions, grades, engine, storage = globalThis.localStorage) {
  const data = { v: VERSION, depth: GRADE_DEPTH, maxDepth: MAX_DEPTH, multipv: MULTIPV, engine, moves: moves.join(' '), positions, grades };
  try {
    storage.setItem(cacheKey(gameId), JSON.stringify(data));
    return true;
  } catch {
    return false; // no room: the review still shows, it is just searched again next time
  }
}

// ------------------------------------------------------------------ the run

/**
 * reviewGame: the grading search of every position of a game, and the grade of every move.
 *   gameId, moves     the game (UCI moves from the start)
 *   engines           one or more engines with analyse({fen, depth, multipv, searchmoves, until, signal}); positions
 *                     are shared out in game order
 *   onProgress(done, total)
 *   onPosition(k, position, grade, {provisional})  position k is searched and the move from it (when there is one)
 *                     graded; `provisional` for the quick look (QUICK_DEPTH), which a later call for the same k replaces
 *   onQuickDone()     every position not kept has its quick look (not called when the quick look is off or not needed)
 *   quick             run the quick look first (default true)
 *   signal            an AbortSignal
 * Resolves to {positions, grades, engine, cached, stored}. `positions[k]` is the search of the position after k plies
 * ({score, mate, bestmove, depth, pv, lines}, from the side to move) or its terminal evaluation; `grades[k]` is the grade
 * of move k + 1 (compactGrade of ../engine/grade.js), or null when nobody could move.
 */
export async function reviewGame({ gameId, moves, engines, onProgress = () => {}, onPosition = () => {}, onQuickDone = () => {}, quick = true, signal, storage = globalThis.localStorage }) {
  const cached = readCache(gameId, moves, storage);
  const total = moves.length + 1;
  const where = walk(moves);
  const positions = cached ? cached.positions.slice() : new Array(total).fill(null);
  const grades = cached ? cached.grades.slice() : new Array(moves.length).fill(null);
  const ready = (k) => !!positions[k] && (k === moves.length || !!grades[k] || !!where[k].terminal);
  let done = 0;
  for (let k = 0; k < total; k += 1) if (ready(k)) { done += 1; onPosition(k, positions[k], grades[k] ?? null); }
  onProgress(done, total);
  if (cached?.done) return { positions, grades, engine: cached.engine, cached: true, stored: true };

  const list = Array.isArray(engines) ? engines : [engines];
  const engine = list[0]?.engine || cached?.engine || 'Stockfish';
  const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

  // the quick look: every position not kept, at QUICK_DEPTH, graded by the same rule inside its own search
  if (quick) {
    let q = 0;
    const look = async (e) => {
      const g = createGrader((req) => e.analyse({ ...req, signal }), { multipv: MULTIPV, limit: { depth: QUICK_DEPTH, maxDepth: QUICK_DEPTH } });
      while (q < total) {
        if (signal?.aborted) throw aborted();
        const k = q;
        q += 1;
        if (ready(k) || where[k].terminal) continue;
        const uci = k < moves.length ? moves[k] : null;
        const r = await g.root(where[k].fen, { uci });
        const grade = uci ? compactGrade(await g.grade(where[k].fen, uci), KEEP_PLIES) : null;
        onPosition(k, { ...compact(r), provisional: true }, grade && { ...grade, provisional: true }, { provisional: true });
      }
    };
    await Promise.all(list.map(look));
    onQuickDone();
  }

  let next = 0;
  let sinceKept = 0;
  async function worker(e) {
    const grader = createGrader((req) => e.analyse({ ...req, signal }), { multipv: MULTIPV });
    while (next < total) {
      if (signal?.aborted) throw aborted();
      const k = next;
      next += 1;
      if (ready(k)) continue;
      const { fen, terminal } = where[k];
      const uci = k < moves.length ? moves[k] : null;
      if (terminal) positions[k] = terminal;
      else {
        const r = await grader.root(fen, { uci });
        positions[k] = compact(r);
        if (uci) grades[k] = compactGrade(await grader.grade(fen, uci), KEEP_PLIES);
      }
      done += 1;
      onPosition(k, positions[k], grades[k] ?? null, { provisional: false });
      onProgress(done, total);
      sinceKept += 1;
      if (sinceKept >= 4) { sinceKept = 0; writeCache(gameId, moves, positions, grades, engine, storage); } // a review left halfway goes on from here
    }
  }
  await Promise.all(list.map(worker));
  dropOld(storage);
  const stored = writeCache(gameId, moves, positions, grades, engine, storage);
  return { positions, grades, engine, cached: false, stored };
}
