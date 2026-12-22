// The promotion picker: a column of four pieces over the promotion square,
// on a scrim that dims the board. Queen first, nearest the square, then
// knight, rook and bishop. Pointer, touch and keyboard (arrows, Enter, Space,
// Escape) all work; a click on the scrim, or Escape, cancels.

import { at, fadeIn, motionFor } from './motion.js';
import { pieceName } from './geometry.js';

const ORDER = ['q', 'n', 'r', 'b'];

export class PromotionPicker {
  constructor(board) {
    this.board = board;
    this.el = document.createElement('div');
    this.el.className = 'cb-promo';
    this.el.hidden = true;
    this.scrim = document.createElement('div');
    this.scrim.className = 'cb-promo__scrim';
    this.menu = document.createElement('div');
    this.menu.className = 'cb-promo__menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', 'Promote to');
    this.el.append(this.scrim, this.menu);
    this.resolve = null;

    this.scrim.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.close(null);
    });
    this.menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.menu.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.close(b.dataset.piece);
    });
    this.menu.addEventListener('keydown', (e) => {
      const buttons = [...this.menu.querySelectorAll('button')];
      const i = buttons.indexOf(document.activeElement);
      const down = this.fromTop ? 1 : -1;
      let next = -1;
      if (e.key === 'ArrowDown') next = i + down;
      else if (e.key === 'ArrowUp') next = i - down;
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(null); return; }
      else if (e.key === 'Tab') { e.preventDefault(); next = i + (e.shiftKey ? -1 : 1); }
      else if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); return; } // not the page's while a piece is being chosen
      else return;
      e.preventDefault();
      e.stopPropagation();
      buttons[(next + buttons.length) % buttons.length].focus();
    });
  }

  get open() { return !this.el.hidden; }

  /**
   * Show the picker for a pawn of ``color`` promoting on ``square``. Resolves
   * with the chosen piece letter, or null when cancelled.
   */
  show(color, square, screen, focus) {
    if (this.open) this.close(null);
    this.fromTop = screen.y === 0;
    this.menu.innerHTML = '';
    ORDER.forEach((type, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `cb-promo__option cb-piece-img ${color}${type.toUpperCase()}`;
      b.dataset.piece = type;
      b.setAttribute('role', 'menuitem');
      b.setAttribute('aria-label', pieceName({ color, type }));
      b.tabIndex = i === 0 ? 0 : -1;
      this.menu.appendChild(b);
    });
    // The menu is one square wide and four tall, starting at the promotion
    // square and growing towards the middle of the board.
    // (The menu is four squares tall, so its own 100% is four squares.)
    this.menu.style.transform = at(screen.x, this.fromTop ? 0 : 1);
    this.menu.style.flexDirection = this.fromTop ? 'column' : 'column-reverse';
    this.el.hidden = false;
    fadeIn(this.el, motionFor('fade-in'));
    if (focus) this.menu.querySelector('button').focus({ preventScroll: true });
    return new Promise((resolve) => { this.resolve = resolve; });
  }

  close(piece) {
    if (!this.open) return;
    this.el.hidden = true;
    const r = this.resolve;
    this.resolve = null;
    if (r) r(piece);
  }
}
