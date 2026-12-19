// Squares and screen positions.
//
// A square is its algebraic name ("e4"). A screen position is (col, row) in
// squares from the board's top-left corner, so it depends on the orientation.
// On screen the top-left square is always light (a8 for White, h1 for Black),
// which is why the square colours never change when the board flips.

export const FILES = 'abcdefgh';

export const SQUARES = [];
for (let r = 8; r >= 1; r--) for (const f of FILES) SQUARES.push(f + r);

export const fileOf = (sq) => sq.charCodeAt(0) - 97; // 0..7
export const rankOf = (sq) => sq.charCodeAt(1) - 49; // 0..7

export const squareName = (file, rank) => FILES[file] + (rank + 1);

/** Top-left corner of ``sq`` on screen, in squares. */
export function toScreen(sq, orientation) {
  const f = fileOf(sq), r = rankOf(sq);
  return orientation === 'white' ? { x: f, y: 7 - r } : { x: 7 - f, y: r };
}

/** Square at screen column ``col`` and row ``row``; null outside the board. */
export function fromScreen(col, row, orientation) {
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  return orientation === 'white' ? squareName(col, 7 - row) : squareName(7 - col, row);
}

/** True for a light square. */
export const isLight = (sq) => (fileOf(sq) + rankOf(sq)) % 2 === 1;

/** King-move distance between two squares. */
export const distance = (a, b) => Math.max(Math.abs(fileOf(a) - fileOf(b)), Math.abs(rankOf(a) - rankOf(b)));

const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

/** "white knight" for a piece {color: 'w', type: 'n'}. */
export const pieceName = (p) => `${p.color === 'w' ? 'white' : 'black'} ${NAMES[p.type]}`;

/** Placement part of a FEN as a Map of square to piece code ("wN", "bP"). */
export function placement(fen) {
  const out = new Map();
  const rows = fen.split(' ')[0].split('/');
  rows.forEach((row, i) => {
    let file = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') { file += +ch; continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      out.set(squareName(file, 7 - i), color + ch.toUpperCase());
      file++;
    }
  });
  return out;
}

/**
 * Geometry of an arrow between two square centres ``a`` and ``b`` ({x, y} in
 * squares), copied from the reference arrowGeometry() in styleguide.html. Pure,
 * so the static thumbnails (js/review/miniboard.js) draw the same arrow.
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

/**
 * The nudge (CSS px, under one device pixel) that puts an edge at CSS position ``pos`` on a
 * whole device pixel at ``dpr`` device pixels per CSS pixel. A board centred in its column can
 * land on a fraction of a pixel, and everything drawn in it is then resampled and soft (#349).
 */
export function pixelNudge(pos, dpr) {
  const d = pos * dpr;
  const n = (Math.round(d) - d) / dpr;
  return Math.abs(n) < 1e-6 ? 0 : +n.toFixed(4);
}
