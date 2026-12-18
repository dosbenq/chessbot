// The evaluation bar of the puzzle page (#318): the number and the fill, white's point of view,
// like the analysis board's bar (site/js/analysis/app.js), which this one follows in look.
//
// The pure parts (the score of a search result, the terminal positions, what the bar shows) are
// plain functions; EvalBar is the thin piece of DOM around them.

import { barShare } from '../analysis/helpers.js';
import { evalText, evalSpoken } from '../analysis/depth.js';
import { Chess } from '../../vendor/chess.js/chess.js';

/** White's score from a finished search: the engine scores for the side to move. {cp, mate}, one of them null. */
export function whiteScore(result, fen) {
  const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
  const isMate = result.mate !== null && result.mate !== undefined;
  return { cp: isMate ? null : sign * result.score, mate: isMate ? sign * result.mate : null };
}

/** The score of a position that is over (checkmate: the winner; a draw: level), or null when play goes on. */
export function terminalScore(fen) {
  let c;
  try { c = new Chess(fen); } catch { return null; }
  if (c.isCheckmate()) return { winner: c.turn() === 'w' ? 'black' : 'white' };
  if (c.isDraw()) return { cp: 0, mate: null };
  return null;
}

/**
 * What the bar shows for a score: ``share`` is white's part (0 to 100), ``text`` the number ("+1.2", "M3"),
 * ``side`` where the number sits ('bottom' is the side of the player at the bottom of the board),
 * ``ahead`` the colour it sits on (the side that is ahead, which is also the colour that decides how the number is inked).
 */
export function barView(score, orientation = 'white') {
  const share = barShare(score);
  const whiteAhead = share >= 50;
  const flipped = orientation === 'black';
  // The bar is narrow: past +9.9 the decimal goes ("+12"), so the number is never longer than four characters.
  let text = evalText(score);
  if (text.length > 4 && score.cp !== null && score.cp !== undefined && !score.winner) text = `${score.cp > 0 ? '+' : '-'}${Math.round(Math.abs(score.cp) / 100)}`;
  return {
    share,
    text,
    spoken: evalSpoken(score),
    ahead: whiteAhead ? 'white' : 'black',
    side: (flipped ? !whiteAhead : whiteAhead) ? 'bottom' : 'top',
  };
}

export class EvalBar {
  /** @param {HTMLElement} el the bar: contains .pz-bar-white and .pz-bar-label */
  constructor(el) {
    this.el = el;
    this.white = el.querySelector('.pz-bar-white');
    this.label = el.querySelector('.pz-bar-label');
    this.orientation = 'white';
    this.score = null; // the last number shown, kept (dimmed) while the next one is searched
    this.on = false;
  }

  /** Slide in (or out). Going out forgets the number, so the next puzzle starts with no hint of how it stands. */
  setVisible(on) {
    this.on = on;
    this.el.dataset.on = String(on);
    this.el.setAttribute('aria-hidden', String(!on));
    if (!on) this.reset();
  }

  /** Forget the number: the bar waits at the middle. */
  reset() {
    this.score = null;
    this.el.classList.add('is-idle');
    this.el.style.setProperty('--share', '50%');
    this.label.textContent = '';
    this.label.className = 'pz-bar-label';
    this.el.setAttribute('aria-label', 'Evaluation bar: waiting for the engine');
  }

  setOrientation(color) {
    this.orientation = color === 'black' ? 'black' : 'white';
    this.el.classList.toggle('is-flipped', this.orientation === 'black');
    if (this.score) this.set(this.score);
  }

  /** The next search is running: keep the last number, dimmed. */
  busy() { this.el.classList.add('is-idle'); }

  /** Show a score. */
  set(score) {
    this.score = score;
    const v = barView(score, this.orientation);
    this.el.classList.remove('is-idle');
    this.el.style.setProperty('--share', `${v.share}%`);
    this.label.textContent = v.text;
    this.label.className = `pz-bar-label at-${v.side} on-${v.ahead}`;
    this.el.setAttribute('aria-label', `Evaluation bar: ${v.spoken}`);
  }
}
