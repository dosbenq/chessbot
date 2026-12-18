// Arrows and square marks on the board (#179 stage 6, story CB-6).
//
//   import { createMarks } from './js/board/arrows.js';
//   const marks = createMarks(board);           // board: a Board from board.js
//
//   marks.arrows        [{from, to, color}]     in drawing order, oldest first
//   marks.rings         [{square, color}]
//   marks.add(mark)     the page draws a mark (replaces its own on the same
//                       squares); fades in
//   marks.remove(mark)  fade one of the page's marks out    mark: {from, to, color}
//   marks.toggle(mark)  what a player's gesture does              or {square, color}
//   marks.set(list)     make the page's marks exactly ``list``: new ones fade in,
//                       gone ones fade out, unchanged ones are not touched
//   marks.clear()       fade every mark out, the page's and the player's (pass
//                       {fade: false} to drop at once)
//   marks.clearPlayer() the same for what the player drew; the page's stay
//   marks.onChange(fn)  fn({arrows, rings}) after every change; returns an unsubscribe
//   marks.destroy()
//
// Colours are 'green', 'red', 'blue' and 'violet' (the --mark-* tokens).
//
// What the user does (docs/site/design.md, "Arrows and rings"):
//
//   right-drag          square to square draws an arrow. The live preview
//                       (--arrow-preview-opacity) always runs from square centre
//                       to square centre and only changes when the pointer
//                       crosses into another square, so it never jitters.
//                       Releasing commits it at --arrow-opacity in 0 ms: the
//                       preview element itself becomes the arrow.
//   right-click         (release without leaving the start square) toggles a
//                       ring. The ring is previewed from the moment of the press.
//   modifiers           none green, Shift red, Alt (Option) blue, Ctrl violet.
//                       The preview follows the keys live; the colour that is
//                       kept is the one held at release. If several are held,
//                       Shift wins over Alt, and Alt over Ctrl.
//   toggling            the same arrow or ring in the same colour removes it (it
//                       fades out); in another colour it replaces it. At most
//                       one mark per from-to pair.
//   cancel              release off the board, release back on the start square
//                       after leaving it, Escape, pressing the left button too,
//                       or the window losing focus: nothing changes.
//   clearing            a left press (click or tap) on the board, any move, a new
//                       position or a take-back fades out what the player drew,
//                       together, over --dur-fade with --ease-exit. The page's own
//                       marks (marks.add, marks.set) stay on a press; the page clears those
//                       itself, or with createMarks(board, {clearPageOnPress: true}); on a move they
//                       go too unless the page passes {clearPageOnMove: false} (the
//                       old clearOnMove and clearOnPress still work). Fading marks are already gone from
//                       the model, so a mark drawn during the fade is not affected.
//   owners              see markstate.js. A player's arrow and a page's arrow on
//                       the same squares are two marks.
//   touch               press and hold a square for --touch-hold: a ring preview
//                       appears (and the phone gives a short tick where it can).
//                       Then drag to draw an arrow, or lift to toggle the ring.
//                       Moving more than --drag-threshold before the hold
//                       completes is an ordinary piece drag, and a quick tap is an
//                       ordinary tap: neither ever draws.
//
// Layering inside the marks layer: marks that are fading, then rings, then
// arrows in the order drawn (a recoloured arrow moves to the top), then the
// preview. The layer itself sits above resting pieces and under the piece in
// the hand (board.css, --z-board-marks). Every mark is one <g> whose opacity
// is set once, so the body and head of an arrow never show a seam.
//
// Marks are stored as squares and drawn in board units (the layer's viewBox is
// 0 0 8 8), so they scale with the board for free and are redrawn on a flip.

import { number, durationMs, token } from './motion.js';
import { COLORS, createModel, isRing, normalise, resolveOptions, shape } from './markstate.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export { COLORS };

