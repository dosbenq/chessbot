// The second look (GF-2, #356): every move the first pass flagged is searched again at depth 18 before
// anyone sees it, and dropped when it no longer costs enough.
//
// The first pass (12,000 nodes a position, about depth 10) is quick and sometimes wrong. Here each flagged
// move is compared with the best move by the site's one grading rule (engine/grade.js): both inside one
// search of the position before the move, at a fixed depth of 18 (the pages go deeper when a class is close; here
// the depth is the same for every move, so the same games always cost and give the same). What counts as a mistake stays the report's own
// definition (gaps/analyse.js): the same 400-point curve, the same thresholds, the same endgame guard, and the
// engine's own choice is never a mistake. A move that still qualifies gets the deeper scores and lines and
// is labelled again from them; one that does not becomes an ordinary move with the deeper scores.
//
// It works on one analysed game at a time (the output of analyseGames for one PGN), so an importer can do it
// before the game is announced: what is shown is what is kept. The limit is a depth, never time.
// No DOM, no storage, no clock.

import { createGrader } from '../engine/grade.js';
import { MoveRecord, makeEvaluation, expectedFor, severity, LINE_PLIES } from '../gaps/analyse.js';
import { classifyMove } from '../gaps/classify.js';
import { WHITE, BLACK } from '../gaps/board.js';
import { RECHECK_DEPTH } from './depth.js';

const has = (x) => x !== null && x !== undefined;

/** An engine that answers without `lines` (one best move and a score) still answers with one line. */
function withLines(r) {
  if (r?.lines?.length || !r?.bestmove || r.bestmove === '0000') return r;
  const pv = r.pv?.length ? r.pv : [r.bestmove];
  return { ...r, lines: [{ multipv: 1, score: r.score, mate: r.mate ?? null, depth: r.depth ?? 0, pv }] };
}

/** A score from the mover's side as an evaluation from White's, the way the classifier reads it. */
function evaluationOf({ score, mate }, color, { engine, pv }) {
  const sign = color === WHITE ? 1 : -1;
  return makeEvaluation({ cp: has(mate) ? null : sign * score, mate: has(mate) ? sign * mate : null, engine, best: pv[0] ?? null, pv });
}

/** `line`, unless the search cut it short and `old`, the first pass's line, says how the same move goes on. */
const fuller = (line, old) => (line.length < 2 && old.length > line.length && (!line.length || old[0] === line[0]) ? [...old] : line);

/**
 * One flagged record against its grade. Returns {record (public shape), gap (public shape) or null, exact: {expected_before,
 * expected_after, drop} unrounded}; gap null means the move does not qualify any more.
 */
export function regrade(old, grade, engine = '') {
  const color = old.color === 'white' ? WHITE : BLACK;
  const bestLine = fuller(grade.bestLine.slice(0, LINE_PLIES + 1), old.best_line);
  const replyLine = fuller(grade.line.slice(1, LINE_PLIES + 2), old.reply_line);
  const before = evaluationOf(grade.bestEval, color, { engine, pv: bestLine });
  const after = evaluationOf(grade.eval, color, { engine, pv: replyLine });
  const expectedBefore = expectedFor(before, color);
  const expectedAfter = expectedFor(after, color);
  const drop = Math.max(0, expectedBefore - expectedAfter);
  const level = grade.best === old.move ? null : severity(drop, old.endgame_guard);
  const record = new MoveRecord({
    ply: old.ply, moveNumber: old.move_number, color, fen: old.fen, move: old.move, san: old.san,
    before, after, expectedBefore, expectedAfter, drop, severity: level, endgameGuard: old.endgame_guard,
    clock: old.clock, initialClock: old.initial_clock, result: old.result,
    bestLine: level ? bestLine : [], replyLine: level ? replyLine : [], // only a flagged move carries lines, as in the first pass
  });
  return {
    record: record.public(),
    gap: level ? classifyMove(record).public() : null,
    exact: { expected_before: expectedBefore, expected_after: expectedAfter, drop },
  };
}

/**
 * Look again at every flagged move of one analysed game.
 * @param {object} one  analyseGames() of a single game: {games: [g], positions, ...}; not changed
 * @param {object} o
 * @param {(request: object) => Promise<object>} o.analyse  StockfishEngine.analyse, or anything that takes its requests
 * @param {number} [o.depth]
 * @param {AbortSignal} [o.signal]
 * @param {(at: {done: number, total: number, ply: number}) => void} [o.onStep]  `done` moves of `total`, fractional
 *   while a search deepens (a share for each finished iteration)
 * @returns {Promise<{one: object, dropped: number, evals: Map<number, {score, mate}>}>}  the same shape with the
 *   deeper answers; `evals` has the score after each move looked at, by ply, from the mover's side
 */
export async function recheckGame(one, { analyse, depth = RECHECK_DEPTH, signal, onStep = () => {} } = {}) {
  const g = one.games[0];
  const total = g?.gaps.length ?? 0;
  const evals = new Map();
  if (!total) return { one, dropped: 0, evals };

  const again = new Map(); // ply -> regrade()
  for (const [k, { record }] of g.gaps.entries()) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    let at = k;
    const step = (done) => { at = Math.max(at, done); onStep({ done: at, total, ply: record.ply }); };
    step(k);
    let search = 0;
    const grader = createGrader(async (request) => {
      const base = k + Math.min(search, 1) / 2; // two searches a move: the position, then the best move against the one played
      search += 1;
      const until = request.until && ((view) => {
        step(base + 0.5 * Math.min(1, 1.35 ** (view.depth - depth))); // each iteration costs about a third more than the last
        return request.until(view);
      });
      return withLines(await analyse({ ...request, until, signal }));
    }, { multipv: 1, limit: { depth, maxDepth: depth } }); // one line: only the best move is wanted, the pair search does the comparing
    const grade = await grader.grade(record.fen, record.move);
    if (grade) {
      again.set(record.ply, regrade(record, grade, g.engine));
      evals.set(record.ply, grade.eval);
    } else { // the engine had no answer: a mistake that cannot be confirmed is not reported
      again.set(record.ply, { record: { ...record, severity: null, best_line: [], reply_line: [] }, gap: null, exact: null });
    }
    step(k + 1);
  }

  const keep = (x) => { const r = again.get(x.record.ply); return r.gap ? { ...x, record: r.record, gap: r.gap } : null; };
  const gaps = g.gaps.map(keep).filter(Boolean);
  const game = {
    ...g,
    moves: g.moves.map((m) => again.get(m.ply)?.record ?? m),
    gaps,
    scores: g.scores?.map((s, i) => again.get(g.moves[i].ply)?.exact ?? s),
  };
  return { one: { ...one, games: [game], positions: one.positions.map(keep).filter(Boolean) }, dropped: total - gaps.length, evals };
}
