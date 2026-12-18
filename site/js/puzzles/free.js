// The moves a player makes after a puzzle is over, with no page in it (#318).
//
// When a puzzle is solved or shown, both sides can be moved freely. This keeps those moves as a
// line that can be stepped through, and remembers the puzzle's final position so the player can
// always go back to it.
//
//   const line = new FreeLine({ fen, lastMove: ['e2', 'e4'] });  // the puzzle's final position
//   line.push({ uci: 'g8f6', san: 'Nf6', fen: '...' });          // a move on the board
//   line.back();  line.forward();  line.toPuzzle();  line.goTo(2);
//   line.fen, line.lastMove, line.index, line.atPuzzle, line.canBack, line.canForward
//
// A move made after stepping back replaces the moves that were ahead (a new branch, like any
// analysis board). Making the move that is already next just steps onto it.

export class FreeLine {
  constructor({ fen, lastMove = null }) {
    this.base = { fen, lastMove };
    this.moves = []; // { uci, san, fen }
    this.index = 0; // 0 is the puzzle's position, k is after the k-th move
  }

  get length() { return this.moves.length; }
  get atPuzzle() { return this.index === 0; }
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
  toPuzzle() { return this.goTo(0); }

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
