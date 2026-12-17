// Plays the analysed games into the live view at a readable pace (CB-26, #229).
//
// The engine finishes a whole game at a time and far faster than a person can
// read it, so finished games wait in a queue and their moves are shown one after
// another, the newest analysed moves of the game being read. The queue never
// drops a game: when several are waiting the pace picks up, and when the run is
// over flush() shows everything that is left at once. The timer here only paces
// the view; nothing in the analysis reads it.

const GAME_MS = 3200; // aim: one game takes about this long to play out
const MIN_STEP = 40;
const MAX_STEP = 180;
const CATCH_UP_STEP = 16; // when two or more games wait behind this one

export class LiveFeeder {
  /**
   * @param {object} view   createLiveView(...)'s result
   * @param {object} [o]    scale: multiplies every wait (0 shows moves at once)
   */
  constructor(view, { scale = 1 } = {}) {
    this.view = view;
    this.scale = scale;
    this.queue = [];
    this.current = null; // {game, next}
    this.timer = null;
    this.stopped = false;
  }

  /** A game finished: {index, total, white, black, color, result, records, flagged}. */
  push(game) {
    if (this.stopped) return;
    this.queue.push(game);
    if (!this.current && this.timer === null) this._schedule(0);
  }

  get waiting() { return this.queue.length + (this.current ? 1 : 0); }

  _schedule(ms) {
    this.timer = setTimeout(() => { this.timer = null; this._tick(); }, ms * this.scale);
  }

  _begin() {
    const game = this.queue.shift();
    if (!game) return false;
    this.view.startGame({ id: game.index + 1, total: game.total, white: game.white, black: game.black, color: game.color });
    this.current = { game, next: 0 };
    return true;
  }

  _finish() {
    const { game } = this.current;
    this.view.finishGame({ result: game.result, moves: game.records.length, flagged: game.flagged });
    this.current = null;
  }

  _tick() {
    if (this.stopped) return;
    if (!this.current && !this._begin()) return;
    const { game } = this.current;
    if (this.current.next < game.records.length) {
      this.view.move(game.records[this.current.next]);
      this.current.next += 1;
      const base = Math.min(MAX_STEP, Math.max(MIN_STEP, GAME_MS / Math.max(1, game.records.length)));
      this._schedule(this.queue.length >= 2 ? CATCH_UP_STEP : base);
      return;
    }
    this._finish();
    if (this.queue.length) this._schedule(this.queue.length >= 2 ? CATCH_UP_STEP : 500);
  }

  /** Show everything still waiting, at once (the run is over). */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    while (this.current || this.queue.length) {
      if (!this.current) this._begin();
      const { game } = this.current;
      while (this.current.next < game.records.length) this.view.move(game.records[this.current.next++]);
      this._finish();
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.current = null;
  }
}
