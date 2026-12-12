// The board: squares, pieces, highlights, animation. It knows how pieces look
// and move on screen, not which moves are legal; the server decides that.
//
// Pieces are absolutely positioned elements moved with CSS transforms. Each
// piece's final transform is written immediately and the Web Animations API
// plays the glide from wherever the piece visually is, so the DOM is never in
// an in-between state and any animation can be cancelled or restarted safely.

export const FILES = "abcdefgh";
export const fileOf = (sq) => FILES.indexOf(sq[0]);
export const rankOf = (sq) => Number(sq[1]) - 1;
export const squareName = (file, rank) => FILES[file] + (rank + 1);

const MOVE_MS = 200;
const FADE_MS = 140;
const EASE = "cubic-bezier(0.22, 0.7, 0.2, 1)";
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** "rnbqkbnr/pppp..." (FEN board field, or a whole FEN) -> Map(square -> "wP") */
export function parsePlacement(fen) {
  const map = new Map();
  const rows = fen.split(" ")[0].split("/");
  rows.forEach((row, i) => {
    let file = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") file += Number(ch);
      else {
        const white = ch === ch.toUpperCase();
        map.set(squareName(file, 7 - i), (white ? "w" : "b") + ch.toUpperCase());
        file++;
      }
    }
  });
  return map;
}

export class Board {
  constructor(root, { onDragLost } = {}) {
    this.root = root;
    this.onDragLost = onDragLost;
    this.orientation = "white";
    this.pieces = new Map(); // square -> { el, code }
    this.squareEls = new Map();
    this.marked = {}; // highlight kind -> Set of squares
    this.drag = null;
    this.finishers = new Set(); // run by settle()
    this.queue = [];
    this.runner = null;
    this.idleCallbacks = [];
    this.rect = null;
    this.build();
    new ResizeObserver(() => (this.rect = null)).observe(root);
    window.addEventListener("scroll", () => (this.rect = null), { passive: true });
  }

  // ------------------------------------------------------------------ DOM

  build() {
    const layer = (cls, tag = "div") => {
      const el = document.createElement(tag);
      el.className = cls;
      this.root.appendChild(el);
      return el;
    };
    this.squaresLayer = layer("layer squares");
    this.coordsLayer = layer("layer coords");
    this.piecesLayer = layer("layer pieces");
    this.marksSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.marksSvg.setAttribute("class", "layer marks");
    this.marksSvg.setAttribute("viewBox", "0 0 8 8");
    this.root.appendChild(this.marksSvg);
    this.promoLayer = layer("layer promo");
    this.promoLayer.hidden = true;

    for (let f = 0; f < 8; f++) {
      for (let r = 0; r < 8; r++) {
        const el = document.createElement("div");
        const name = squareName(f, r);
        el.className = "sq " + ((f + r) % 2 === 0 ? "dark" : "light");
        el.dataset.sq = name;
        this.squaresLayer.appendChild(el);
        this.squareEls.set(name, el);
      }
    }
    this.layoutSquares();
    this.layoutCoords();
  }

  col(file) {
    return this.orientation === "white" ? file : 7 - file;
  }
  row(rank) {
    return this.orientation === "white" ? 7 - rank : rank;
  }
  transformFor(sq) {
    return `translate(${this.col(fileOf(sq)) * 100}%, ${this.row(rankOf(sq)) * 100}%)`;
  }

  layoutSquares() {
    for (const [name, el] of this.squareEls) {
      el.style.left = this.col(fileOf(name)) * 12.5 + "%";
      el.style.top = this.row(rankOf(name)) * 12.5 + "%";
    }
  }

  layoutCoords() {
    this.coordsLayer.replaceChildren();
    for (let i = 0; i < 8; i++) {
      const file = this.orientation === "white" ? i : 7 - i;
      const rank = this.orientation === "white" ? 7 - i : i;
      const f = document.createElement("span");
      f.className = "coord file " + ((file + (this.orientation === "white" ? 0 : 7)) % 2 === 0 ? "on-dark" : "on-light");
      f.textContent = FILES[file];
      f.style.left = i * 12.5 + "%";
      this.coordsLayer.appendChild(f);
      const r = document.createElement("span");
      r.className = "coord rank " + ((rank + file0(this.orientation)) % 2 === 0 ? "on-dark" : "on-light");
      r.textContent = String(rank + 1);
      r.style.top = i * 12.5 + "%";
      this.coordsLayer.appendChild(r);
    }
  }

