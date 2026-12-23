// What our engine says about a position, computed in the browser when the page runs (#241).
//
// Nothing here is shipped: the best line and the explanation are searched at a node limit (never
// time) for the position in front of the player, and the sentence comes from the checked facts of
// ../gaps (classify.js and facts.js), the same ones the report uses. ``engine`` is anything with
// analyse({fen, nodes}) -> {bestmove, score, mate, pv, nodes}.

import { EngineAnalyzer, MoveRecord, spellLine, expectedFor, severity, endgameGuard } from '../gaps/analyse.js';
import { Position, moveFromUci, moveUci } from '../gaps/board.js';
import { classifyMove } from '../gaps/classify.js';

/** Nodes per search. Fixed, so the answer is the same on every machine. */
export const NODES = 20000;
/** Moves after the first one in a spelled-out line (the line is this many plies longer than one move). */
export const LINE_PLIES = 5;

/**
 * The engine's best line from ``fen``: {best, line: [uci...]} or null when the game is over there.
 * The first move comes from a search of the position, each next one from a search of the position before it.
 */
export async function bestLine(engine, fen, { nodes = NODES, plies = LINE_PLIES } = {}) {
  const analyzer = new EngineAnalyzer(engine, nodes);
  const board = Position.fromFen(fen);
  const root = await analyzer.evaluate(board);
  if (!root.best) return null;
  const line = await spellLine(analyzer, board, root.best, plies, nodes);
  return { best: root.best, line, nodes, evaluation: root };
}

/**
 * Why a move cost something, from the facts: {reason, label, best, line, drop, weak} for ``played`` (UCI) in ``fen``
 * (``weak``: the drop is below the mistake threshold, so ``reason`` is null),
 * or null when it is the engine's own move. ``reason`` is a sentence the checked facts support.
 * ``info`` is {san, ply, move_number} for the record.
 */
export async function explainMove(engine, { fen, played, san, ply, moveNumber }, { nodes = NODES, plies = LINE_PLIES } = {}) {
  const analyzer = new EngineAnalyzer(engine, nodes);
  const board = Position.fromFen(fen);
  const before = await analyzer.evaluate(board);
  if (!before.best || before.best === played) return null;
  const move = moveFromUci(played);
  const afterBoard = board.pushed(move);
  const after = await analyzer.evaluate(afterBoard);
  const line = await spellLine(analyzer, board, before.best, plies, nodes);
  const reply = after.best && !afterBoard.isGameOver() ? await spellLine(analyzer, afterBoard, after.best, 3, nodes) : [];
  const mover = board.turn;
  const eBefore = expectedFor(before, mover);
  const eAfter = expectedFor(after, mover);
  const drop = Math.max(0, eBefore - eAfter);
  const guarded = endgameGuard(board) || endgameGuard(afterBoard);
  const sev = severity(drop, guarded);
  // The search here finds little or no difference: no classifier reason is forced for the move.
  if (!sev) return { reason: null, label: null, best: before.best, line, drop, weak: true, before: eBefore, after: eAfter };
  const record = new MoveRecord({
    ply, moveNumber, color: mover, fen, move: moveUci(move), san, before, after,
    expectedBefore: eBefore, expectedAfter: eAfter, drop, severity: sev, endgameGuard: guarded,
    bestLine: line, replyLine: reply,
  });
  const gap = classifyMove(record);
  return { reason: gap.reason, label: gap.label, best: before.best, line, drop, weak: false, before: eBefore, after: eAfter };
}
