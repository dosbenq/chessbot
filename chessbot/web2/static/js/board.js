// The board view: draws a position and animates the change to the next one.
//
// Speed rules followed here:
//  * one element per piece (at most 32), positioned only with CSS transforms,
//    so moving a piece never triggers layout;
//  * a new position is applied as a difference: pieces that did not move are
//    not touched, a moved piece keeps its element and slides (or snaps, when
//    it was dragged there);
//  * the board's size is read once per resize (ResizeObserver), never during
//    a move; dragging reads the board rectangle once, at the start.

import { placement, sqName } from './fen.js';
import { pieceClass } from './pieces.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// A CSS transition is at progress 0 on the frame that starts it, so the first
// frame after a move would show the piece where it was. Starting every glide
// one frame in (a negative delay, with the duration lengthened by the same
// amount) makes that first frame already show movement, and the piece still
// lands ``ms`` after the frame that applied the move.
const PRE_ROLL_MS = 16;
function glide(el, ms) {
  el.style.transitionDuration = `${ms + PRE_ROLL_MS}ms`;
  el.style.transitionDelay = `-${PRE_ROLL_MS}ms`;
}

// Glide times in ms, [one square, seven squares] (see BoardView.glideMs).
const NORMAL = { player: [80, 100], opponent: [110, 130], view: [110, 110], step: [95, 95] };
const GLIDES = {
  fast: { player: [40, 40], opponent: [60, 75], view: [60, 60], step: [50, 50] },
  normal: NORMAL,
  slow: Object.fromEntries(Object.entries(NORMAL).map(([k, [a, b]]) => [k, [Math.round(a * 1.7), Math.round(b * 1.7)]])),
};

export class BoardView {
  constructor(root) {
    this.root = root;
    this.orientation = 'white';
    this.pieces = new Map(); // square index -> element
    this.speed = 1;
    this.level = 'fast';
    this.size = 0;
    this.marksLayer = root.querySelector('.marks');
    this.piecesLayer = root.querySelector('.pieces');
    this.coordsLayer = root.querySelector('.coords');
    this.svg = root.querySelector('svg.drawings');
    this.hover = document.createElement('i');
    this.hover.className = 'mk hover';
    this.hover.hidden = true;
    root.querySelector('.overlay-marks').appendChild(this.hover);
    this.badgeLayer = document.createElement('div');
    this.badgeLayer.className = 'badges';
    root.querySelector('.overlay-marks').appendChild(this.badgeLayer);
    this.dragEl = null;
    this.marksKey = '';
    new ResizeObserver((entries) => {
      const width = entries[0].contentRect.width;
      if (width && width !== this.size) {
        this.size = width;
        root.style.setProperty('--sq', `${width / 8}px`);
      }
    }).observe(root);
    this.drawCoords();
  }

  // ------------------------------------------------------------ geometry

  colRow(sq) {
    const file = sq & 7;
    const rank = sq >> 3;
    return this.orientation === 'white' ? [file, 7 - rank] : [7 - file, rank];
  }

  place(sq) {
    const [c, r] = this.colRow(sq);
    return `translate(${c * 100}%,${r * 100}%)`;
  }

  /** Square under a point, given the board rectangle; -1 when outside. */
  squareAt(x, y, rect) {
    const c = Math.floor(((x - rect.left) / rect.width) * 8);
    const r = Math.floor(((y - rect.top) / rect.height) * 8);
    if (c < 0 || c > 7 || r < 0 || r > 7) return -1;
    return this.orientation === 'white' ? c + 8 * (7 - r) : 7 - c + 8 * r;
  }

  setOrientation(color) {
    if (color === this.orientation) return;
    this.orientation = color;
    this.root.classList.toggle('flipped', color === 'black');
    for (const [sq, el] of this.pieces) {
      el.style.transition = 'none';
      el.style.transform = this.place(sq);
    }
    requestAnimationFrame(() => { for (const el of this.pieces.values()) el.style.transition = ''; });
    this.drawCoords();
    this.marksKey = '';
  }

