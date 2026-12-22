// The coach's word after each move (#332): one calm line (best, good, inaccuracy, mistake, blunder) and a
// "Why?" with the reasons. Pure: the engine's views of the position before and after the move go in, and the
// move's grade by the shared rule (../engine/grade.js, #347) when the page has it.
//
//   moveComment({ fen, uci, before, after, graded })
//     -> { grade, san, text, why: [sentence], mood, takeBack, bestSan, bestUci }   or null
//
// The grade comes from the drop in expected score, with the gap finder's own thresholds (0.07 an
// inaccuracy, 0.15 a mistake, 0.30 a blunder; analysis/helpers.js dropWords), raised where the game is
// already decided and that drop says too little: by the swing in pawns, by the material a reason says is
// lost, for allowing mate, and for missing a mate (SWING_FLOORS, LOSS_FLOORS). The reasons are the gap
// finder's facts about the move (../gaps/facts.js moveFacts, checked against the engine's reply line and
// score), the engine's preferred move and its facts, and the numbers. Nothing else is said.
//
// With a grade, the best move and the move played are scored like with like, inside one search of the position
// before the move (the grade's), not against a separate search of the position after it: the engine's first
// choice is "best", and a move the shared rule calls best or excellent (a tie within the engine's noise) is never
// worse than "good" here, whatever the floors below say.
//
// With `scores: false` (find the move, #405) no evaluation is quoted: where the numbers stood, the reason stands.

import { Position, WHITE, moveFromUci, parseSquare } from '../gaps/board.js';
import { moveFacts, exchangeGain } from '../gaps/facts.js';
import { expectedOf, describeFacts } from '../analysis/helpers.js';
import { evalText } from '../analysis/depth.js';
import { terminalScore } from '../puzzles/evalbar.js';
import { spellLine } from '../replay/session.js';
import { numberLine } from '../replay/explore.js';
import { whyGood, whyWrong } from '../replay/why.js';
import { evaluationOf, lineTakes } from './guide.js';

export const GRADES = Object.freeze(['best', 'good', 'inaccuracy', 'mistake', 'blunder']);
/** Drops in expected score, the gap finder's thresholds. */
export const INACCURACY = 0.07;
export const MISTAKE = 0.15;
export const BLUNDER = 0.30;
/** Plies of the engine's answer quoted in the reasons. */
export const REPLY_PLIES = 4;

export function gradeOf(drop) {
  if (drop >= BLUNDER) return 'blunder';
  if (drop >= MISTAKE) return 'mistake';
  if (drop >= INACCURACY) return 'inaccuracy';
  return 'good';
}

/**
 * The expected score saturates once a game is decided (-4 and -10 are both "lost"), so a move that throws
 * away a rook in a lost position would read as an inaccuracy. These floors keep the grade honest there:
 * a swing in the engine's score (not a mate) of SWING_FLOORS[grade] centipawns or more is at least that grade,
 */
export const SWING_FLOORS = Object.freeze({ inaccuracy: 150, mistake: 300, blunder: 500 });
/** ... and a reason that loses LOSS_FLOORS[g] pawns of material or more is at least that grade. */
export const LOSS_FLOORS = Object.freeze({ mistake: 3, blunder: 5 });
/** Centipawns (the mover's side) above which the mover is still winning after the move: floors stop at "inaccuracy". */
export const STILL_WINNING = 500;

const RANK = { best: 0, good: 1, inaccuracy: 2, mistake: 3, blunder: 4 };
const atLeast = (grade, floor) => (RANK[floor] > RANK[grade] ? floor : grade);

/** The score as centipawns for `color` when it is not a mate, else null. */
function cpFor(score, color) {
  if (!score || score.winner || (score.mate !== null && score.mate !== undefined)) return null;
  return color === WHITE ? score.cp : -score.cp;
}

/** Mate in N for `color` (N > 0) in a score, else null. */
function mateFor(score, color) {
  if (!score || score.winner || score.mate === null || score.mate === undefined || score.mate === 0) return null;
  return (score.mate > 0) === (color === WHITE) ? Math.abs(score.mate) : null;
}

/**
 * Was the capture that a loses_material fact names there after the engine's own move too? Then it is not
 * why the move is worse, and it is not blamed on the move. Only a capture that is the very next move is
 * checked (the move must be legal right after the engine's choice and still win material).
 */
function alsoAfterBest(board, bestMove, afterFen, replyLine, fact) {
  if (!bestMove || !board.isLegal(bestMove)) return false;
  const sq = parseSquare(fact.square);
  let b = Position.fromFen(afterFen);
  const first = replyLine[0];
  if (!first) return false;
  let m;
  try { m = moveFromUci(first); } catch { return false; }
  if (!b.isLegal(m) || !b.isCapture(m) || m.to !== sq) return false;
  b = board.pushed(bestMove);
  return b.isLegal(m) && b.isCapture(m) && exchangeGain(b, m) >= 1;
}

