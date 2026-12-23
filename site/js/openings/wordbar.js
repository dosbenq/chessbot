// The bar beside an openings board (#368, GF-14): the puzzle page's bar with no number on it, and a name in words.

import { EvalBar } from '../puzzles/evalbar.js';
import { sideWords } from '../report/words.js';

export class WordBar extends EvalBar {
  constructor(el) {
    super(el);
    this.reset();
  }

  reset() {
    super.reset();
    this.el.setAttribute('aria-label', 'Who stands better: waiting for the engine');
  }

  set(score) {
    super.set(score);
    this.label.textContent = '';
    this.el.setAttribute('aria-label', `Who stands better: ${sideWords(score)}`);
  }
}
