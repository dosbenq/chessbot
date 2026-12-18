// A small static board for the summary's turning points (#291): the squares, the pieces, and the
// squares of the last move washed like the main board. Markup only; the page makes it a button.

import { currentSettings } from '../settings/settings.js';

const PIECE_ROOT = new URL('../../assets/pieces/', import.meta.url);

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

/** The centre of a square in an 8 x 8 box, seen from `orientation`. */
const centre = (name, orientation) => {
  const file = name.charCodeAt(0) - 97;
  const rank = Number(name[1]) - 1;
  return [orientation === 'white' ? file + 0.5 : 7.5 - file, orientation === 'white' ? 7.5 - rank : rank + 0.5];
};

/** A move drawn as an arrow from one square centre to the other (stops short of the target for the head). */
export function arrowSvg({ from, to }, orientation = 'white') {
  const [x1, y1] = centre(from, orientation);
  const [x2, y2] = centre(to, orientation);
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const head = 0.7;
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const bx = x2 - ux * head;
  const by = y2 - uy * head;
  const px = -uy * 0.38;
  const py = ux * 0.38;
  return `<svg class="mb-arrow" viewBox="0 0 8 8" aria-hidden="true"><line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${bx.toFixed(2)}" y2="${by.toFixed(2)}"/><path d="M${x2.toFixed(2)} ${y2.toFixed(2)}L${(bx + px).toFixed(2)} ${(by + py).toFixed(2)}L${(bx - px).toFixed(2)} ${(by - py).toFixed(2)}Z"/></svg>`;
}

/**
 * miniBoard: markup for a board of `fen` seen from `orientation` ('white' or 'black'); `marks` are the
 * squares to wash (names such as 'e4'); `badge` is {square, html} for a class badge on a square; `arrow` is
 * {from, to} (square names) for a move drawn over the pieces.
 */
export function miniBoard(fen, { orientation = 'white', marks = [], badge = null, arrow = null, set = defaultSet() } = {}) {
  const pieces = piecesOf(fen);
  const washed = new Set(marks.map(sq));
  let cells = '';
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const file = orientation === 'white' ? col : 7 - col;
      const rank = orientation === 'white' ? 7 - row : row;
      const s = rank * 8 + file;
      const code = pieces.get(s);
      const light = (file + rank) % 2 === 1;
      const here = badge && sq(badge.square) === s ? `<span class="mb-badge">${badge.html}</span>` : '';
      cells += `<span class="mb-sq ${light ? 'is-light' : 'is-dark'}${washed.has(s) ? ' is-last' : ''}">${code ? `<img src="${new URL(`${set}/${code}.svg`, PIECE_ROOT).href}" alt="" draggable="false">` : ''}${here}</span>`;
    }
  }
  return `<span class="mb" aria-hidden="true">${cells}${arrow ? arrowSvg(arrow, orientation) : ''}</span>`;
}
