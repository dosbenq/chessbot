// The analysis of one position (#212, story CB-23): the score, the engine's line, the threat
// and the "why?" facts, each delivered to `onUpdate` as soon as it is known. The engine is any
// object with analyse({fen, nodes}) -> Promise<{bestmove, score, mate, ...}>, so the tests drive
// it with a scripted one. Nothing here reads a clock: limits are node counts only.
//
// A run is stale as soon as `isStale()` says so (the person moved on). A stale run asks the
// engine nothing more and ends by throwing an AbortError, which `runAnalysis` swallows.

import { Position, moveFromUci, moveUci, sameMove } from '../gaps/board.js';
import { EngineAnalyzer, spellLine } from '../gaps/analyse.js';
import { Line, moveFacts, threats, withTurn, exchangeGain, motifAfter, sanOf } from '../gaps/facts.js';
import { passFen, describeFacts, expectedOf } from './helpers.js';

export const NODES = 100000;
export const LINE_NODES = 20000;
export const LINE_PLIES = 4; // the engine's move and four replies

const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** Remembers answers, so stepping back to a position costs nothing (same position and nodes give the same answer). */
export class CachedEngine {
  constructor(engine, limit = 400) {
    this.engine = engine;
    this.limit = limit;
    this.cache = new Map();
  }

  analyse({ fen, nodes }) {
    const key = `${nodes}|${fen}`;
    if (!this.cache.has(key)) {
      if (this.cache.size >= this.limit) this.cache.delete(this.cache.keys().next().value);
      const p = this.engine.analyse({ fen, nodes });
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
    }
    return this.cache.get(key);
  }
}

/** The engine's answer for the position: the score from white's side, the best move and its line. */
async function lookup(analyzer, fen, lineNodes) {
  const board = Position.fromFen(fen);
  const evaluation = await analyzer.evaluate(board);
  let line = [];
  if (evaluation.best) line = await spellLine(analyzer, board, evaluation.best, LINE_PLIES, lineNodes);
  return { board, evaluation, line };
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
 * runAnalysis({engine, fen, previous, isStale, onUpdate, nodes, lineNodes})
 *   previous: {fen, move} the position before the last move and the move (UCI), or null
 * Updates, in order:
 *   {type: 'best', score, best, line, text, depth?}      the score and the engine's line
 *   {type: 'threat', ...}                                what the other side would do on a pass
 *   {type: 'why', ...}                                   the move played against the engine's
 * Returns when all are delivered. Errors from the engine reach `onUpdate({type: 'error', message})`.
 */
export async function runAnalysis({ engine, fen, previous = null, isStale = () => false, onUpdate, nodes = NODES, lineNodes = LINE_NODES }) {
  const guarded = {
    analyse: (request) => {
      if (isStale()) throw abort();
      return engine.analyse(request);
    },
  };
  const analyzer = new EngineAnalyzer(guarded, nodes, 'the compiled core in your browser');
  const emit = (update) => { if (!isStale()) onUpdate(update); };
  try {
    const here = await lookup(analyzer, fen, lineNodes);
    const board = here.board;
    const score = scoreOf(here.evaluation);
    emit({
      type: 'best', fen, score, over: board.isGameOver(), checkmate: board.isCheckmate(), turn: board.turn,
      best: here.line[0] ?? null, bestSan: here.line.length ? Line.fromUcis(board, here.line).sans[0] : null,
      line: here.line, text: here.line.length ? numberedLine(board, here.line) : '', nodes: here.evaluation.nodes,
    });
    emit(await threatOf(analyzer, board, here));
    if (previous) emit(await whyOf(analyzer, here, previous, lineNodes));
  } catch (error) {
    if (error?.name === 'AbortError') return;
    emit({ type: 'error', message: String(error?.message ?? error) });
  }
}

/** The null-move idea: what would the other side do if it were their move? Only checked facts are reported. */
async function threatOf(analyzer, board, here) {
  const out = { type: 'threat', available: false, facts: [], reason: null };
  const fen = passFen(board.fen());
  if (fen === null) {
    out.reason = board.isGameOver() ? 'The game is over.' : 'You are in check, so there is no pass to compare with.';
    return out;
  }
  const turned = Position.fromFen(fen);
  const there = await lookup(analyzer, fen, LINE_NODES);
  const best = there.evaluation.best;
  if (!best) { out.reason = 'The other side has no move.'; return out; }
  const move = moveFromUci(best);
  const attacker = turned.turn;
  const facts = [];
  const san = turned.san(move);
  const mate = there.evaluation.mate; // from white's side
  if (mate !== null && mate !== 0 && (mate > 0) === attacker) facts.push({ kind: 'forces_mate', side: 'threat', in: Math.abs(mate) });
  const gain = turned.isCapture(move) ? exchangeGain(turned, move) : 0;
  if (gain > 0) facts.push({ kind: 'wins_material', side: 'threat', gain, takes: moveUci(move).slice(2, 4), taken: describeVictim(turned, move) });
  for (const fact of motifAfter(turned, move, 'threat')) facts.push(fact.public());
  // What the pass would put in danger: pieces of the side to move that the other side could win.
  const danger = [...threats(turned, !attacker)].map(([sq, loss]) => ({ sq, loss })).sort((a, b) => b.loss - a.loss);
  const line = there.line;
  Object.assign(out, {
    available: true, attacker, best, san: sanOf(turned, move), moveSan: san, line,
    text: numberedLine(turned, line), score: scoreOf(there.evaluation), facts,
    danger: danger.length, sentences: describeFacts(facts),
    // how much the pass would be worth to the other side, as an expected score for them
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
async function whyOf(analyzer, here, previous, lineNodes) {
  const before = await lookup(analyzer, previous.fen, lineNodes);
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