/** A loses_material fact kept only when the reply wins material by exchange; else "later in the engine's line". */
export function gateLoss(afterBoard, replyLine, fact) {
  let reply = null;
  try { reply = replyLine[0] ? moveFromUci(replyLine[0]) : null; } catch { reply = null; }
  const gain = reply && afterBoard.isLegal(reply) && afterBoard.isCapture(reply) && reply.to === parseSquare(fact.square)
    ? exchangeGain(afterBoard, reply) : 0;
  return gain > 0 ? fact : { kind: 'loses_late', loss: fact.loss };
}

const LABEL = { inaccuracy: 'an inaccuracy', mistake: 'a mistake', blunder: 'a blunder' };

/** The short reason of a weak move from its facts (they begin with "It"): "it lets ...Qxb2 win the pawn on b2". */
function shortReason(f) {
  switch (f.kind) {
    case 'allows_mate': return `it allows mate in ${f.in}`;
    case 'loses_material': return `it lets ${f.by} win the ${f.piece} on ${f.square}`;
    case 'fork': return `it allows ${f.by}, a fork`;
    case 'pin': return `it allows ${f.by}, a pin`;
    case 'skewer': return `it allows ${f.by}, a skewer`;
    case 'discovered': return `it allows ${f.by}, a discovered attack`;
    case 'allows_promotion': return `it allows ${f.by}, and a pawn promotes`;
    default: return null;
  }
}

/**
 * @param {object} o
 * @param {string} o.fen     the position before the move
 * @param {string} o.uci     the move
 * @param {object} o.before  the engine's view of `fen` (engine.js): its best line first
 * @param {object} [o.after] the engine's view after the move (not needed when the game is over after it)
 * @param {object} [o.graded] the move's grade by the shared rule (../engine/grade.js): its best move, scores and lines
 * @param {boolean} [o.scores] false: no evaluation in the words, only reasons
 */
