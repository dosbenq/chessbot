// The live analysis view (#211, story CB-18): a game on a board, an evaluation
// bar, a graph of the game so far, a card for each mistake found, and a counter
// of games done. Self-contained; the shell wires it in later.
//
//   import { createLiveView } from './js/live/live.js';
//   const view = createLiveView(container, { total: 100, orientation: 'white' });
//   view.startGame({ id, total, white, black, color, result })
//   view.move(record)             // once per analysed move, in play order
//   view.refresh()                // the records already moved have changed: marks, scores
//   view.finishGame({ result, flagged, moves, error })
//   view.setAnalysed(n)           // games analysed so far, when the owner shows only some of them
//   view.reset()                  // back to the empty state
//   view.destroy()
//
// startGame(meta)   meta.color ('white' or 'black') is the side being analysed;
//                   the board and the bar are turned so that side is at the
//                   bottom. meta.total (games in the whole run) updates the
//                   counter. meta.white, meta.black, meta.id, meta.result are
//                   shown if present. Starting a game closes the previous one.
// move(record)      `record` is MoveRecord.public() from chessbot/gaps/analyse.py
//                   (what the JavaScript port of the analyser produces), with
//                   these optional additions:
//                     cp / mate   the engine's score for the position after the
//                                 move from White's side (centipawns; moves to
//                                 mate, positive when White mates). Without
//                                 them the score is recovered from
//                                 expected_after, and a score of exactly 0 or 1
//                                 is shown as a winning position
//                                 (+M), never as a finished result.
//                     gap         {label, reason} from chessbot/gaps/classify.py
//                                 (Gap.public()); shown on the mistake's card.
//                   A record whose `severity` is "mistake" or "blunder" gets a
//                   card. `fen` is the position before the move, `move` is UCI.
//                   The record carries only the analysed player's moves; the
//                   moves between them are shown by jumping to `fen`.
// refresh()         a mistake can be confirmed after its move was shown: the owner
//                   writes the mark (and better scores) into the same record and
//                   calls this. Its card, its dot and its label appear; the board
//                   and the move being looked at stay as they are.
// setAnalysed(n)    the counter then follows n (every analysed game), and the
//                   view says it skips games; without it, each finishGame is one.
// finishGame(s)     counts the game as done. s.flagged, s.moves, s.result and
//                   s.error (a string: the game could not be finished) are shown.
// Following: the view shows the newest move until the person steps back with
// the buttons, the arrow keys or the graph; "Live" (or End) returns to it, and
// new moves then never pull the board away from the move they are reading.
// Reduced motion (the tokens' --dur-* values go to 0) turns every slide and
// pop into an instant update.

import { Chess } from '../../vendor/chess.js/chess.js';
import { Board } from '../board/board.js';
import {
  recordScore, recordScoreBefore, barShare, scoreLabel, scoreSpeech, labelSide,
  graphPoints, nearestPoint, gapName, dropPoints, moveLabel,
} from './model.js';

const W = 320; // the graph's own units
const H = 96;
const START = new Chess().fen();
const SVG = 'http://www.w3.org/2000/svg';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON = {
  prev: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>',
  next: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>',
  flip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2v11M2 10l3 3 3-3M11 14V3M8 6l3-3 3 3"/></svg>',
};

