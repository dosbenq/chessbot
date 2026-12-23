// The Prepare view of the openings page (#369): a board of its own to try an opening on, with Pip and the prep card
// (verdict, likely replies, save, drill) that used to be a tab of the analysis board (#341). The card is
// ../analysis/prep-ui.js, the coach ../analysis/coach-*.js; this keeps the moves, the board, the bar and the search.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { WordBar } from './wordbar.js';
import { plainPanel, parseEval } from './coachwords.js';
import { changeWords, chanceOf, sideWords, capital } from '../report/words.js';
import { runAnalysis } from '../analysis/analysis.js';
import { STEPS, parseSteps } from '../analysis/depth.js';
import { START_FEN, readInput, buildGame, withMove } from '../analysis/helpers.js';
import { createCoachPanel } from '../analysis/coach-panel.js';
import { createCoachFlow } from '../analysis/coach-flow.js';
import { createPreview, sameSpot } from '../analysis/preview.js';
import { scriptFrom } from '../analysis/scripts.js';
import { mountPrep } from '../analysis/prep-ui.js';
import { pieceFacts, listenForPiece } from '../coach/pieceinfo.js';
import { squareSpot } from '../coach/pointing.js';

const COACH_KEY = 'analysis.coach.hidden'; // the coach folds on the analysis board and here alike
/** The search goes to the third step: an opening position needs no eight million nodes, and the phone stays cool. */
const DEPTHS = STEPS.slice(0, 3);

/**
 * @param {object} page
 * @param {Array} page.games                     the player's games, for their opponents' replies
 * @param {Array} page.mine                      the player's openings: [{id, name, color, ucis}]
 * @param {() => Promise<object>} page.getEngine rejects when there is none
 * @param {() => boolean} page.reduced
 */
