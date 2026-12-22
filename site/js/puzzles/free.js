// The moves a player makes after a puzzle is over, with no page in it (#318).
//
// When a puzzle is solved or shown, both sides can be moved freely. The puzzle's own moves and the ones
// made after them are one line that can be stepped through, from the question on, and the end of the
// puzzle can always be gone back to.
//
//   const line = new FreeLine({ fen, lastMove: ['e2', 'e4'], moves });  // the question, and the puzzle's own moves
//   line.push({ uci: 'g8f6', san: 'Nf6', fen: '...' });                 // a move on the board
//   line.back();  line.forward();  line.toPuzzle();  line.goTo(2);
//   line.fen, line.lastMove, line.index, line.atPuzzle, line.canBack, line.canForward
//
// A move made after stepping back replaces the moves that were ahead (a new branch, like any
// analysis board). Making the move that is already next just steps onto it.

export class FreeLine {
  constructor({ fen, lastMove = null, moves = [] }) {
    this.base = { fen, lastMove };
    this.puzzle = moves; // { uci, san, fen } of the puzzle's own moves
    this.moves = [...moves]; // the line: those, then the player's, until the player branches off earlier
    this.index = moves.length; // 0 is the question, k is after the k-th move
  }

  get length() { return this.moves.length; }
  get atStart() { return this.index === 0; }
  /** Is this the position the puzzle ended in, reached by the puzzle's own moves? */
  get atPuzzle() { return this.index === this.puzzle.length && this.puzzle.every((m, i) => m.uci === this.moves[i]?.uci); }
  get canBack() { return this.index > 0; }
  get canForward() { return this.index < this.moves.length; }
  get fen() { return this.index === 0 ? this.base.fen : this.moves[this.index - 1].fen; }

  /** The squares of the move that led here, or null at the puzzle's own position without one. */
  get lastMove() {
    if (this.index === 0) return this.base.lastMove;
    const { uci } = this.moves[this.index - 1];
    return [uci.slice(0, 2), uci.slice(2, 4)];
  }

  /** A move was made from the current position. Returns the new index. */
  push(move) {
    const next = this.moves[this.index];
    if (!(next && next.uci === move.uci)) this.moves.splice(this.index, Infinity, { uci: move.uci, san: move.san, fen: move.fen });
    this.index += 1;
    return this.index;
  }

  goTo(i) { this.index = Math.max(0, Math.min(this.moves.length, i)); return this.index; }
  back() { return this.goTo(this.index - 1); }
  forward() { return this.goTo(this.index + 1); }
  /** To the end of the puzzle; its own moves come back if the player had branched off before it. */
  toPuzzle() {
    if (this.puzzle.some((m, i) => m.uci !== this.moves[i]?.uci)) this.moves = [...this.puzzle];
    return this.goTo(this.puzzle.length);
  }

  /**
   * The line as numbered moves for display: [{ n: '14.' | '14...' | null, san, i }] where ``i`` is the
   * index the move leads to. A number shows before each White move, and before the first move when it is Black's.
   */
  items() {
    const [, turn = 'w', , , , full = '1'] = this.base.fen.split(' ');
    let number = Number.parseInt(full, 10) || 1;
    let white = turn !== 'b';
    return this.moves.map((m, k) => {
      const n = white ? `${number}.` : (k === 0 ? `${number}\u2026` : null);
      const item = { n, san: m.san, i: k + 1 };
      if (!white) number += 1;
      white = !white;
      return item;
    });
  }
}
