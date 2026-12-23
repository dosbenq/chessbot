// The analysis of one position (#212, story CB-23): the score, the engine's line, the threat
// and the "why?" facts, each delivered to `onUpdate` as soon as it is known. The engine is any
// object with analyse({fen, nodes}) -> Promise<{bestmove, score, mate, ...}>, so the tests drive
// it with a scripted one. Nothing here reads a clock: limits are node counts or depths only.
//
// The "why" grades the move played by the shared rule (../engine/grade.js, #347): like with like, inside one
// search of the position before the move, at depth 18 and deeper when it is close. The page offers its own
// deep searches to the grader, so the move the Engine card suggested is graded by the search that suggested
// it: the engine's first choice is always "best", a tie with it never worse than "excellent".
//
// A run is stale as soon as `isStale()` says so (the person moved on). A stale run asks the
// engine nothing more and ends by throwing an AbortError, which `runAnalysis` swallows.

import { Position, moveFromUci, moveUci, sameMove, WHITE } from '../gaps/board.js';
import { gameOverEvaluation, makeEvaluation } from '../gaps/analyse.js';
import { Line, moveFacts, exchangeGain, motifAfter, sanOf } from '../gaps/facts.js';
import { passFen, describeFacts, expectedOf, moveValue, bestVerdict, isRealThreat, threatText } from './helpers.js';
import { STEPS, SIDE_STEP } from './depth.js';
import { createGrader } from '../engine/grade.js';
import { expectedPoints } from '../engine/score.js';

export const NODES = STEPS[0];
export const LINE_PLIES = 4; // the engine's line: its move and four replies, cut from Stockfish's own line
/** The first depth whose numbers are shown: reached at once, and close to what comes after. */
export const EARLY_DEPTH = 8;
export const MULTIPV = 3; // the lines asked for in the position itself

const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/**
 * Remembers answers, so stepping back to a position costs nothing (same position and nodes give the same answer).
 * A request may carry an AbortSignal: the search is stopped when every request waiting for it has been aborted,
 * so moving on never leaves a long search running for a position nobody looks at any more.
 */
export class CachedEngine {
  constructor(engine, limit = 400) {
    this.engine = engine;
    this.limit = limit;
    this.cache = new Map();
  }

  /**
   * {fen, nodes | depth, multipv, searchmoves, until, signal}: node and depth limits are both passed on (#347).
   * A request with `until` (an adaptive grading search) ends where its own test says, so its answer is not kept
   * here for another request: it goes straight to the engine (the grader remembers its own searches).
   */
  analyse({ fen, nodes, depth, multipv = 1, searchmoves, until, signal }) {
    if (signal?.aborted) return Promise.reject(abort());
    const limits = { ...(nodes !== undefined && nodes !== null ? { nodes } : {}), ...(depth !== undefined && depth !== null ? { depth } : {}) };
    const moves = searchmoves?.length ? { searchmoves } : {};
    if (until) return this.engine.analyse({ fen, ...limits, multipv, ...moves, until, signal });
    const key = `${nodes ?? ''}|${depth ?? ''}|${multipv}|${moves.searchmoves?.join(',') ?? ''}|${fen}`;
    let entry = this.cache.get(key);
    if (!entry) {
      if (this.cache.size >= this.limit) this.cache.delete(this.cache.keys().next().value);
      const control = new AbortController();
      entry = { control, users: 0, done: false, promise: this.engine.analyse({ fen, ...limits, multipv, ...moves, signal: control.signal }) };
      const made = entry;
      made.promise.then(() => { made.done = true; }, () => { if (this.cache.get(key) === made) this.cache.delete(key); });
      this.cache.set(key, entry);
    }
    if (!signal) { entry.users += 1; return entry.promise; } // a caller that cannot stop the search keeps it alive
    entry.users += 1;
    const waiting = entry;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        waiting.users -= 1;
        if (waiting.users <= 0 && !waiting.done) {
          waiting.control.abort();
          if (this.cache.get(key) === waiting) this.cache.delete(key);
        }
        reject(abort());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      waiting.promise.then((value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
        (error) => { signal.removeEventListener('abort', onAbort); reject(error); });
    });
  }
}

/**
 * The engine's answer for the position: its score from white's side, and its best `multipv` moves,
 * each with the line Stockfish gave for it. `moves[0]` is the engine's choice; `line` is its line.
 */