export function moveComment({ fen, uci, before, after = null, graded = null, scores = true }) {
  const board = Position.fromFen(fen);
  let move;
  try { move = moveFromUci(uci); } catch { return null; }
  if (!board.isLegal(move)) return null;
  const mover = board.turn;
  const san = board.san(move);
  const afterBoard = board.pushed(move);
  const afterFen = afterBoard.fen();
  if (afterBoard.isCheckmate()) return { grade: 'best', san, text: `${san} is checkmate.`, why: [], mood: 'cheer', takeBack: false, bestSan: san, bestUci: uci };
  const white = (e) => (mover === WHITE ? { cp: e.score, mate: e.mate } : { cp: e.score === null ? null : -e.score, mate: e.mate === null ? null : -e.mate });
  const best = graded ? { ucis: graded.bestLine, score: white(graded.bestEval) } : before?.lines?.[0];
  const afterScore = graded ? (terminalScore(afterFen) ?? white(graded.eval)) : (terminalScore(afterFen) ?? after?.lines?.[0]?.score ?? null);
  if (!best?.score || !afterScore) return null;
  const bestUci = best.ucis[0];
  const bestMove = moveFromUci(bestUci);
  const bestSan = board.isLegal(bestMove) ? board.san(bestMove) : null;
  const eBest = expectedOf(best.score, mover);
  const eAfter = expectedOf(afterScore, mover);
  const drop = Math.max(0, eBest - eAfter);
  const numbers = `${evalText(best.score)} with the best move, ${evalText(afterScore)} after ${san}`;
  /** A White's side score as {cp, mate} for the mover, for the reasons of ../replay/why.js. */
  const own = (s) => ({ cp: cpFor(s, mover) ?? 0, mate: s.mate ? (mover === WHITE ? s.mate : -s.mate) : null });
  const reasonFor = () => whyGood({ fen, line: [uci, ...(uci === bestUci ? best.ucis.slice(1) : replyLineOf())], ev: own(afterScore), best: uci === bestUci });
  const replyLineOf = () => (graded ? graded.line.slice(1) : null) ?? after?.lines?.[0]?.ucis ?? [];
  if (!scores && (uci === bestUci || graded?.class === 'best')) {
    return { grade: 'best', san, text: `${san} is the best move here.`, why: [reasonFor()].filter(Boolean), mood: 'cheer', takeBack: false, bestSan, bestUci, drop: 0 };
  }
  if (uci === bestUci || graded?.class === 'best') {
    return { grade: 'best', san, text: `${san} is the engine's choice here.`, why: [`The engine rates it ${evalText(best.score)}.`], mood: 'cheer', takeBack: false, bestSan, bestUci, drop: 0 };
  }
  // the shared rule's tie with the best move (within the engine's noise) is never worse than "good"
  const tie = graded?.class === 'excellent';
  let grade = tie ? 'good' : gradeOf(drop);
  const replyLine = replyLineOf();
  const [played, better] = moveFacts(board, move, evaluationOf(best.score), evaluationOf(afterScore), best.ucis, replyLine);
  const playedPub = played.map((f) => f.public())
    // A capture that the engine's own move allows as well is not this move's fault.
    .filter((f) => !(f.kind === 'loses_material' && alsoAfterBest(board, bestSan ? bestMove : null, afterFen, replyLine, f)))
    // A pin is named only when the engine's answer goes on to take the pinned piece or the one behind it.
    .filter((f) => f.kind !== 'pin' || lineTakes(afterFen, replyLine, [f.pinned, f.behind], !mover))
    // "It lets X win the piece" only when the engine's very next move is a capture that wins material by
    // exchange on the board (as analysis/explain.js factsOfMove does). Nxd4 exd4 is a trade, and Nxe5 fxe5
    // gives a knight for a pawn: material that changes hands further down the engine's line is worded as
    // what happens "later in the engine's line", never as the reply winning the piece.
    .map((f) => (f.kind === 'loses_material' ? gateLoss(afterBoard, replyLine, f) : f));
  const why = [];
  // Floors for a decided game, where the expected score hardly moves.
  const bestCp = cpFor(best.score, mover);
  const afterCp = cpFor(afterScore, mover);
  // A side that is still winning clearly after the move (STILL_WINNING) gets no more than an inaccuracy
  // from these floors: +20 to +13 is a weaker move, not a blunder.
  const stillWinning = afterCp !== null ? afterCp >= STILL_WINNING : mateFor(afterScore, mover) !== null;
  const floors = (gs) => (tie ? [] : gs.filter((g) => g === 'inaccuracy' || !stillWinning));
  if (bestCp !== null && afterCp !== null) {
    const swing = bestCp - afterCp;
    for (const g of floors(['inaccuracy', 'mistake', 'blunder'])) if (swing >= SWING_FLOORS[g]) grade = atLeast(grade, g);
  }
  const lost = playedPub.find((f) => f.kind === 'loses_material' || f.kind === 'loses_late');
  if (lost) for (const g of floors(['mistake', 'blunder'])) if (lost.loss >= LOSS_FLOORS[g]) grade = atLeast(grade, g);
  const bestMate = mateFor(best.score, mover);
  const afterMate = mateFor(afterScore, mover);
  if (!tie && playedPub.some((f) => f.kind === 'allows_mate') && mateFor(best.score, !mover) === null) grade = atLeast(grade, 'blunder');
  // A mate thrown away: not "close to the best", however won the position still is.
  const missedMate = bestMate !== null && afterMate === null;
  if (missedMate && !tie) grade = atLeast(grade, 'mistake');
  if (grade === 'good') {
    if (!scores) why.push(...[bestMate !== null && afterMate !== null ? 'It still mates.' : null, reasonFor()].filter(Boolean));
    else if (bestMate !== null) why.push(`It still mates: ${numbers}.`);
    else why.push(`It keeps close to the best: ${numbers}.`);
    if (bestSan) why.push(`The engine's first choice was ${bestSan}.`);
    return { grade, san, text: `${san} is a good move.`, why, mood: 'cheer', takeBack: false, bestSan, bestUci, drop };
  }
  const reasonFact = playedPub.find((f) => shortReason(f));
  const reason = reasonFact ? shortReason(reasonFact) : (missedMate ? `it misses mate in ${bestMate}` : null);
  // The sentence the numbers give way to: what the board and the engine's answer show.
  const shown = reason || scores ? '' : whyWrong({ fen, uci, line: [uci, ...replyLine], ev: own(afterScore), bestLine: best.ucis, evBest: own(best.score) });
  const text = reason ? `${san} is ${LABEL[grade]}: ${reason}.` : scores ? `${san} is ${LABEL[grade]}: ${numbers}.` : `${san} is ${LABEL[grade]}. ${shown}`.trim();
  why.push(...describeFacts(playedPub.filter((f) => f !== reasonFact)));
  const replies = spellLine(afterFen, replyLine.slice(0, REPLY_PLIES));
  if (replies.length && !/what follows/.test(shown)) why.push(`The engine's answer: ${numberLine(afterFen, replies).map((s) => s.label).join(' ')}.`);
  if (bestSan) {
    const betterText = scores ? describeFacts(better.map((f) => f.public())).join(' ') : whyGood({ fen, line: best.ucis, ev: own(best.score) });
    why.push(!scores && betterText ? `Better: ${betterText}` : `Better was ${bestSan}.${betterText ? ` ${betterText}` : ''}`);
  }
  if (scores) why.push(`Scores (White's side): ${numbers}.`);
  return { grade, san, text, why, mood: grade === 'inaccuracy' ? 'talk' : 'warn', takeBack: grade !== 'inaccuracy', bestSan, bestUci, drop };
}

export { WHITE };
