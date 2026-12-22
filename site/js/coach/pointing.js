// What the coach points at while it speaks (#341). Pure: a sentence and the position go in, marks come out.
//
//   marksFor(fen, text, { line, tone })   arrows for the moves the sentence names and rings for its squares
//   focusSquare(marks)                    the square Pip points at for those marks: the first arrow's end, or the first ring
//   squareSpot(boardEl, square, side?)    a function giving that square's centre on screen, for pip.point()
//
// A move is drawn only when it is legal where the sentence is about: the position itself, or a position
// further along `line` (the engine's line, as UCI), so the arrow is always a move that can be made there.
// A square is ringed. Nothing is drawn for a word that is neither. `tone` colours the marks: 'good' green,
// 'bad' red, otherwise blue.

import { Position, moveFromUci, moveUci } from '../gaps/board.js';
import { pieces } from '../lessons/coach.js';

/** Most marks drawn for one sentence: more would hide the pieces. */
export const MAX_MARKS = 4;

const COLOR = { good: 'green', bad: 'red' };
const bare = (san) => san.replace(/^\d+\.{1,3}/, '').replace(/[+#!?]+$/, '');
const SQUARE = /^[a-h][1-8]$/;

/** The legal move written `san` in `board` (check marks ignored), or null. */
export function moveOfSan(board, san) {
  const want = bare(san);
  for (const m of board.legalMoves) if (bare(board.san(m)) === want) return m;
  return null;
}

/** Positions a sentence may be about: the position, then each one along `line` while its moves are legal. */
function positionsAlong(fen, line) {
  const out = [];
  let board;
  try { board = Position.fromFen(fen); } catch { return out; }
  out.push(board);
  for (const uci of line) {
    let m;
    try { m = moveFromUci(uci); } catch { break; }
    if (!board.isLegal(m)) break;
    board = board.pushed(m);
    out.push(board);
  }
  return out;
}

/**
 * The marks for one sentence: [{from, to, color}] for moves, [{square, color}] for squares, at most MAX_MARKS,
 * each once. A bare square ("e5") is a square, unless it carries a move number ("3.e5"), then it is a move.
 */
export function marksFor(fen, text, { line = [], tone = 'neutral' } = {}) {
  const color = COLOR[tone] ?? 'amber';
  const boards = positionsAlong(fen, line);
  if (!boards.length) return [];
  const out = [];
  const seen = new Set();
  const add = (mark) => {
    const key = mark.square ?? `${mark.from}${mark.to}`;
    if (seen.has(key) || out.length >= MAX_MARKS) return;
    seen.add(key);
    out.push(mark);
  };
  let from = 0; // a move named later in the sentence is looked for no earlier in the line than the one before it
  for (const p of pieces(String(text ?? ''))) {
    if (!p.san) continue;
    const token = p.text;
    const numbered = /^\d+\./.test(token);
    if (!numbered && SQUARE.test(token)) { add({ square: token, color }); continue; }
    for (let i = from; i < boards.length; i += 1) {
      const m = moveOfSan(boards[i], token);
      if (!m) continue;
      const uci = moveUci(m);
      add({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });
      from = i;
      break;
    }
  }
  return out;
}

/** The square a sentence is about: where its first arrow lands, or its first ring. null without marks. */
export function focusSquare(marks) {
  const m = (marks ?? []).find((x) => x.to || x.square);
  return m ? (m.to ?? m.square) : null;
}

/**
 * Which way up a board element is drawn: 'white' or 'black'. Read off a piece element the board places (it keeps
 * its square as `_sq`; ../board/board.js), so the coach needs no handle on the page's Board. 'white' when unsure.
 */
export function orientationOf(boardEl) {
  const box = boardEl.getBoundingClientRect();
  if (!box.width) return 'white';
  for (const p of boardEl.children) {
    const sq = p._sq;
    if (typeof sq !== 'string' || !/^[a-h][1-8]$/.test(sq) || p.classList.contains('is-dragging')) continue;
    const r = p.getBoundingClientRect();
    if (!r.width) continue;
    const col = Math.floor(((r.left + r.width / 2) - box.left) / (box.width / 8));
    return col === sq.charCodeAt(0) - 97 ? 'white' : 'black';
  }
  return 'white';
}

/** The centre of `square` on screen, as a function (the layout may move before Pip aims), or null for no square. */
export function squareSpot(boardEl, square, orientation = null) {
  if (!boardEl || !square) return null;
  return () => {
    if (!boardEl.isConnected) return null;
    const box = boardEl.getBoundingClientRect();
    if (!box.width) return null;
    const side = orientation ?? orientationOf(boardEl);
    const f = square.charCodeAt(0) - 97;
    const r = Number(square[1]) - 1;
    const col = side === 'white' ? f : 7 - f;
    const row = side === 'white' ? 7 - r : r;
    return { x: box.left + ((col + 0.5) * box.width) / 8, y: box.top + ((row + 0.5) * box.height) / 8 };
  };
}
