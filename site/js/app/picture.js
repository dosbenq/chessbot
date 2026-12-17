// The board beside the copy: the "picture" of the page (#191 stage 1).
//
// At rest it shows one real position with a gap in it, and the visitor may
// play on from there. While an import runs it shows the games being read, one
// move at a calm pace, with the player's colour at the bottom.
//
// It uses the board from site/js/board/ as is.

import { Board } from '../board/board.js';
import { Chess } from '../../vendor/chess.js/chess.js';

/** 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nd4 4.Nxe5 Qg5: the pawn on e5 was a trap. */
const HERO_MOVES = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nd4', 'Nxe5', 'Qg5'];
const START = new Chess().fen();
const STEP_MS = 1100; // one move shown every this often while games are read
const DWELL_STEPS = 2; // a finished line stays on screen this many steps
const MAX_BEHIND = 4; // never show a game more than this many games behind the analysis
const SHOWN_PLIES = 6; // moves played out on screen per game; earlier ones are set up at once

function heroPosition() {
  const c = new Chess();
  let last = null;
  for (const san of HERO_MOVES) last = c.move(san);
  return { fen: c.fen(), lastMove: [last.from, last.to] };
}

export class Picture {
  /**
   * @param {HTMLElement} el            the board's element
   * @param {object} caption            {kicker, text, reset} elements
   */
  constructor(el, caption) {
    this.el = el;
    this.caption = caption;
    this.hero = heroPosition();
    el.setAttribute('aria-label', 'Example position. White to move after 4…Qg5, which attacks the knight on e5 and the pawn on g2.');
    this.board = new Board(el, { fen: this.hero.fen, movableColor: 'both' });
    this.board.setPosition(this.hero.fen, { animate: false, lastMove: this.hero.lastMove });
    this.heroCaption = caption.text.innerHTML;
    this.heroKicker = caption.kicker.textContent;
    this.mode = 'hero';
    this.timer = null;
    this.loaded = []; // games downloaded so far, shown while nothing has been analysed yet
    this.cursor = 0;
    el.addEventListener('board:move', () => {
      if (this.mode === 'hero') caption.reset.hidden = false;
    });
    caption.reset.addEventListener('click', () => this.showHero());
  }

  /** Back to the example position. */
  showHero({ animate = true } = {}) {
    this._stopReading();
    this.mode = 'hero';
    this.loaded = [];
    this.el.inert = false;
    this.board.setMovableColor('both');
    this.board.setOrientation('white');
    this.board.setPosition(this.hero.fen, { animate, lastMove: this.hero.lastMove });
    this.caption.kicker.textContent = this.heroKicker;
    this.caption.text.innerHTML = this.heroCaption;
    this.caption.reset.hidden = true;
  }

  /** Start showing games as they are read. ``username`` decides the orientation. */
  startReading(username, total) {
    this._stopReading();
    this.mode = 'reading';
    this.username = username;
    this.total = total;
    this.latest = null; // newest game the adapter reported
    this.loaded = [];
    this.cursor = 0;
    this.shown = null; // {index, moves, ply, dwell}
    this.board.cancelInteraction();
    this.board.setMovableColor('none');
    // While games are read the board is an illustration: out of the tab order and
    // quiet for screen readers (it would otherwise announce every move).
    this.el.inert = true;
    this.caption.reset.hidden = true;
    this.board.setOrientation('white');
    this.board.setPosition(START, { animate: true });
    this.caption.kicker.textContent = 'Your games';
    this.caption.text.textContent = 'Each one appears here as it is checked.';
    this.timer = setInterval(() => this._step(), STEP_MS);
  }

  /**
   * Games that finished downloading: [{index, white, black, moves (SAN)}]. They are
   * what the board shows, in turn, until the analysis has a game of its own to show.
   */
  addLoaded(games) {
    if (this.mode !== 'reading') return;
    this.loaded.push(...games);
    if (!this.shown) this._step();
  }

  /**
   * Rest on one of the player's own mistakes (the position before the move) with
   * a line about it. ``color`` is the side the player had.
   */
  showMoment({ fen, color, kicker, text }) {
    this._stopReading();
    this.mode = 'moment';
    this.loaded = [];
    this.board.cancelInteraction();
    this.board.setMovableColor('none');
    this.el.inert = false;
    this.board.setOrientation(color);
    this.board.setPosition(fen, { animate: false });
    this.el.setAttribute('aria-label', `Position from your games: ${text}`);
    this.caption.kicker.textContent = kicker;
    this.caption.text.textContent = text;
    this.caption.reset.hidden = true;
  }

  /** The adapter's latest word on the game under analysis. */
  feed(game, total) {
    if (this.mode !== 'reading') return;
    this.total = total;
    if (!this.latest || game.index >= this.latest.index) this.latest = game;
    if (this.shown && this.shown.index === game.index) this.shown.moves = game.moves;
    if (!this.shown) this._step();
  }

  stop() { this._stopReading(); }

  _stopReading() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The next of the downloaded games, in turn, while the analysis has none to show. */
  _nextLoaded() {
    if (!this.loaded.length) return null;
    const g = this.loaded[this.cursor % this.loaded.length];
    this.cursor += 1;
    return { ...g, fromLoaded: true };
  }

  _step() {
    const s = this.shown;
    const finished = s && s.ply >= s.moves.length;
    const behind = s && this.latest && this.latest.index - s.index > MAX_BEHIND;
    if (!this.latest) {
      // Waiting for the analysis: show the games already downloaded, one after another.
      if (!s || (finished && (s.dwell += 1) > DWELL_STEPS && this.loaded.length > 1)) {
        const g = this._nextLoaded();
        if (g) this._show(g);
        return;
      }
    } else if (!s || s.fromLoaded || behind || (finished && (s.dwell += 1) > DWELL_STEPS && this.latest.index !== s.index)) {
      this._show(this.latest);
      return;
    }
    if (finished) return;
    const san = s.moves[s.ply];
    const m = this.board.chess.moves({ verbose: true }).find((x) => x.san === san);
    if (!m) { s.ply = s.moves.length; return; }
    this.board.move(m.from, m.to, m.promotion);
    s.ply += 1;
  }

  _show(game) {
    const youAreWhite = !this.username || String(game.white).toLowerCase() === String(this.username).toLowerCase();
    // Set up the game a few moves before where its known moves end, then play
    // those out, so each game on screen is recent and short.
    const skip = Math.max(0, game.moves.length - SHOWN_PLIES);
    const c = new Chess();
    let last = null;
    for (const san of game.moves.slice(0, skip)) {
      try { last = c.move(san); } catch { break; }
    }
    this.shown = { index: game.index, moves: game.moves, ply: skip, dwell: 0, fromLoaded: !!game.fromLoaded };
    this.board.setOrientation(youAreWhite ? 'white' : 'black');
    this.board.setPosition(skip ? c.fen() : START, { animate: true, lastMove: last ? [last.from, last.to] : null });
    const opponent = youAreWhite ? game.black : game.white;
    if (game.fromLoaded) {
      const n = this.loaded.length;
      this.caption.kicker.textContent = `Your games, loaded: ${n}`;
      this.caption.text.textContent = `You played ${youAreWhite ? 'White' : 'Black'} against ${opponent}.`;
    } else {
      this.caption.kicker.textContent = `From game ${game.index + 1} of ${this.total}`;
      this.caption.text.textContent = `You played ${youAreWhite ? 'White' : 'Black'} against ${opponent}.`;
    }
  }
}
