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