  /** Animation speed: instant, fast (the default), normal or slow. */
  setSpeed(level) {
    this.level = level in GLIDES || level === 'instant' ? level : 'fast';
    this.speed = this.level === 'instant' ? 0 : 1; // 0: nothing glides
  }

  // ------------------------------------------------------------ pieces

  makePiece(p, sq) {
    const el = document.createElement('div');
    el.className = `pc ${pieceClass(p)}`;
    el.dataset.p = p;
    el.style.transform = this.place(sq);
    return el;
  }

  /**
   * How long a piece takes to glide ``dist`` squares (king-move distance) for
   * a move of this ``kind`` at the current speed level:
   *
   *               Fast (default)   Normal        Slow
   *   player      40 ms            80-100 ms     136-170 ms   click or typed move
   *   opponent    60-75 ms         110-130 ms    187-221 ms   the engine's move
   *   view        60 ms            110 ms        187 ms       move list, take back
   *   step        50 ms            95 ms         162 ms       each half of a reply
   *                                                           that comes with your pre-move
   *
   * A piece you drop never glides (see setPosition). Instant is 0 for everything.
   */
  glideMs(kind, dist) {
    const span = GLIDES[this.level]?.[kind] || GLIDES.fast.view;
    const t = (Math.min(Math.max(dist, 1), 7) - 1) / 6; // 0 for one square, 1 for seven
    return Math.round(span[0] + (span[1] - span[0]) * t);
  }

  /**
   * Show ``fen`` (a FEN, or a map of square to piece). ``snap`` is a set of
   * squares whose piece must appear there at once (the piece the player just
   * dropped: it is already under the pointer); ``hints`` are [from, to] pairs
   * that say which piece went where, for exact animation; ``kind`` picks the
   * glide speed (see glideMs). Returns how long the animation lasts, in ms.
   */
  setPosition(fen, { animate = true, snap = null, hints = null, kind = 'view' } = {}) {
    const next = typeof fen === 'string' ? placement(fen) : fen;
    // A described move onto a square holding the same kind of piece (knight
    // takes knight) must still slide the mover, not keep the captured one.
    const forced = new Set();
    for (const [from, to] of hints || []) {
      const el = this.pieces.get(from);
      if (el && el.dataset.p === next.get(to) && next.get(from) !== el.dataset.p) forced.add(to);
    }
    const keep = new Map();
    const wanted = [];
    for (const [sq, p] of next) {
      const el = this.pieces.get(sq);
      if (el && el.dataset.p === p && !forced.has(sq)) keep.set(sq, el);
      else wanted.push(sq);
    }
    const spare = new Map();
    for (const [sq, el] of this.pieces) if (keep.get(sq) !== el) spare.set(sq, el);
    const moved = new Map(keep);
    const slide = animate && this.speed > 0;
    let longest = 0;

    const take = (from, to) => {
      const el = spare.get(from);
      spare.delete(from);
      moved.set(to, el);
      if (el === this.dragEl) this.endDrag();
      const dist = Math.max(Math.abs((from & 7) - (to & 7)), Math.abs((from >> 3) - (to >> 3)));
      if (!slide || (snap && snap.has(to))) {
        el.classList.remove('moving');
        el.style.transition = 'none';
        el.style.transform = this.place(to);
        requestAnimationFrame(() => { el.style.transition = ''; });
        return;
      }
      const ms = this.glideMs(kind, dist);
      longest = Math.max(longest, ms);
      glide(el, ms);
      el.classList.add('moving'); // will-change only while it moves
      el.style.transform = this.place(to);
      clearTimeout(el.movingTimer);
      el.movingTimer = setTimeout(() => el.classList.remove('moving'), ms + 40);
    };

    // Moves the server described exactly come first, then the nearest same piece.
    for (const [from, to] of hints || []) {
      const i = wanted.indexOf(to);
      if (i >= 0 && spare.has(from) && spare.get(from).dataset.p === next.get(to)) {
        take(from, to);
        wanted.splice(i, 1);
      }
    }
    const created = [];
    for (const to of wanted) {
      const p = next.get(to);
      let best = -1;
      let bestDist = Infinity;
      for (const [from, el] of spare) {
        if (el.dataset.p !== p) continue;
        const d = Math.abs((from & 7) - (to & 7)) + Math.abs((from >> 3) - (to >> 3));
        if (d < bestDist) { best = from; bestDist = d; }
      }
      if (best >= 0) {
        take(best, to);
      } else {
        const el = this.makePiece(p, to);
        this.piecesLayer.appendChild(el);
        moved.set(to, el);
        if (slide && !(snap && snap.has(to))) created.push(el);
      }
    }
    // Captured pieces fade while the capturing piece glides, not after it;
    // new pieces (a promotion) fade in over the same time.
    const fade = longest || this.glideMs(kind, 1);
    for (const el of created) {
      glide(el, fade);
      el.style.opacity = '0';
      requestAnimationFrame(() => { el.style.opacity = ''; });
    }
    for (const el of spare.values()) {
      if (el === this.dragEl) this.endDrag();
      if (slide) {
        glide(el, fade);
        el.classList.add('vanish');
        setTimeout(() => el.remove(), fade + 40);
      } else {
        el.remove();
      }
    }
    this.pieces = moved;
    return slide ? Math.max(longest, created.length || spare.size ? fade : 0) : 0;
  }

