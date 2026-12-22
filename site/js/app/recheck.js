// The second look (GF-2, #356): every move the first pass flagged is searched again at depth 18 before it
// counts as a mistake, and dropped when it no longer costs enough.
//
// The first pass (12,000 nodes a position, about depth 10) is quick and sometimes wrong. Here the move played is
// compared with the best move inside one search of just those two, at a fixed depth of 18: the pair search of the
// site's one grading rule (engine/grade.js; the pages go deeper when a class is close, here the depth is the same for
// every move, so the same games always cost and give the same). What counts as a mistake stays the report's own
// definition (gaps/analyse.js): the same 400-point curve, the same thresholds, the same endgame guard. A move that
// still qualifies gets the deeper scores and lines and is labelled again from them; one that does not becomes an
// ordinary move with the deeper scores.
//
// The best move to compare with is the first pass's, which saves a search of the whole position: a move that loses
// clearly to any legal move is a mistake, whichever move is the very best. Only when that comparison is not clearly a
// mistake (within CLEAR of the threshold, or under it) could another best move change the verdict. Then the position
// is searched to SCOUT_DEPTH for the engine's choice there, and a new choice gets its own comparison at depth 18,
// which decides. No verdict ever rests on less than depth 18.
//
// It works on one analysed game at a time (the output of analyseGames for one PGN). The searches of its moves are
// asked for all at once; `analyse` decides how many run together. The limit is a depth, never time.
// No DOM, no storage, no clock.

import { createGrader, gradeFromPair } from '../engine/grade.js';
import { MoveRecord, makeEvaluation, expectedFor, severity, LINE_PLIES, MISTAKE, GUARDED_MISTAKE } from '../gaps/analyse.js';
import { classifyMove } from '../gaps/classify.js';
import { WHITE, BLACK } from '../gaps/board.js';
import { RECHECK_DEPTH } from './depth.js';

/** A move that costs this much more than the threshold (expected points) is a mistake whatever the very best move is. */
export const CLEAR = 0.03;
/** How deep the whole position is searched for another best move, when the first comparison is not clear. */
export const SCOUT_DEPTH = 14;

const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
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

/** The loss of a grade on the report's curve. */
function dropOf(grade, color) {
  const at = (e) => expectedFor(evaluationOf(e, color, { engine: '', pv: [] }), color);
  return Math.max(0, at(grade.bestEval) - at(grade.eval));
}

/**
 * The depth-18 grade of one flagged move (the shape of grade.js), or null when the engine has no answer.
 * `onStep(fraction)` follows the iterations; it only grows, and a move that needs no more searches ends early.
 */
async function lookAgain(record, { analyse, depth, signal, onStep }) {
  const { fen, move } = record;
  // the first comparison is nearly all of the work; the searches after it, when there are any, share the rest
  let base = 0;
  let share = 0.8;
  const ask = async (request) => {
    if (signal?.aborted) throw aborted();
    const from = base;
    const width = share;
    const answer = withLines(await analyse({
      ...request, signal,
      until: (view) => {
        onStep(from + width * Math.min(1, 1.35 ** (view.depth - request.depth))); // each iteration costs about a third more than the last
        return request.until ? request.until(view) : false;
      },
    }));
    base = from + width;
    share = (1 - base) / 2;
    return answer;
  };
  const against = async (best) => gradeFromPair((await ask({ fen, depth, multipv: 2, searchmoves: [best, move] }))?.lines, best, move, { depth });
  // An engine that does not know `searchmoves`, or a record without a best move: the shared grader, which copes with both.
  const whole = () => createGrader(ask, { multipv: 1, limit: { depth, maxDepth: depth } }).grade(fen, move);

  if (!record.best || record.best === move) return whole();
  const first = await against(record.best);
  if (!first) return whole();
  const color = record.color === 'white' ? WHITE : BLACK;
  if (dropOf(first, color) >= (record.endgame_guard ? GUARDED_MISTAKE : MISTAKE) + CLEAR) return first;
  const choice = (await ask({ fen, depth: Math.min(SCOUT_DEPTH, depth), multipv: 1 }))?.lines?.[0]?.pv?.[0];
  if (!choice || choice === record.best || choice === move) return first;
  return (await against(choice)) ?? first;
}

/**
 * Look again at every flagged move of one analysed game.
 * @param {object} one  analyseGames() of a single game: {games: [g], positions, ...}; not changed
 * @param {object} o
 * @param {(request: object) => Promise<object>} o.analyse  StockfishEngine.analyse, or anything that takes its requests.
 *   Called for several moves at once: one engine queues them, a pool runs them side by side.
 * @param {number} [o.depth]
 * @param {AbortSignal} [o.signal]
 * @param {(at: {done: number, total: number, ply: number}) => void} [o.onStep]  `done` moves of `total`, fractional
 *   while searches deepen (a share for each finished iteration)
 * @returns {Promise<{one: object, dropped: number, evals: Map<number, {score, mate}>}>}  the same shape with the
 *   deeper answers; `evals` has the score after each move looked at, by ply, from the mover's side
 */
export async function recheckGame(one, { analyse, depth = RECHECK_DEPTH, signal, onStep = () => {} } = {}) {
  const g = one.games[0];
  const total = g?.gaps.length ?? 0;
  const evals = new Map();
  if (!total) return { one, dropped: 0, evals };
  if (signal?.aborted) throw aborted();

  const again = new Map(); // ply -> regrade()
  const parts = new Array(total).fill(0);
  await Promise.all(g.gaps.map(async ({ record }, k) => {
    const step = (part) => {
      parts[k] = Math.max(parts[k], part);
      onStep({ done: Math.min(total, parts.reduce((a, b) => a + b, 0)), total, ply: record.ply });
    };
    step(0);
    const grade = await lookAgain(record, { analyse, depth, signal, onStep: step });
    if (grade) {
      again.set(record.ply, regrade(record, grade, g.engine));
      evals.set(record.ply, grade.eval);
    } else { // the engine had no answer: a mistake that cannot be confirmed is not reported
      again.set(record.ply, { record: { ...record, severity: null, best_line: [], reply_line: [] }, gap: null, exact: null });
    }
    step(1);
  }));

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