  setOrientation(color, animate = false) {
    if (color === this.orientation) return;
    this.flushQueue();
    this.orientation = color;
    this.layoutSquares();
    this.layoutCoords();
    for (const [sq, p] of this.pieces) this.glide(p.el, this.transformFor(sq), animate ? 320 : 0);
    this.hidePromotion();
  }

  // ------------------------------------------------------------ animation

  glide(el, to, ms) {
    if (this.drag && this.drag.el === el) {
      // Something other than the player's hand moves the piece being dragged (a
      // played premove): the drag ends here so the screen stays in step with the map.
      this.drag = null;
      el.classList.remove("dragging");
      this.onDragLost?.();
    }
    const from = ms > 0 ? getComputedStyle(el).transform : null;
    if (el._anim) {
      el._anim.cancel();
      el._anim = null;
    }
    el.style.transform = to;
    if (ms <= 0 || reduceMotion.matches || !from || from === "none") return null;
    el.classList.add("moving");
    const anim = el.animate([{ transform: from }, { transform: to }], { duration: ms, easing: EASE });
    el._anim = anim;
    const done = () => {
      if (el._anim === anim) {
        el._anim = null;
        el.classList.remove("moving");
      }
      this.finishers.delete(done);
    };
    anim.onfinish = done;
    anim.oncancel = done;
    this.finishers.add(done);
    return anim;
  }