export function createLiveView(container, options = {}) {
  const root = document.createElement('section');
  root.className = 'lv';
  root.setAttribute('aria-label', 'Live analysis');
  root.tabIndex = -1;
  root.innerHTML = `
    <header class="lv-head">
      <div class="lv-count">
        <p class="lv-count-num t-mono" data-ref="count"></p>
        <p class="lv-count-label">games analysed</p>
      </div>
      <div class="lv-progress" aria-hidden="true"><i data-ref="progress"></i></div>
    </header>
    <div class="lv-body">
      <div class="lv-stage">
        <div class="lv-bar" data-ref="bar" role="img">
          <i class="lv-bar-white" data-ref="fill"></i>
          <b class="lv-bar-label t-mono" data-ref="barLabel"></b>
        </div>
        <div class="lv-board" data-ref="board"></div>
        <div class="lv-caption">
          <p class="lv-game" data-ref="game"></p>
          <p class="lv-pace" data-ref="pace" aria-hidden="true">Analysis is ahead of the board, so some games are skipped here. Every game is in your report.</p>
        </div>
      </div>
      <div class="lv-side">
        <div class="lv-now">
          <div class="lv-now-text">
            <p class="lv-now-move t-mono" data-ref="nowMove"></p>
            <p class="lv-now-note" data-ref="nowNote"></p>
            <p class="lv-moment" data-ref="moment"></p>
          </div>
          <div class="lv-controls" role="group" aria-label="Step through the game">
            <button type="button" class="btn btn--ghost lv-icon" data-ref="prev" aria-label="Previous move" title="Previous move (Left arrow)">${ICON.prev}</button>
            <button type="button" class="btn btn--ghost lv-icon" data-ref="next" aria-label="Next move" title="Next move (Right arrow)">${ICON.next}</button>
            <button type="button" class="btn lv-live" data-ref="live" aria-pressed="false" title="Follow the newest move (End)"><i aria-hidden="true"></i>Live</button>
            <button type="button" class="btn btn--ghost lv-icon" data-ref="flip" aria-label="Flip the board" title="Flip the board (F)">${ICON.flip}</button>
          </div>
        </div>
        <figure class="card lv-graph">
          <figcaption class="lv-cap"><span class="lv-h">Evaluation</span><span class="lv-cap-read t-mono" data-ref="graphRead"></span></figcaption>
          <div class="lv-graph-box">
            <svg viewBox="0 0 ${W} ${H}" data-ref="graph" role="img" focusable="false"></svg>
            <p class="lv-empty lv-graph-empty" data-ref="graphEmpty">The graph fills in as moves are scored.</p>
          </div>
          <p class="lv-axis" aria-hidden="true">Higher means better for White.</p>
        </figure>
        <section class="card lv-mistakes" aria-labelledby="lv-m-h">
          <div class="lv-cap"><h2 class="lv-h" id="lv-m-h">Mistakes found</h2><span class="lv-cap-read t-mono" data-ref="mistakeCount"></span></div>
          <p class="lv-empty" data-ref="cardsEmpty">None yet. Each one appears here as it is found.</p>
          <ol class="lv-cards" data-ref="cards"></ol>
        </section>
      </div>
    </div>
    <div class="sr-only" aria-live="polite" data-ref="announce"></div>`;
  container.appendChild(root);

  const ref = {};
  root.querySelectorAll('[data-ref]').forEach((el) => { ref[el.dataset.ref] = el; });

  const state = {
    total: options.total || 0,
    done: 0,
    external: false, // the owner counts the analysed games (setAnalysed), not finishGame
    shown: 0, // games started, so how many the board has shown
    skipped: 0, // analysed games the board never showed
    game: null,
    entries: [],
    view: -1,
    follow: true,
    orientation: options.orientation === 'black' ? 'black' : 'white',
    mistakes: 0,
    note: '',
  };

  const board = new Board(ref.board, { orientation: state.orientation, movableColor: 'none', stepKeys: true });
  board.el.setAttribute('aria-label', 'Chess board for the game being analysed');

  // ------------------------------------------------------------ drawing

  function drawCount() {
    const t = state.total;
    ref.count.innerHTML = `<b>${state.done}</b><span> / ${t || '?'}</span>`;
    ref.count.setAttribute('aria-label', `${state.done} of ${t || 'an unknown number of'} games analysed`);
    // Always takes its line, so showing it never moves the board; it is only
    // said once a game has really been skipped.
    const skipped = state.external && state.skipped > 0;
    ref.pace.classList.toggle('is-on', skipped);
    ref.pace.setAttribute('aria-hidden', String(!skipped));
    ref.progress.style.transform = `scaleX(${t ? Math.min(1, state.done / t) : 0})`;
    const g = state.game;
    let text = 'Waiting for the first game.';
    if (g) {
      const n = g.id != null ? `Game ${g.id}` : 'This game';
      const who = g.white || g.black ? ` · ${esc(g.white || '?')} vs ${esc(g.black || '?')}` : '';
      text = `${g.finished ? `${n} done` : state.external ? `Showing ${n.toLowerCase()}` : `${n}${t ? ` of ${t}` : ''}`}${who}`;
      if (!g.finished && g.from > 1) text += ` · From move ${g.from}`;
      if (g.finished && g.summary) {
        const s = g.summary;
        const bits = [];
        if (Number.isFinite(s.flagged)) bits.push(`${s.flagged} ${s.flagged === 1 ? 'mistake' : 'mistakes'}`);
        if (s.error) bits.push(esc(s.error));
        if (bits.length) text += ` · ${bits.join(', ')}`;
      }
    } else if (state.done && state.total && state.done >= state.total) {
      text = 'All games analysed.';
    }
    ref.game.innerHTML = text;
    ref.game.classList.toggle('is-error', !!(g && g.summary && g.summary.error));
  }

  function barState(score) {
    const share = barShare(score);
    // The white part grows from White's end of the bar: the bottom when White is at the bottom of the board.
    const flipped = state.orientation === 'black';
    ref.bar.classList.toggle('is-flipped', flipped);
    ref.fill.style.transform = `scaleY(${share})`;
    ref.barLabel.textContent = scoreLabel(score);
    // The label sits at the end of the side that is ahead.
    const whiteAhead = labelSide(score) === 'white';
    ref.bar.dataset.ahead = whiteAhead ? 'white' : 'black';
    ref.bar.classList.toggle('at-top', whiteAhead === flipped);
    ref.bar.setAttribute('aria-label', `Evaluation: ${scoreSpeech(score)}`);
  }

  function drawBar() {
    const e = state.entries[state.view];
    const first = state.entries[0];
    const score = e ? e.score : first ? recordScoreBefore(first.record) : { white: 0.5, cp: 0, mate: null, decided: false };
    barState(score);
  }

  function drawGraph() {
    const series = state.entries.map((e) => ({ ply: e.record.ply, white: e.score.white }));
    const g = graphPoints(series, W, H, { minSpan: 40, pad: 6 });
    ref.graphEmpty.hidden = series.length > 0;
    const sel = state.entries[state.view];
    let svg = `<line class="lv-mid" x1="0" x2="${W}" y1="${g.mid}" y2="${g.mid}"/>`;
    if (series.length) {
      svg += `<path class="lv-area" d="${g.area}"/><path class="lv-line" d="${g.line}"/>`;
      state.entries.forEach((e, i) => {
        const p = g.points[i];
        if (e.record.severity) svg += `<circle class="lv-dot is-${e.record.severity}" cx="${p.x}" cy="${p.y}" r="3.5"/>`;
      });
      if (sel) {
        const p = g.points[state.view];
        svg += `<line class="lv-cursor" x1="${p.x}" x2="${p.x}" y1="0" y2="${H}"/><circle class="lv-here" cx="${p.x}" cy="${p.y}" r="5"/>`;
      }
    }
    ref.graph.innerHTML = svg;
    ref.graph.setAttribute('aria-label', series.length
      ? `Evaluation graph, ${series.length} moves scored, ${state.mistakes} ${state.mistakes === 1 ? 'mistake' : 'mistakes'}. Use the step buttons to read the moves.`
      : 'Evaluation graph, empty');
    graphPts = g.points;
  }
  let graphPts = [];

  function readout(i) {
    const e = state.entries[i];
    return e ? `${moveLabel(e.record)}  ${scoreLabel(e.score)}` : '';
  }

  // The label of a flagged move, in words, where the person is looking.
  function drawMoment(e) {
    const r = e && e.record;
    if (!r || !r.severity) { ref.moment.innerHTML = ''; return; }
    const name = r.gap && r.gap.label ? gapName(r.gap.label) : '';
    ref.moment.innerHTML = `<span class="tag ${r.severity === 'blunder' ? 'tag--danger' : 'tag--warning'}">${r.severity === 'blunder' ? 'Blunder' : 'Mistake'}</span>${name ? `<span class="tag">${esc(name)}</span>` : ''}`;
  }

  function drawNow() {
    const e = state.entries[state.view];
    ref.nowMove.textContent = e ? moveLabel(e.record) : state.entries.length ? 'Start' : '\u2014';
    let note = 'No moves scored yet.';
    if (e) {
      note = scoreSpeech(e.score);
    } else if (state.entries.length) note = 'Before the first scored move.';
    ref.nowNote.textContent = note;
    drawMoment(e);
    ref.graphRead.textContent = readout(state.view);
    ref.prev.disabled = state.view < 0;
    ref.next.disabled = state.view >= state.entries.length - 1;
    const live = state.follow && !!state.game && !state.game.finished;
    ref.live.setAttribute('aria-pressed', String(live));
    root.querySelectorAll('.lv-card').forEach((b) => {
      const on = Number(b.dataset.index) === state.view;
      b.classList.toggle('is-current', on);
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
  }

  function drawBoard(animate) {
    const e = state.entries[state.view];
    if (e) board.setPosition(e.after, { animate, lastMove: [e.from, e.to] });
    else board.setPosition(START, { animate: false });
  }

  function show(i, { animate = true } = {}) {
    state.view = Math.max(-1, Math.min(i, state.entries.length - 1));
    drawBoard(animate);
    drawBar();
    drawGraph();
    drawNow();
  }

  // ------------------------------------------------------------ cards

  function addCard(entry, index) {
    const r = entry.record;
    entry.carded = true;
    const name = r.gap && r.gap.label ? gapName(r.gap.label) : '';
    const li = document.createElement('li');
    li.innerHTML = `
      <button type="button" class="lv-card is-${r.severity}" data-index="${index}">
        <span class="lv-card-top">
          <span class="lv-card-move t-mono">${esc(moveLabel(r))}</span>
          <span class="lv-card-drop t-mono" title="Expected score fell by ${r.drop.toFixed(2)}">\u2212${dropPoints(r.drop)}<span class="sr-only"> points of expected score</span></span>
        </span>
        <span class="lv-card-tags">
          <span class="tag ${r.severity === 'blunder' ? 'tag--danger' : 'tag--warning'}">${r.severity === 'blunder' ? 'Blunder' : 'Mistake'}</span>
          ${name ? `<span class="tag">${esc(name)}</span>` : ''}
        </span>
        ${r.gap && r.gap.reason ? `<span class="lv-card-reason">${esc(r.gap.reason)}</span>` : ''}
        ${entry.bestSan ? `<span class="lv-card-best">Engine preferred <b class="t-mono">${esc(entry.bestSan)}</b></span>` : ''}
      </button>`;
    li.className = 'lv-card-item';
    ref.cards.prepend(li);
    ref.cardsEmpty.hidden = true;
    state.mistakes += 1;
    ref.mistakeCount.textContent = String(state.mistakes);
    ref.announce.textContent = `${r.severity === 'blunder' ? 'Blunder' : 'Mistake'} found: ${moveLabel(r)}${name ? `, ${name}` : ''}, expected score down ${dropPoints(r.drop)}.`;
  }

  function clearCards() {
    ref.cards.innerHTML = '';
    ref.cardsEmpty.hidden = false;
    ref.mistakeCount.textContent = '';
    state.mistakes = 0;
  }

  // ------------------------------------------------------------ API

  /** The engine's better move in words, for a flagged record. */
  function bestSanOf(record) {
    if (!record.severity || !record.best || record.best === String(record.move)) return '';
    try {
      const b = new Chess(record.fen).move({ from: record.best.slice(0, 2), to: record.best.slice(2, 4), promotion: record.best[4] });
      return b ? b.san : '';
    } catch { return ''; /* a best move that does not fit the position is left out */ }
  }

  function entryFor(record) {
    const chess = new Chess(record.fen);
    const uci = String(record.move);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const m = chess.move({ from, to, promotion: uci[4] });
    if (!m) throw new Error(`live view: illegal move ${uci} in ${record.fen}`);
    return { record, from, to, after: chess.fen(), score: recordScore(record), bestSan: bestSanOf(record) };
  }

  function startGame(meta = {}) {
    if (state.game && !state.game.finished) state.game.finished = true;
    if (Number.isFinite(meta.total)) state.total = meta.total;
    state.game = { ...meta, finished: false, summary: null };
    state.shown += 1;
    if (Number.isFinite(meta.skipped)) state.skipped += meta.skipped;
    state.entries = [];
    state.view = -1;
    state.follow = true;
    clearCards();
    const side = meta.color === 'black' ? 'black' : meta.color === 'white' ? 'white' : state.orientation;
    state.orientation = side;
    board.setOrientation(side);
    show(-1, { animate: false });
    drawCount();
    ref.announce.textContent = `Game ${meta.id != null ? meta.id : ''} started.`;
  }

  function move(record) {
    if (!state.game) startGame({});
    const entry = entryFor(record);
    state.entries.push(entry);
    const index = state.entries.length - 1;
    if (record.severity) addCard(entry, index);
    if (state.follow) show(index, { animate: true });
    else { drawGraph(); drawNow(); }
  }

  /** Marks and scores were written into records already moved: show them without touching the board. */
  function refresh() {
    let added = 0;
    state.entries.forEach((entry, index) => {
      entry.score = recordScore(entry.record);
      if (!entry.record.severity || entry.carded) return;
      entry.bestSan = bestSanOf(entry.record);
      addCard(entry, index);
      added += 1;
    });
    if (added > 1) ref.announce.textContent = `${added} mistakes found in the moves so far.`;
    drawBar();
    drawGraph();
    drawNow();
  }

  /**
   * Show the opponent's reply before the analysed player's move: the position
   * the record starts from, with the reply highlighted. Returns false (and
   * draws nothing) when there is no single reply to show: the first move of a
   * game played as White, a jump over skipped moves, or a person stepping
   * through the game by hand.
   */
  function reply(record) {
    if (!state.game || !state.follow || state.view !== state.entries.length - 1) return false;
    const prev = state.entries.length ? state.entries[state.entries.length - 1].after : START;
    const key = (f) => f.split(' ').slice(0, 2).join(' ');
    if (key(prev) === key(record.fen)) return false;
    let found = null;
    try {
      const chess = new Chess(prev);
      for (const m of chess.moves({ verbose: true })) {
        const c = new Chess(prev);
        c.move(m);
        if (key(c.fen()) === key(record.fen)) { found = m; break; }
      }
    } catch { return false; }
    if (!found) return false;
    board.setPosition(record.fen, { animate: true, lastMove: [found.from, found.to] });
    return true;
  }

  function finishGame(summary = {}) {
    if (!state.game || state.game.finished) return;
    state.game.finished = true;
    state.game.summary = summary;
    if (!state.external) state.done += 1;
    drawCount();
    drawNow();
    ref.announce.textContent = `Game ${state.game.id != null ? state.game.id : ''} done. ${state.done} of ${state.total || 'unknown'} games analysed.`;
  }

  /** The owner says how many games are analysed so far; the count follows the analysis, not the board. */
  function setAnalysed(n) {
    state.external = true;
    state.done = Math.max(0, n);
    drawCount();
  }

  function reset() {
    state.game = null;
    state.external = false;
    state.shown = 0;
    state.skipped = 0;
    state.entries = [];
    state.view = -1;
    state.follow = true;
    state.done = 0;
    clearCards();
    show(-1, { animate: false });
    drawCount();
  }

  // ------------------------------------------------------------ input

  function step(delta) {
    const target = state.view + delta;
    if (target < -1 || target > state.entries.length - 1) return;
    state.follow = target === state.entries.length - 1 && !!state.game && !state.game.finished;
    show(target, { animate: Math.abs(delta) === 1 });
  }
  function goLive() {
    state.follow = true;
    show(state.entries.length - 1, { animate: false });
  }
  function jump(i) {
    state.follow = i === state.entries.length - 1 && !!state.game && !state.game.finished;
    show(i, { animate: false });
  }

  ref.prev.addEventListener('click', () => step(-1));
  ref.next.addEventListener('click', () => step(1));
  ref.live.addEventListener('click', goLive);
  ref.flip.addEventListener('click', () => {
    state.orientation = state.orientation === 'white' ? 'black' : 'white';
    board.setOrientation(state.orientation);
    drawBar();
  });
  ref.cards.addEventListener('click', (ev) => {
    const b = ev.target.closest('.lv-card');
    if (b) jump(Number(b.dataset.index));
  });

  const svgPoint = (ev) => {
    const r = ref.graph.getBoundingClientRect();
    return ((ev.clientX - r.left) / r.width) * W;
  };
  ref.graph.addEventListener('click', (ev) => {
    const i = nearestPoint(graphPts, svgPoint(ev));
    if (i >= 0) jump(i);
  });
  ref.graph.addEventListener('pointermove', (ev) => {
    const i = nearestPoint(graphPts, svgPoint(ev));
    if (i >= 0) ref.graphRead.textContent = readout(i);
  });
  ref.graph.addEventListener('pointerleave', () => { ref.graphRead.textContent = readout(state.view); });

  const onKey = (ev) => {
    if (!root.isConnected) { document.removeEventListener('keydown', onKey); return; } // the page took the view down
    if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey && ev.key.startsWith('Arrow')) return;
    if (ev.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]') || !ref.board.offsetParent) return; // the board, not the root: a page may lay the root out with display: contents
    const k = ev.key;
    if (k === 'ArrowLeft') step(-1);
    else if (k === 'ArrowRight') step(1);
    else if (!root.contains(ev.target)) return; // the rest only from inside the view: the page scrolls with them
    else if (k === 'Home') jump(-1);
    else if (k === 'End') goLive();
    else if (k === 'f' || k === 'F') ref.flip.click();
    else return;
    ev.preventDefault();
  };
  document.addEventListener('keydown', onKey);

  function destroy() {
    document.removeEventListener('keydown', onKey);
    board.destroy();
    root.remove();
  }

  show(-1, { animate: false });
  drawCount();

  return { startGame, move, reply, refresh, finishGame, setAnalysed, reset, destroy, board, element: root };
}