  // ------------------------------------------------------------ dragging

  /**
   * Lift the piece on ``sq`` at once, centred under the point (x, y). ``lift``
   * is how far above the point the piece sits, in squares (a finger would
   * hide it otherwise). The board rectangle is read by the caller once, at
   * pointer-down; nothing here reads layout. A faint copy stays on the
   * square the piece came from.
   */
  startDrag(sq, rect, x, y, lift = 0) {
    const el = this.pieces.get(sq);
    if (!el) return false;
    if (this.dragEl) this.endDrag();
    this.dragEl = el;
    this.dragRect = rect;
    this.dragHalf = rect.width / 16;
    this.dragLift = lift * (rect.width / 8);
    el.style.transition = 'none';
    el.classList.add('dragging');
    this.root.classList.add('holding');
    const ghost = document.createElement('div');
    ghost.className = `${el.className.replace(/\b(dragging|moving|vanish)\b/g, '')} ghost`;
    ghost.style.transform = this.place(sq);
    this.piecesLayer.appendChild(ghost);
    this.ghost = ghost;
    this.dragTo(x, y);
    return true;
  }

  /** Move the lifted piece so its centre is at (x, y) less the lift. Only a transform is written. */
  dragTo(x, y) {
    const el = this.dragEl;
    if (!el) return;
    const r = this.dragRect;
    el.style.transform = `translate(${x - r.left - this.dragHalf}px,${y - r.top - this.dragHalf - this.dragLift}px)`;
  }

  /** The square under the lifted piece's centre for a pointer at (x, y); -1 when off the board. */
  dragSquare(x, y) {
    if (!this.dragRect) return -1;
    const r = this.dragRect;
    // A raised piece near the top edge still counts as on the top row.
    const cy = Math.max(r.top, y - this.dragLift);
    return this.squareAt(x, Math.min(cy, r.bottom - 0.5), r);
  }

  showHover(sq) {
    if (sq === this.hoverSq) return;
    this.hoverSq = sq;
    if (sq < 0) { this.hover.hidden = true; return; }
    this.hover.hidden = false;
    this.hover.style.transform = this.place(sq);
  }

  /**
   * Put the dragged piece back on its square: at once after a click (it only
   * lifted under the pointer), with a short glide after a drag that went nowhere.
   */
  cancelDrag(sq, instant = false) {
    const el = this.dragEl;
    if (!el) return;
    this.endDrag();
    if (instant || !this.speed) {
      el.style.transition = 'none';
      el.style.transform = this.place(sq);
      requestAnimationFrame(() => { el.style.transition = ''; });
    } else {
      el.style.transition = '';
      glide(el, this.glideMs('view', 1));
      el.style.transform = this.place(sq);
    }
  }

