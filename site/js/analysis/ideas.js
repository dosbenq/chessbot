// The idea of a move, and the threat in a position, from facts checked exactly on the board (#341, after the
// #345 review). Pure: no engine. Each sentence is said only when the board proves it:
//
//   matesInOne(board)          the legal moves of the side to move that give checkmate
//   mateThreat(board)          the moves the other side would mate with if it were its turn ([] while in check)
//   positionThreats(board)     [{text, marks, danger}]: "White threatens Qxf7#, mate in one." / "Black can mate at once: ...Qxf2#."
//   moveIdeas(board, move)     [{kind, text, marks}]: stops a mate threat, threatens mate, threatens to win a piece
//
// Nothing is said for a move that leaves the other side a mate in one. "Threatens to win" uses the same exchange count as the rest of the coach (../gaps/facts.js exchangeGain):
// the capture wins material even after every recapture on that square.

import { moveUci, squareName, WHITE } from '../gaps/board.js';
import { exchangeGain, withTurn, NAME } from '../gaps/facts.js';

const side = (color) => (color === WHITE ? 'White' : 'Black');
const arrow = (uci, color) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });
/** "Qxf7#" for White, "...Qxf2#" for Black: how the coach's text writes a move without its number. */
const written = (board, move) => `${board.turn === WHITE ? '' : '...'}${board.san(move)}`;

export function matesInOne(board) {
  if (board.isGameOver()) return [];
  return board.legalMoves.filter((m) => board.pushed(m).isCheckmate());
}

/** The mates in one the side not to move holds over the board: [] while the side to move is in check. */
export function mateThreat(board) {
  const turned = withTurn(board, !board.turn);
  return turned === null ? [] : matesInOne(turned).map((m) => ({ move: m, san: written(turned, m), uci: moveUci(m) }));
}

/** What the position threatens, checked move by move: the side to move's own mate first, then the other side's. */
export function positionThreats(board) {
  const out = [];
  const own = matesInOne(board);
  if (own.length) {
    const san = written(board, own[0]);
    out.push({ text: `${side(board.turn)} can mate at once: ${san}.`, marks: [arrow(moveUci(own[0]), 'green')], danger: false });
    return out;
  }
  const threat = mateThreat(board);
  if (threat.length) {
    out.push({
      text: `${side(!board.turn)} threatens ${threat[0].san}, mate in one.`,
      marks: threat.slice(0, 2).map((t) => ({ ...arrow(t.uci, 'red'), threat: true })),
      danger: true,
    });
  }
  return out;
}

/**
 * The ideas of `move` in `board`, each proved on the board: [{kind, text, marks}].
 *   stops_mate        the other side had a mate in one, and after the move it has none
 *   threatens_mate    after the move (not a check), the mover would mate in one if it were its turn again
 *   threatens_piece   the moved piece now attacks a piece it would win by exchange
 */
export function moveIdeas(board, move) {
  const mover = board.turn;
  const after = board.pushed(move);
  if (after.isGameOver()) return [];
  // A move that leaves a mate in one has no idea worth saying: whatever it threatens, it is mated first.
  if (matesInOne(after).length) return [];
  const out = [];
  const before = board.isCheck() ? [] : mateThreat(board);
  if (before.length) {
    out.push({ kind: 'stops_mate', text: `It stops ${before[0].san}, the mate ${side(!mover)} threatened.`, marks: [{ ...arrow(before[0].uci, 'red'), threat: true }, arrow(moveUci(move), 'green')] });
  }
  if (after.isCheck()) return out;
  const turned = withTurn(after, mover);
  if (turned === null) return out;
  const mates = matesInOne(turned);
  if (mates.length) {
    out.push({ kind: 'threatens_mate', text: `It threatens ${written(turned, mates[0])}, mate in one.`, marks: [arrow(moveUci(move), 'green'), { ...arrow(moveUci(mates[0]), 'red'), threat: true }] });
    return out;
  }
  let bestHit = null;
  for (const m of turned.legalMoves) {
    if (m.from !== move.to || !turned.isCapture(m)) continue;
    const victim = turned.pieceAt(m.to);
    if (!victim) continue; // en passant cannot follow a pass
    const gain = exchangeGain(turned, m);
    if (gain > 0 && (!bestHit || gain > bestHit.gain)) bestHit = { m, gain, piece: NAME[victim.type], square: squareName(m.to) };
  }
  if (bestHit) {
    out.push({ kind: 'threatens_piece', text: `It threatens to win the ${bestHit.piece} on ${bestHit.square}.`, marks: [arrow(moveUci(move), 'green'), { square: bestHit.square, color: 'red' }] });
  }
  return out;
}
