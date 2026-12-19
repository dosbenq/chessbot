// A chess board: pieces, movement and feel (#179 stage 5, story CB-5).
//
//   import { Board } from './js/board/board.js';
//   const board = new Board(el, {
//     fen,                  // start position (default: the initial position)
//     orientation,          // 'white' (default) or 'black': the side at the bottom
//     theme,                // board theme: 'green' (default), 'stone' or 'tide'
//     movableColor,         // who may move with pointer or keyboard:
//                           //   'white', 'black', 'both' (default) or 'none'
//     onMove,               // called with chess.js's move object after every move
//     coordinates,          // show coordinates (default true)
//   });
//
//   board.setPosition(fen, { animate, lastMove })  show a position; pieces slide
//   board.move(from, to, promotion?)               make a move, animated; returns
//                                                  the move or null if illegal
//   board.undo()  board.reset()  board.flip()  board.setOrientation(color)
//   board.setTheme(name)  board.setMovableColor(color)  board.fen()
//   board.cancelInteraction()                      drop any selection, drag or picker
//   board.destroy()
//
// Legality comes from the vendored chess.js (site/vendor/chess.js/); the board
// never decides what is legal on its own.
//
// Hook for the arrows layer (stage 6). The board draws no arrows, but gives:
//   board.marksLayer        an <svg viewBox="0 0 8 8"> at --z-board-marks, above
//                           resting pieces and hints, under the dragged piece;
//                           one unit is one square, (0, 0) the top-left corner
//   board.squareCentre(sq)  {x, y} of a square's centre in those units
//   board.squareAt(clientX, clientY, rect?)   square under a point, or null
//   events on the board element, each a CustomEvent whose detail has
//   {square, clientX, clientY, shiftKey, altKey, ctrlKey, metaKey, pointerType}:
//     'board:rightdown', 'board:rightmove', 'board:rightup'  right-button presses
//     'board:leftdown'    any left press on the board (to clear marks)
//     'board:move'        after any move (detail: {move}), so marks can clear
//     'board:orientation' after a flip (detail: {orientation})
//   The context menu is suppressed on the board.

import { Chess } from '../../vendor/chess.js/chess.js';
import { SQUARES, FILES, toScreen, fromScreen, placement, isLight, pieceName, distance, pixelNudge } from './geometry.js';
import { at, slide, stopSlide, currentPos, fadeOutAndRemove, fadeIn, motionFor, number } from './motion.js';
import { PromotionPicker } from './promotion.js';
import { attachInput } from './input.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PIECE_ROOT = new URL('../../assets/pieces/', import.meta.url);
const CODES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];

// The piece-set hook (#231): the set is the data-pieces attribute on <html>, which the
// settings panel writes (css/board.css draws it). Applied here too from the saved choice,
// so a page that has no header still shows the set the visitor picked.
const SETS = ['cburnett', 'chessnut', 'merida', 'fantasy', 'spatial', 'studio'];
// Sets drawn as pictures rather than vectors (#349): 512 px for one device pixel per CSS pixel,
// 1024 px for more, the same choice css/board.css makes with image-set().
const RASTER = new Set(['studio']);
function applySavedSet() {
  const root = document.documentElement;
  if (root.hasAttribute('data-pieces')) return;
  try {
    const saved = localStorage.getItem('gf-pieces');
    if (SETS.includes(saved)) root.setAttribute('data-pieces', saved);
  } catch { /* storage blocked: the default set */ }
}
applySavedSet();
const currentSet = () => document.documentElement.getAttribute('data-pieces') || SETS[0];
const pieceFile = (set, code) => (RASTER.has(set) ? `${set}/${code}-${(window.devicePixelRatio || 1) > 1 ? 1024 : 512}.webp` : `${set}/${code}.svg`);

