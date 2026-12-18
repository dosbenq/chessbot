// A small static board for the summary's turning points (#291): the squares, the pieces, and the
// squares of the last move washed like the main board. Markup only; the page makes it a button.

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

const sq = (name) => (name.charCodeAt(0) - 97) + (Number(name[1]) - 1) * 8;

/**
 * miniBoard: markup for a board of `fen` seen from `orientation` ('white' or 'black'); `marks` are the
 * squares to wash (names such as 'e4'); `badge` is {square, html} for a class badge on a square.
 */
export function miniBoard(fen, { orientation = 'white', marks = [], badge = null, set = document.documentElement.getAttribute('data-pieces') || 'chessnut' } = {}) {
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
  return `<span class="mb" aria-hidden="true">${cells}</span>`;
}
