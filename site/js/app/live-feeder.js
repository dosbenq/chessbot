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
    const game = this.queue.pop(); // the newest; the older ones are skipped
    this.queue = [];
    if (!game) return false;
    this.view.startGame({ id: game.index + 1, total: game.total, white: game.white, black: game.black, color: game.color });
    this.current = { game, steps: planGame(game.records), next: 0 };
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
      const step = cur.steps[cur.next++];
      this.view.move(cur.game.records[step.i]);
      if (step.wait > 0) { this._schedule(step.wait); return; }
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
