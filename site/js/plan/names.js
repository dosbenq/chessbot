// What each plan exercise is called (#360): its lesson and its game, such as
// "Save the bishop on h5, against opponent_2". No DOM, so Node can test it.
//
// The lesson says only what the stored facts or the board prove. A find-the-move
// name never says where to move or what to take: it names the piece at stake, or
// the kind of chance, and nothing more. With no fact to use it is the gap's own
// lesson. A piece is named as savable only when the engine's line really keeps it.

import { Position, moveFromUci, parseSquare } from '../gaps/board.js';
import { threats } from '../gaps/facts.js';
import { causeOf } from '../report/causes.js';
import { LESSONS, GOAL_LESSONS } from './copy.js';

/** Below this expected score the position may already be lost to mate, so "avoid it" would claim too much. */
const MATE_AVOIDABLE = 0.2;
/** The kind of chance a cause proves the better move to be. */
const CHANCES = {
  missed_fork: 'Find the fork', missed_skewer: 'Find the skewer', missed_discovered: 'Find the discovered attack', missed_pin: 'Find the pin',
  missed_trap: 'Trap a piece', missed_combination: 'Find how to win material', missed_capture: 'Find how to win material',
  missed_promotion: 'Get a pawn home',
};

/** True when the engine's line never lets the other side take the mover's piece that starts on ``from``. */
function keeps(record, from) {
  try {
    let board = Position.fromFen(record.fen);
    const mover = board.turn;
    let at = from;
    const line = record.best_line?.length ? record.best_line : [record.best];
    for (let i = 0; i < line.length; i += 1) {
      const move = moveFromUci(line[i]);
      if (!board.isLegal(move)) return i > 0;
      if (board.turn !== mover && move.to === at) return false;
      if (board.turn === mover && move.from === at) at = move.to;
      board = board.pushed(move);
      if (i === 0 && threats(board, mover).has(at)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The name from the lost piece: the player's move left it to be taken and the engine's move would not have. */
function pieceLesson(record, lost) {
  if (!lost.how || !lost.piece || !lost.square) return null;
  const to = parseSquare(lost.square);
  if (lost.how === 'moved_piece') {
    // In the position shown the piece still stands where it moved from: name the piece, not the square.
    const move = moveFromUci(record.move);
    return move.to === to && lost.piece !== 'pawn' && keeps(record, move.from) ? `Keep your ${lost.piece} this time` : null;
  }
  if (!keeps(record, to)) return null;
  return lost.how === 'ignored_threat' ? `Save the ${lost.piece} on ${lost.square}` : `Keep the ${lost.piece} on ${lost.square} safe`;
}

/** The lesson of one flagged move: from the facts of its cause when they prove one, else its group's. */
export function lessonFor(record, gap, type) {
  if (!record) return LESSONS[type] || LESSONS.other;
  const { label, cause, facts } = gap?.cause ? gap : { ...causeOf(record), label: causeOf(record).parent };
  const fallback = LESSONS[label] || LESSONS[type] || LESSONS.other;
  try {
    if (CHANCES[cause]) return CHANCES[cause];
    if (cause === 'missed_mate' && facts.mate > 0) return facts.mate === 1 ? 'Find the mate in one' : `Find the mate in ${facts.mate}`;
    if ((cause === 'allowed_mate' || cause === 'back_rank_mate') && record.expected_before >= MATE_AVOIDABLE) return 'Do not walk into mate';
    if (cause === 'hung_piece' || cause === 'missed_defence') return pieceLesson(record, facts) || fallback;
  } catch {
    // A fact that cannot be read is not stated.
  }
  return fallback;
}

export const goalLesson = (goal) => GOAL_LESSONS[goal] || GOAL_LESSONS.keep;

/** The other player's name from stored headers or a sample game, or '' when there is none. */
export function opponentOf(game) {
  if (!game) return '';
  const mine = game.color || game.player;
  const other = mine === 'white' ? 'black' : 'white';
  const name = game.headers ? game.headers[other === 'white' ? 'White' : 'Black'] : game[other]?.name;
  return typeof name === 'string' && name.replace(/[?\s]/g, '') ? name.trim() : '';
}
