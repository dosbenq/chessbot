// "What about this knight?" (#341): what the coach says when the player asks about a piece. Pure: every
// sentence is counted on the board (what the piece attacks and defends, where it can go, who attacks and
// defends it), with the marks that show it. The DOM part, which turns a click on a piece into a question,
// is listenForPiece() at the end.
//
//   pieceFacts(fen, 'f3') -> { square, title, sentences: [{ text, marks }] } | null (an empty square)

import { Position, KING, parseSquare, squareName } from '../gaps/board.js';
import { NAME, withTurn } from '../gaps/facts.js';

const sideName = (white) => (white ? 'White' : 'Black');
const TIMES = ['no times', 'once', 'twice', 'three times', 'four times', 'five times'];
export const times = (n) => TIMES[n] ?? `${n} times`;
/** "attacked twice and defended once", "attacked once and not defended". */
export const odds = (by, def) => `attacked ${times(by)} and ${def ? `defended ${times(def)}` : 'not defended'}`;
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const at = (board, sq) => `the ${NAME[board.pieceTypeAt(sq)]} on ${squareName(sq)}`;
/** At most this many squares are named in "it can go to". */
export const MAX_SQUARES = 6;

/** Where the piece on `sq` can go when its side is to move (legal moves, so a pinned piece goes nowhere). */
export function destinations(board, sq) {
  const p = board.pieceAt(sq);
  if (!p) return [];
  const work = p.color === board.turn ? board : withTurn(board, p.color);
  if (!work) return []; // the other side is in check: its moves are not this side's question
  const to = new Set();
  for (const m of work.legalMoves) if (m.from === sq) to.add(m.to);
  return [...to].sort((a, b) => a - b);
}

/** The facts about the piece on square `name` in `fen`, as sentences with marks, or null when it is empty. */
export function pieceFacts(fen, name) {
  const board = Position.fromFen(fen);
  const sq = parseSquare(name);
  const p = board.pieceAt(sq);
  if (!p) return null;
  const whose = p.color === board.turn ? 'your' : `${sideName(p.color)}\u2019s`;
  const Whose = whose[0].toUpperCase() + whose.slice(1);
  const piece = NAME[p.type];
  const sentences = [];
  const ring = (s, color) => ({ square: squareName(s), color });
  const arrow = (a, b, color) => ({ from: squareName(a), to: squareName(b), color });

  // What it attacks: the other side's pieces in its reach.
  const reach = board.attacks(sq);
  const targets = reach.filter((t) => board.pieceAt(t) && board.pieceAt(t).color !== p.color);
  const guarded = reach.filter((t) => board.pieceAt(t) && board.pieceAt(t).color === p.color && board.pieceTypeAt(t) !== KING);
  sentences.push({
    text: targets.length
      ? `${Whose} ${piece} on ${name} attacks ${listOf(targets.map((t) => at(board, t)))}.`
      : `${Whose} ${piece} on ${name} attacks none of ${sideName(!p.color)}\u2019s pieces right now.`,
    marks: [ring(sq, 'amber'), ...targets.slice(0, 3).map((t) => arrow(sq, t, 'red'))],
  });
  if (guarded.length) {
    sentences.push({
      text: `It defends ${listOf(guarded.map((t) => at(board, t)))}.`,
      marks: [ring(sq, 'amber'), ...guarded.slice(0, 3).map((t) => arrow(sq, t, 'green'))],
    });
  }

  // Where it can go.
  const go = destinations(board, sq);
  if (!go.length) sentences.push({ text: 'It has nowhere to go from here.', marks: [ring(sq, 'red')] });
  else {
    const shown = go.slice(0, MAX_SQUARES).map(squareName);
    const more = go.length > MAX_SQUARES ? ` and ${go.length - MAX_SQUARES} more` : '';
    sentences.push({
      text: `From here it can go to ${go.length === 1 ? 'one square' : `${go.length} squares`}: ${shown.join(', ')}${more}.`,
      marks: go.slice(0, 8).map((t) => ring(t, 'amber')),
    });
  }

  // Who attacks and defends it (pins are not taken into account: a pinned attacker still attacks the square).
  if (p.type !== KING) {
    const by = board.attackers(!p.color, sq);
    const def = board.attackers(p.color, sq);
    const text = by.length
      ? `It is ${odds(by.length, def.length)}.`
      : `Nothing attacks it${def.length ? `, and it is defended ${times(def.length)}` : ', and nothing defends it'}.`;
    sentences.push({ text, marks: [ring(sq, by.length > def.length ? 'red' : 'amber'), ...by.slice(0, 2).map((s) => arrow(s, sq, 'red')), ...def.slice(0, 2).map((s) => arrow(s, sq, 'green'))].slice(0, 5) });
  } else if (board.isCheck() && p.color === board.turn) {
    const by = board.attackers(!p.color, sq);
    sentences.push({ text: `It is in check from ${listOf(by.map((s) => at(board, s)))}.`, marks: by.map((s) => arrow(s, sq, 'red')) });
  }
  return { square: name, color: p.color, type: p.type, title: `${Whose} ${piece} on ${name}`, sentences };
}

/**
 * While on, a press on a piece of any board on the page asks about it instead of picking it up. Returns
 * `off()`. `onPick(square)`; Escape calls `onCancel()`. A press on an empty square does nothing. The piece's
 * square is read from the board's own piece element, so this needs no access to the Board object.
 */
export function listenForPiece(onPick, onCancel = () => {}) {
  const down = (e) => {
    const boardEl = e.target.closest?.('.cb-board');
    if (!boardEl) return;
    // Pieces let the pointer through to the board, so the piece is found by where it is drawn.
    const hit = [...boardEl.querySelectorAll('.cb-piece:not(.cb-ghost)')].find((p) => {
      if (typeof p._sq !== 'string' || p.hidden) return false;
      const r = p.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
    });
    e.preventDefault();
    e.stopPropagation();
    if (hit) onPick(hit._sq);
  };
  const key = (e) => { if (e.key === 'Escape') onCancel(); };
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('keydown', key);
  document.documentElement.classList.add('is-asking');
  return () => {
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('keydown', key);
    document.documentElement.classList.remove('is-asking');
  };
}
