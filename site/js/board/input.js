// Pointer and keyboard input for the board. Turns presses, drags and keys into
// calls on the Board; legality is always the Board's (chess.js's) answer.
//
//   left button  press a movable piece: it lifts at once and follows the
//                pointer; release on a legal square to move, anywhere else to
//                send it home. Moving less than --drag-threshold is a click:
//                the piece selects, and a click on a legal square moves it.
//   right button not used here: reported as board:right* events for the
//                arrows layer, and cancels a drag in progress.
//   keyboard     with the board focused: arrows move the focus square, Enter
//                or Space selects and moves, Escape cancels. On a page with moves
//                to step through (stepKeys), Left and Right are the page's, and
//                Shift with them moves the focus square.
//
// Picking up a piece follows docs/site/design.md, "Picking up and moving a
// piece": the lift happens inside the pointerdown handler, which is also the
// place the board's rectangle (and the geometry tokens) are read; the rectangle is
// read again only if the page scrolls or resizes meanwhile, and at the release. The
// move handler writes transforms only: no layout read, no transition, no frame
// of delay (it uses the newest coalesced sample, and raw updates where the
// browser has them).

import { fromScreen, toScreen } from './geometry.js';
import { number } from './motion.js';

export function attachInput(board) {
  const root = board.el;
  let press = null; // the left press in progress
  let right = null; // the right press in progress

  const detail = (e, square) => ({
    square, clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey,
    ctrlKey: e.ctrlKey, metaKey: e.metaKey, pointerType: e.pointerType, pointerId: e.pointerId,
  });
  const emit = (name, d) => root.dispatchEvent(new CustomEvent(name, { detail: d }));

  const onContextMenu = (e) => {
    e.preventDefault();
  };

  const onDown = (e) => {
    board._hover(null); // the press takes over from the hover look
    if (board.picker.open) return;
    if (board.cursor) board.setCursor(null, false); // the pointer took over
    const rect = root.getBoundingClientRect();
    const sq = board.squareAt(e.clientX, e.clientY, rect);

    if (e.button === 2) {
      if (press) { // a right press while dragging puts the piece back
        finishPress(e, true);
        return;
      }
      right = { id: e.pointerId, rect, square: sq };
      emit('board:rightdown', detail(e, sq));
      return;
    }
    if (e.button !== 0 || !sq || press) return;
    emit('board:leftdown', detail(e, sq));

    const selected = board.selected;
    if (selected && selected !== sq && board.targets(selected).has(sq) && !board.pickable(sq)) {
      board.userMove(selected, sq);
      e.preventDefault();
      return;
    }
    if (!board.pickable(sq)) {
      if (selected) board.select(null);
      return;
    }
    // Lift, in this handler: the next frame already shows the piece in the hand.
    const lift = e.pointerType === 'touch' ? number('--touch-lift') : 0;
    const threshold = number('--drag-threshold');
    const wasSelected = selected === sq;
    board.select(sq);
    board._startDrag(sq, rect, e.clientX, e.clientY, lift);
    press = { id: e.pointerId, sq, x: e.clientX, y: e.clientY, threshold, moved: false, wasSelected, at: [e.clientX, e.clientY] };
    try { root.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    e.preventDefault();
  };

  // The newest position the browser has for this pointer.
  const latest = (e) => {
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    return list && list.length ? list[list.length - 1] : e;
  };

  const onMove = (e) => {
    if (!press && !right && e.pointerType === 'mouse' && e.type === 'pointermove') {
      // Hover: a movable piece under the mouse shows it can be picked up.
      board._hover(board.squareAt(e.clientX, e.clientY));
      return;
    }
    if (right && e.pointerId === right.id) {
      const pt = latest(e);
      const sq = board.squareAt(pt.clientX, pt.clientY, right.rect);
      if (sq !== right.square) {
        right.square = sq;
        emit('board:rightmove', detail(pt, sq));
      }
      return;
    }
    if (!press || e.pointerId !== press.id || !board.drag) return;
    if (e.pointerType === 'mouse') {
      // A second button pressed or let go during a drag arrives as a move, not as a press or a release.
      if (e.buttons & 2) { finishPress(e, true); return; }
      if (!(e.buttons & 1)) { finishPress(e, false); return; }
    }
    const pt = latest(e);
    press.at = [pt.clientX, pt.clientY];
    if (!press.moved && Math.hypot(pt.clientX - press.x, pt.clientY - press.y) >= press.threshold) press.moved = true;
    board._dragTo(pt.clientX, pt.clientY);
    if (press.moved) {
      const over = board._dragSquare(pt.clientX, pt.clientY);
      board._showTarget(over && over !== press.sq ? over : null);
    }
  };

  const finishPress = (e, cancelled) => {
    const p = press;
    press = null;
    if (!board.drag) return;
    board._dragRect(root.getBoundingClientRect()); // the square the player sees under the pointer now
    if (!p.moved && !cancelled) {
      // A click: the piece drops straight back, with no animation.
      board._snapBack(true);
      board.ghostEl.hidden = true;
      if (p.wasSelected) board.select(null); // a second click on the same piece
      return;
    }
    const sq = cancelled ? null : board._dragSquare(e.clientX, e.clientY);
    if (sq && sq !== p.sq && board.targets(p.sq).has(sq)) {
      board._endDrag();
      board.ghostEl.hidden = true;
      board.userMove(p.sq, sq, { dropped: true });
    } else {
      board._snapBack();
      if (!sq) board.select(null); // dropped off the board
    }
  };

  // The page scrolled or changed size with a piece in the hand: the pointer stayed, the board did not.
  const onShift = () => {
    if (!press || !board.drag) return;
    board._dragRect(root.getBoundingClientRect());
    board._dragTo(...press.at);
    const over = board._dragSquare(...press.at);
    if (over !== press.sq) press.moved = true; // no longer a click on its own square
    if (!press.moved) return;
    board._showTarget(over && over !== press.sq ? over : null);
  };

  const onUp = (e) => {
    if (right && e.pointerId === right.id && e.button === 2) {
      const sq = board.squareAt(e.clientX, e.clientY, right.rect);
      right = null;
      emit('board:rightup', detail(e, sq));
      return;
    }
    if (press && e.pointerId === press.id && e.button === 0) finishPress(e, false);
  };

  const onLeave = () => board._hover(null);

  const onCancel = (e) => {
    if (right && e.pointerId === right.id) right = null;
    if (press && e.pointerId === press.id) finishPress(e, true);
  };

  // ------------------------------------------------------------ keyboard

  const onFocus = () => {
    board._describeKeys();
    if (!root.matches(':focus-visible') || board.cursor) return;
    board.setCursor(board.selected || (board.lastMove && board.lastMove[1]) || (board.orientation === 'white' ? 'e2' : 'e7'));
  };
  const onBlur = (e) => {
    if (root.contains(e.relatedTarget)) return; // focus went to the promotion picker
    board.setCursor(null, false);
  };

  const onKey = (e) => {
    if (e.target !== root) return; // the picker handles its own keys
    const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (step) {
      if (step[0] && !e.shiftKey && board.stepping()) return; // the page steps through its moves
      if (step[0] && e.shiftKey && !board.cursor && board.stepping()) return; // no square to move from: the page may use it
      e.preventDefault();
      if (!board.cursor) { onFocusKey(); return; }
      const p = toScreen(board.cursor, board.orientation);
      const sq = fromScreen(p.x + step[0], p.y + step[1], board.orientation);
      if (sq) board.setCursor(sq);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!board.cursor) { onFocusKey(); return; }
      const c = board.cursor;
      const sel = board.selected;
      if (sel && sel !== c && board.targets(sel).has(c)) board.userMove(sel, c, { keyboard: true });
      else if (board.pickable(c)) board.select(sel === c ? null : c);
      else if (sel) { board.select(null); board._announce('Put down'); }
      return;
    }
    if (e.key === 'Escape') {
      if (press || board.selected) {
        e.preventDefault();
        board.cancelInteraction();
        board._announce('Cancelled');
      }
    }
  };
  const onFocusKey = () => board.setCursor(board.selected || (board.orientation === 'white' ? 'e2' : 'e7'));

  // Escape while dragging, or with the promotion picker open, works wherever focus is.
  const onDocKey = (e) => {
    if (board.picker.open && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) { // a piece is being chosen: the page must not step on behind it
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && board.picker.open) { // a picker opened by pointer has no focus inside it
      e.preventDefault();
      board.picker.close(null);
      return;
    }
    if (e.key === 'Escape' && press) {
      e.preventDefault();
      finishPress(e, true);
    }
  };

  root.addEventListener('contextmenu', onContextMenu);
  root.addEventListener('pointerdown', onDown);
  root.addEventListener('pointermove', onMove);
  const raw = 'onpointerrawupdate' in window;
  if (raw) root.addEventListener('pointerrawupdate', onMove);
  root.addEventListener('pointerup', onUp);
  root.addEventListener('pointercancel', onCancel);
  root.addEventListener('pointerleave', onLeave);
  root.addEventListener('focus', onFocus);
  root.addEventListener('blur', onBlur);
  root.addEventListener('keydown', onKey);
  document.addEventListener('keydown', onDocKey);
  window.addEventListener('scroll', onShift, { capture: true, passive: true });
  window.addEventListener('resize', onShift);

  board._input = {
    cancel() {
      if (press) press = null;
      right = null;
    },
  };

  return () => {
    root.removeEventListener('contextmenu', onContextMenu);
    root.removeEventListener('pointerdown', onDown);
    root.removeEventListener('pointermove', onMove);
    if (raw) root.removeEventListener('pointerrawupdate', onMove);
    root.removeEventListener('pointerup', onUp);
    root.removeEventListener('pointercancel', onCancel);
    root.removeEventListener('pointerleave', onLeave);
    root.removeEventListener('focus', onFocus);
    root.removeEventListener('blur', onBlur);
    root.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onDocKey);
    window.removeEventListener('scroll', onShift, { capture: true });
    window.removeEventListener('resize', onShift);
  };
}
