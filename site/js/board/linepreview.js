// The small board that shows where an engine line leads (#419): rest on a later move of the line, or focus it, and the
// position after that move appears next to it. The main board stays as it is, with no stack of arrows on it.
//
//   const preview = createLinePreview();
//   preview.show(moveButton, { fen, uci, orientation });
//   preview.hide();
//
// One element for the page, fixed to the window, outside the layout and out of the pointer's way. Look: css/board.css.

import { miniBoard } from '../review/miniboard.js';

const GAP = 8;

/**
 * Where the preview goes: under the move, or above it when there is no room below, inside the window either way.
 * @param {{left: number, top: number, bottom: number}} at   the move's box
 * @param {{width: number, height: number}} size  the preview's
 * @param {{width: number, height: number}} win   the window's
 */
export function placePreview(at, size, win) {
  const left = Math.max(GAP, Math.min(at.left, win.width - size.width - GAP));
  const below = at.bottom + GAP;
  const top = below + size.height + GAP <= win.height ? below : Math.max(GAP, at.top - GAP - size.height);
  return { left, top };
}

export function createLinePreview() {
  let el = null;
  const hide = () => { if (el) el.hidden = true; };
  addEventListener('scroll', hide, { passive: true, capture: true });
  addEventListener('resize', hide, { passive: true });
  return {
    hide,
    show(anchor, { fen, uci, orientation = 'white' }) {
      if (!el) {
        el = document.createElement('div');
        el.className = 'line-preview';
        el.setAttribute('aria-hidden', 'true'); // the move's own label says where it leads
        document.body.append(el);
      }
      el.innerHTML = miniBoard(fen, { orientation, marks: [uci.slice(0, 2), uci.slice(2, 4)] });
      el.hidden = false;
      const { left, top } = placePreview(anchor.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, { width: innerWidth, height: innerHeight });
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    },
  };
}

/**
 * Which move of the engine lines is being pointed at. The lines are redrawn as the search deepens and after a move of
 * theirs is played, often under a pointer that rests: a redraw keeps the pointed-at move only while it is still the
 * same move, and after a move was played nothing is pointed at until the pointer moves again.
 *
 * @param {HTMLElement} list        holds the moves: buttons with data-row="line-move" and class `cls`
 * @param {string} cls
 * @param {{show: (i: number, j: number, move: HTMLElement) => void, clear: () => void}} on
 * @returns {{played: () => void, redrawn: () => void}}
 */
export function watchLineMoves(list, cls, { show, clear }) {
  let now = null; // {row, text} of the move pointed at
  let rest = null; // where the pointer was when a move was played: {x, y}
  let pointer = { x: 0, y: 0 };
  const on = (mv) => {
    now = { row: mv.dataset.row, text: mv.textContent };
    const [i, j] = now.row.split('-').map(Number);
    show(i, j, mv);
  };
  const off = () => { if (now) { now = null; clear(); } };
  const moveOf = (e) => e.target.closest?.(`.${cls}`);
  const moved = (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (rest && (Math.abs(rest.x - pointer.x) > 2 || Math.abs(rest.y - pointer.y) > 2)) rest = null;
  };
  list.addEventListener('mouseover', (e) => { moved(e); const mv = moveOf(e); if (mv && !rest) on(mv); });
  list.addEventListener('mousemove', (e) => { moved(e); const mv = moveOf(e); if (mv && !rest && now?.row !== mv.dataset.row) on(mv); });
  list.addEventListener('focusin', (e) => { const mv = moveOf(e); if (mv?.matches(':focus-visible') && !rest) on(mv); });
  for (const type of ['mouseout', 'focusout']) list.addEventListener(type, (e) => { if (moveOf(e)) off(); });
  list.addEventListener('mouseleave', () => { rest = null; off(); });
  return {
    played() { rest = pointer; off(); },
    redrawn() {
      if (!now) return;
      const mv = list.querySelector(`[data-row="${now.row}"]`);
      if (mv?.textContent === now.text) on(mv); else off();
    },
  };
}
