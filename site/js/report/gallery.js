// The positions behind one gap (#201 stage 1, story CB-9).
//
// Each position is a small board from site/js/board/ showing the position
// before the player's move, with the move played as a red arrow and the
// engine's better move as a green one (site/js/board/arrows.js, colours from
// the --mark-* tokens). Under it: the two moves in notation and the
// classifier's checked reason, word for word.
//
// The boards are illustrations: nothing can be moved or drawn on them, they
// are out of the tab order, and a screen reader gets one sentence per board
// instead of 64 squares.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { betterWhy } from './data.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** "23." for White, "23…" for Black, as in a game score. */
export function moveNumber(n, color) {
  return color === 'white' ? `${n}.` : `${n}…`;
}

/** SAN of a UCI move in ``fen`` (null if it is not legal there). */
export function sanOf(fen, uci) {
  try {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    return m ? m.san : null;
  } catch {
    return null;
  }
}

/**
 * A short arrow, the same colour and proportions as the arrows on the board,
 * used as the key beside each move.
 */
function swatch(color) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', `swatch cb-mark--${color}`);
  s.setAttribute('viewBox', '0 0 32 12');
  s.setAttribute('aria-hidden', 'true');
  // Body 0.17 S and head 0.5 S x 0.42 S, with S = 12 px: the board's own ratios.
  s.innerHTML = '<g fill="currentColor" stroke="currentColor" stroke-linejoin="round">'
    + '<path d="M2 6H26" fill="none" stroke-width="2.04" stroke-linecap="round"/>'
    + '<path d="M31 6L25.96 3L25.96 9Z" stroke-width="0.72"/></g>';
  return s;
}

const SAN_TOKEN = /^(?:\d+\.(?:\.\.)?|\.\.\.)?(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;
const DECIMAL = /^\d+\.\d+$/;

/**
 * The reason text with moves, squares and scores set in the mono face (the
 * design doc: everything compared digit by digit is mono). The words are the
 * classifier's, unchanged.
 */
export function reasonNodes(text) {
  const frag = document.createDocumentFragment();
  for (const part of text.split(/(\s+)/)) {
    const m = /^([(]?)(.*?)([.,:;)]*)$/.exec(part);
    const core = m ? m[2] : part;
    if (core && (SAN_TOKEN.test(core) || DECIMAL.test(core))) {
      if (m[1]) frag.append(m[1]);
      frag.append(el('span', 'san', core));
      if (m[3]) frag.append(m[3]);
    } else {
      frag.append(part);
    }
  }
  return frag;
}

function ARROW() {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.6');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M3 8h9.5M8.5 4l4 4-4 4"/>';
  return s;
}

/** One position: board, the two moves, the reason. Returns the <li>. */
function positionItem(p, index, total, hrefFor) {
  const { record, gap } = p;
  const li = el('li', 'pos');
  const played = `${moveNumber(record.move_number, record.color)}${record.san}`;
  const bestSan = sanOf(record.fen, record.best);
  const better = bestSan ? `${moveNumber(record.move_number, record.color)}${bestSan}` : null;

  const frame = el('div', 'pos-board');
  frame.setAttribute('role', 'img');
  frame.setAttribute('aria-label',
    `Position ${index + 1} of ${total}: ${record.color === 'white' ? 'White' : 'Black'} to move, before ${played}. `
    + `Red arrow: ${record.san}, the move you played.`
    + (bestSan ? ` Green arrow: ${bestSan}, the better move.` : ''));
  const boardEl = el('div');
  frame.appendChild(boardEl);
  li.appendChild(frame);

  const cap = el('div', 'pos-cap');
  // No game number: the position stands on its own, nothing here asks the player to remember the game.
  const kicker = el('p', 't-overline', `${record.color === 'white' ? 'White' : 'Black'} to move`);
  cap.appendChild(kicker);

  const moves = el('ul', 'pos-moves');
  moves.setAttribute('role', 'list');
  const row = (color, label, san) => {
    const r = el('li', 'pos-move');
    r.appendChild(swatch(color));
    const t = el('span');
    t.append(`${label} `, el('span', 'san', san));
    r.appendChild(t);
    return r;
  };
  moves.appendChild(row('red', 'You played', played));
  if (better) moves.appendChild(row('green', 'Better was', better));
  cap.appendChild(moves);

  const why = el('p', 'pos-why');
  why.appendChild(el('span', 't-overline', 'Checked on the board'));
  why.appendChild(reasonNodes(gap.reason));
  const because = gap.label === 'threw_away_win' ? betterWhy(gap.facts, bestSan) : '';
  if (because) {
    why.append(' ');
    why.appendChild(reasonNodes(because));
  }
  cap.appendChild(why);
  if (hrefFor) {
    const find = el('a', 'btn pos-find');
    find.href = hrefFor(p);
    find.append('Find the move', ARROW());
    find.setAttribute('aria-label', `Find the move: ${record.color === 'white' ? 'White' : 'Black'} to move, ${played}`);
    cap.appendChild(find);
  }
  li.appendChild(cap);

  return { li, boardEl, p, bestSan };
}

/**
 * Build the gallery for ``positions`` into ``listEl`` (an empty <ol>). The
 * boards are made here, after the list is in the document, so they measure
 * their real size. ``first`` and ``total`` number the positions when the
 * list is part of a longer run (the report shows the clearest one apart from
 * the rest); ``scroller: false`` for a list that never scrolls sideways.
 */
export function buildGallery(listEl, positions, hrefFor, { first = 0, total = first + positions.length, scroller = true } = {}) {
  const items = positions.map((p, i) => positionItem(p, first + i, total, hrefFor));
  for (const it of items) listEl.appendChild(it.li);
  const boards = [];
  for (const { boardEl, p, bestSan } of items) {
    const { record } = p;
    const board = new Board(boardEl, {
      fen: record.fen,
      orientation: record.color,
      movableColor: 'none',
      coordinates: false,
    });
    const last = p.previous ? [p.previous.slice(0, 2), p.previous.slice(2, 4)] : null;
    board.setPosition(record.fen, { animate: false, lastMove: last });
    // Out of the tab order and silent: the frame's label says what it shows.
    boardEl.inert = true;
    boardEl.removeAttribute('aria-describedby');
    const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
    const list = [{ from: record.move.slice(0, 2), to: record.move.slice(2, 4), color: 'red' }];
    if (bestSan) list.push({ from: record.best.slice(0, 2), to: record.best.slice(2, 4), color: 'green' });
    marks.set(list);
    boards.push({ board, marks });
  }
  // On a phone the list scrolls sideways and nothing inside it can take focus
  // (the boards are inert), so the list itself becomes a focusable scroller
  // while, and only while, it overflows. Keyboard users then scroll it with the
  // arrow keys; on a wide screen it stays out of the tab order.
  if (!scroller) return boards;
  listEl.setAttribute('aria-label', 'Positions, scroll sideways');
  const syncScroller = () => {
    if (listEl.scrollWidth > listEl.clientWidth + 1) listEl.tabIndex = 0;
    else listEl.removeAttribute('tabindex');
  };
  syncScroller();
  new ResizeObserver(syncScroller).observe(listEl);
  return boards;
}