const preloaded = new Set();
/** Fetch and decode every piece image of the current set once, so the first lift or slide never waits to rasterise. */
function preloadPieces() {
  const set = currentSet();
  const key = pieceFile(set, 'wK');
  if (preloaded.has(key)) return;
  preloaded.add(key);
  for (const code of CODES) {
    const img = new Image();
    img.src = new URL(pieceFile(set, code), PIECE_ROOT).href;
    if (img.decode) img.decode().catch(() => {});
  }
}
// A new set chosen while the page is open is decoded before it is shown.
new MutationObserver(preloadPieces).observe(document.documentElement, { attributes: true, attributeFilter: ['data-pieces'] });

export class Board {
  constructor(el, options = {}) {
    this.el = el;
    this.chess = new Chess(options.fen || undefined);
    this.orientation = options.orientation === 'black' ? 'black' : 'white';
    this.movableColor = options.movableColor || 'both';
    this.onMove = options.onMove || null;
    this.coordinates = options.coordinates !== false;
    this.pieces = new Map(); // square -> piece element
    this.selected = null;
    this.lastMove = null;
    this.cursor = null; // keyboard focus square
    this.drag = null; // the piece in the hand, see input.js
    this.pending = null; // a promotion waiting for the picker
    this._hoverEl = null; // the movable piece under the mouse
    preloadPieces();
    this._build();
    if (options.theme) this.setTheme(options.theme);
    this._sync({ animate: false });
    this._render();
    this._detach = attachInput(this);
    this._unsnap = keepOnPixels(el);
  }

  // ------------------------------------------------------------ building

  _build() {
    const el = this.el;
    el.classList.add('cb-board');
    el.tabIndex = 0;
    el.setAttribute('role', 'application');
    el.setAttribute('aria-roledescription', 'chess board');
    if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', 'Chess board');
    el.innerHTML = '';

    // Squares, highlights, hints and marks sit in a layer clipped to the board's
    // rounded corners. Pieces sit outside it, so a piece in the hand can leave
    // the board without being cut off. The clip creates no stacking context, so
    // every layer still orders by its --z-board-* token.
    this.clip = div('cb-clip');
    el.appendChild(this.clip);
    this.squaresEl = div('cb-squares');
    this.squaresEl.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 64; i++) this.squaresEl.appendChild(div('cb-sq'));
    this.clip.appendChild(this.squaresEl);

    this.hl = {
      last: [div('cb-hl cb-hl--last'), div('cb-hl cb-hl--last')],
      selected: div('cb-hl cb-hl--selected'),
      check: div('cb-hl cb-hl--check'),
      target: div('cb-hl cb-hl--target'),
      focus: div('cb-hl cb-hl--focus'),
    };
    for (const h of [...this.hl.last, this.hl.selected, this.hl.check, this.hl.target, this.hl.focus]) {
      h.hidden = true;
      h.setAttribute('aria-hidden', 'true');
      this.clip.appendChild(h);
    }

    this.hintsLayer = svg('cb-hints');
    this.marksLayer = svg('cb-marks');
    this.clip.append(this.hintsLayer, this.marksLayer);

    // The contact shadow and the ghost of a lifted piece. Created before any
    // piece, so at the same layer the piece in the hand paints over its shadow.
    this.shadowEl = div('cb-shadow');
    this.shadowEl.hidden = true;
    this.ghostEl = div('cb-piece cb-ghost');
    this.ghostEl.hidden = true;
    el.append(this.shadowEl, this.ghostEl);

    this.picker = new PromotionPicker(this);
    el.appendChild(this.picker.el);

    this.help = div('sr-only');
    this.help.id = `cb-help-${Math.random().toString(36).slice(2, 8)}`;
    this.help.textContent = 'Arrow keys move between squares. Enter or Space picks up a piece and puts it down. Escape cancels.';
    this.live = div('sr-only');
    this.live.setAttribute('aria-live', 'polite');
    el.append(this.help, this.live);
    el.setAttribute('aria-describedby', this.help.id);

