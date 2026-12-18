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

import { planGame, END_MS } from '../live/pace.js';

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

  /** A game was analysed: {index, total, white, black, color, result, records, flagged}. */
  push(game) {
    if (this.stopped) return;
    this.analysed += 1;
    if (Number.isFinite(game.total)) this.total = game.total;
    this.view.setAnalysed(this.analysed);
    this.queue.push(game);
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
    this.current = { game, steps, next: 0, replied: false };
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
    const cur = this.current;
    while (cur.next < cur.steps.length) {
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