async function lookup(engine, fen, nodes, multipv, { offer = null, onView = null } = {}) {
  const board = Position.fromFen(fen);
  const name = typeof engine.engine === 'string' ? engine.engine : 'Stockfish';
  const done = gameOverEvaluation(board, name);
  if (done !== null) return { board, evaluation: done, line: [], moves: [], depth: 0 };
  const seen = (r) => { offer?.(fen, r); return readAnswer(board, r, name); }; // offered: a move played from these lines is graded by them
  const until = onView && ((v) => {
    if (v.depth >= EARLY_DEPTH) onView(seen({ depth: v.depth, nodes: v.lines[0].nodes, lines: v.lines }));
    return false; // only watching: the node limit ends the search
  });
  return seen(await engine.analyse({ fen, nodes, multipv, ...(until ? { until } : {}) }));
}

/** An engine's answer `r` for `board`, as lookup gives it. */
function readAnswer(board, r, name) {
  const sign = board.turn === WHITE ? 1 : -1; // the engine scores for the side to move
  const lines = r.lines?.length ? r.lines : [{ score: r.score, mate: r.mate, pv: r.pv?.length ? r.pv : (r.bestmove && r.bestmove !== '0000' ? [r.bestmove] : []) }];
  const moves = [];
  const seen = new Set();
  for (const l of lines) {
    if (!l.pv?.length || seen.has(l.pv[0]) || !board.isLegal(moveFromUci(l.pv[0]))) continue;
    seen.add(l.pv[0]); // the same move twice must never reach the page
    const isMate = l.mate !== null && l.mate !== undefined;
    moves.push({
      uci: l.pv[0], san: board.san(moveFromUci(l.pv[0])), line: l.pv.slice(0, LINE_PLIES + 1), pv: l.pv, depth: l.depth ?? r.depth ?? null, value: moveValue(l),
      score: { cp: isMate ? null : sign * l.score, mate: isMate ? sign * l.mate : null },
    });
  }
  const top = moves[0];
  const evaluation = makeEvaluation({ cp: top ? top.score.cp : 0, mate: top ? top.score.mate : null, nodes: r.nodes ?? 0, engine: name, best: top?.uci ?? null, pv: top?.line ?? [] });
  return { board, evaluation, line: top?.line ?? [], moves, depth: r.depth ?? top?.depth ?? null };
}

// A checkmated position has no cp and no mate; it carries the winner ('white' or 'black') instead.
const scoreOf = (evaluation) => (evaluation.winner
  ? { cp: null, mate: null, winner: evaluation.winner }
  : { cp: evaluation.cp, mate: evaluation.mate });

/** The engine's line as notation: "1. e4 e5 2. Nf3", from the position. */
export function numberedLine(board, ucis) {
  return Line.fromUcis(board, ucis).numbered();
}

/**
 * runAnalysis({engine, fen, previous, isStale, onUpdate, nodes, steps, lineNodes, signal})
 *   previous: {fen, move} the position before the last move and the move (UCI), or null
 *   steps: node counts, ascending (STEPS). The position is searched once, to the last of them, and the numbers are
 *          shown as each iteration finishes from EARLY_DEPTH on (#385); `step` says which count it has passed.
 *          `nodes` alone means one step. The threat (at the second count, or the only one) and the "why" are searched
 *          beside it, each on its own, so neither waits for the long search: the engine is a pool (../engine/pool.js).
 *   signal: an AbortSignal that stops the search in progress when the person moves on
 *   grader: the page's grader (createGrader of ../engine/grade.js over the same engine): the "why" grades the move
 *           played with it, and every step's lines are offered to it. Without one, a quick grader at the side
 *           step's node count is used (the tests' scripted engines).
 *   look:   a first-look grader (createLook of ../engine/grade.js, optional): the "why" is told from it at once, as
 *           `provisional`, and again from the grade (#416)
 *   shown:  (fen) => [{uci, depth}] the moves the Engine card showed first (or tied with first) in `fen` (optional):
 *           the "why" says so when a deeper search grades one of them lower
 * Updates, in order:
 *   {type: 'best', score, best, line, text, depth, moves, step, steps, final}   the score and the engine's lines, deeper each time
 *   {type: 'threat', ...}                                what the other side would do on a pass, after the first 'best'
 *   {type: 'why', provisional, ...}                      the move played against the engine's, after the first 'best'
 * Returns when all are delivered. Errors from the engine reach `onUpdate({type: 'error', message})`.
 */