  endDrag() {
    if (this.dragEl) {
      this.dragEl.classList.remove('dragging');
      const el = this.dragEl;
      requestAnimationFrame(() => { if (el !== this.dragEl && el.style.transition === 'none') el.style.transition = ''; });
    }
    this.root.classList.remove('holding');
    if (this.ghost) this.ghost.remove();
    this.ghost = null;
    this.dragEl = null;
    this.dragRect = null;
    this.showHover(-1);
  }

  // ------------------------------------------------------------ marks

  /** ``marks`` is a list of [square, class, label?]; rebuilt only when it changes. */
  setMarks(marks) {
    const key = marks.map(([sq, cls, label]) => `${sq}:${cls}:${label || ''}`).join(',');
    if (key === this.marksKey) return;
    this.marksKey = key;
    let html = '';
    let badges = '';
    for (const [sq, cls, label] of marks) {
      html += `<i class="mk ${cls}" style="transform:${this.place(sq)}"></i>`;
      // A label (the place in the pre-move queue) is drawn above the pieces.
      if (label) badges += `<i class="mk badge" style="transform:${this.place(sq)}" data-n="${label}"></i>`;
    }
    this.marksLayer.innerHTML = html;
    this.badgeLayer.innerHTML = badges;
  }

  /** Arrows and circles the player drew with the right button. */
  setDrawings(arrows, circles, engine = null) {
    const point = (sq) => {
      const [c, r] = this.colRow(sq);
      return [c + 0.5, r + 0.5];
    };
    const parts = [];
    for (const sq of circles) {
      const [x, y] = point(sq);
      parts.push(`<circle cx="${x}" cy="${y}" r="0.44" class="ring"/>`);
    }
    for (const [from, to] of arrows) {
      const [x1, y1] = point(from);
      const [x2, y2] = point(to);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const ex = x2 - ((x2 - x1) / len) * 0.3;
      const ey = y2 - ((y2 - y1) / len) * 0.3;
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" class="arrow" marker-end="url(#head)"/>`);
    }
    if (engine) { // the engine's preferred move, in review only
      const [x1, y1] = point(engine[0]);
      const [x2, y2] = point(engine[1]);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const ex = x2 - ((x2 - x1) / len) * 0.3;
      const ey = y2 - ((y2 - y1) / len) * 0.3;
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" class="arrow engine" marker-end="url(#head-engine)"/>`);
    }
    this.svg.querySelector('g').innerHTML = parts.join('');
  }

  drawCoords() {
    let html = '';
    for (let i = 0; i < 8; i++) {
      const file = this.orientation === 'white' ? i : 7 - i;
      const rank = this.orientation === 'white' ? i : 7 - i;
      // The bottom-left square is always dark, so labels alternate from there.
      html += `<span class="file ${i % 2 ? 'on-light' : 'on-dark'}" style="left:${i * 12.5}%">${'abcdefgh'[file]}</span>`;
      html += `<span class="rank ${i % 2 ? 'on-dark' : 'on-light'}" style="top:${i * 12.5}%">${8 - rank}</span>`;
    }
    this.coordsLayer.innerHTML = html;
  }

  /** Accessible description of the square, for screen readers. */
  describe(sq, fen) {
    const p = placement(fen).get(sq);
    const names = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
    if (!p) return `${sqName(sq)}, empty`;
    return `${sqName(sq)}, ${p === p.toUpperCase() ? 'white' : 'black'} ${names[p.toLowerCase()]}`;
  }
}

export function createDrawingsSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'drawings');
  svg.setAttribute('viewBox', '0 0 8 8');
  svg.innerHTML = '<defs><marker id="head" viewBox="0 0 10 10" refX="3" refY="5" markerWidth="3" markerHeight="3" orient="auto">'
    + '<path d="M0 0 L10 5 L0 10 Z" class="arrowhead"/></marker>'
    + '<marker id="head-engine" viewBox="0 0 10 10" refX="3" refY="5" markerWidth="3" markerHeight="3" orient="auto">'
    + '<path d="M0 0 L10 5 L0 10 Z" class="arrowhead engine"/></marker></defs><g></g>';
  return svg;
}
