// Marks and reasons for the moves of side lines (#333), and the verdict of a retry. Pure: no DOM, no engine.
//
// A side-line move gets the classes of a played move that need only the two evaluations around it (best,
// excellent, good, inaccuracy, mistake, blunder), from the same thresholds as the game's own moves
// (../engine/score.js through classify.js), so a move has one class everywhere on the site. Brilliant, great,
// book and miss need the game around them and are left to the game's moves.
//
// Evaluations are those of analyse.js: {score, mate, bestmove, pv, lines} from the side to move.

import { classifyMove, expectedPoints } from '../engine/score.js';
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
 * The mark of move `uci` played in `fen`: {class, loss, best, bestSan}, or null until both evaluations are known.
 * `before` is the evaluation of `fen`, `after` of the position after the move.
 */
export function classifySide({ fen, uci, before, after }) {
  if (!before || !after) return null;
  const { class: cls, loss } = classifyMove({ played: uci, bestmove: before.bestmove, before, after });
  const best = before.bestmove ?? null;
  return { class: cls, loss, best, bestSan: best && best !== uci ? sanOf(fen, best) : null };
}

/** The one-line reason for a side-line move's mark: what the board shows; for a bad move, else what the engine's reply does. */
export function explainSide({ fen, uci, before, after, mark }) {
  if (!mark) return '';
  const [playedFacts, betterFacts] = factsFor({
    fen, uci, best: before.bestmove, bestLine: before.pv, replyLine: after.pv, before, after,
  });
  const played = playedSentence(playedFacts);
  // "Bd7 moves the bishop on g4 out of danger" says nothing when the move played also moved that piece away
  const from = uci.slice(0, 2);
  const otherFacts = betterFacts.filter((f) => !(f.kind === 'saves_piece' && f.data?.square === from));
  const better = mark.bestSan ? betterSentence(otherFacts, mark.bestSan) : null;
  const reply = replySentence(fen, uci, after.pv);
  if (BAD.has(mark.class)) return played || better || reply || '';
  // a sound move: what it (or the better one) does on the board; the reply's threat would read as a fault
  if (mark.class === 'best') return betterSentence(betterFacts, sanOf(fen, uci) || '') || '';
  return better || '';
}

/**
 * The verdict on a move tried in a retry: 'found', 'wrong', or null while the position after it is not yet
 * evaluated. `gameUci` is the move that was played in the game (trying it again is never right); `before`
 * the evaluation of the position, with its best lines; `after` the evaluation after the try, when known.
 */
export function retryVerdict({ uci, gameUci, before, after = null }) {
  if (uci === gameUci) return 'wrong';
  if (before?.bestmove && uci === before.bestmove) return 'found';
  // the engine's other line, when it is as good as the first, counts without waiting
  const lines = before?.lines || [];
  const other = lines.find((l, i) => i > 0 && l.pv?.[0] === uci);
  if (other && lines[0] && expectedPoints(lines[0]) - expectedPoints(other) <= 0.02) return 'found';
  if (!after) return null;
  const { class: cls } = classifyMove({ played: uci, bestmove: before?.bestmove, before, after });
  return FOUND.has(cls) ? 'found' : 'wrong';
}