export async function runAnalysis({ engine, fen, previous = null, isStale = () => false, onUpdate, nodes = null, steps = null, lineNodes = null, signal, grader = null, look = null, shown = null }) {
  const plan = steps ?? (nodes ? [nodes] : STEPS);
  const guarded = {
    analyse: (request) => {
      if (isStale()) throw abort();
      return engine.analyse({ ...request, signal });
    },
  };
  const judge = grader ?? createGrader((request) => guarded.analyse(request), { multipv: MULTIPV, limit: { nodes: plan[Math.min(SIDE_STEP, plan.length - 1)] } });
  const offer = (at, r) => judge.offer(at, r);
  const emit = (update) => { if (!isStale()) onUpdate(update); };
  const limit = plan[plan.length - 1];
  const sideNodes = plan[Math.min(SIDE_STEP, plan.length - 1)];

  const waiting = []; // {nodes, resolve}: who waits for an answer of at least that many nodes
  /** The newest answer, once there is one that has gone through `nodes` nodes (or is the last). */
  const reached = (nodes) => new Promise((resolve) => { waiting.push({ nodes, resolve }); });
  const take = (here, final) => {
    const { board, evaluation } = here;
    const nodes = evaluation.nodes ?? 0;
    const step = final ? plan.length - 1 : Math.max(0, plan.filter((n) => nodes >= n).length - 1);
    emit({
      type: 'best', fen, score: scoreOf(evaluation), over: board.isGameOver(), checkmate: board.isCheckmate(), turn: board.turn,
      verdict: bestVerdict(here.moves), best: here.line[0] ?? null, bestSan: here.line.length ? Line.fromUcis(board, here.line).sans[0] : null,
      line: here.line, text: here.line.length ? numberedLine(board, here.line) : '', nodes,
      limit: final ? limit : nodes, depth: here.depth, moves: here.moves, step, steps: plan.length, final,
    });
    for (let i = waiting.length - 1; i >= 0; i -= 1) if (final || nodes >= waiting[i].nodes) waiting.splice(i, 1)[0].resolve(here);
  };
  try {
    const board = Position.fromFen(fen);
    const main = lookup(guarded, fen, limit, MULTIPV, { offer, onView: (here) => { if (!isStale()) take(here, false); } })
      .then((here) => take(here, true));
    // The pass search gets the node count of the answer it is compared with, so the two scores are comparable.
    const threat = threatOf(guarded, board, reached(sideNodes), lineNodes ?? sideNodes).then(emit);
    let graded = false;
    const why = previous ? whyOf(judge, reached(0), previous, { signal, isStale, shown }).then((u) => { graded = true; emit(u); }) : null;
    const first = previous && look
      ? whyOf(look, reached(0), previous, { signal, isStale, shown: null }).then((u) => { if (!graded && u.grade) emit({ ...u, provisional: true }); }, () => {}) // the grade says it if this fails
      : null;
    await Promise.all([main, threat, why, first]);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    emit({ type: 'error', message: String(error?.message ?? error) });
  }
}

/**
 * The null-move idea: what would the other side do if it were their move? It is reported only when
 * that is a real threat (a mate, or a swing of THREAT_CP or more); otherwise `available` is false and
 * the page shows nothing. Only checked facts are reported.
 */
