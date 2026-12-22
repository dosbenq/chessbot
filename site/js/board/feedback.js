// Right or wrong, shown on the board itself (#372): the move's two squares turn green or red, a tick or a cross
// lands on the corner of the square, and a wrong piece shakes. css/feedback.css draws and animates it.
//
//   const feedback = createFeedback(board);
//   feedback.right(move);                    // a chess.js move that is on the board now
//   feedback.right(move, { last: true });    // the last one: sparks, and the board's edge lights up
//   feedback.wrong(move);
//   feedback.clear();                        // fades out; { fade: false } at once
//
// Everything waits until the piece has arrived on its square (landing()). It only shows: what is right is the
// page's business. With reduced motion the marks appear and nothing moves.

import { toScreen } from './geometry.js';
import { durationMs } from './motion.js';

const TICK = '<path d="m5 12.8 4.4 4.4L19 7.6"/>';
const CROSS = '<path d="m6.8 6.8 10.4 10.4M17.2 6.8 6.8 17.2"/>';
const SPARKS = 12;

/** Milliseconds until the piece on ``square`` looks arrived: 0 after a drop, part of the slide after a click. */
export function landing(board, square) {
  const s = board.pieces.get(square)?._slide;
  return s ? Math.round(s.dur * 0.55) : 0; // the curve settles for a long time: by here it is on its square
}

export function createFeedback(board) {
  let shown = null; // {els: [], move, kind}

  const make = (cls, parent, square) => {
    const e = document.createElement('div');
    e.className = cls;
    e.setAttribute('aria-hidden', 'true'); // the page says it in words
    if (square) { e.dataset.square = square; place(e); }
    parent.append(e);
    shown.els.push(e);
    return e;
  };

  function place(e) {
    const p = toScreen(e.dataset.square, board.orientation);
    e.style.left = `${p.x * 12.5}%`;
    e.style.top = `${p.y * 12.5}%`;
    // On the board's top row and right column the badge moves inwards, so it is never cut off by the page.
    e.classList.toggle('at-top', p.y === 0);
    e.classList.toggle('at-right', p.x === 7);
  }

  function clear({ fade = true } = {}) {
    if (!shown) return;
    const { els } = shown;
    shown = null;
    const ms = fade ? durationMs('--dur-fade') : 0;
    if (!ms) { for (const e of els) e.remove(); return; }
    for (const e of els) e.classList.add('is-leaving');
    setTimeout(() => { for (const e of els) e.remove(); }, ms);
  }

  function show(move, kind, last) {
    clear({ fade: false });
    shown = { els: [], move, kind };
    const cls = kind === 'wrong' ? 'is-wrong' : 'is-right';
    const wait = landing(board, move.to);
    make(`fb-sq ${cls}`, board.clip, move.from);
    make(`fb-sq ${cls}`, board.clip, move.to);
    const badge = make(`fb-badge ${cls}${last ? ' is-last' : ''}`, board.el, move.to);
    badge.innerHTML = `${kind === 'right' ? '<span class="fb-ring"></span>' : ''}${last ? sparks() : ''}`
      + `<span class="fb-dot"><svg viewBox="0 0 24 24">${kind === 'right' ? TICK : CROSS}</svg></span>`;
    if (last) make('fb-glow', board.clip);
    for (const e of shown.els) e.style.setProperty('--fb-wait', `${wait}ms`);
    return wait;
  }

  board.el.addEventListener('board:orientation', () => { if (shown) for (const e of shown.els) if (e.dataset.square) place(e); });

  return {
    /** Both return how long, in milliseconds, until the mark lands. */
    right: (move, { last = false } = {}) => show(move, 'right', last),
    wrong(move) {
      const wait = show(move, 'wrong', false);
      const piece = board.pieces.get(move.to);
      // The board moves a piece with ``transform``; the shake uses ``translate``, so neither disturbs the other.
      if (piece?.animate && durationMs('--dur-move') > 0) {
        piece.animate(
          ['0 0', '-9% 0', '8% 0', '-6% 0', '4% 0', '0 0'].map((translate) => ({ translate })),
          { duration: 380, delay: wait, easing: 'cubic-bezier(0.36, 0.07, 0.19, 0.97)' },
        );
      }
      return wait;
    },
    clear,
    /** {square, kind: 'right' | 'wrong'} while a mark is on the board, else null. */
    get shown() { return shown && { square: shown.move.to, kind: shown.kind }; },
  };
}

/** Short strokes flying out from the square, every other one shorter. */
const sparks = () => Array.from({ length: SPARKS }, (_, i) => `<i class="fb-spark" style="--turn:${(i * 360) / SPARKS}deg"></i>`).join('');
