// The move-class symbols (#291): our own, drawn on a 20 by 20 grid. A badge is a filled circle in the
// class colour with the figure in the ink that sits on it; both come from the CSS custom properties
// --cls and --cls-ink, set per class in css/review.css (from the design tokens), so the badge follows
// the theme. The same figures serve the move list, the board and the summary table.

import { CLASS_BY_ID } from './classify.js';

const star = (() => {
  const pts = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 ? 2.7 : 6.2;
    const t = (-90 + i * 36) * (Math.PI / 180);
    pts.push(`${(10 + r * Math.cos(t)).toFixed(2)} ${(10.4 + r * Math.sin(t)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
})();

const bang = (x, scale = 1) => `<g transform="translate(${x} 10) scale(${scale}) translate(-10 -10)"><path d="M10 4.6V11.4"/><circle cx="10" cy="15" r="1.25" class="f"/></g>`;
const query = (x, scale = 1) => `<g transform="translate(${x} 10) scale(${scale}) translate(-10 -10)"><path d="M7.3 7.7a2.8 2.8 0 1 1 4.5 2.2c-.9.7-1.8 1.2-1.8 2.5"/><circle cx="10" cy="15.3" r="1.25" class="f"/></g>`;

/** The figure of each class, as SVG content (stroke and fill are set by the badge). */
const FIGURES = {
  brilliant: bang(6.6, 0.82) + bang(13.4, 0.82),
  great: bang(10, 1),
  best: `<path d="${star}" class="f"/>`,
  excellent: '<path d="M5.4 10.6l3.1 3.1 6.1-6.7"/>',
  good: '<path d="M6.4 10.5l2.7 2.6 4.6-5.1" stroke-width="1.6"/>',
  book: '<path d="M10 6.4C8.6 5.2 6.6 4.8 4.8 5.2v8.2c1.8-.4 3.8 0 5.2 1.2 1.4-1.2 3.4-1.6 5.2-1.2V5.2c-1.8-.4-3.8 0-5.2 1.2zM10 6.4v8.2" stroke-width="1.5"/>',
  // two figures share the disc: each is drawn smaller and the pair is spread so the hook of ? never meets the !
  inaccuracy: query(7.2, 0.74) + bang(13.6, 0.74),
  mistake: query(10, 1),
  miss: '<path d="M6.6 6.6l6.8 6.8M13.4 6.6l-6.8 6.8"/>',
  blunder: query(6.5, 0.74) + query(13.6, 0.74),
};

/** The inside of a badge's SVG: the disc and the figure. */
export function badgeInner(id) {
  return `<circle cx="10" cy="10" r="10" class="disc"/><g class="fig" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${FIGURES[id] || ''}</g>`;
}

/** A badge as markup: `<svg class="cls cls-blunder" ...>`; `size` in CSS pixels or a CSS length. */
export function badge(id, { size = null, label = true } = {}) {
  const info = CLASS_BY_ID[id];
  const style = size ? ` style="width:${typeof size === 'number' ? `${size}px` : size};height:${typeof size === 'number' ? `${size}px` : size}"` : '';
  const aria = label && info ? ` role="img" aria-label="${info.label}"` : ' aria-hidden="true"';
  return `<svg class="cls cls-${id}" viewBox="0 0 20 20"${aria}${style}>${badgeInner(id)}</svg>`;
}