/** The colour a set of modifier keys asks for (an event, or anything with shiftKey/altKey/ctrlKey). */
export function colorFor(keys) {
  if (keys.shiftKey) return 'red';
  if (keys.altKey) return 'blue';
  if (keys.ctrlKey) return 'violet';
  return 'green';
}

// ------------------------------------------------------------------ geometry

const r4 = (n) => +n.toFixed(4);

/** The arrow and ring sizes, read from the tokens now (fractions of a square). */
export function markTokens(el) {
  return {
    width: number('--arrow-width', el),
    headLength: number('--arrow-head-length', el),
    headWidth: number('--arrow-head-width', el),
    inset: number('--arrow-tip-inset', el),
    corner: number('--arrow-corner', el),
    ringRadius: number('--ring-radius', el),
    ringWidth: number('--ring-width', el),
  };
}

/**
 * Geometry of an arrow between two square centres ``a`` and ``b`` ({x, y} in
 * squares), copied from the reference arrowGeometry() in styleguide.html.
 * Returns the body's centre line (2 points, or 3 for a knight's L) and the
 * head triangle, already shrunk by the corner radius so that the round stroke
 * lands on the true outline.
 */
export function arrowGeometry(a, b, t) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const knight = (Math.abs(dx) === 1 && Math.abs(dy) === 2) || (Math.abs(dx) === 2 && Math.abs(dy) === 1);
  const pts = [a];
  let start = a;
  if (knight) {
    // Long leg first, then the one-square leg; the corner is a square centre.
    const corner = Math.abs(dx) === 2 ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
    pts.push(corner);
    start = corner;
  }
  let ux = b.x - start.x, uy = b.y - start.y;
  const len = Math.hypot(ux, uy);
  ux /= len; uy /= len;
  const nx = -uy, ny = ux;
  const tip = { x: b.x - ux * t.inset, y: b.y - uy * t.inset };
  const base = { x: tip.x - ux * t.headLength, y: tip.y - uy * t.headLength };
  pts.push(base);
  const C = t.corner;
  const tt = { x: tip.x - ux * C, y: tip.y - uy * C };
  const bb = { x: base.x + ux * C, y: base.y + uy * C };
  const hw = t.headWidth / 2 - C;
  const head = [tt, { x: bb.x + nx * hw, y: bb.y + ny * hw }, { x: bb.x - nx * hw, y: bb.y - ny * hw }];
  return { body: pts, head, width: t.width, corner: C };
}

function arrowMarkup(a, b, t) {
  const g = arrowGeometry(a, b, t);
  const d = 'M' + g.body.map((p) => `${r4(p.x)} ${r4(p.y)}`).join(' L');
  const h = 'M' + g.head.map((p) => `${r4(p.x)} ${r4(p.y)}`).join(' L') + ' Z';
  return `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${g.width}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${h}" fill="currentColor" stroke="currentColor" stroke-width="${r4(g.corner * 2)}" stroke-linejoin="round"/>`;
}

function ringMarkup(c, t) {
  return `<circle cx="${c.x}" cy="${c.y}" r="${t.ringRadius}" fill="none" stroke="currentColor" stroke-width="${t.ringWidth}"/>`;
}

// ------------------------------------------------------------------ marks

