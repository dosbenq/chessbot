// The engine's top lines under a board: what find the move and the puzzles show once a position is answered.
//
// Each line is its evaluation and its moves. Resting on a move (or focusing it) says which moves lead there, choosing
// it asks the page to play them. The first, shallow lines are there at once and can be played; they are corrected in
// place as the search deepens (#416). While a press is under way the lines stand still, so a click never misses.
// The look is css/lines.css.
//
//   const lines = createEngineLines({ list, head, depth, note, onPlay, onHover, onLeave });
//   lines.show(fen, info);   // info: {lines, depth, final, provisional, waiting, over, failed, score} (explore.js)
//   lines.none('Stockfish could not be started here.');

import { numberLine } from './explore.js';
import { watchLineMoves } from '../board/linepreview.js';
import { barView } from '../puzzles/evalbar.js';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** What the lines know before the first answer. ``score`` is the number of the position before, still on the bar. */
export const waitingInfo = (score = null) => ({ lines: [], depth: 0, over: false, failed: false, waiting: true, final: false, provisional: false, score });

/** What to say instead of lines, or '' when there are lines (or they are on their way). */
export function insteadOfLines(info) {
  if (info.failed) return 'The engine could not be used just now. The pieces can still be moved.';
  if (info.over) return info.score?.winner ? `Checkmate. ${info.score.winner === 'white' ? 'White' : 'Black'} wins.` : 'The game is drawn here.';
  return '';
}

/**
 * @param {object} o
 * @param {HTMLElement} o.list   the <ul>
 * @param {HTMLElement} o.head   its heading, hidden with it
 * @param {HTMLElement} o.depth  where the depth is told
 * @param {HTMLElement} o.note   one line instead of the list (mate on the board, no engine)
 * @param {(line: object, j: number) => void} o.onPlay   play the line up to its j-th move
 * @param {(line: object, j: number, move: HTMLElement) => void} o.onHover  point at that move
 * @param {() => void} o.onLeave
 */
export function createEngineLines({ list, head, depth, note, onPlay, onHover, onLeave }) {
  let shown = [];
  let held = null; // a press on the lines: {next: what to show once it is over}
  let html = '';
  list.tabIndex = -1; // it can hold the focus while its moves are searched

  function none(text) {
    held = null;
    html = '';
    shown = [];
    list.textContent = '';
    pointed.redrawn();
    head.hidden = list.hidden = true;
    note.textContent = text;
    note.hidden = !text;
  }

  function show(fen, info) {
    const instead = insteadOfLines(info);
    if (instead) { none(instead); return; }
    if (held) { held.next = [fen, info]; return; }
    head.hidden = list.hidden = false;
    note.hidden = true;
    note.textContent = '';
    depth.textContent = info.waiting ? 'Searching' : `Depth ${info.depth}${info.final ? '' : ', deepening'}`;
    shown = info.lines;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.row : null;
    const rows = info.waiting && !info.lines.length ? [null, null, null] : info.lines;
    const markup = rows.map((l, i) => {
      if (!l) return `<li class="rp-eline is-wait"><span class="rp-eline-ev">…</span><span class="rp-eline-moves">${i === 0 ? 'Looking at the position' : ''}</span></li>`;
      const moves = numberLine(fen, l.steps).map((n, j) => `<button type="button" class="rp-eline-mv" data-row="${i}-${j}" aria-label="Play the line up to ${esc(n.label)}">${esc(n.label)}</button>`);
      return `<li class="rp-eline"><span class="rp-eline-ev is-${barView(l.score).ahead}">${esc(l.text)}</span><span class="rp-eline-moves">${moves.join('')}</span></li>`;
    }).join('');
    if (markup === html) return;
    list.innerHTML = html = markup;
    pointed.redrawn();
    // The keyboard stays where it was; when the move it was on is gone, on the list, not at the top of the page.
    if (focused) (list.querySelector(`[data-row="${focused}"]`) ?? list).focus({ preventScroll: true });
  }

  /** Call ``fn`` with the line and the place in it of the move the event is about. */
  const at = (e, fn) => {
    const mv = e.target.closest?.('.rp-eline-mv');
    if (!mv) return;
    const [i, j] = mv.dataset.row.split('-').map(Number);
    if (shown[i]) fn(shown[i], j);
  };
  list.addEventListener('pointerdown', () => { held = { next: null }; });
  const release = () => setTimeout(() => { // after the click it ends in
    const next = held?.next;
    held = null;
    if (next) show(...next);
  });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { if (held) release(); });
  list.addEventListener('click', (e) => {
    const next = held?.next;
    held = null;
    if (e.target.closest?.('.rp-eline-mv')) { pointed.played(); at(e, onPlay); } else if (next) show(...next);
  });
  const pointed = watchLineMoves(list, 'rp-eline-mv', { show: (i, j, mv) => { if (shown[i]) onHover(shown[i], j, mv); }, clear: onLeave });

  return { show, none };
}
