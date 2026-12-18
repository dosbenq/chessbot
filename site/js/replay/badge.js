// The verdict badge on the board (#311): a tick or a cross on the square a piece was moved to, and
// the short animations that go with it. The motion itself is CSS (replay.css), which stands still for
// reduced motion; this file only places the badge and shakes a piece.
//
//   const badges = createBadges(board);
//   badges.show('f3', 'pending' | 'good' | 'bad');   // replaces any badge
//   badges.shake('f3');                              // a wrong move: the piece shakes its head
//   badges.hide();                                   // fades out

import { toScreen } from '../board/geometry.js';

const TICK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10.5 3.6 3.6 7.4-8"/></svg>';
const CROSS = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg>';

/** The same marks as an inline icon, for the panel. */
export const ICONS = { good: TICK, bad: CROSS };

export function createBadges(board, { reduced = () => false } = {}) {
  let el = null;
  let gone = 0;

  function remove() {
    if (el) el.remove();
    el = null;
    gone += 1;
  }

  return {
    show(square, kind) {
      remove();
      const p = toScreen(square, board.orientation);
      el = document.createElement('div');
      el.className = `rp-badge rp-badge--${kind}`;
      el.setAttribute('aria-hidden', 'true');
      el.dataset.square = square;
      el.style.left = `${p.x * 12.5}%`;
      el.style.top = `${p.y * 12.5}%`;
      el.innerHTML = `<span class="rp-badge-ring"></span>${kind === 'pending' ? '' : `<span class="rp-badge-dot">${kind === 'good' ? TICK : CROSS}</span>`}`;
      board.el.appendChild(el);
      return el;
    },

    /** The piece on ``square`` shakes sideways (transform is the board's own: this uses the separate ``translate``). */
    shake(square) {
      const piece = board.pieces.get(square);
      if (!piece || reduced() || !piece.animate) return;
      piece.animate(
        [{ translate: '0 0' }, { translate: '-9% 0' }, { translate: '8% 0' }, { translate: '-6% 0' }, { translate: '3% 0' }, { translate: '0 0' }],
        { duration: 380, easing: 'cubic-bezier(0.36, 0.07, 0.19, 0.97)' },
      );
    },

    /** Fade the badge out (at once when ``fade`` is false or motion is reduced). */
    hide({ fade = true } = {}) {
      if (!el) return;
      const mine = el;
      if (!fade || reduced()) return remove();
      mine.classList.add('is-leaving');
      const token = gone;
      setTimeout(() => { if (gone === token && el === mine) remove(); }, 180);
    },

    get square() { return el ? el.dataset.square : null; },

    /** The square of the badge that is showing (not one that is fading out), or null. */
    get shown() { return el && !el.classList.contains('is-leaving') ? el.dataset.square : null; },
  };
}
