// The free board after a repair drill (#324): both sides can be moved, an evaluation bar follows, and the engine's top
// three lines say why a move works or not. Searches are at a node limit (never time) and kept per position.
// The page owns the board; this owns the moves made on it, the bar and the panel section it draws into.

import { FreeLine } from '../puzzles/free.js';
import { terminalScore } from '../puzzles/evalbar.js';
import { evalText } from '../analysis/depth.js';
import { sideWords } from '../report/words.js';
import { lookAt, lineLabels, EXPLORE_NODES, LINES } from './repair-engine.js';
import { parseUci } from '../replay/session.js';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * @param {object} o
 * @param {Board} o.board          the page's board
 * @param {object} o.marks         its marks (createMarks)
 * @param {EvalBar} o.bar
 * @param {HTMLElement} o.host     where the nav, the moves and the lines are drawn
 * @param {() => Promise<object|null>} o.getEngine   resolves to the engine, or null when there is none
 * @param {() => boolean} o.reduced
 */
export function createExplore({ board, marks, bar, host, getEngine, reduced }) {
  let line = null;
  let on = false;
  let token = 0;
  let state = { kind: 'idle' }; // idle | working | ready | none | over | failed
  let beforeFen = null; // the position before the answer, "Back to the position" goes here
  const cache = new Map();

  const here = () => line.fen;

  /**
   * Open the free board with ``fen`` as the position to go back to. ``then`` is the move already made from it,
   * {uci, san, fen}: the board shows its result and the line starts there.
   */
  function start(fen, { then = null, lastMove = null } = {}) {
    on = true;
    beforeFen = fen;
    line = new FreeLine({ fen, lastMove });
    if (then) line.push(then);
    board.setMovableColor('both');
    host.hidden = false;
    marks.clear({ fade: false });
    bar.setVisible(true);
    bar.setOrientation(board.orientation);
    refresh();
    draw();
  }

  /** Record a move the board has just made (the player's or a click on a line). */
  function moved(m) {
    if (!on) return;
    const uci = m.from + m.to + (m.promotion || '');
    line.push({ uci, san: m.san, fen: board.fen() });
    marks.clear({ fade: false });
    refresh();
    draw();
  }

  /** Show the position at step ``i`` of the line (0 is the opening position). */
  function go(i, { animate = true } = {}) {
    line.goTo(i);
    marks.clear({ fade: false });
    board.setPosition(line.fen, { animate: animate && !reduced(), lastMove: line.lastMove });
    refresh();
    draw();
  }

  function stop() {
    on = false;
    token += 1;
    board.setMovableColor('none');
    marks.clear({ fade: false });
    bar.setVisible(false);
    host.hidden = true;
    host.replaceChildren();
  }

  // ----------------------------------------------------------- the engine

  async function refresh() {
    const fen = here();
    const mine = ++token;
    const over = terminalScore(fen);
    if (over) {
      state = { kind: 'over', over };
      bar.set(over.winner ? { cp: null, mate: null, winner: over.winner } : over);
      draw();
      return;
    }
    if (cache.has(fen)) {
      state = cache.get(fen);
      applyBar();
      draw();
      return;
    }
    state = { kind: 'working' };
    bar.busy();
    draw();
    let engine = null;
    try { engine = await getEngine(); } catch { engine = null; }
    if (mine !== token) return;
    if (!engine) { state = { kind: 'none' }; draw(); return; }
    try {
      const r = await lookAt(engine, fen, { nodes: EXPLORE_NODES, multipv: LINES });
      if (mine !== token) return;
      state = { kind: 'ready', lines: r.lines, white: r.white, fen };
      cache.set(fen, state);
    } catch {
      if (mine !== token) return;
      state = { kind: 'failed' };
    }
    applyBar();
    draw();
  }

  function applyBar() {
    if (state.kind === 'ready') bar.set(state.white);
  }

  // ----------------------------------------------------------- drawing

  function draw() {
    if (!on) return;
    const items = line.items();
    const moves = items.length
      ? `<ol class="rp-moves t-mono" aria-label="Moves you made">${items.map((it) => `<li>${it.n ? `<span class="rp-n">${esc(it.n)}</span>` : ''}<button type="button" class="rp-mv${line.index === it.i ? ' is-on' : ''}" data-x="go" data-i="${it.i}" aria-pressed="${line.index === it.i}">${esc(it.san)}</button></li>`).join('')}</ol>` : '';
    let lines;
    if (state.kind === 'working') lines = '<p class="op-status op-working" role="status">The engine is looking at this position.</p>';
    else if (state.kind === 'none') lines = '<p class="op-status" role="status">The engine is not available here, so there are no lines to show. The board is still free to move.</p>';
    else if (state.kind === 'failed') lines = '<p class="op-status is-bad" role="status">The engine could not search this position.</p>';
    else if (state.kind === 'over') lines = `<p class="op-status" role="status">${state.over.winner ? `${state.over.winner === 'white' ? 'White' : 'Black'} has checkmated: the game is over.` : 'The game is drawn.'}</p>`;
    else if (state.kind === 'ready') {
      lines = `<ol class="rp-lines" aria-label="The engine's best lines">${state.lines.map((l, k) => {
        const labels = lineLabels(state.fen, l.pv);
        return `<li><button type="button" class="rp-line" data-x="play" data-k="${k}" title="Play ${esc(labels[0]?.san || '')} on the board">
          <span class="rp-ev">${esc(sideWords(l.white))}</span><span class="rp-pv t-mono">${labels.map((x) => esc(x.label)).join(' ')}</span></button></li>`;
      }).join('')}</ol>
      <div class="has-help"><p class="op-status t-caption">Press a line to play its first move.</p>
        <details class="help"><summary aria-label="The engine's numbers" title="The engine's numbers">?</summary><div class="help-body">
          <p>In pawns, from White's side: ${state.lines.map((l) => `${esc(lineLabels(state.fen, l.pv)[0]?.label || '')} ${esc(evalText(l.white))}`).join(', ')}.</p>
          <p>Searched in your browser, ${EXPLORE_NODES.toLocaleString('en-US')} nodes a position.</p></div></details></div>`;
    } else lines = '';
    const turn = here().split(' ')[1] === 'b' ? 'Black' : 'White';
    host.innerHTML = `<h3 class="op-h3">Move the pieces, for either side</h3>
      <p class="op-text">${turn} to move. The bar and the lines follow every move.<span class="rp-keys"> Arrow keys step back and forward.</span></p>
      <div class="rp-nav">
        <div class="rp-step" role="group" aria-label="Step through your moves">
          <button type="button" class="btn" data-x="back" title="Back (Left arrow)" aria-label="Back one move" ${line.canBack ? '' : 'disabled'}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5"/></svg></button>
          <button type="button" class="btn" data-x="fwd" title="Forward (Right arrow)" aria-label="Forward one move" ${line.canForward ? '' : 'disabled'}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5"/></svg></button>
        </div>
        <button type="button" class="btn" data-x="start" ${line.atPuzzle ? 'disabled' : ''}>Back to the position</button>
        <a class="btn btn--ghost" href="analysis.html?fen=${encodeURIComponent(here())}">Analyse this position</a>
      </div>
      ${moves}
      <div class="rp-lines-wrap" aria-live="off">${lines}</div>`;
  }

  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    if (!b || !on) return;
    const x = b.dataset.x;
    if (x === 'back') go(line.index - 1);
    else if (x === 'fwd') go(line.index + 1);
    else if (x === 'start') go(0);
    else if (x === 'go') go(Number(b.dataset.i));
    else if (x === 'play' && state.kind === 'ready') {
      const l = state.lines[Number(b.dataset.k)];
      if (l) { const p = parseUci(l.uci); board.move(p.from, p.to, p.promotion); }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!on || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, dialog')) return;
    if (e.key === 'ArrowLeft' && line.canBack) { e.preventDefault(); go(line.index - 1); }
    else if (e.key === 'ArrowRight' && line.canForward) { e.preventDefault(); go(line.index + 1); }
  });

  return {
    start, moved, stop, go,
    get active() { return on; },
    get line() { return line; },
    get beforeFen() { return beforeFen; },
  };
}
