// The coach's word after each move (#332): one calm line (best, good, inaccuracy, mistake, blunder) and a
// "Why?" with the reasons. Pure: the engine's views of the position before and after the move go in.
//
//   moveComment({ fen, uci, before, after })
//     -> { grade, san, text, why: [sentence], mood, takeBack, bestSan, bestUci }   or null
//
// The grade comes from the drop in expected score, with the gap finder's own thresholds (0.07 an
// inaccuracy, 0.15 a mistake, 0.30 a blunder; analysis/helpers.js dropWords). The reasons are the gap
// finder's facts about the move (../gaps/facts.js moveFacts, checked against the engine's reply line and
// score), the engine's preferred move and its facts, and the numbers. Nothing else is said.

import { Position, WHITE, moveFromUci } from '../gaps/board.js';
import { moveFacts } from '../gaps/facts.js';
import { expectedOf, describeFacts } from '../analysis/helpers.js';
import { evalText } from '../analysis/depth.js';
import { terminalScore } from '../puzzles/evalbar.js';
import { spellLine } from '../replay/session.js';
import { numberLine } from '../replay/explore.js';
import { evaluationOf } from './guide.js';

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
 */
export function moveComment({ fen, uci, before, after = null }) {
  const board = Position.fromFen(fen);
  let move;
  try { move = moveFromUci(uci); } catch { return null; }
  if (!board.isLegal(move)) return null;
  const mover = board.turn;
  const san = board.san(move);
  const afterBoard = board.pushed(move);
  const afterFen = afterBoard.fen();
  if (afterBoard.isCheckmate()) return { grade: 'best', san, text: `${san} is checkmate.`, why: [], mood: 'cheer', takeBack: false, bestSan: san, bestUci: uci };
  const best = before?.lines?.[0];
  const afterScore = terminalScore(afterFen) ?? after?.lines?.[0]?.score ?? null;
  if (!best?.score || !afterScore) return null;
  const bestUci = best.ucis[0];
  const bestMove = moveFromUci(bestUci);
  const bestSan = board.isLegal(bestMove) ? board.san(bestMove) : null;
  const eBest = expectedOf(best.score, mover);
  const eAfter = expectedOf(afterScore, mover);
  const drop = Math.max(0, eBest - eAfter);
  const numbers = `${evalText(best.score)} with the best move, ${evalText(afterScore)} after ${san}`;
  if (uci === bestUci) {
    return { grade: 'best', san, text: `${san} is the engine's choice here.`, why: [`The engine rates it ${evalText(best.score)}.`], mood: 'cheer', takeBack: false, bestSan, bestUci, drop: 0 };
  }
  const grade = gradeOf(drop);
  const replyLine = after?.lines?.[0]?.ucis ?? [];
  const [played, better] = moveFacts(board, move, evaluationOf(best.score), evaluationOf(afterScore), best.ucis, replyLine);
  const playedPub = played.map((f) => f.public());
  const why = [];
  if (grade === 'good') {
    why.push(`It keeps close to the best: ${numbers}.`);
    if (bestSan) why.push(`The engine's first choice was ${bestSan}.`);
    return { grade, san, text: `${san} is a good move.`, why, mood: 'cheer', takeBack: false, bestSan, bestUci, drop };
  }
  const reasonFact = playedPub.find((f) => shortReason(f));
  const reason = reasonFact ? shortReason(reasonFact) : null;
  const text = reason ? `${san} is ${LABEL[grade]}: ${reason}.` : `${san} is ${LABEL[grade]}: ${numbers}.`;
  why.push(...describeFacts(playedPub.filter((f) => f !== reasonFact)));
  const replies = spellLine(afterFen, replyLine.slice(0, REPLY_PLIES));
  if (replies.length) why.push(`The engine's answer: ${numberLine(afterFen, replies).map((s) => s.label).join(' ')}.`);
  if (bestSan) {
    const betterText = describeFacts(better.map((f) => f.public()));
    why.push(`Better was ${bestSan}.${betterText.length ? ` ${betterText.join(' ')}` : ''}`);
  }
  why.push(`Scores (White's side): ${numbers}.`);
  return { grade, san, text, why, mood: grade === 'inaccuracy' ? 'talk' : 'warn', takeBack: grade !== 'inaccuracy', bestSan, bestUci, drop };
}

export { WHITE };