    this._drawCoords();
  }

  _drawCoords() {
    const cells = this.squaresEl.children;
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const cell = cells[row * 8 + col];
        const sq = fromScreen(col, row, this.orientation);
        cell.className = `cb-sq ${isLight(sq) ? 'is-light' : 'is-dark'}`;
        cell.textContent = '';
        if (!this.coordinates) continue;
        if (col === 0) cell.appendChild(span('cb-coord cb-coord--rank', sq[1]));
        if (row === 7) cell.appendChild(span('cb-coord cb-coord--file', sq[0]));
      }
    }
  }

  // ------------------------------------------------------------ public API

  fen() { return this.chess.fen(); }
  turn() { return this.chess.turn() === 'w' ? 'white' : 'black'; }

  /** Show ``fen``. Pieces that moved slide, captured ones fade (unless ``animate`` is false). */
  setPosition(fen, { animate = true, lastMove = null } = {}) {
    this._cancelPointer();
    this.picker.close(null);
    this.chess.load(fen);
    this.selected = null;
    this.lastMove = lastMove;
    this._sync({ animate, hints: lastMove ? [lastMove] : [] });
    this._render();
  }

  /** Make a move, animated as a slide. Returns chess.js's move object, or null when illegal. */
  move(from, to, promotion) {
    this._cancelPointer();
    this.picker.close(null);
    return this._commit(from, to, promotion, { source: 'api' });
  }

  undo() {
    this._cancelPointer();
    this.picker.close(null);
    const m = this.chess.undo();
    if (!m) return null;
    const prev = this.chess.history({ verbose: true }).at(-1);
    this.lastMove = prev ? [prev.from, prev.to] : null;
    this.selected = null;
    // Replay the move backwards: the mover slides home, a captured piece fades back in.
    this._sync({ hints: reverseHints(m) });
    this._render();
    this._announce(`Took back ${m.san}`);
    return m;
  }

  reset(fen) {
    this.setPosition(fen || new Chess().fen(), { animate: true });
  }

  flip() { this.setOrientation(this.orientation === 'white' ? 'black' : 'white'); }

  setOrientation(color) {
    color = color === 'black' ? 'black' : 'white';
    if (color === this.orientation) return;
    this._cancelPointer();
    this.picker.close(null);
    this.orientation = color;
    this._promoEpoch = (this._promoEpoch || 0) + 1;
    // A flip is a change of view, not a move: everything is redrawn in place at once.
    for (const [sq, el] of this.pieces) {
      stopSlide(el);
      const p = toScreen(sq, color);
      el.style.transform = at(p.x, p.y);
    }
    this._drawCoords();
    this._render();
    this.el.dispatchEvent(new CustomEvent('board:orientation', { detail: { orientation: color } }));
  }

  setTheme(name) { this.el.dataset.board = name; }

  setMovableColor(color) {
    this.movableColor = color;
    if (this.selected && !this.pickable(this.selected)) this.select(null);
  }

  /** Drop whatever the user is doing: a drag glides home, a picker closes, the selection clears. */
  cancelInteraction() {
    this._cancelPointer();
    this.picker.close(null);
    this.select(null);
  }

  squareCentre(sq) {
    const p = toScreen(sq, this.orientation);
    return { x: p.x + 0.5, y: p.y + 0.5 };
  }

  squareAt(x, y, rect = this.el.getBoundingClientRect()) {
    const col = Math.floor(((x - rect.left) / rect.width) * 8);
    const row = Math.floor(((y - rect.top) / rect.height) * 8);
    return fromScreen(col, row, this.orientation);
  }

  destroy() {
    if (this._detach) this._detach();
    if (this._unsnap) this._unsnap();
    this.el.innerHTML = '';
    this.el.classList.remove('cb-board');
  }

  // ------------------------------------------------------------ rules

  /** Can the user pick up the piece on ``sq`` now? */
  pickable(sq) {
    const p = this.chess.get(sq);
    if (!p || this.chess.isGameOver() || this.picker.open) return false;
    if (p.color !== this.chess.turn()) return false;
    const mc = this.movableColor;
    return mc === 'both' || (mc === 'white' && p.color === 'w') || (mc === 'black' && p.color === 'b');
  }

  /** Legal destination squares for the piece on ``sq`` (a Set). */
  targets(sq) {
    if (!sq) return new Set();
    if (this._targetsFor === sq && this._targetsFen === this.chess.fen()) return this._targets;
    const set = new Set(this.chess.moves({ square: sq, verbose: true }).map((m) => m.to));
    this._targetsFor = sq;
    this._targetsFen = this.chess.fen();
    this._targets = set;
    return set;
  }

  select(sq) {
    if (sq === this.selected) return;
    this.selected = sq;
    this._render({ fadeHints: true });
    if (sq) {
      const p = this.chess.get(sq);
      const n = this.targets(sq).size;
      this._announce(`${pieceName(p)} on ${sq} picked up, ${n} legal ${n === 1 ? 'move' : 'moves'}`);
    }
  }

  /**
   * A move the user asked for (click, drop or key). Opens the promotion
   * picker when needed. ``dropped`` means the piece is already on ``to``
   * (it was dragged there), so it lands without sliding.
   */
  async userMove(from, to, { dropped = false, keyboard = false } = {}) {
    const legal = this.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!legal.length) return null;
    let promotion;
    if (legal[0].promotion) {
      const piece = this.pieces.get(from);
      const epoch = this._promoEpoch = (this._promoEpoch || 0) + 1;
      if (dropped && piece) {
        // Keep the pawn on the promotion square while the choice is made.
        const p = toScreen(to, this.orientation);
        piece.style.transform = at(p.x, p.y);
        piece.classList.add('is-held');
      }
      const fenBefore = this.chess.fen();
      this.pending = { from, to, dropped };
      this._render();
      promotion = await this.picker.show(this.chess.turn(), to, toScreen(to, this.orientation), keyboard || this.el.matches(':focus-visible'));
      this.pending = null;
      if (piece) piece.classList.remove('is-held');
      // The position changed while the picker was open (a new position, an
      // undo, a flip): that change already put every piece where it belongs.
      if (this.chess.fen() !== fenBefore || this._promoEpoch !== epoch) { this._render(); return null; }
      if (!promotion) {
        if (dropped && piece && this.pieces.get(from) === piece) {
          const home = toScreen(from, this.orientation);
          slide(piece, toScreen(to, this.orientation), home, motionFor('snap'));
        }
        this._render();
        if (keyboard) this.el.focus({ preventScroll: true });
        return null;
      }
      if (keyboard) this.el.focus({ preventScroll: true });
    }
    return this._commit(from, to, promotion, { dropped, source: 'user' });
  }

  _commit(from, to, promotion, { dropped = false, source = 'api' } = {}) {
    let m;
    try {
      m = this.chess.move({ from, to, promotion: promotion || 'q' });
    } catch {
      return null; // chess.js throws on an illegal move
    }
    this.selected = null;
    this.lastMove = [m.from, m.to];
    this._sync({ hints: moveHints(m), snap: dropped ? new Set([m.to]) : null });
    this._render();
    const who = m.color === 'w' ? 'White' : 'Black';
    let note = '';
    if (this.chess.isCheckmate()) note = ', checkmate';
    else if (this.chess.isCheck()) note = ', check';
    else if (this.chess.isDraw()) note = ', draw';
    this._announce(`${who} ${m.san}${note}`);
    if (this.onMove) this.onMove(m, { source });
    this.el.dispatchEvent(new CustomEvent('board:move', { detail: { move: m, source } }));
    return m;
  }

  // ------------------------------------------------------------ pieces

  _makePiece(code, sq) {
    const el = div(`cb-piece cb-piece-img ${code}`);
    el._code = code;
    el._sq = sq;
    const p = toScreen(sq, this.orientation);
    el.style.transform = at(p.x, p.y);
    this.el.appendChild(el);
    return el;
  }

  _setCode(el, code) {
    el.classList.remove(el._code);
    el.classList.add(code);
    el._code = code;
  }

  /** Where ``el`` is on screen now, in squares: in the hand, mid-slide, or at rest. */
  _shownPos(el) {
    if (this.drag && this.drag.el === el && this.drag.pos) return this.drag.pos;
    return currentPos(el, toScreen(el._sq, this.orientation));
  }

  /**
   * Make the piece elements match the game. Pieces that stay are not touched
   * (a slide already running on one finishes at its end). A piece that moves
   * slides from wherever it is on screen now, so a new move in the middle of
   * an animation never makes anything jump. ``hints`` are [from, to] pairs
   * saying exactly which piece went where; ``snap`` holds squares whose piece
   * appears there at once (it was dropped there by hand).
   */
  _sync({ animate = true, hints = [], snap = null } = {}) {
    this._hover(null);
    const next = placement(this.chess.fen());
    if (!this.drag) this.ghostEl.hidden = true;
    this._promoEpoch = (this._promoEpoch || 0) + 1; // a promotion still being chosen is void
    for (const el of this.pieces.values()) {
      if (!el.classList.contains('is-held')) continue; // a pawn waiting on the promotion square goes home
      el.classList.remove('is-held');
      const home = toScreen(el._sq, this.orientation);
      el.style.transform = at(home.x, home.y);
    }
    const motion = animate ? motionFor('move') : { dur: 0, easing: 'linear' };
    const hinted = new Set(hints.map((h) => h[1]));
    const keep = new Map();
    const wanted = [];
    for (const [sq, code] of next) {
      const el = this.pieces.get(sq);
      if (el && el._code === code && !hinted.has(sq)) keep.set(sq, el);
      else wanted.push(sq);
    }
    const spare = new Map();
    for (const [sq, el] of this.pieces) if (keep.get(sq) !== el) spare.set(sq, el);
    const placed = new Map(keep);

    const moveTo = (el, to) => {
      const from = this._shownPos(el);
      if (this.drag && this.drag.el === el) this._endDrag();
      if (el._code !== next.get(to)) this._setCode(el, next.get(to)); // a promotion
      el._sq = to;
      placed.set(to, el);
      const dest = toScreen(to, this.orientation);
      slide(el, from, dest, snap && snap.has(to) ? { dur: 0 } : motion);
    };

    for (const [from, to] of hints) {
      const i = wanted.indexOf(to);
      const el = spare.get(from);
      if (i < 0 || !el) continue;
      const want = next.get(to);
      // The described piece, or one that changes on arrival (a promotion, or one taken back).
      if (el._code[0] !== want[0]) continue;
      spare.delete(from);
      wanted.splice(i, 1);
      moveTo(el, to);
    }
    for (const to of wanted) {
      const code = next.get(to);
      let best = null;
      let bestD = Infinity;
      for (const [from, el] of spare) {
        if (el._code !== code) continue;
        const d = distance(from, to);
        if (d < bestD) { best = from; bestD = d; }
      }
      if (best) {
        const el = spare.get(best);
        spare.delete(best);
        moveTo(el, to);
      } else {
        const el = this._makePiece(code, to);
        placed.set(to, el);
        fadeIn(el, motion);
      }
    }
    // Captured pieces fade out underneath the arriving piece, over the same time.
    for (const el of spare.values()) {
      if (this.drag && this.drag.el === el) this._endDrag();
      fadeOutAndRemove(el, motion);
    }
    this.pieces = placed;
  }

  // ------------------------------------------------------------ drag helpers (used by input.js)

  /** The mouse is over ``sq`` (null: off the board, or a press began): lift the look of a movable piece there. */
  _hover(sq) {
    const el = sq && !this.drag && this.pickable(sq) ? this.pieces.get(sq) || null : null;
    if (el === this._hoverEl) return;
    if (this._hoverEl) this._hoverEl.classList.remove('is-hover');
    this._hoverEl = el;
    if (el) el.classList.add('is-hover');
    this.el.classList.toggle('is-grabbable', !!el);
  }

  /** Lift the piece on ``sq`` into the hand. ``rect`` is the board's rectangle, read once by the caller. */
  _startDrag(sq, rect, x, y, lift) {
    const el = this.pieces.get(sq);
    if (!el) return null;
    stopSlide(el);
    const S = rect.width / 8;
    this.drag = { el, sq, rect, S, lift, pos: null, over: null };
    this._hover(null);
    this.el.classList.toggle('is-touch-drag', lift > 0);
    el.classList.add('is-dragging');
    this.ghostEl.className = `cb-piece cb-ghost cb-piece-img ${el._code}`;
    const home = toScreen(sq, this.orientation);
    this.ghostEl.style.transform = at(home.x, home.y);
    this.ghostEl.hidden = false;
    this.shadowEl.hidden = false;
    this._dragTo(x, y);
    return this.drag;
  }

  /** Centre the piece in the hand under (x, y), less the touch lift. Writes transforms only. */
  _dragTo(x, y) {
    const d = this.drag;
    if (!d) return;
    const pos = { x: (x - d.rect.left) / d.S - 0.5, y: (y - d.rect.top) / d.S - 0.5 - d.lift };
    d.pos = pos;
    const t = at(pos.x, pos.y);
    d.el.style.transform = t;
    this.shadowEl.style.transform = t;
  }

  /** The square under the centre of the piece in the hand, or null off the board. */
  _dragSquare(x, y) {
    const d = this.drag;
    if (!d) return null;
    const r = d.rect;
    // A raised piece near the top edge still counts as over the top row.
    const cy = Math.min(Math.max(r.top, y - d.lift * d.S), r.bottom - 0.5);
    return this.squareAt(x, cy, r);
  }

  _showTarget(sq) {
    const d = this.drag;
    if (!d || d.over === sq) return;
    d.over = sq;
    place(this.hl.target, sq, this.orientation);
  }

  /** Release: the piece has landed or is about to glide home; hide the lift's extras. */
  _endDrag() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.el.classList.remove('is-dragging');
    this.shadowEl.hidden = true;
    this.hl.target.hidden = true;
    return d;
  }

  /** An illegal or cancelled drop: glide from the hand back home, then drop the ghost. */
  _snapBack(instant = false) {
    const d = this.drag;
    if (!d) return;
    const from = d.pos || toScreen(d.sq, this.orientation);
    this._endDrag();
    const home = toScreen(d.sq, this.orientation);
    const motion = instant ? { dur: 0 } : motionFor('snap');
    d.el.classList.add('is-returning');
    slide(d.el, from, home, motion, () => {
      d.el.classList.remove('is-returning');
      if (!this.drag) this.ghostEl.hidden = true;
    });
  }

  /** Stop a press in progress; a piece in the hand glides home (and on, if the position changes). */
  _cancelPointer() {
    if (this._input) this._input.cancel();
    if (this.drag) this._snapBack();
  }

  // ------------------------------------------------------------ highlights

  _render({ fadeHints = false } = {}) {
    const o = this.orientation;
    const sel = this.pending ? this.pending.from : this.selected;
    const last = this.lastMove || [];
    this.hl.last.forEach((h, i) => place(h, last[i] && last[i] !== sel ? last[i] : null, o));
    place(this.hl.selected, sel, o);
    let check = null;
    if (this.chess.inCheck()) {
      const turn = this.chess.turn();
      check = SQUARES.find((sq) => {
        const p = this.chess.get(sq);
        return p && p.type === 'k' && p.color === turn;
      });
    }
    place(this.hl.check, check, o);
    this._renderHints(this.pending ? null : this.selected, fadeHints);
    this._renderFocus();
  }

  _renderHints(sq, fade) {
    const key = sq ? `${sq}|${this.chess.fen()}|${this.orientation}` : '';
    if (key === this._hintsKey) return;
    this._hintsKey = key;
    const g = this.hintsLayer;
    if (!sq) { g.innerHTML = ''; return; }
    const dot = number('--dot-size') / 2;
    const w = number('--capture-ring-width');
    let html = '';
    for (const to of this.targets(sq)) {
      const c = this.squareCentre(to);
      html += this.chess.get(to)
        ? `<circle class="cb-hint cb-hint--capture" cx="${c.x}" cy="${c.y}" r="${0.5 - w / 2}" stroke-width="${w}"/>`
        : `<circle class="cb-hint cb-hint--dot" cx="${c.x}" cy="${c.y}" r="${dot}"/>`;
    }
    g.innerHTML = html;
    if (fade) fadeIn(g, motionFor('fade-in'));
  }

  _renderFocus() {
    place(this.hl.focus, this.cursor, this.orientation);
  }

  setCursor(sq, announce = true) {
    this.cursor = sq;
    this._renderFocus();
    if (sq && announce) {
      const p = this.chess.get(sq);
      const t = this.selected && this.targets(this.selected).has(sq) ? ', legal move' : '';
      this._announce(`${sq}, ${p ? pieceName(p) : 'empty'}${t}`);
    }
  }

  _announce(text) {
    this.live.textContent = text;
  }
}

