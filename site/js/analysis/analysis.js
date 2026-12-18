// The analysis of one position (#212, story CB-23): the score, the engine's line, the threat
// and the "why?" facts, each delivered to `onUpdate` as soon as it is known. The engine is any
// object with analyse({fen, nodes}) -> Promise<{bestmove, score, mate, ...}>, so the tests drive
// it with a scripted one. Nothing here reads a clock: limits are node counts only.
//
// A run is stale as soon as `isStale()` says so (the person moved on). A stale run asks the
// engine nothing more and ends by throwing an AbortError, which `runAnalysis` swallows.

import { Position, moveFromUci, moveUci, sameMove, WHITE } from '../gaps/board.js';
import { gameOverEvaluation, makeEvaluation } from '../gaps/analyse.js';
import { Line, moveFacts, exchangeGain, motifAfter, sanOf } from '../gaps/facts.js';
import { passFen, describeFacts, expectedOf, moveValue, bestVerdict, isRealThreat, threatText } from './helpers.js';
import { STEPS, SIDE_STEP } from './depth.js';

export const NODES = STEPS[0];
export const LINE_PLIES = 4; // the engine's line: its move and four replies, cut from Stockfish's own line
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

  analyse({ fen, nodes, multipv = 1, signal }) {
    if (signal?.aborted) return Promise.reject(abort());
    const key = `${nodes}|${multipv}|${fen}`;
    let entry = this.cache.get(key);
    if (!entry) {
      if (this.cache.size >= this.limit) this.cache.delete(this.cache.keys().next().value);
      const control = new AbortController();
      entry = { control, users: 0, done: false, promise: this.engine.analyse({ fen, nodes, multipv, signal: control.signal }) };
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
async function lookup(engine, fen, nodes, multipv) {
  const board = Position.fromFen(fen);
  const name = typeof engine.engine === 'string' ? engine.engine : 'Stockfish';
  const done = gameOverEvaluation(board, name);
  if (done !== null) return { board, evaluation: done, line: [], moves: [], depth: 0 };
  const r = await engine.analyse({ fen, nodes, multipv });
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
 *   steps: the node limits to search at, in order (STEPS); each is a fresh search that replaces the last answer.
 *          `nodes` alone means one step. The threat and the "why" are searched once, at the second step
 *          (the first when there is only one), so they are ready soon and agree with the score beside them.
 *   signal: an AbortSignal that stops the search in progress when the person moves on
 * Updates, in order:
 *   {type: 'best', score, best, line, text, depth, moves, step, steps, final}   the score and the engine's lines, once per step
 *   {type: 'threat', ...}                                what the other side would do on a pass
 *   {type: 'why', ...}                                   the move played against the engine's
 * Returns when all are delivered. Errors from the engine reach `onUpdate({type: 'error', message})`.
 */
export async function runAnalysis({ engine, fen, previous = null, isStale = () => false, onUpdate, nodes = null, steps = null, lineNodes = null, signal }) {
  const plan = steps ?? (nodes ? [nodes] : STEPS);
  const sideStep = Math.min(SIDE_STEP, plan.length - 1);
  const guarded = {
    analyse: (request) => {
      if (isStale()) throw abort();
      return engine.analyse({ ...request, signal });
    },
  };
  const emit = (update) => { if (!isStale()) onUpdate(update); };
  try {
    for (let i = 0; i < plan.length; i += 1) {
      const here = await lookup(guarded, fen, plan[i], MULTIPV);
      const board = here.board;
      const score = scoreOf(here.evaluation);
      emit({
        type: 'best', fen, score, over: board.isGameOver(), checkmate: board.isCheckmate(), turn: board.turn,
        verdict: bestVerdict(here.moves), best: here.line[0] ?? null, bestSan: here.line.length ? Line.fromUcis(board, here.line).sans[0] : null,
        line: here.line, text: here.line.length ? numberedLine(board, here.line) : '', nodes: here.evaluation.nodes,
        limit: plan[i], depth: here.depth, moves: here.moves, step: i, steps: plan.length, final: i === plan.length - 1 || board.isGameOver(),
      });
      const over = board.isGameOver(); // a finished game has nothing deeper to find
      if (i === sideStep || over) {
        // The pass search gets the same node budget as the position itself, so the two scores are comparable.
        emit(await threatOf(guarded, board, here, lineNodes ?? plan[i]));
        if (previous) emit(await whyOf(guarded, here, previous, plan[i]));
      }
      if (over) break;
    }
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
async function threatOf(engine, board, here, nodes) {
  const out = { type: 'threat', available: false, facts: [] };
  const fen = passFen(board.fen());
  if (fen === null) return out; // in check, or the game is over: there is no pass to compare with
  const turned = Position.fromFen(fen);
  const there = await lookup(engine, fen, nodes, 1);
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

/** The move played against the engine's choice in the position it was played from. */
async function whyOf(engine, here, previous, nodes) {
  const before = await lookup(engine, previous.fen, nodes, MULTIPV);
  const move = moveFromUci(previous.move);
  const mover = before.board.turn;
  const playedSan = before.board.san(move);
  const out = {
    type: 'why', playedSan, mover, played: previous.move, best: before.evaluation.best,
    before: scoreOf(before.evaluation), after: scoreOf(here.evaluation),
    expectedBefore: expectedOf(scoreOf(before.evaluation), mover), expectedAfter: expectedOf(scoreOf(here.evaluation), mover),
    firstChoice: false, playedFacts: [], betterFacts: [], bestSan: null, bestText: '', replyText: '',
  };
  if (!before.evaluation.best) return out;
  const bestMove = moveFromUci(before.evaluation.best);
  out.bestSan = before.board.san(bestMove);
  if (sameMove(bestMove, move)) { out.firstChoice = true; out.bestText = numberedLine(before.board, before.line); return out; }
  const reply = here.board.isGameOver() ? [] : here.line;
  const [playedFacts, betterFacts] = moveFacts(before.board, move, before.evaluation, here.evaluation, before.line, reply);
  out.playedFacts = playedFacts.map((f) => f.public());
  out.betterFacts = betterFacts.map((f) => f.public());
  out.playedSentences = describeFacts(out.playedFacts);
  out.betterSentences = describeFacts(out.betterFacts);
  out.bestText = numberedLine(before.board, before.line);
  out.replyText = reply.length ? numberedLine(here.board, reply) : '';
  return out;
}
