// The rules of an endgame lesson position (#243, story CB-32). No DOM and no engine:
// everything here is a function of a chess.js position, so Node can test it.
//
// A lesson position has a goal, judged on the board only:
//
//   mate     checkmate the opponent within `moves` of your moves.
//   promote  promote a pawn and still have the new piece after the opponent's reply,
//            within `moves` of your moves; losing the pawn first ends the try.
//   draw     hold the draw: a draw by rule (stalemate, bare kings, three-fold repetition,
//            fifty moves) or `moves` of your moves with nothing lost; losing material or
//            letting a pawn promote ends the try. A new queen that can be taken at once does
//            not end it: the try goes on until the player's next move.
//
// In a king and pawn against king position the exact result is known (kpk.js), so a move that
// throws the win away, or loses the draw, ends the try whatever the engine happens to play.

import { Chess } from '../../vendor/chess.js/chess.js';
import { kpkResult } from './kpk.js';

export const GOALS = ['mate', 'promote', 'draw'];
export const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const OTHER = { w: 'b', b: 'w' };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** What is on the board for one colour: {pawns, pieces (value of everything but pawns and the king), total, counts}. */
export function tally(chess, color) {
  const out = { pawns: 0, pieces: 0, total: 0, counts: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color || sq.type === 'k') continue;
      out.counts[sq.type] += 1;
      out.total += VALUE[sq.type];
      if (sq.type === 'p') out.pawns += 1; else out.pieces += VALUE[sq.type];
    }
  }
  return out;
}

/** The side that moves first in the position is the player's. */
export function sideOf(fen) { return fen.split(' ')[1] === 'b' ? 'b' : 'w'; }