export function mountPrepare({ games, mine, getEngine, reduced }) {
  const $ = (s) => document.querySelector(s);
  const steps = parseSteps(new URLSearchParams(location.search).get('steps')) ?? DEPTHS;
  const S = { shown: false, game: buildGame(START_FEN, []), ply: 0, best: null, engine: 'loading', run: 0, abort: null };
  const fen = () => S.game.fens[S.ply];

  const board = new Board($('#prep-board'), { fen: START_FEN, movableColor: 'both', stepKeys: true });
  const marks = createMarks(board, { clearOnPress: false });
  const bar = new WordBar($('#prep-bar'));
  bar.setVisible(true);

  // ------------------------------------------------------------------ the search

  async function analyse() {
    S.run += 1;
    const run = S.run;
    const stale = () => run !== S.run;
    S.abort?.abort();
    S.abort = new AbortController();
    const { signal } = S.abort;
    S.best = null;
    bar.busy();
    if (flowOn()) flow.positionChanged();
    syncMarks();
    let engine;
    try { engine = await getEngine(); } catch (e) {
      if (stale()) return;
      S.engine = e?.code === 'no-engine' ? 'absent' : 'error';
      if (flowOn()) flow.positionChanged();
      return;
    }
    if (stale()) return;
    if (S.engine !== 'ready') { S.engine = 'ready'; if (flowOn()) flow.positionChanged(); }
    await runAnalysis({
      engine, fen: fen(), steps, signal, isStale: stale,
      onUpdate: (update) => {
        if (update.type !== 'best') return;
        const words = update.final || S.best?.step !== update.step; // the coach speaks at each step, not at every depth
        S.best = update;
        bar.set(update.checkmate ? { winner: update.turn ? 'black' : 'white' } : update.score);
        if (words && flowOn()) flow.bestUpdated();
        syncMarks();
      },
    });
  }

  // ------------------------------------------------------------------ the moves and the board

  function draw({ animate = true } = {}) {
    preview.end();
    const last = S.ply > 0 ? S.game.moves[S.ply - 1] : null;
    board.setPosition(fen(), { animate: animate && !reduced(), lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null });
    controls();
  }

  function controls() {
    $('#prep-start').disabled = $('#prep-prev').disabled = S.ply === 0 || prep.drilling;
    $('#prep-end').disabled = $('#prep-next').disabled = S.ply >= S.game.moves.length || prep.drilling;
    const played = S.game.sans.slice(0, S.ply);
    const n = Number(S.game.fens[0].split(' ')[5]) || 1;
    const black = S.game.fens[0].split(' ')[1] === 'b';
    $('#prep-line').textContent = played.length
      ? played.map((san, i) => { const k = i + (black ? 1 : 0); return k % 2 === 0 ? `${n + k / 2}. ${san}` : i === 0 ? `${n}... ${san}` : san; }).join(' ')
      : 'Move a piece, or choose an opening.';
  }

  const commit = (uci) => { ({ game: S.game, ply: S.ply } = withMove(S.game, S.ply, uci)); };

  /** Step through the moves. Not while a line is drilled: the next move is the question. */
  function go(ply) {
    if (prep.drilling) return;
    const to = Math.max(0, Math.min(S.game.moves.length, ply));
    if (to === S.ply) return;
    const animate = Math.abs(to - S.ply) === 1;
    S.ply = to;
    draw({ animate });
    analyse();
    prep.positionChanged();
  }

  function play(uci) {
    const before = fen();
    commit(uci);
    draw();
    analyse();
    if (!prep.drilling) prep.positionChanged({ fen: before, uci });
  }

  $('#prep-board').addEventListener('board:move', (e) => {
    const m = e.detail.move;
    const uci = m.from + m.to + (m.promotion || '');
    const before = fen();
    commit(uci);
    controls();
    analyse();
    if (!prep.drillMove(uci, before)) prep.positionChanged({ fen: before, uci });
  });

  function place(game, ply, color) {
    S.game = game;
    S.ply = Math.min(ply, game.moves.length);
    turn(color);
    draw({ animate: false });
    analyse();
    prep.positionChanged();
  }

  function turn(color) { board.setOrientation(color); bar.setOrientation(color); }
  const flip = () => turn(board.orientation === 'white' ? 'black' : 'white');

  // ------------------------------------------------------------------ the coach

  let stopAsking = null;
  const coach = plainPanel(createCoachPanel($('#coach'), {
    onSelect: () => syncMarks(),
    onShow: (script) => { if (preview.start(script, fen())) marks.set([]); },
    pointAt: (square) => squareSpot($('#prep-board'), square, null) ?? $('#prep-board'),
    onAsk: (on) => {
      quitAsking();
      if (on) {
        flow.cancel();
        stopAsking = listenForPiece((square) => {
          quitAsking();
          const facts = pieceFacts(fen(), square);
          if (facts) coach.answer(scriptFrom({ key: `piece-${square}`, kind: 'piece', title: facts.title, chip: square, fen: fen(), mood: 'thinking', items: facts.sentences }));
        }, () => { quitAsking(); coach.setAsking(false); resume(); });
      } else resume();
      syncMarks();
    },
    onHide: (hidden) => {
      try { localStorage.setItem(COACH_KEY, hidden ? '1' : '0'); } catch { /* the choice is only not kept */ }
      if (hidden) flow.cancel(); else resume();
      syncMarks();
    },
  }));
  function quitAsking() { stopAsking?.(); stopAsking = null; }
  const flowOn = () => S.shown && !coach.hidden && !coach.asking && !prep.drilling;
  const flow = createCoachFlow({
    panel: coach, coachEngine: getEngine,
    ctx: () => ({ fen: fen(), sans: S.game.start === START_FEN ? S.game.sans.slice(0, S.ply) : null, best: S.best, engine: S.engine }),
  });

  /** Give the coach back its words, after a piece question or when it is unfolded. */
  function resume() {
    if (!flowOn()) return;
    flow.modeChanged();
    if (prep.verdict) coach.setLead(prep.verdict);
  }

  function syncMarks() {
    if (preview.active) return;
    const m = coach.hidden ? null : coach.marks; // the coach draws what its sentence is about, on that position only
    marks.set(m && sameSpot(m.fen, fen()) ? m.list : []);
  }

  const preview = createPreview({
    board, root: $('#prep-showing'),
    restore: (how) => { draw(how); syncMarks(); },
    onPlay: (ucis) => {
      const before = fen();
      let { game, ply } = S;
      for (const uci of ucis) ({ game, ply } = withMove(game, ply, uci));
      S.game = game;
      S.ply += 1; // the idea's first move is played; the rest stays ahead
      draw({ animate: false });
      analyse();
      prep.positionChanged({ fen: before, uci: ucis[0] });
    },
  });

  const prep = mountPrep({
    coach, coachEngine: getEngine, games, mine, play,
    load: (ucis, ply, color) => place(buildGame(START_FEN, ucis), ply, color),
    shown: () => ({ moves: S.game.moves, ply: S.ply, fens: S.game.fens, start: S.game.start }),
    orientation: () => board.orientation,
    setMovable: (color) => { board.setMovableColor(color); controls(); if (color === 'both') resume(); }, // the drill is over: Pip goes back to the opening
    isActive: () => S.shown && !coach.hidden && !coach.asking,
  });

  // The prep card (../analysis/prep-ui.js) writes the engine's numbers: they are put into words as they appear,
  // and kept behind a "?" beside the card's title.
  const numbers = document.createElement('details');
  numbers.className = 'help';
  numbers.hidden = true;
  numbers.innerHTML = '<summary aria-label="The engine\u2019s numbers" title="The engine\u2019s numbers">?</summary><div class="help-body"><p></p></div>';
  const head = $('#prep .card-head');
  head.classList.add('has-help');
  head.append(numbers);
  const kept = { move: '', replies: '' };
  function inWords() {
    const move = $('#prep-move .pm-eval:not([data-words])');
    if (move) {
      const [before, after] = move.textContent.split('\u2192').map((t) => t.trim());
      const mover = fen().split(' ')[1] === 'b' ? 'white' : 'black';
      const mine = (t) => { const e = t === '1-0' ? 1 : t === '0-1' ? 0 : chanceOf(parseEval(t)); return mover === 'white' ? e : 1 - e; };
      kept.move = `Your move: ${before} before, ${after} after.`;
      move.dataset.words = '';
      move.textContent = changeWords(mine(before), mine(after));
    }
    if ($('#prep-move').hidden) kept.move = '';
    const replies = [...document.querySelectorAll('#prep-replies .reply-ev:not([data-words])')].filter((e) => !e.textContent.startsWith('\u00d7'));
    if (replies.length) {
      kept.replies = `Replies: ${replies.map((e) => `${e.previousElementSibling.textContent} ${e.textContent}`).join(', ')}.`;
      for (const e of replies) {
        e.dataset.words = '';
        e.textContent = /^[01]-[01]$/.test(e.textContent) ? e.textContent : capital(sideWords(parseEval(e.textContent)));
      }
    }
    if ($('#prep-replies').hidden) kept.replies = '';
    const said = [kept.move, kept.replies].filter(Boolean).join(' ');
    numbers.hidden = !said;
    const note = said && `In pawns, from White\u2019s side. ${said}`;
    if (numbers.querySelector('p').textContent !== note) numbers.querySelector('p').textContent = note;
  }
  const watch = new MutationObserver(inWords);
  for (const id of ['#prep-move', '#prep-replies']) watch.observe($(id), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

  coach.setMode('opening');
  try { coach.setHidden(localStorage.getItem(COACH_KEY) === '1'); } catch { /* not kept */ }

  // ------------------------------------------------------------------ input

  $('#prep-start').addEventListener('click', () => go(0));
  $('#prep-prev').addEventListener('click', () => go(S.ply - 1));
  $('#prep-next').addEventListener('click', () => go(S.ply + 1));
  $('#prep-end').addEventListener('click', () => go(S.game.moves.length));
  $('#prep-flip').addEventListener('click', flip);
  document.addEventListener('keydown', (e) => {
    if (!S.shown || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
    if (preview.active && e.key === 'Escape') { draw({ animate: false }); syncMarks(); return; }
    if (e.key === 'Escape' && prep.drilling) { $('#drill-stop').click(); return; }
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (preview.active && by) { e.preventDefault(); preview.step(by); return; }
    if (by) { e.preventDefault(); go(S.ply + by); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(S.game.moves.length); }
    else if (e.key === 'f' || e.key === 'F') flip();
  });

  return {
    /** Show the view: a position from the address, else the opening asked for (when it is not the one already here), else what was left. */
    show({ position = null, opening = null } = {}) {
      S.shown = true;
      const input = position ? readInput(position) : null;
      if (input?.ok) { place(input.game, 0, input.game.fens[0].split(' ')[1] === 'b' ? 'black' : 'white'); return; }
      if (opening && opening !== S.opening && prep.loadMine(opening)) { S.opening = opening; return; }
      draw({ animate: false });
      analyse();
      prep.positionChanged();
    },
    /** Another view is on: the search, the drill and the question to Pip end. */
    hide() {
      S.shown = false;
      S.run += 1;
      S.abort?.abort();
      preview.end();
      quitAsking();
      coach.setAsking(false);
      flow.cancel();
      prep.stopDrill();
      prep.cancel();
    },
  };
}