  fadeOutAndRemove(el, ms = FADE_MS) {
    const remove = () => {
      el.remove();
      this.finishers.delete(remove);
    };
    el.classList.add("fading");
    if (ms <= 0 || reduceMotion.matches) return remove();
    const anim = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: "ease-out", fill: "forwards" });
    anim.onfinish = remove;
    this.finishers.add(remove);
  }

  /** Jump every running animation to its end. */
  settle() {
    for (const el of this.piecesLayer.children) el._anim?.finish();
    for (const f of [...this.finishers]) f();
  }

  createPiece(code, sq, fadeIn = false) {
    const el = document.createElement("div");
    el.className = "piece " + code;
    el.style.transform = this.transformFor(sq);
    this.piecesLayer.appendChild(el);
    if (fadeIn && !reduceMotion.matches) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
    this.pieces.set(sq, { el, code });
    return el;
  }

  removePiece(sq, fade = true) {
    const p = this.pieces.get(sq);
    if (!p) return;
    this.pieces.delete(sq);
    if (this.drag && this.drag.el === p.el) {
      this.drag = null;
      p.el.remove();
      this.onDragLost?.();
      return;
    }
    this.fadeOutAndRemove(p.el, fade ? FADE_MS : 0);
  }

  setCode(p, code) {
    p.el.classList.remove(p.code);
    p.el.classList.add(code);
    p.code = code;
  }

  /** Replace everything with `fen`'s position, without animation. */
  reset(fen) {
    this.flushQueue();
    for (const p of this.pieces.values()) p.el.remove();
    this.pieces.clear();
    this.drag = null;
    this.piecesLayer.replaceChildren();
    this.finishers.clear();
    for (const [sq, code] of parsePlacement(fen)) this.createPiece(code, sq);
  }

  /** Make the board show `fen`, gliding pieces that moved and fading those that appear or vanish. */
  sync(fen, animate = true) {
    this.flushQueue();
    const target = parsePlacement(fen);
    const free = [];
    for (const [sq, p] of this.pieces) {
      if (target.get(sq) !== p.code) free.push([sq, p]);
    }
    const missing = [];
    for (const [sq, code] of target) {
      if (this.pieces.get(sq)?.code !== code) missing.push([sq, code]);
    }
    for (const [sq] of free) this.pieces.delete(sq);
    const ms = animate ? MOVE_MS : 0;
    for (const [sq, code] of missing) {
      let best = -1;
      let bestDist = Infinity;
      free.forEach(([from, p], i) => {
        if (p.code !== code || (this.drag && this.drag.el === p.el)) return;
        const d = Math.hypot(fileOf(from) - fileOf(sq), rankOf(from) - rankOf(sq));
        if (d < bestDist) {
          best = i;
          bestDist = d;
        }
      });
      if (best >= 0) {
        const [, p] = free.splice(best, 1)[0];
        this.pieces.set(sq, p);
        this.glide(p.el, this.transformFor(sq), ms);
      } else {
        this.createPiece(code, sq, animate);
      }
    }
    for (const [, p] of free) {
      if (this.drag && this.drag.el === p.el) {
        this.drag = null;
        p.el.remove();
        this.onDragLost?.();
      } else this.fadeOutAndRemove(p.el, ms ? FADE_MS : 0);
    }
  }

  /** FEN board field for what is on screen (used to detect drift from the server). */
  placement() {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = "";
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.pieces.get(squareName(file, rank));
        if (!p) empty++;
        else {
          if (empty) row += empty;
          empty = 0;
          row += p.code[0] === "w" ? p.code[1] : p.code[1].toLowerCase();
        }
      }
      rows.push(row + (empty || ""));
    }
    return rows.join("/");
  }

  /**
   * Animate a move given as UCI along its path: the mover glides, a captured
   * piece (including en passant) fades, castling moves the rook too, a
   * promotion changes the piece when it lands. Returns { capture }.
   */
  playMove(uci, ms = MOVE_MS) {
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promo = uci[4];
    const mover = this.pieces.get(from);
    if (!mover) return { capture: false };
    let capture = this.pieces.has(to);
    if (mover.code[1] === "P" && fileOf(from) !== fileOf(to) && !capture) {
      const victim = squareName(fileOf(to), rankOf(from)); // en passant
      if (this.pieces.has(victim)) {
        this.removePiece(victim);
        capture = true;
      }
    }
    if (this.pieces.has(to)) this.removePiece(to);
    this.pieces.delete(from);
    this.pieces.set(to, mover);
    this.glide(mover.el, this.transformFor(to), ms);
    if (mover.code[1] === "K" && Math.abs(fileOf(to) - fileOf(from)) === 2) {
      const rank = rankOf(from);
      const kingside = fileOf(to) > fileOf(from);
      const rookFrom = squareName(kingside ? 7 : 0, rank);
      const rookTo = squareName(kingside ? 5 : 3, rank);
      const rook = this.pieces.get(rookFrom);
      if (rook && rook.code[1] === "R") {
        this.pieces.delete(rookFrom);
        this.pieces.set(rookTo, rook);
        this.glide(rook.el, this.transformFor(rookTo), ms);
      }
    }
    if (promo) {
      const code = mover.code[0] + promo.toUpperCase();
      const swap = () => {
        this.setCode(mover, code);
        this.finishers.delete(swap);
      };
      if (ms > 0 && !reduceMotion.matches) {
        this.finishers.add(swap);
        setTimeout(swap, ms * 0.85);
      } else swap();
    }
    return { capture };
  }

  /**
   * Play several plies one after another (a reply followed by a played premove).
   * steps: [{ uci, onStart }]. `flushQueue` starts the rest at once.
   */
  playSequence(steps) {
    this.queue.push(...steps);
    if (!this.runner) this.pump();
  }

  pump() {
    const step = this.queue.shift();
    if (!step) {
      this.runner = null;
      const callbacks = this.idleCallbacks.splice(0);
      callbacks.forEach((cb) => cb());
      return;
    }
    const result = this.playMove(step.uci, MOVE_MS);
    step.onStart?.(result);
    this.runner = setTimeout(() => this.pump(), MOVE_MS + 20);
  }

  /** Start any queued plies immediately (the user is about to act). */
  flushQueue() {
    if (this.runner) clearTimeout(this.runner);
    this.runner = null;
    while (this.queue.length) {
      const step = this.queue.shift();
      const result = this.playMove(step.uci, 90);
      step.onStart?.(result);
    }
    const callbacks = this.idleCallbacks.splice(0);
    callbacks.forEach((cb) => cb());
  }

  whenIdle(cb) {
    if (!this.runner && !this.queue.length) cb();
    else this.idleCallbacks.push(cb);
  }

  // ------------------------------------------------------------ highlights

  mark(kind, squares) {
    const next = new Set(squares);
    const prev = this.marked[kind] || new Set();
    for (const sq of prev) if (!next.has(sq)) this.squareEls.get(sq)?.classList.remove(kind);
    for (const sq of next) if (!prev.has(sq)) this.squareEls.get(sq)?.classList.add(kind);
    this.marked[kind] = next;
  }

  flash(kind, squares, ms = 900) {
    this.mark(kind, squares);
    setTimeout(() => {
      if (this.marked[kind] && squares.every((s) => this.marked[kind].has(s))) this.mark(kind, []);
    }, ms);
  }

  // ----------------------------------------------------------- geometry

  boardRect() {
    if (!this.rect) this.rect = this.root.getBoundingClientRect();
    return this.rect;
  }

  squareAt(clientX, clientY) {
    const r = this.boardRect();
    const x = (clientX - r.left) / r.width;
    const y = (clientY - r.top) / r.height;
    if (x < 0 || y < 0 || x >= 1 || y >= 1) return null;
    const col = Math.floor(x * 8);
    const row = Math.floor(y * 8);
    const file = this.orientation === "white" ? col : 7 - col;
    const rank = this.orientation === "white" ? 7 - row : row;
    return squareName(file, rank);
  }

  // -------------------------------------------------------------- dragging

  beginDrag(sq, clientX, clientY) {
    const p = this.pieces.get(sq);
    if (!p) return false;
    p.el._anim?.finish();
    const r = this.boardRect();
    this.drag = {
      sq,
      el: p.el,
      size: r.width / 8,
      baseX: this.col(fileOf(sq)) * (r.width / 8),
      baseY: this.row(rankOf(sq)) * (r.width / 8),
      startX: clientX,
      startY: clientY,
    };
    p.el.classList.add("dragging");
    this.dragTo(clientX, clientY);
    return true;
  }

  dragTo(clientX, clientY) {
    const d = this.drag;
    if (!d) return;
    const x = d.baseX + (clientX - d.startX);
    const y = d.baseY + (clientY - d.startY);
    d.el.style.transform = `translate(${x}px, ${y}px) scale(1.12)`;
  }

  /** Stop dragging without moving the piece anywhere; returns its element. */
  releaseDrag() {
    const d = this.drag;
    if (!d) return null;
    this.drag = null;
    d.el.classList.remove("dragging");
    return d.el;
  }

  /** Put the dragged piece on `sq` with a short settle glide (its own square = glide home). */
  endDrag(sq, ms = 90) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.el.classList.remove("dragging");
    this.glide(d.el, this.transformFor(sq), ms);
  }

  // ------------------------------------------------------------- promotion

  showPromotion(toSq, color, onPick, onCancel) {
    this.hidePromotion();
    const layer = this.promoLayer;
    layer.hidden = false;
    const scrim = document.createElement("div");
    scrim.className = "promo-scrim";
    scrim.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.hidePromotion();
      onCancel?.();
    });
    layer.appendChild(scrim);
    const col = this.col(fileOf(toSq));
    const row = this.row(rankOf(toSq));
    const down = row === 0;
    ["Q", "N", "R", "B"].forEach((type, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `promo-btn piece ${color[0]}${type}`;
      btn.setAttribute("aria-label", { Q: "Queen", N: "Knight", R: "Rook", B: "Bishop" }[type]);
      btn.style.left = col * 12.5 + "%";
      btn.style.top = (down ? i : 7 - i) * 12.5 + "%";
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hidePromotion();
        onPick(type.toLowerCase());
      });
      layer.appendChild(btn);
    });
    this.promoCancel = onCancel;
  }

  get promotionOpen() {
    return !this.promoLayer.hidden;
  }

  hidePromotion() {
    this.promoLayer.hidden = true;
    this.promoLayer.replaceChildren();
    this.promoCancel = null;
  }
}

function file0(orientation) {
  return orientation === "white" ? 0 : 7;
}
