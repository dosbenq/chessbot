// Plays the analysed games into the live view at a pace a person can follow
// (CB-26, #229; paced in #286).
//
// The engine finishes a whole game at a time, far faster than anyone can read.
// So the view shows one game at a time, the interesting part of it (see
// js/live/pace.js): about a move a second, a pause on every flagged moment.
// When a game ends and others have been analysed meanwhile, the view skips to
// the newest one; the counter still counts every analysed game, the moment it
// is analysed. Nothing here waits for the display: push() returns at once,
// flush() ends the show at once, and nothing in the analysis reads these timers.
//
// A game may be pushed before its mistakes are confirmed (`confirmed: false`, #356):
// its marks are written into the same records later, and game.onConfirmed() says so.
// Until then the view plays the middle of the game, and goes on from there rather than
// end it. When the marks arrive, moves already on the board get theirs in place, and
// the mistakes still ahead are played as in any other game. So a game never ends with
// a count that its cards do not show.

import { planGame, END_MS, HOLD_MS, MOVE_MS, REPLY_MS } from '../live/pace.js';

export class LiveFeeder {
  /**
   * @param {object} view   createLiveView(...)'s result
   * @param {object} [o]    scale: multiplies every wait (0 shows moves at once)
   *                        timers: {setTimeout, clearTimeout}, a fake clock for tests
   */
  constructor(view, { scale = 1, timers = globalThis } = {}) {
    this.view = view;
    this.scale = scale;
    this.timers = timers;
    this.queue = []; // analysed, not shown yet; only the newest is ever shown
    this.current = null; // {game, steps, next}
    this.analysed = 0;
    this.total = 0;
    this.timer = null;
    this.stopped = false;
  }

  /**
   * A game was analysed: {index, total, white, black, color, result, records, flagged, confirmed}.
   * With `confirmed: false` the owner calls game.onConfirmed() once, when the marks are in the
   * records (or, with `confirmed` still false, when there will be none).
   */
  push(game) {
    if (this.stopped) return;
    this.analysed += 1;
    if (Number.isFinite(game.total)) this.total = game.total;
    this.view.setAnalysed(this.analysed);
    this.queue.push(game);
    if (game.confirmed === false) game.onConfirmed = () => this._confirmed(game);
    if (!this.current && this.timer === null) this._schedule(0);
  }

  /** Games analysed and not shown yet (and the one on screen). */
  get waiting() { return this.queue.length + (this.current ? 1 : 0); }

  _schedule(ms) {
    this.timer = this.timers.setTimeout(() => { this.timer = null; this._tick(); }, ms * this.scale);
  }

  _begin() {
    const skipped = Math.max(0, this.queue.length - 1);
    const game = this.queue.pop(); // the newest; the older ones are skipped
    this.queue = [];
    if (!game) return false;
    const steps = planGame(game.records);
    const first = steps.find((s) => s.wait > 0);
    const rec = first && game.records[first.i];
    const from = rec && Number.isFinite(rec.ply) ? Math.ceil(rec.ply / 2) : 0; // the move number the board starts at
    this.view.startGame({ id: game.index + 1, total: game.total, white: game.white, black: game.black, color: game.color, from, skipped });
    this.current = { game, steps, next: 0, replied: false, open: game.confirmed === false && !game.settled };
    return true;
  }

  /** The marks of `game` are in. Nothing to do unless it is on screen: a game not begun yet is planned with them. */
  _confirmed(game) {
    game.settled = true;
    const cur = this.current;
    if (this.stopped || cur?.game !== game || !cur.open) return;
    cur.open = false;
    const { records } = game;
    this.view.refresh?.();
    // Steps run through the records in order from the first, so the same place in a new plan is the same move.
    if (records.some((r, i) => i >= cur.next && r.severity)) cur.steps = planGame(records);
    const held = this.timer === null; // out of moves, waiting for this
    if (records[cur.next - 1]?.severity && !cur.replied) { // the move on the board is a mistake: time to read it
      this.timers.clearTimeout(this.timer);
      this._schedule(HOLD_MS);
    } else if (held) this._schedule(0);
  }

  /** While the marks are open the plan does not run out before the game does. */
  _extend(cur) {
    const n = cur.steps.length;
    if (cur.open && cur.next >= n - 1 && n < cur.game.records.length) cur.steps.push({ i: n, reply: REPLY_MS, wait: MOVE_MS - REPLY_MS });
  }

  _finish() {
    const { game } = this.current;
    this.view.finishGame({ result: game.result, moves: game.records.length, flagged: game.flagged });
    this.current = null;
  }

  _tick() {
    if (this.stopped) return;
    if (!this.current && !this._begin()) return;
    const cur = this.current;
    for (this._extend(cur); cur.next < cur.steps.length; this._extend(cur)) {
      const step = cur.steps[cur.next];
      const record = cur.game.records[step.i];
      let wait = step.wait;
      if (step.reply > 0 && !cur.replied) {
        // The opponent's reply goes on the board first, as a beat of its own.
        if (typeof this.view.reply === 'function' && this.view.reply(record)) {
          cur.replied = true;
          this._schedule(step.reply);
          return;
        }
        wait += step.reply; // nothing to show: the move keeps the whole beat
      }
      cur.replied = false;
      cur.next++;
      if (cur.next >= cur.steps.length && step.reply > 0 && wait === step.wait) wait += step.reply; // the last move keeps its whole beat
      this.view.move(record);
      if (wait > 0) { this._schedule(wait); return; }
    }
    if (cur.open) return; // every move is on the board; _confirmed() goes on from here
    this._finish();
    if (this.queue.length) this._schedule(END_MS);
  }

  /** The run is over: finish the game on screen at once. The ones never shown stay skipped. */
  flush() {
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    if (this.current) {
      const { game, steps } = this.current;
      while (this.current.next < steps.length) this.view.move(game.records[steps[this.current.next++].i]);
      this._finish();
    }
    this.queue = [];
    this.view.setAnalysed(Math.max(this.analysed, this.total));
  }

  stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.current = null;
  }
}
