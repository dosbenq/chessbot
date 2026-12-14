// Reading positions the server sent. This is not a move generator: the page
// never decides what is legal; it only turns a FEN into pieces on squares.

export const FILES = 'abcdefgh';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Square index (a1 = 0, h8 = 63) to name. */
export function sqName(index) {
  return FILES[index & 7] + ((index >> 3) + 1);
}

/** Square name to index, or -1. */
export function sqIndex(name) {
  if (!name || name.length !== 2) return -1;
  const file = FILES.indexOf(name[0]);
  const rank = name.charCodeAt(1) - 49;
  return file < 0 || rank < 0 || rank > 7 ? -1 : file + 8 * rank;
}

/** Map of square index to piece letter (K, q, ...) from the first field of a FEN. */
export function placement(fen) {
  const map = new Map();
  const rows = fen.split(' ')[0].split('/');
  for (let r = 0; r < 8; r++) {
    let file = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') file += ch.charCodeAt(0) - 48;
      else map.set(file++ + 8 * (7 - r), ch);
    }
  }
  return map;
}

export const isWhite = (piece) => piece === piece.toUpperCase();
export const colorOf = (piece) => (isWhite(piece) ? 'white' : 'black');
export const castling = (fen) => fen.split(' ')[2] || '-';
export const turnOf = (fen) => (fen.split(' ')[1] === 'w' ? 'white' : 'black');

/** Square of the given side's king in a placement map, or -1. */
export function kingSquare(map, color) {
  const want = color === 'white' ? 'K' : 'k';
  for (const [sq, p] of map) if (p === want) return sq;
  return -1;
}

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FULL = { p: 8, n: 2, b: 2, r: 2, q: 1 };

/** Pieces each side has lost (from the starting set) and the material balance for white. */
export function captured(map) {
  const count = {};
  for (const p of map.values()) count[p] = (count[p] || 0) + 1;
  const lost = { white: [], black: [] };
  let balance = 0;
  for (const t of 'qrbnp') {
    const w = count[t.toUpperCase()] || 0;
    const b = count[t] || 0;
    balance += (w - b) * VALUE[t];
    for (let i = w; i < FULL[t]; i++) lost.white.push(t.toUpperCase());
    for (let i = b; i < FULL[t]; i++) lost.black.push(t);
  }
  return { lost, balance };
}
