// The rules of one puzzle, with no page in it (#214, story CB-21).
//
// A puzzle is a list of steps. A step is either the opponent's move ('opp',
// played for you) or yours ('me', which you have to find). Lichess puzzles
// start with an opponent step: the move that created the position. A puzzle
// from your own game is a single step of yours: the engine's move.
//
//   const run = new Run(steps);
//   run.setup()            the opponent moves before your first one: [uci...]
//   run.attempt(uci, { mate })  -> { ok, done, replies }
//   run.hintSquare()       the square to move from (first hint)
//   run.solution()         the move expected now, or null when done
//   run.reveal()           mark the puzzle as shown, not solved
//
// Like Lichess, any move that checkmates is as good as the one in the data.
// The caller says so with ``mate``; this file never looks at a board.

/** UCI steps from a Lichess line: opponent first, then alternating. */
export function stepsFromLichess(moves) {
  return moves.map((uci, i) => ({ who: i % 2 === 0 ? 'opp' : 'me', uci }));
}

/** The one step of a puzzle from your own game. */
export function stepsFromOwn(best) {
  return [{ who: 'me', uci: best }];
}

export class Run {
  constructor(steps) {
    this.steps = steps;
    this.i = 0;
    this.mistakes = 0;
    this.hints = 0;
    this.revealed = false;
  }

  /** Opponent moves waiting at the start (before your first move). */
  setup() {
    const out = [];
    while (this.i < this.steps.length && this.steps[this.i].who === 'opp') out.push(this.steps[this.i++].uci);
    return out;
  }

  get done() { return this.i >= this.steps.length; }

  /** How many of your moves the puzzle needs, and how many are made. */
  get total() { return this.steps.filter((s) => s.who === 'me').length; }
  get made() { return this.steps.slice(0, this.i).filter((s) => s.who === 'me').length; }

  /** True when nothing went wrong: no wrong move, no hint, no reveal. */
  get clean() { return this.mistakes === 0 && this.hints === 0 && !this.revealed; }

  solution() { return this.done ? null : this.steps[this.i].uci; }

  hintSquare() { return this.done ? null : this.steps[this.i].uci.slice(0, 2); }

  /** The player asked for a hint. */
  hint() { this.hints += 1; return this.hintSquare(); }

  /** The player gave up on the move: it is played for them. */
  reveal() { this.revealed = true; return this.accept(); }

  /**
   * The player tried ``uci`` (from + to + promotion letter). ``mate`` says it
   * checkmated. Returns {ok, done, replies}: replies are the opponent's moves
   * to play now. A wrong move changes nothing but the mistake count.
   */
  attempt(uci, { mate = false } = {}) {
    if (this.done) return { ok: false, done: true, replies: [] };
    const want = this.steps[this.i].uci;
    const same = uci === want;
    const lastOfMine = this.made === this.total - 1;
    // A different move that checkmates also solves the puzzle, but only on your last move.
    if (!same && !(mate && lastOfMine)) {
      this.mistakes += 1;
      return { ok: false, done: false, replies: [] };
    }
    if (!same) this.i = this.steps.length; // mate by another route ends it
    else this.i += 1;
    const replies = [];
    while (!this.done && this.steps[this.i].who === 'opp') replies.push(this.steps[this.i++].uci);
    return { ok: true, done: this.done, replies };
  }

  /** The expected move and the opponent's replies after it, as attempt() would give them. */
  accept() {
    const want = this.solution();
    if (!want) return { ok: false, done: true, replies: [], uci: null };
    const r = this.attempt(want);
    return { ...r, uci: want };
  }
}
