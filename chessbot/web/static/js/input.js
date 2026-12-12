// Pointer input for the board. One code path for mouse, touch and pen.
//
//   left button  : click-then-click, or drag and drop (a drag starts after a
//                  few pixels of movement; before that it is a click)
//   right button : click toggles a ring (or cancels a premove), drag draws an arrow
//
// All decisions about what a move *means* are delegated to the controller
// (`ctl`), which asks the server's legal-move lists:
//   ctl.mode()            'move' | 'premove' | 'none'
//   ctl.ownPiece(sq)      is there a piece of the player's colour on sq
//   ctl.targets(sq)       destinations for the piece on sq in the current mode
//   ctl.commit(from, to, dragged)   the player chose this move
//   ctl.premove()         { from, to } | null
//   ctl.cancelPremove()
//   ctl.beforeInteract()  called on every pointer-down (flush queued animations)

const DRAG_THRESHOLD = 4; // px

export class Input {
  constructor(board, marks, ctl) {
    this.board = board;
    this.marks = marks;
    this.ctl = ctl;
    this.selected = null;
    this.press = null; // pending left-button press
    this.rightStart = null;
    const root = board.root;
    root.addEventListener("pointerdown", (e) => this.down(e));
    root.addEventListener("pointermove", (e) => this.move(e));
    root.addEventListener("pointerup", (e) => this.up(e));
    root.addEventListener("pointercancel", (e) => this.cancel(e));
    root.addEventListener("lostpointercapture", (e) => this.cancel(e));
    root.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  // ----------------------------------------------------------- selection

  select(sq) {
    this.selected = sq;
    this.refresh();
  }

  deselect() {
    this.selected = null;
    this.refresh();
  }

  /** Redraw selection and destination hints (also called when the game state changes). */
  refresh() {
    const b = this.board;
    const mode = this.ctl.mode();
    if (this.selected && (mode === "none" || !this.ctl.ownPiece(this.selected))) this.selected = null;
    const sel = this.selected;
    const targets = sel ? this.ctl.targets(sel) : [];
    const captures = targets.filter((t) => this.ctl.isCapture(sel, t));
    const dots = targets.filter((t) => !captures.includes(t));
    b.mark("selected", sel ? [sel] : []);
    b.mark("target", mode === "move" ? dots : []);
    b.mark("ring", mode === "move" ? captures : []);
    b.mark("ptarget", mode === "premove" ? dots : []);
    b.mark("pring", mode === "premove" ? captures : []);
  }

  // -------------------------------------------------------------- pointer

  capture(e) {
    try {
      this.board.root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or already-released pointer: the gesture still works without capture */
    }
  }

  down(e) {
    this.ctl.unlockAudio();
    if (this.board.promotionOpen) return;
    const sq = this.board.squareAt(e.clientX, e.clientY);
    if (e.button === 2) {
      e.preventDefault();
      if (!sq) return;
      this.rightStart = sq;
      this.capture(e);
      this.marks.preview(sq, sq);
      return;
    }
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    this.ctl.beforeInteract();
    this.marks.clear(); // a left click clears arrows and rings
    if (!sq) return;
    const mode = this.ctl.mode();
    if (mode === "none") return;

    // second click of click-then-click
    if (this.selected && this.selected !== sq && this.ctl.targets(this.selected).includes(sq)) {
      const from = this.selected;
      this.deselect();
      this.ctl.commit(from, sq, false);
      return;
    }
    if (this.ctl.ownPiece(sq)) {
      const wasSelected = this.selected === sq;
      this.select(sq);
      this.press = { sq, pointerId: e.pointerId, x: e.clientX, y: e.clientY, wasSelected, dragging: false };
      this.capture(e);
      return;
    }
    // empty or enemy square that is not a destination: clear selection / premove
    this.deselect();
    if (mode === "premove" && this.ctl.premove()) this.ctl.cancelPremove();
  }

  move(e) {
    if (this.rightStart) {
      this.marks.preview(this.rightStart, this.board.squareAt(e.clientX, e.clientY) || this.rightStart);
      return;
    }
    const p = this.press;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!p.dragging) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD) return;
      if (!this.board.beginDrag(p.sq, p.x, p.y)) return;
      p.dragging = true;
    }
    this.board.dragTo(e.clientX, e.clientY);
    this.board.mark("hover", [this.board.squareAt(e.clientX, e.clientY)].filter(Boolean));
  }

  up(e) {
    if (this.rightStart) {
      const from = this.rightStart;
      const to = this.board.squareAt(e.clientX, e.clientY);
      this.rightStart = null;
      this.marks.preview(null, null);
      if (!to) return;
      if (from === to) {
        if (this.ctl.premove()) this.ctl.cancelPremove();
        else this.marks.toggleRing(from);
      } else this.marks.toggleArrow(from, to);
      return;
    }
    const p = this.press;
    if (!p || p.pointerId !== e.pointerId) return;
    this.press = null;
    this.board.mark("hover", []);
    if (!p.dragging) {
      if (p.wasSelected) this.deselect(); // click on the selected piece again
      return;
    }
    const to = this.board.squareAt(e.clientX, e.clientY);
    const mode = this.ctl.mode();
    const legal = to && to !== p.sq && mode !== "none" && this.ctl.ownPiece(p.sq) && this.ctl.targets(p.sq).includes(to);
    if (!this.board.drag) {
      // the piece was taken from under us (reply captured it)
      this.deselect();
      return;
    }
    if (legal) {
      this.deselect();
      this.ctl.commit(p.sq, to, true);
    } else {
      this.board.endDrag(p.sq, 140); // glide back
      if (to === p.sq) this.select(p.sq);
      else this.deselect();
    }
  }

  cancel(e) {
    if (this.rightStart) {
      this.rightStart = null;
      this.marks.preview(null, null);
    }
    const p = this.press;
    if (!p || (e.pointerId !== undefined && p.pointerId !== e.pointerId)) return;
    this.press = null;
    this.board.mark("hover", []);
    if (p.dragging && this.board.drag) this.board.endDrag(p.sq, 140);
  }

  /** The dragged piece disappeared (the bot captured it): abandon the gesture. */
  dragLost() {
    this.press = null;
    this.board.mark("hover", []);
    this.deselect();
  }
}
