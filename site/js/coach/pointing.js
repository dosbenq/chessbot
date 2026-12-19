// What the coach points at while it speaks (#341). Pure: a sentence and the position go in, marks come out.
//
//   marksFor(fen, text, { line, tone })   arrows for the moves the sentence names and rings for its squares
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
  const color = COLOR[tone] ?? 'blue';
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