// ------------------------------------------------------------ helpers

/**
 * Keep the board's top-left corner on a whole device pixel (#349). The board's side is a whole
 * number of pixels, but centring it can put its corner on a fraction of one, and then every piece
 * picture is resampled and soft. The nudge is a translate of under one device pixel, worked out
 * again whenever the board or the page around it changes size or the pixel ratio changes.
 */
function keepOnPixels(el) {
  if (typeof ResizeObserver === 'undefined') return () => {};
  let nudge = { x: 0, y: 0 };
  let frame = 0;
  let media = null;
  const measure = () => {
    frame = 0;
    const dpr = window.devicePixelRatio || 1;
    const r = el.getBoundingClientRect();
    const x = r.left - nudge.x + window.scrollX;
    const y = r.top - nudge.y + window.scrollY;
    const next = { x: pixelNudge(x, dpr), y: pixelNudge(y, dpr) };
    if (next.x !== nudge.x || next.y !== nudge.y) {
      nudge = next;
      el.style.translate = next.x || next.y ? `${next.x}px ${next.y}px` : '';
    }
    if (media) media.removeEventListener('change', schedule);
    media = matchMedia(`(resolution: ${dpr}dppx)`);
    media.addEventListener('change', schedule);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  const ro = new ResizeObserver(schedule);
  ro.observe(el);
  ro.observe(document.documentElement);
  window.addEventListener('resize', schedule);
  measure();
  return () => {
    ro.disconnect();
    window.removeEventListener('resize', schedule);
    if (media) media.removeEventListener('change', schedule);
    if (frame) cancelAnimationFrame(frame);
    el.style.translate = '';
  };
}

/** Which piece went where in a move: the mover and, when castling, the rook. */
function moveHints(m) {
  const hints = [[m.from, m.to]];
  if (m.flags.includes('k') || m.flags.includes('q')) {
    const r = m.color === 'w' ? '1' : '8';
    hints.push(m.flags.includes('k') ? [`h${r}`, `f${r}`] : [`a${r}`, `d${r}`]);
  }
  return hints;
}

function reverseHints(m) {
  return moveHints(m).map(([a, b]) => [b, a]);
}

function place(el, sq, orientation) {
  if (!sq) { el.hidden = true; return; }
  const p = toScreen(sq, orientation);
  el.style.transform = at(p.x, p.y);
  el.hidden = false;
}

function div(cls) {
  const el = document.createElement('div');
  el.className = cls;
  return el;
}

function span(cls, text) {
  const el = document.createElement('span');
  el.className = cls;
  el.textContent = text;
  return el;
}

function svg(cls) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('class', cls);
  el.setAttribute('viewBox', '0 0 8 8');
  el.setAttribute('aria-hidden', 'true');
  return el;
}

export { FILES, SQUARES };
