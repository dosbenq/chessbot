// Marks and reasons for the moves of side lines (#333), and the verdict of a retry. Pure: no DOM, no engine.
//
// A side-line move gets the classes of a played move that need only the two evaluations around it (best,
// excellent, good, inaccuracy, mistake, blunder), from the same thresholds as the game's own moves
// (../engine/score.js through classify.js), so a move has one class everywhere on the site. Brilliant, great,
// book and miss need the game around them and are left to the game's moves.
//
// Evaluations are those of analyse.js: {score, mate, bestmove, pv, lines} from the side to move. The mark itself is
// the shared grading rule's (../engine/grade.js, #347): the move against the best one inside one search of the
// position before it, at depth 18 or more, so the engine's own suggestion is never marked below "excellent".

import { classifyMove, expectedPoints } from '../engine/score.js';
import { NOISE } from '../engine/grade.js';
import { playedSentence, betterSentence, replySentence, factsFor } from './explain.js';
import { playMove } from './tree.js';

/** The classes a side-line move can have, best first. */
export const SIDE_CLASSES = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];
/** Classes that count as finding the move in a retry. */
export const FOUND = new Set(['best', 'excellent']);
const BAD = new Set(['inaccuracy', 'mistake', 'blunder']);
/** Classes of a game move that can be retried. */
export const RETRY = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);

const sanOf = (fen, uci) => playMove(fen, uci)?.san ?? null;

/**
 * The mark of move `uci` played in `fen`: {class, loss, best, bestSan, depth, quick}.
 * With `grade` (the shared rule's grade of the move) the mark is that grade; without one, it is read from `before`
 * (the evaluation of `fen`) and `after` (of the position after the move), a quick look only, and null until both
 * are known.
 */
export function classifySide({ fen, uci, before, after, grade = null }) {
  if (grade) {
    return {
      class: grade.class, loss: grade.loss, best: grade.best, bestSan: grade.best && grade.best !== uci ? sanOf(fen, grade.best) : null,
      depth: grade.depth, quick: !!grade.quick, bestLine: grade.bestLine, replyLine: grade.line?.slice(1) ?? null,
    };
  }
  if (!before || !after) return null;
  const { class: cls, loss } = classifyMove({ played: uci, bestmove: before.bestmove, before, after });
  const best = before.bestmove ?? null;
  return { class: cls, loss, best, bestSan: best && best !== uci ? sanOf(fen, best) : null, depth: null, quick: true };
}

/** The one-line reason for a side-line move's mark: what the board shows; for a bad move, else what the engine's reply does. */
export function explainSide({ fen, uci, before, after, mark }) {
  if (!mark || !before || !after) return '';
  // the better move and its line are the grade's (the search that gave the mark), when it has them
  const bestLine = mark.bestLine ?? (mark.best && mark.best !== before.bestmove ? [mark.best] : before.pv);
  const [playedFacts, betterFacts] = factsFor({
    fen, uci, best: mark.best ?? before.bestmove, bestLine, replyLine: mark.replyLine ?? after.pv, before, after,
  });
  const played = playedSentence(playedFacts);
  // "Bd7 moves the bishop on g4 out of danger" says nothing when the move played also moved that piece away
  const from = uci.slice(0, 2);
  const otherFacts = betterFacts.filter((f) => !(f.kind === 'saves_piece' && f.data?.square === from));
  const better = mark.bestSan ? betterSentence(otherFacts, mark.bestSan) : null;
  const reply = replySentence(fen, uci, mark.replyLine ?? after.pv);
  if (BAD.has(mark.class)) return played || better || reply || '';
  // a sound move: what it (or the better one) does on the board; the reply's threat would read as a fault
  if (mark.class === 'best') return betterSentence(betterFacts, sanOf(fen, uci) || '') || '';
  return better || '';
}

/**
 * The verdict on a move tried in a retry: 'found', 'wrong', or null while it is not graded yet. `gameUci` is the
 * move that was played in the game (trying it again is never right); `before` the grading search of the position,
 * with its best lines; `grade` the shared rule's grade of the try, when known. The engine's first choice, and a
 * line of the same search within the noise of it, count at once: they are what the review suggests.
 */
export function retryVerdict({ uci, gameUci, before, grade = null }) {
  if (uci === gameUci) return 'wrong';
  if (grade) return FOUND.has(grade.class) ? 'found' : 'wrong';
  if (before?.bestmove && uci === before.bestmove) return 'found';
  const lines = before?.lines || [];
  const other = lines.find((l, i) => i > 0 && l.pv?.[0] === uci);
  if (other && lines[0] && expectedPoints(lines[0]) - expectedPoints(other) <= NOISE) return 'found';
  return null;
}
