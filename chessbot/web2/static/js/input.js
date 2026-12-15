// Pointer and keyboard input on the board. Turns presses, drags and keys into
// requests to the controller (select, attempt a move, cancel, draw); it never
// decides what is legal.
//
//   left button : press a piece to select it; drag it, or click a target square
//   right button: clear the pre-move queue or selection; otherwise click a square for a
//                 circle, drag between squares for an arrow
//   keyboard    : with the board focused, arrows move a cursor, Enter or Space
//                 acts like a click, Escape cancels

//
// Picking up a piece: the piece lifts in the pointer-down handler itself and
// sits centred under the pointer from the next frame on; it follows the
// pointer by a transform written in the move handler (no frame of delay, no
// layout read). Moving less than DRAG_START_PX before release counts as a
// click: the piece drops back on its square and the click selects it. Under a
// finger the piece is drawn TOUCH_LIFT squares higher so it stays visible; the
// square it is dropped on is the one under the piece, which is also the one
// highlighted while dragging.

import { liftDrawn, watchDrag } from './perf.js';

const DRAG_START_PX = 4;
const TOUCH_LIFT = 0.6;

export function attachInput(board, ctl) {
  const root = board.root;
  let press = null; // the left-button press in progress
  let right = -1; // square where a right-button press started
  let cursor = -1;

  const squareOf = (e, rect) => board.squareAt(e.clientX, e.clientY, rect || root.getBoundingClientRect());

  root.addEventListener('contextmenu', (e) => e.preventDefault());

  root.addEventListener('pointerdown', (e) => {
    ctl.userGesture();
    if (cursor >= 0) {
      cursor = -1;
      ctl.setCursor(-1);
    }
    const rect = root.getBoundingClientRect();
    const sq = squareOf(e, rect);
    if (e.button === 2) {
      right = sq;
      return;
    }
    if (e.button !== 0 || sq < 0) return;
    if (ctl.promotionOpen()) return;
    if (ctl.reviewing()) {
      ctl.toLive();
      return;
    }
    ctl.clearDrawings();
    const selected = ctl.selected();
    // Clicking one of your own pieces selects it (a pre-move onto your own
    // piece, for a recapture, is made by dragging).
    if (selected >= 0 && selected !== sq && ctl.targets(selected).has(sq) && !ctl.pickable(sq)) {
      ctl.attempt(selected, sq, false, e.timeStamp);
      return;
    }
    if (ctl.pickable(sq)) {
      const lift = e.pointerType === 'touch' ? TOUCH_LIFT : 0;
      ctl.select(sq);
      const lifted = board.startDrag(sq, rect, e.clientX, e.clientY, lift);
      press = {
        sq, x: e.clientX, y: e.clientY, rect, lifted, moved: false, wasSelected: selected === sq, id: e.pointerId,
        // Read once, and again only if a new state arrives while the piece is held (a
        // reply landing during a pre-move drag), so a move event does no extra work.
        targets: ctl.targets(sq),
        stamp: ctl.stamp(),
        stopWatch: lifted ? watchDrag() : null,
      };
      if (lifted) {
        ctl.dragging(sq);
        liftDrawn(e.timeStamp);
      }
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        /* a pointer the browser no longer tracks (it was released already): nothing to capture */
      }
      e.preventDefault();
    } else if (selected >= 0) {
      ctl.select(-1);
    }
    // A tap on an empty square does nothing: with a queue of pre-moves one stray tap must not lose
    // it. Touch screens clear it with the button under the board.
  });

  // The newest position the browser has for this pointer: the last coalesced
  // sample when the browser groups several into one event.
  const latest = (e) => {
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    return list && list.length ? list[list.length - 1] : e;
  };

  const follow = (e) => {
    if (!press || e.pointerId !== press.id) return;
    const pt = latest(e);
    if (!press.moved && Math.hypot(pt.clientX - press.x, pt.clientY - press.y) >= DRAG_START_PX) press.moved = true;
    if (!press.lifted) return;
    board.dragTo(pt.clientX, pt.clientY);
    if (press.stamp !== ctl.stamp()) {
      press.targets = ctl.targets(press.sq);
      press.stamp = ctl.stamp();
    }
    const over = board.dragSquare(pt.clientX, pt.clientY);
    board.showHover(press.moved && over >= 0 && over !== press.sq && press.targets.has(over) ? over : -1);
  };
  root.addEventListener('pointermove', follow);
  // Where supported, raw updates arrive as soon as the pointer moves, not once per frame.
  if ('onpointerrawupdate' in window) root.addEventListener('pointerrawupdate', follow);

  const finish = (e, cancelled) => {
    if (!press || e.pointerId !== press.id) return;
    const p = press;
    press = null;
    if (p.stopWatch) p.stopWatch(p.moved);
    if (!p.moved) { // a click: the piece goes straight back, the click selects or deselects
      board.cancelDrag(p.sq, true);
      ctl.dragging(-1);
      if (p.wasSelected && !cancelled) ctl.select(-1); // a second click on the same piece
      return;
    }
    const sq = cancelled || !p.lifted ? -1 : board.dragSquare(e.clientX, e.clientY);
    if (sq >= 0 && sq !== p.sq && ctl.targets(p.sq).has(sq)) {
      ctl.attempt(p.sq, sq, true, e.timeStamp);
    } else {
      board.cancelDrag(p.sq);
      ctl.dragging(-1);
    }
  };
  root.addEventListener('pointerup', (e) => {
    if (e.button === 2) {
      const sq = squareOf(e);
      if (ctl.cancel()) {
        right = -1;
        return;
      }
      if (right >= 0 && sq >= 0) ctl.toggleDrawing(right, sq);
      right = -1;
      return;
    }
    finish(e, false);
  });
  root.addEventListener('pointercancel', (e) => finish(e, true));

  // ------------------------------------------------------------ keyboard

  root.addEventListener('focus', () => {
    if (!root.matches(':focus-visible')) return; // the cursor is for keyboard focus only
    if (cursor < 0) cursor = ctl.selected() >= 0 ? ctl.selected() : ctl.defaultCursor();
    ctl.setCursor(cursor);
  });
  root.addEventListener('blur', () => ctl.setCursor(-1));

  root.addEventListener('keydown', (e) => {
    const flip = board.orientation === 'black' ? -1 : 1;
    const step = { ArrowUp: 8 * flip, ArrowDown: -8 * flip, ArrowLeft: -1 * flip, ArrowRight: 1 * flip }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      if (cursor < 0) {
        cursor = ctl.defaultCursor();
        ctl.setCursor(cursor);
        return;
      }
      const next = cursor + step;
      const sameRow = Math.abs(step) !== 1 || (next >> 3) === (cursor >> 3);
      if (next >= 0 && next < 64 && sameRow) cursor = next;
      ctl.setCursor(cursor);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      ctl.userGesture();
      if (cursor < 0) return;
      if (ctl.reviewing()) { ctl.toLive(); return; }
      const selected = ctl.selected();
      if (selected >= 0 && selected !== cursor && ctl.targets(selected).has(cursor)) {
        ctl.attempt(selected, cursor, false, e.timeStamp);
      } else if (ctl.pickable(cursor)) {
        ctl.select(selected === cursor ? -1 : cursor);
      } else {
        ctl.select(-1);
      }
    }
  });
}