/** A fresh attempt. `chess` is the position as it now stands (start position, or a replayed one). */
export function startAttempt({ fen, goal, moves }) {
  const chess = new Chess(fen);
  const me = chess.turn();
  return {
    goal, moves, me, fen,
    start: { me: tally(chess, me), them: tally(chess, OTHER[me]), exact: kpkResult(chess) },
    played: 0, // the player's moves so far
  };
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** What the opponent has that the player took away, in words, for a fail message. */
function lostWords(before, now) {
  const words = [];
  for (const t of ['q', 'r', 'b', 'n', 'p']) {
    const d = before.counts[t] - now.counts[t];
    if (d > 0) words.push(`${d === 1 ? 'a' : d} ${NAME[t]}${d > 1 ? 's' : ''}`);
  }
  return words.join(' and ');
}

/**
 * Judge the position after any move. `attempt.played` must already count the player's moves made.
 * Returns {state: 'playing'} or {state: 'success'|'fail', why: <short sentence>, kind}.
 * Everything said is something that is on the board.
 */
export function judge(chess, attempt) {
  const { me, goal, moves, start } = attempt;
  const them = OTHER[me];
  const mine = tally(chess, me);
  const theirs = tally(chess, them);
  const left = moves - attempt.played;

  if (chess.isCheckmate()) {
    const mated = chess.turn();
    return mated === them
      ? { state: 'success', kind: 'mate', why: 'Checkmate.' }
      : { state: 'fail', kind: 'mated', why: 'You were checkmated.' };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial() || chess.isThreefoldRepetition() || chess.isDrawByFiftyMoves()) {
    const reason = chess.isStalemate() ? 'Stalemate.'
      : chess.isInsufficientMaterial() ? 'Neither side can mate any more: a draw.'
        : chess.isThreefoldRepetition() ? 'The position came up three times: a draw.'
          : 'Fifty moves without a capture or a pawn move: a draw.';
    return goal === 'draw'
      ? { state: 'success', kind: 'draw', why: reason }
      : { state: 'fail', kind: 'drawn', why: `${reason} The goal was ${goal === 'mate' ? 'mate' : 'a promotion'}.` };
  }

  // King and pawn against king: the exact result must not get worse for the player.
  const exactNow = start.exact ? kpkResult(chess) : null;
  if (exactNow) {
    const winFor = (r) => r.wins && r.owner === me; // the player wins
    const lossFor = (r) => r.wins && r.owner !== me; // the player loses
    if (goal === 'draw' ? (!lossFor(start.exact) && lossFor(exactNow)) : (winFor(start.exact) && !winFor(exactNow))) {
      return goal === 'draw'
        ? { state: 'fail', kind: 'result', why: 'That move lost the draw: with best play the pawn now promotes.' }
        : { state: 'fail', kind: 'result', why: 'That move gave the win away: with best play the game is now a draw.' };
    }
  }

  if (goal === 'draw') {
    if (theirs.pieces > start.them.pieces) {
      // A new queen (or rook...) that can be taken at once: the try goes on until the player moves.
      if (chess.turn() === me && takesBack(chess, me, start.them.pieces)) return { state: 'playing', left };
      return { state: 'fail', kind: 'promoted', why: 'A pawn promoted, so the draw is gone.' };
    }
    if (mine.total < start.me.total) {
      return { state: 'fail', kind: 'material', why: `You lost ${lostWords(start.me, mine)}.` };
    }
    if (attempt.played >= moves && chess.turn() === me) {
      return { state: 'success', kind: 'held', why: `You held for ${plural(moves, 'move')} and lost nothing.` };
    }
    return { state: 'playing', left };
  }

  if (goal === 'promote') {
    // The opponent has just replied (it is the player's turn again): is the new piece still there?
    const promoted = mine.pieces > start.me.pieces;
    if (promoted && chess.turn() === me) {
      return { state: 'success', kind: 'promoted', why: 'You promoted and the new piece is safe.' };
    }
    if (!promoted && mine.pawns < start.me.pawns) {
      // The pawn was taken. If that left the opponent with nothing and you with a rook or more, the
      // game is still won on the board (a rook or queen against a bare king). While the last piece
      // can be taken straight back, the try goes on.
      if (theirs.total === 0 && mine.pieces >= VALUE.r) {
        return { state: 'success', kind: 'traded', why: 'The pawn was traded for the last piece. You have a rook or more against a bare king.' };
      }
      if (chess.turn() === me && retakes(chess, me)) return { state: 'playing', left };
      return { state: 'fail', kind: 'pawn-lost', why: 'The pawn was captured.' };
    }
    if (!promoted && attempt.played >= moves && chess.turn() === me) {
      return { state: 'fail', kind: 'moves', why: `Out of moves: ${plural(moves, 'move')} to promote.` };
    }
    return { state: 'playing', left };
  }

  // goal === 'mate'
  if (attempt.played >= moves && chess.turn() === me) {
    return { state: 'fail', kind: 'moves', why: `Out of moves: ${plural(moves, 'move')} to give mate.` };
  }
  return { state: 'playing', left };
}

/** Can the player capture something and leave the opponent with no more than `pieces` of piece value? */
function takesBack(chess, me, pieces) {
  for (const m of chess.moves({ verbose: true })) {
    if (!m.captured) continue;
    chess.move(m);
    const left = tally(chess, OTHER[me]).pieces;
    chess.undo();
    if (left <= pieces) return true;
  }
  return false;
}

/** Can the player take the opponent's last piece (or pawn) right now and be left with a rook or more? */
function retakes(chess, me) {
  for (const m of chess.moves({ verbose: true })) {
    if (!m.captured) continue;
    chess.move(m);
    const mine = tally(chess, me);
    const theirs = tally(chess, OTHER[me]);
    chess.undo();
    if (theirs.total === 0 && mine.pieces >= VALUE.r) return true;
  }
  return false;
}

/** The goal as one sentence for the player. */
export function goalSentence({ goal, moves }) {
  const n = plural(moves, 'move');
  if (goal === 'mate') return `Win: give checkmate within ${n}.`;
  if (goal === 'promote') return `Win: promote the pawn and keep the new piece, within ${n}.`;
  return `Draw: hold for ${n} (or reach a draw by rule) without losing anything.`;
}

/** Short label for the goal chip. */
export function goalLabel(goal) { return goal === 'draw' ? 'Draw' : 'Win'; }

// ------------------------------------------------------------------ slips

export const SCORE_CAP = 1000;
export const SLIP_CP = 150;

/** Engine answer -> centipawns from the side to move, clamped; a mate is the cap. */
export function scoreOf(result) {
  if (result.mate != null) return result.mate > 0 ? SCORE_CAP : -SCORE_CAP;
  return Math.max(-SCORE_CAP, Math.min(SCORE_CAP, result.score));
}

/**
 * Was the move a wrong try? `bestMine` is the engine's score for the player before the move
 * (best play); `afterMine` is the score for the player after the move, as the engine sees it from
 * the opponent's side. A slip is a fall of SLIP_CP or more.
 */
export function isSlip(bestMine, afterMine) { return bestMine - afterMine >= SLIP_CP; }