async function threatOf(engine, board, answer, nodes) {
  const out = { type: 'threat', available: false, facts: [] };
  const fen = passFen(board.fen());
  if (fen === null) return out; // in check, or the game is over: there is no pass to compare with
  const turned = Position.fromFen(fen);
  const [there, here] = await Promise.all([lookup(engine, fen, nodes, 1), answer]);
  const best = there.evaluation.best;
  const top = there.moves[0];
  if (!best || !top) return out;
  const attacker = turned.turn;
  const hereTop = here.moves[0];
  if (!hereTop || !isRealThreat({ hereValue: hereTop.value, thereValue: top.value })) return out;
  const move = moveFromUci(best);
  const facts = [];
  const mate = there.evaluation.mate; // from white's side
  const mateIn = mate !== null && mate !== 0 && (mate > 0) === attacker ? Math.abs(mate) : null;
  if (mateIn !== null) facts.push({ kind: 'forces_mate', side: 'threat', in: mateIn });
  const gain = turned.isCapture(move) ? exchangeGain(turned, move) : 0;
  if (gain > 0) facts.push({ kind: 'wins_material', side: 'threat', gain, takes: moveUci(move).slice(2, 4), taken: describeVictim(turned, move) });
  const motifs = motifAfter(turned, move, 'threat').map((fact) => fact.public());
  facts.push(...motifs);
  const moveSan = turned.san(move);
  const swing = (top.value - -hereTop.value) / 100; // in pawns, for the attacker
  Object.assign(out, {
    available: true, attacker, best, san: sanOf(turned, move), moveSan, line: there.line,
    text: numberedLine(turned, there.line), score: scoreOf(there.evaluation), facts,
    sentence: threatText({ attacker, san: moveSan, mateIn, gain, taken: gain > 0 ? describeVictim(turned, move) : null, swing }),
    sentences: describeFacts(motifs),
    worth: expectedOf(scoreOf(there.evaluation), attacker),
    now: expectedOf(scoreOf(here.evaluation), attacker),
  });
  return out;
}

function describeVictim(board, move) {
  const p = board.pieceAt(move.to);
  return p ? ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'][p.type] : 'pawn';
}

/** The engine's score of a grading line (the mover's side) as White's: {cp, mate}. */
const whiteOf = (e, mover) => {
  const sign = mover === WHITE ? 1 : -1;
  return e.mate !== null && e.mate !== undefined ? { cp: null, mate: sign * e.mate } : { cp: sign * (e.score ?? 0), mate: null };
};

/**
 * The move played against the engine's choice in the position it was played from, graded by the shared rule
 * (../engine/grade.js): both moves are scored inside one search of that position, at depth 18 or more (the
 * grader's own limit). `grade` is the grade itself: class, loss, depth, the best line and the move's line.
 */
async function whyOf(grader, answer, previous, { signal, isStale, shown }) {
  if (isStale()) throw abort();
  const board = Position.fromFen(previous.fen);
  const move = moveFromUci(previous.move);
  const mover = board.turn;
  const playedSan = board.san(move);
  const [grade, here] = await Promise.all([grader.grade(previous.fen, previous.move, { signal }), answer]);
  if (isStale()) throw abort();
  const out = {
    type: 'why', playedSan, mover, played: previous.move, best: grade?.best ?? null, grade,
    before: null, after: scoreOf(here.evaluation), expectedBefore: null, expectedAfter: null,
    firstChoice: false, playedFacts: [], betterFacts: [], bestSan: null, bestText: '', replyText: '', shownAt: null,
  };
  if (!grade) return out;
  const before = whiteOf(grade.bestEval, mover);
  // A move that ends the game is scored by the end itself; otherwise by its line in the grading search.
  const after = here.board.isGameOver() ? scoreOf(here.evaluation) : whiteOf(grade.eval, mover);
  // the expected scores are those the grade's loss is measured in (score.js), so the numbers agree with the class
  Object.assign(out, { before, after, expectedBefore: expectedPoints(grade.bestEval), expectedAfter: expectedPoints(grade.eval) });
  const bestMove = moveFromUci(grade.best);
  out.bestSan = board.san(bestMove);
  out.bestText = numberedLine(board, grade.bestLine.slice(0, LINE_PLIES + 1));
  // The Engine card showed this move first (or level with first) at a shallower depth than the grade's.
  const seen = (shown?.(previous.fen) ?? []).filter((m) => m.uci === previous.move && (m.depth ?? 0) < grade.depth);
  if (seen.length && grade.class !== 'best' && grade.class !== 'excellent') out.shownAt = Math.max(...seen.map((m) => m.depth ?? 0));
  if (grade.class === 'best' || sameMove(bestMove, move)) { out.firstChoice = true; return out; }
  const reply = here.board.isGameOver() ? [] : grade.line.slice(1, LINE_PLIES + 2);
  const [playedFacts, betterFacts] = moveFacts(board, move, makeEvaluation(before), makeEvaluation(after), grade.bestLine, reply);
  out.playedFacts = playedFacts.map((f) => f.public());
  out.betterFacts = betterFacts.map((f) => f.public());
  out.playedSentences = describeFacts(out.playedFacts);
  out.betterSentences = describeFacts(out.betterFacts);
  out.replyText = reply.length ? numberedLine(here.board, reply) : '';
  return out;
}