export function createMarks(board, options = {}) {
  const root = board.el;
  const layer = board.marksLayer;
  // A left press and a move always clear what the player drew. The page's own marks
  // go on a move (a hint is stale once the move is made) but stay on a press, unless
  // the page says otherwise. The old names clearOnPress and clearOnMove still work.
  const opts = resolveOptions(options);

  // Sub-layers, bottom to top.
  const fadingG = group('cb-marks-fading');
  const ringsG = group('cb-marks-rings');
  const arrowsG = group('cb-marks-arrows');
  const previewG = group('cb-marks-preview');
  layer.append(fadingG, ringsG, arrowsG, previewG);
  layer.classList.add('cb-marks-layer');

  const model = createModel(); // the marks, in drawing order
  const els = new Map(); // key -> <g>
  const listeners = new Set();

  // ---------------------------------------------------------------- drawing

  function draw(el, m, t = markTokens(root)) {
    const a = board.squareCentre(m.from);
    el.innerHTML = isRing(m) ? ringMarkup(a, t) : arrowMarkup(a, board.squareCentre(m.to), t);
    el.setAttribute('class', `cb-mark cb-mark--${m.color}${isRing(m) ? ' cb-mark--ring' : ''}`);
    el.dataset.key = m.key;
    el.dataset.color = m.color;
  }

  function place(el, m) {
    (isRing(m) ? ringsG : arrowsG).appendChild(el); // appending moves it to the top of its layer
  }

  function fadeOut(list) {
    if (!list.length) return;
    const { dur, easing } = fadeMotion();
    if (dur <= 0) { list.forEach((el) => el.remove()); return; }
    // One wrapper per clear, so everything cleared together fades together.
    const g = group('cb-marks-out');
    g.append(...list);
    fadingG.appendChild(g);
    const anim = g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing, fill: 'forwards' });
    anim.onfinish = () => g.remove();
  }

  function fadeIn(el) {
    const dur = durationMs('--dur-fade-in');
    if (dur <= 0) return;
    const to = number('--arrow-opacity') || 1;
    el.animate([{ opacity: 0 }, { opacity: to }], { duration: dur, easing: token('--ease-standard') || 'linear' });
  }

  function changed() {
    if (!listeners.size) return;
    const state = snapshot();
    for (const fn of listeners) fn(state);
  }

  function snapshot() {
    return shape(model.list());
  }

  /**
   * Put ``m`` in the model and on screen. ``el`` is an element that already
   * shows it (the preview, which becomes the mark in 0 ms); otherwise a new
   * one is drawn and fades in.
   */
  function put(m, el = null) {
    model.put(m); // the newest mark is on top
    mount(m, el);
  }

  /** Show ``m`` (already in the model), reusing ``el`` when it already draws it. */
  function mount(m, el) {
    const old = els.get(m.key);
    if (old && old !== el) old.remove(); // a recolour replaces in place, at once
    if (!el) {
      el = document.createElementNS(SVG_NS, 'g');
      draw(el, m);
      fadeIn(el);
    } else {
      el.setAttribute('class', `cb-mark cb-mark--${m.color}${isRing(m) ? ' cb-mark--ring' : ''}`);
      el.dataset.key = m.key; // a promoted preview was drawn as a page mark
    }
    els.set(m.key, el);
    place(el, m);
  }

  function drop(key, fade = true) {
    const el = els.get(key);
    model.drop(key);
    els.delete(key);
    if (!el) return;
    if (fade) fadeOut([el]);
    else el.remove();
  }

  /** What a player's gesture does: same colour removes, another colour replaces, else adds. */
  function toggle(mark, el = null) {
    const m = normalise(mark, 'player');
    if (model.toggle(m) === 'remove') {
      if (el) el.remove();
      const old = els.get(m.key);
      els.delete(m.key);
      if (old) fadeOut([old]);
    } else {
      mount(m, el);
    }
    changed();
  }

  /** Remove the marks of ``owner`` (all when omitted) from the model and the screen. */
  function clearMarks(owner, fade) {
    const keys = model.clear(owner);
    if (!keys.length) return;
    const list = keys.map((k) => els.get(k)).filter(Boolean);
    keys.forEach((k) => els.delete(k));
    if (fade) fadeOut(list);
    else list.forEach((el) => el.remove());
    changed();
  }

  /** Clear what the player drew; the page's own marks stay. */
  const clearPlayer = ({ fade = true } = {}) => clearMarks('player', fade);
  const clear = ({ fade = true } = {}) => clearMarks(undefined, fade);

  function redrawAll() {
    const t = markTokens(root);
    for (const [key, el] of els) draw(el, model.get(key), t);
    // Marks still fading belong to the old view; let them go at once.
    fadingG.replaceChildren();
  }

  // ---------------------------------------------------------------- the gesture

  // draw state: {kind: 'mouse' | 'touch', pointerId, from, to, left, color, rect}
  let gesture = null;
  let previewKey = '';
  const previewEl = () => {
    let el = previewG.firstElementChild;
    if (!el) {
      el = document.createElementNS(SVG_NS, 'g');
      previewG.appendChild(el);
    }
    return el;
  };

  /** What releasing now would do: a ring, an arrow, or nothing. */
  function intent(g) {
    if (!g || !g.to) return null;
    if (g.to === g.from) return g.left ? null : { from: g.from, to: g.from, color: g.color };
    return { from: g.from, to: g.to, color: g.color };
  }

  function showPreview({ fade = false } = {}) {
    const m = intent(gesture);
    const key = m ? `${m.from}${m.to}${m.color}${board.orientation}` : '';
    if (key === previewKey) return;
    previewKey = key;
    if (!m) { previewG.replaceChildren(); return; }
    const el = previewEl();
    draw(el, normalise(m));
    el.classList.add('is-preview');
    if (fade) {
      const dur = durationMs('--dur-fade-in');
      if (dur > 0) {
        el.animate([{ opacity: 0 }, { opacity: number('--arrow-preview-opacity') || 1 }],
          { duration: dur, easing: token('--ease-standard') || 'linear' });
      }
    }
  }

  function hidePreview() {
    previewKey = '';
    previewG.replaceChildren();
  }

  function begin(kind, pointerId, square, keys, rect) {
    gesture = { kind, pointerId, from: square, to: square, left: false, color: colorFor(keys), rect };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', cancel);
    root.addEventListener('pointermove', onChord, true);
    root.addEventListener('pointercancel', onPointerCancel, true);
  }

  function end() {
    gesture = null;
    hidePreview();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('keyup', onKey, true);
    window.removeEventListener('blur', cancel);
    root.removeEventListener('pointermove', onChord, true);
    root.removeEventListener('pointercancel', onPointerCancel, true);
  }

  function cancel() {
    if (gesture) end();
  }

  /** The pointer is over ``square`` now (null off the board). */
  function track(square) {
    const g = gesture;
    if (!g) return;
    g.to = square;
    if (square && square !== g.from) g.left = true;
    showPreview();
  }

  /** Release: commit what the preview shows, with the colour held now. */
  function commit(keys) {
    const g = gesture;
    if (!g) return;
    if (keys) g.color = colorFor(keys);
    const m = intent(g);
    if (!m) { end(); return; }
    // The preview becomes the mark: same element, opacity from preview to full in 0 ms.
    showPreview();
    const el = previewG.firstElementChild;
    if (el) el.classList.remove('is-preview');
    previewKey = '';
    end();
    toggle(m, el);
  }

  // Modifier keys change the preview's colour while drawing; Escape cancels.
  function onKey(e) {
    if (!gesture) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return;
    }
    if (e.key === 'Shift' || e.key === 'Alt' || e.key === 'Control') {
      if (e.key === 'Alt') e.preventDefault(); // keep the browser's menu bar from taking focus
      if (gesture.kind === 'mouse') {
        gesture.color = colorFor(e);
        showPreview();
      }
    }
  }

  // Pressing the left button during a right-drag cancels it (the browser reports
  // the second button as a pointermove with both buttons down).
  function onChord(e) {
    if (gesture && gesture.kind === 'mouse' && e.pointerId === gesture.pointerId && (e.buttons & 1)) cancel();
  }

  function onPointerCancel(e) {
    if (gesture && e.pointerId === gesture.pointerId) cancel();
  }

  // ---------------------------------------------------------------- mouse (stage 5's events)

  // Context menus: board.js suppresses the menu on the board. A right-drag that
  // starts on the board and is released outside it would still open the menu
  // where the button comes up on systems that open it on release (Windows), so
  // for the length of such a drag, and a moment after, the menu is suppressed
  // everywhere. A right-click that starts outside the board is never touched.
  let menuGuard = 0;
  const onMenu = (e) => {
    if (gesture || menuGuard) e.preventDefault();
  };
  window.addEventListener('contextmenu', onMenu, true);
  let menuTimer = 0;
  function guardMenu() {
    menuGuard = 1;
    clearTimeout(menuTimer);
    menuTimer = setTimeout(() => { menuGuard = 0; }, 400);
  }

  const onRightDown = (e) => {
    const d = e.detail;
    if (gesture || !d.square) return;
    // Keep receiving the drag outside the board, so leaving it and releasing
    // there is seen (and cancels) instead of leaving a stale preview behind.
    try { root.setPointerCapture(d.pointerId); } catch { /* the pointer is already gone */ }
    begin('mouse', d.pointerId, d.square, d, null);
    showPreview();
  };

  const onRightMove = (e) => {
    const d = e.detail;
    if (!gesture || gesture.kind !== 'mouse' || d.pointerId !== gesture.pointerId) return;
    gesture.color = colorFor(d);
    track(d.square);
  };

  const onRightUp = (e) => {
    const d = e.detail;
    if (!d.square) guardMenu(); // released outside the board
    if (!gesture || gesture.kind !== 'mouse' || d.pointerId !== gesture.pointerId) return;
    track(d.square);
    commit(d);
  };

  // ---------------------------------------------------------------- touch

  // A touch is held back from the board's own input until it is clear what it
  // is: moving past --drag-threshold replays the press to the board (an
  // ordinary piece drag), lifting before --touch-hold replays it as a tap, and
  // holding still for --touch-hold starts drawing. Replayed presses carry a
  // mark so they pass straight through.
  const replayed = new WeakSet();
  let pending = null; // {id, x, y, square, init, target, timer, threshold}

  function replay(p) {
    const ev = new PointerEvent('pointerdown', { ...p.init, bubbles: true, cancelable: true, composed: true });
    replayed.add(ev);
    (p.target && p.target.isConnected ? p.target : root).dispatchEvent(ev);
  }

  const onTouchDown = (e) => {
    if (e.pointerType !== 'touch' || replayed.has(e)) return;
    if (gesture) { // a second finger while drawing is ignored
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (pending || board.picker.open || e.button !== 0) return;
    const rect = root.getBoundingClientRect();
    const square = board.squareAt(e.clientX, e.clientY, rect);
    if (!square) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const init = {
      pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      button: 0, buttons: 1, width: e.width, height: e.height, pressure: e.pressure,
    };
    pending = {
      id: e.pointerId, x: e.clientX, y: e.clientY, square, rect, init, target: e.target,
      threshold: number('--drag-threshold'),
    };
    pending.timer = setTimeout(startHold, durationMs('--touch-hold'));
  };

  function startHold() {
    const p = pending;
    pending = null;
    if (!p) return;
    begin('touch', p.id, p.square, {}, p.rect);
    showPreview({ fade: true }); // the ring preview says "drawing now"
    if (navigator.vibrate) {
      try { navigator.vibrate(8); } catch { /* not allowed here */ }
    }
  }

  const onTouchMove = (e) => {
    if (pending && e.pointerId === pending.id) {
      if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) >= pending.threshold) {
        const p = pending;
        pending = null;
        clearTimeout(p.timer);
        replay(p); // an ordinary drag: the board lifts the piece, then sees this move
      }
      return;
    }
    if (gesture && gesture.kind === 'touch' && e.pointerId === gesture.pointerId) {
      e.stopImmediatePropagation();
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      const pt = list && list.length ? list[list.length - 1] : e;
      track(board.squareAt(pt.clientX, pt.clientY, gesture.rect));
    }
  };

  const onTouchUp = (e) => {
    if (pending && e.pointerId === pending.id) {
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      replay(p); // a tap: the board sees the press, then this release
      return;
    }
    if (gesture && gesture.kind === 'touch' && e.pointerId === gesture.pointerId) {
      e.stopImmediatePropagation();
      e.preventDefault();
      track(board.squareAt(e.clientX, e.clientY, gesture.rect));
      commit(null);
    }
  };

  const onTouchCancel = (e) => {
    if (pending && e.pointerId === pending.id) {
      clearTimeout(pending.timer);
      pending = null;
    }
  };

  // ---------------------------------------------------------------- clearing

  const onLeftDown = () => {
    clearPlayer();
    if (opts.clearPageOnPress) clear();
  };
  const onMove = () => {
    cancel(); // board.js also drops the right press it was tracking
    clearPlayer();
    if (opts.clearPageOnMove) clear();
  };
  const onOrientation = () => {
    cancel();
    redrawAll();
  };

  // A new position or a take-back is a move too, but board.js announces only
  // moves made forward. Wrap the two methods on this board instance.
  const wrapped = [];
  for (const name of ['setPosition', 'undo']) {
    const own = Object.prototype.hasOwnProperty.call(board, name) ? board[name] : undefined;
    const fn = board[name];
    board[name] = function (...args) {
      const out = fn.apply(this, args);
      cancel();
      clearPlayer();
      if (opts.clearPageOnMove) clear();
      return out;
    };
    wrapped.push([name, own]);
  }

  root.addEventListener('board:rightdown', onRightDown);
  root.addEventListener('board:rightmove', onRightMove);
  root.addEventListener('board:rightup', onRightUp);
  root.addEventListener('board:leftdown', onLeftDown);
  root.addEventListener('board:move', onMove);
  root.addEventListener('board:orientation', onOrientation);
  root.addEventListener('pointerdown', onTouchDown, true);
  root.addEventListener('pointermove', onTouchMove, true);
  root.addEventListener('pointerup', onTouchUp, true);
  root.addEventListener('pointercancel', onTouchCancel, true);

  // ---------------------------------------------------------------- API

  const api = {
    get arrows() { return snapshot().arrows; },
    get rings() { return snapshot().rings; },
    get drawing() { return intent(gesture); },
    add(mark) { put(normalise(mark)); changed(); },
    remove(mark) {
      const m = normalise(mark);
      if (!model.has(m.key)) return;
      drop(m.key);
      changed();
    },
    toggle(mark) { toggle(mark); },
    set(list) {
      const { removed, added } = model.setPage(list.map((x) => normalise(x)));
      const out = removed.map((k) => els.get(k));
      removed.forEach((k) => els.delete(k));
      fadeOut(out.filter(Boolean));
      for (const m of added) mount(m, null);
      changed();
    },
    clear,
    clearPlayer,
    cancel,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy() {
      cancel();
      if (pending) clearTimeout(pending.timer);
      pending = null;
      clearTimeout(menuTimer);
      window.removeEventListener('contextmenu', onMenu, true);
      root.removeEventListener('board:rightdown', onRightDown);
      root.removeEventListener('board:rightmove', onRightMove);
      root.removeEventListener('board:rightup', onRightUp);
      root.removeEventListener('board:leftdown', onLeftDown);
      root.removeEventListener('board:move', onMove);
      root.removeEventListener('board:orientation', onOrientation);
      root.removeEventListener('pointerdown', onTouchDown, true);
      root.removeEventListener('pointermove', onTouchMove, true);
      root.removeEventListener('pointerup', onTouchUp, true);
      root.removeEventListener('pointercancel', onTouchCancel, true);
      for (const [name, own] of wrapped) {
        if (own === undefined) delete board[name];
        else board[name] = own;
      }
      layer.replaceChildren();
      layer.classList.remove('cb-marks-layer');
      listeners.clear();
    },
  };
  return api;
}

function fadeMotion() {
  return { dur: durationMs('--dur-fade'), easing: token('--ease-exit') || 'linear' };
}

function group(cls) {
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', cls);
  return g;
}
