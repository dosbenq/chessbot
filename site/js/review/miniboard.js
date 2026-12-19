// A small static board (#291, redrawn for #338): the squares, the pieces, the last move washed
// like the main board, and an arrow drawn like the main board's. Markup only; the page makes it a
// button and sizes it.
//
// The board is one SVG in board units (viewBox 0 0 8 8), so it is sharp at any size and any pixel
// ratio and needs no layout per square. Its look comes from css/board.css (.mb), which every page
// with a thumbnail loads; the pages' older per-square rules match nothing now and can go.
//
// At thumbnail size (96 px is 12 px a square) the thin outline of a white piece melts into a light
// square, so white pieces get a soft dark contour: the piece's own shape, grown by a few hundredths
// of a square and filled at half strength underneath it.

import { currentSettings } from '../settings/settings.js';
import { arrowGeometry } from '../board/geometry.js';

const PIECE_ROOT = new URL('../../assets/pieces/', import.meta.url);

// The arrow at thumbnail size: the main board's shape (js/board/geometry.js) with a thicker body
// and a bigger head, so it still reads at 12 px a square. The head's base lies 0.7 of a square
// before the target's centre.
const ARROW = { width: 0.26, headLength: 0.62, headWidth: 0.7, inset: 0.08, corner: 0 };

/** Pieces of a FEN as a map square index (0 = a1, 63 = h8) -> piece code ('wN', 'bP', ...). */
export function piecesOf(fen) {
  const out = new Map();
  fen.split(' ')[0].split('/').forEach((row, i) => {
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) file += Number(ch);
      else {
        out.set((7 - i) * 8 + file, `${ch === ch.toUpperCase() ? 'w' : 'b'}${ch.toUpperCase()}`);
        file += 1;
      }
    }
  });
  return out;
}

/** The piece set the page shows now; 'cburnett' (the site default) only when the settings cannot be read. */
function defaultSet() {
  try { return currentSettings().pieces || 'cburnett'; } catch { return 'cburnett'; }
}

const sq = (name) => (name.charCodeAt(0) - 97) + (Number(name[1]) - 1) * 8;

/** Top-left corner {x, y} of square index `s` in the 8 x 8 box, seen from `orientation`. */
const corner = (s, orientation) => {
  const file = s % 8;
  const rank = Math.floor(s / 8);
  return orientation === 'white' ? { x: file, y: 7 - rank } : { x: 7 - file, y: rank };
};

/** The centre of a square in the 8 x 8 box, seen from `orientation`. */
const centre = (name, orientation) => {
  const c = corner(sq(name), orientation);
  return { x: c.x + 0.5, y: c.y + 0.5 };
};

const f2 = (n) => n.toFixed(2);
const line = (a, b) => `<line x1="${f2(a.x)}" y1="${f2(a.y)}" x2="${f2(b.x)}" y2="${f2(b.y)}"/>`;

/**
 * A move drawn as an arrow from one square centre towards the other, as a group for the board's
 * SVG: the body as lines (a knight's move bends once, long leg first) and the head as a filled
 * triangle. The group carries the opacity once, so where the parts overlap nothing shows twice.
 */
export function arrowSvg({ from, to }, orientation = 'white') {
  const g = arrowGeometry(centre(from, orientation), centre(to, orientation), ARROW);
  let body = '';
  for (let i = 1; i < g.body.length; i += 1) body += line(g.body[i - 1], g.body[i]);
  const head = `M${g.head.map((p) => `${f2(p.x)} ${f2(p.y)}`).join(' L')} Z`;
  return `<g class="mb-arrow" style="stroke-width:${ARROW.width}">${body}<path d="${head}"/></g>`;
}

let filters = 0;

/**
 * miniBoard: markup for a board of `fen` seen from `orientation` ('white' or 'black'); `marks` are the
 * squares to wash (names such as 'e4', usually the last move); `badge` is {square, html} for a class
 * badge on a square; `arrow` is {from, to} (square names) for a move drawn over the pieces.
 */
export function miniBoard(fen, { orientation = 'white', marks = [], badge = null, arrow = null, set = defaultSet() } = {}) {
  const pieces = piecesOf(fen);
  const id = `mb-contour-${(filters += 1)}`;
  let dark = '';
  for (let s = 0; s < 64; s += 1) {
    if ((s % 8 + Math.floor(s / 8)) % 2 === 0) { // a1 is dark
      const c = corner(s, orientation);
      dark += `M${c.x} ${c.y}h1v1h-1z`;
    }
  }
  const washed = marks.map((m) => { const c = corner(sq(m), orientation); return `<rect class="mb-last" x="${c.x}" y="${c.y}" width="1" height="1"/>`; }).join('');
  const img = (s, code) => {
    const c = corner(s, orientation);
    return `<image href="${new URL(`${set}/${code}.svg`, PIECE_ROOT).href}" x="${c.x}" y="${c.y}" width="1" height="1"/>`;
  };
  let white = '';
  let black = '';
  for (const [s, code] of pieces) {
    if (code[0] === 'w') white += img(s, code);
    else black += img(s, code);
  }
  const svg = '<svg class="mb-svg" viewBox="0 0 8 8" aria-hidden="true" focusable="false">'
    + `<defs><filter id="${id}" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">`
    + '<feMorphology in="SourceAlpha" operator="dilate" radius="0.035" result="grown"/>'
    + '<feFlood flood-color="#000" flood-opacity="0.45"/><feComposite in2="grown" operator="in"/>'
    + '<feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>'
    + '<rect class="mb-l" width="8" height="8"/>'
    + `<path class="mb-d" d="${dark}"/>`
    + washed
    + `<g filter="url(#${id})">${white}</g><g>${black}</g>`
    + (arrow ? arrowSvg(arrow, orientation) : '')
    + '</svg>';
  let here = '';
  if (badge) {
    const c = corner(sq(badge.square), orientation);
    here = `<span class="mb-badge-at" style="left:${c.x * 12.5}%;top:${c.y * 12.5}%"><span class="mb-badge">${badge.html}</span></span>`;
  }
  return `<span class="mb mb--svg" aria-hidden="true">${svg}${here}</span>`;
}
