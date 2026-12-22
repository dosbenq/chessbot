// The analysis board page (#212, story CB-23; Pip, #341): wires the board, the move list, the engine in its
// worker and the coach. The pure parts are in helpers.js, analysis.js, explain.js and scripts.js (all tested in
// Node). Openings are studied on the openings page (#369): its Prepare view uses the coach and the prep card here.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Position } from '../gaps/board.js';
import { startStockfish, FETCH_COMMAND } from '../engine/stockfish.js';
import { createPool } from '../engine/pool.js';
import { runAnalysis, CachedEngine, numberedLine, MULTIPV } from './analysis.js';
import { createGrader, createLook, GRADE_DEPTH } from '../engine/grade.js';
import {
  START_FEN, readInput, buildGame, withMove, moveRows, scoreWords, barShare, scoreFor, gradeWords, severalWords,
} from './helpers.js';
import { STEPS, parseSteps, evalText, evalSpoken, nodesText, progressText, barText } from './depth.js';
import { createCoachPanel } from './coach-panel.js';
import { createCoachFlow } from './coach-flow.js';
import { scriptFrom } from './scripts.js';
import { createPreview, sameSpot } from './preview.js';
import { pieceFacts, listenForPiece } from '../coach/pieceinfo.js';
import { squareSpot } from '../coach/pointing.js';

const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search);

const SAMPLE = '[Event "Sample game"]\n[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';

const state = {
  game: buildGame(START_FEN, []),
  ply: 0,
  engine: null,            // CachedEngine once the worker is ready
  engineState: 'loading',  // loading | ready | absent | error
  run: 0,                  // the run in progress; older ones are stale
  result: { best: null, threat: null, why: null },
  show: { best: true, threat: true },
  steps: parseSteps(q.get('steps')) ?? STEPS, // the node limits searched in turn; only the address can shorten them
  abort: null,             // stops the search in progress when the position changes
  lastBar: null,           // the last score on the bar, kept (dimmed) while the next one is searched
};

/**
 * The "why" card's grader (#347): the shared rule of ../engine/grade.js over the page's engine, at depth 18 and
 * deeper when it is close. The Engine card's lines are offered to it as they arrive, so a move played from them
 * is graded by the search that showed it.
 */
const grader = createGrader((request) => state.engine.analyse(request), { multipv: MULTIPV });
/** The first look at the move played, shown until the grade is there (#416). */
const look = createLook((request) => state.engine.analyse(request), { multipv: MULTIPV });
/** The moves the Engine card showed as best (or level with best) in each position, with the depth: {key -> [{uci, depth}]}. */
const shownBest = new Map();
const spotKey = (fen) => fen.split(' ').slice(0, 4).join(' ');
function rememberShown(update) {
  const list = (update.verdict?.moves ?? []).map((m) => ({ uci: m.uci, depth: update.depth ?? 0 }));
  if (!list.length) return;
  const key = spotKey(update.fen);
  if (shownBest.size >= 400 && !shownBest.has(key)) shownBest.delete(shownBest.keys().next().value);
  shownBest.set(key, [...(shownBest.get(key) ?? []), ...list]);
}

const board = new Board($('#board'), { fen: START_FEN, movableColor: 'both', stepKeys: true });
const marks = createMarks(board, { clearOnPress: false });
window.board = board; // for the screenshot script and the console

// ------------------------------------------------------------------ small helpers

const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') node.className = v; else node.setAttribute(k, v); }
  for (const kid of kids) node.append(kid);
  return node;
};
const text = (s) => document.createTextNode(s);
const sideName = (white) => (white ? 'White' : 'Black');

function setStatus(node, message, busy = false) {
  node.textContent = message;
  node.classList.toggle('is-busy', busy);
}

// ------------------------------------------------------------------ the engine

let engineStart = null;

/** The page's engine, started once: the long search of the position, the threat, the "why" and the coach share its workers (#385). */
function pageEngine() {
  if (!engineStart) {
    engineStart = createPool({ start: () => startStockfish({ creditIn: $('.tab') }) }).ready.then((pool) => new CachedEngine(pool));
    engineStart.catch(() => { engineStart = null; });
  }
  return engineStart;
}

async function startEngine() {
  const notice = $('#engine-notice');
  const absent = (why) => {
    state.engineState = 'absent';
    if (flowOn()) flow.positionChanged();
    notice.hidden = false;
    notice.replaceChildren(text(why + ' To get the engine, fetch it once from the repository root and reload: '),
      el('code', {}, FETCH_COMMAND), text('. The board, the move list and the position box work without it.'));
    $('#engine-card').setAttribute('aria-busy', 'false');
    setStatus($('#engine-status'), 'Engine not fetched');
    $('#engine-tag').textContent = 'No engine';
    render();
  };
  try {
    state.engine = await pageEngine();
    state.engineState = 'ready';
    $('#engine-tag').textContent = 'Engine ready';
    analyse();
  } catch (error) {
    if (error.code === 'no-engine') {
      absent(location.protocol === 'file:' ? 'This page needs to be served over http, because a Web Worker does not start from a file.' : 'The engine files are not here.');
      return;
    }
    state.engineState = 'error';
    notice.hidden = false;
    notice.textContent = `The engine did not start (${error.message}). The board and the move list still work; reload to try again.`;
    $('#engine-card').setAttribute('aria-busy', 'false');
    setStatus($('#engine-status'), 'Engine stopped');
    $('#engine-tag').textContent = 'No engine';
    render();
  }
}

function analyse() {
  state.run += 1;
  const run = state.run;
  state.abort?.abort(); // the search for the old position stops; a long one must not keep the worker busy
  state.abort = new AbortController();
  state.result = { best: null, threat: null, why: null };
  renderEngine();
  renderWhy();
  if (flowOn()) flow.positionChanged();
  syncMarks();
  if (state.engineState !== 'ready') return;
  const ply = state.ply;
  const previous = ply > 0 ? { fen: state.game.fens[ply - 1], move: state.game.moves[ply - 1] } : null;
  $('#engine-card').setAttribute('aria-busy', 'true');
  setStatus($('#engine-status'), 'Analysing', true);
  runAnalysis({
    engine: state.engine, fen: state.game.fens[ply], previous, steps: state.steps, signal: state.abort.signal,
    grader, look, shown: (fen) => shownBest.get(spotKey(fen)) ?? [],
    isStale: () => run !== state.run,
    onUpdate: (update) => {
      if (update.type === 'error') {
        $('#engine-card').setAttribute('aria-busy', 'false');
        setStatus($('#engine-status'), `Engine error: ${update.message}`);
        return;
      }
      const words = update.type === 'best' && (update.final || state.result.best?.step !== update.step); // the coach speaks at each step, not at every depth
      state.result[update.type] = update;
      if (update.type === 'best') {
        rememberShown(update);
        state.lastBar = update.score;
        setStatus($('#engine-status'), update.over ? '' : progressText({ index: update.final ? update.steps - 1 : 0, total: update.final ? update.steps : 2 }), !update.final);
      }
      renderEngine();
      if (update.type === 'why') renderWhy();
      if (words && flowOn()) flow.bestUpdated();
      syncMarks();
    },
  }).then(() => {
    if (run === state.run) {
      $('#engine-card').setAttribute('aria-busy', 'false');
      $('#engine-status').classList.remove('is-busy');
      renderWhy();
    }
  });
}

// ------------------------------------------------------------------ the board

function showPosition({ animate = true } = {}) {
  preview.end();
  const { game, ply } = state;
  const last = ply > 0 ? game.moves[ply - 1] : null;
  board.setPosition(game.fens[ply], { animate, lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null });
}

function go(ply, opts) {
  const next = Math.max(0, Math.min(state.game.moves.length, ply));
  if (next === state.ply && !opts?.force) return;
  const animate = Math.abs(next - state.ply) === 1;
  state.ply = next;
  showPosition({ animate });
  render();
  analyse();
}

function playMove(uci) {
  const moved = withMove(state.game, state.ply, uci);
  state.game = moved.game;
  state.ply = moved.ply;
  return moved;
}

$('#board').addEventListener('board:move', (e) => {
  const m = e.detail.move;
  const uci = m.from + m.to + (m.promotion || '');
  playMove(uci);
  render();
  analyse();
});

/** A move chosen on the page (a line, the coach's "Play it"): the board slides to it. */
function playOnBoard(uci) {
  playMove(uci);
  showPosition({ animate: true });
  render();
  analyse();
}

// ------------------------------------------------------------------ "Show me"

const preview = createPreview({
  board, root: $('#showing'),
  restore: (how) => { showPosition(how); syncMarks(); },
  onPlay: (ucis) => {
    let { game, ply } = state;
    for (const uci of ucis) ({ game, ply } = withMove(game, ply, uci));
    state.game = game;
    state.ply += 1; // the idea's first move is played; the rest stays ahead on the move list
    showPosition({ animate: false });
    render();
    analyse();
  },
});

// ------------------------------------------------------------------ arrows

/** The one move the page points at: only when it is clearly better than the others (or the only one). */
function bestPick() {
  const verdict = state.result.best?.verdict;
  if (!verdict) return null;
  if (verdict.kind !== 'several') return verdict.moves[0];
  return severalWords(verdict.moves).arrow ? verdict.moves[0] : null; // several mates: draw the first
}

const coachDraws = () => !coach.hidden && (!!coach.step || coach.asking);

function syncMarks() {
  if (preview.active) return;
  if (coachDraws()) { // the coach draws what the sentence on show is about, on the position it is about
    const m = coach.marks;
    marks.set(sameSpot(m.fen, state.game.fens[state.ply]) ? m.list : []);
    return;
  }
  const list = [];
  const { threat } = state.result;
  const pick = bestPick();
  if (state.show.best && pick) list.push({ from: pick.uci.slice(0, 2), to: pick.uci.slice(2, 4), color: 'green' });
  if (state.show.threat && threat?.available) list.push({ from: threat.best.slice(0, 2), to: threat.best.slice(2, 4), color: 'red' });
  marks.set(list);
}

// ------------------------------------------------------------------ rendering

function render() {
  renderBoardChrome();
  renderEngine();
  renderWhy();
  renderMoves();
  $('#fen').textContent = state.game.fens[state.ply];
  $('#nav-start').disabled = $('#nav-prev').disabled = state.ply === 0;
  $('#nav-end').disabled = $('#nav-next').disabled = state.ply >= state.game.moves.length;
  const turn = Position.fromFen(state.game.fens[state.ply]);
  $('#turn').textContent = `${sideName(turn.turn)} to move`;
}

function renderBoardChrome() {
  const bar = $('#evalbar');
  bar.classList.toggle('is-flipped', board.orientation === 'black');
}

/**
 * The number on the bar: at the end of the leading side's fill, in the colour that reads on that fill (dark on
 * White's, light on Black's), whichever way the board faces. Short enough for the narrowest bar.
 */
function placeLabel(label, score, share) {
  const whiteAhead = share >= 50;
  const flipped = board.orientation === 'black';
  const atBottom = flipped ? !whiteAhead : whiteAhead;
  label.className = `evalbar-label ${atBottom ? 'at-bottom' : 'at-top'} ${whiteAhead ? 'on-white' : 'on-black'}`;
  label.textContent = score === null ? '' : barText(score);
}

function renderEngine() {
  const best = state.result.best;
  const bar = $('#evalbar');
  const white = $('#evalbar-white');
  const label = $('#evalbar-label');
  const score = $('#score');
  const words = $('#score-words');
  const bestEl = $('#best');
  const bestLabel = $('#best-label');
  const depthEl = $('#score-depth');
  const threatEl = $('#threat');
  const threatRow = $('#threat-row');
  const waiting = state.engineState === 'ready' ? 'Thinking' : state.engineState === 'loading' ? 'Starting the engine' : 'Needs the engine';
  bestEl.className = threatEl.className = '';
  bestLabel.textContent = 'Best move';
  threatRow.hidden = true;
  $('#tog-best').hidden = !bestPick();
  $('#tog-threat').hidden = !state.result.threat?.available;
  $('#toggles').hidden = coachDraws() || ($('#tog-best').hidden && $('#tog-threat').hidden); // the coach draws the arrows while it is on
  renderLines(best);

  if (!best) {
    // The last number stays on the bar, dimmed, while the next one is searched; with none, the bar waits at the middle.
    bar.classList.add('is-idle');
    const kept = state.lastBar && state.engineState === 'ready' ? state.lastBar : null;
    if (kept) {
      white.style.height = `${barShare(kept)}%`;
      placeLabel(label, kept, barShare(kept));
    } else label.textContent = '';
    bar.setAttribute('aria-label', `Evaluation bar: ${waiting.toLowerCase()}`);
    score.textContent = '\u00a0';
    words.textContent = '';
    depthEl.textContent = '';
    bestEl.textContent = state.engineState === 'ready' ? 'Thinking' : waiting;
    bestEl.className = 'is-quiet';
    return;
  }
  bar.classList.remove('is-idle');
  const share = barShare(best.score);
  white.style.height = `${share}%`;
  const text_ = best.checkmate ? (best.turn ? '0-1' : '1-0') : evalText(best.score);
  score.textContent = text_;
  const wordsText = best.checkmate ? `Checkmate. ${best.turn ? 'Black' : 'White'} wins.` : best.over ? 'The game is drawn.' : scoreWords(best.score);
  words.textContent = wordsText;
  placeLabel(label, best.checkmate ? null : best.score, share);
  if (best.checkmate) label.textContent = text_;
  depthEl.textContent = best.over ? '' : `depth ${best.depth}`;
  depthEl.title = best.over ? '' : `${nodesText(best.limit)} searched`;
  bar.setAttribute('aria-label', `Evaluation bar: ${best.over ? wordsText : `${evalSpoken(best.score)}, depth ${best.depth}`}`);

  const verdict = best.verdict;
  if (!verdict) {
    bestLabel.textContent = best.over ? 'Result' : 'Best move';
    bestEl.textContent = best.over ? wordsText : 'No move';
    bestEl.className = 'is-quiet';
  } else if (verdict.kind === 'several') {
    // Several moves are about as good: name them, point at none.
    const words_ = severalWords(verdict.moves);
    bestLabel.textContent = words_.label;
    const sans = verdict.moves.map((m) => el('span', { class: 'san' }, m.san));
    const joined = words_.outro && sans.length === 2 ? [sans[0], text(' and '), sans[1]] : sans.flatMap((n, i) => [...(i ? [text(', ')] : []), n]);
    bestEl.replaceChildren(text(words_.intro), ...joined, text(words_.outro));
  } else {
    bestLabel.textContent = verdict.kind === 'only' ? 'Only move' : 'Best move';
    bestEl.replaceChildren(el('span', { class: 'san' }, best.bestSan));
  }

  // The threat is shown only when there is one; a quiet position says nothing about it.
  const t = state.result.threat;
  if (t?.available) {
    threatRow.hidden = false;
    const kids = [text(t.sentence)];
    if (t.sentences.length) kids.push(text(' '));
    if (t.sentences.length) kids.push(el('span', { class: 'why-small' }, t.sentences.join(' ')));
    threatEl.replaceChildren(...kids);
  }
}

/** The engine's best lines, each with its number from White's side; a click plays the line's first move. */
function renderLines(best) {
  const list = $('#lines');
  const shown = best && !best.over ? best.moves : [];
  list.hidden = !shown.length;
  if (!shown.length) { list.replaceChildren(); return; }
  const position = Position.fromFen(best.fen);
  list.replaceChildren(...shown.map((m) => {
    const text_ = evalText(m.score);
    const b = el('button', { type: 'button', 'data-uci': m.uci, title: `Play ${m.san}` },
      el('span', { class: `ev ${m.score.mate !== null ? (m.score.mate > 0 ? 'is-white' : 'is-black') : (m.score.cp >= 0 ? 'is-white' : 'is-black')}` }, text_),
      el('span', { class: 'pv' }, numberedLine(position, m.pv.slice(0, 6))));
    return el('li', {}, b);
  }));
}

function renderWhy() {
  const box = $('#why');
  const head = $('#why-head');
  head.textContent = '';
  head.removeAttribute('title');
  const w = state.result.why;
  $('#why-card').hidden = state.ply === 0; // nothing to compare before the first move
  if (state.ply === 0) { box.replaceChildren(); return; }
  if (state.engineState !== 'ready') {
    box.replaceChildren(el('p', { class: 'empty' }, state.engineState === 'loading' ? 'Waiting for the engine.' : 'The comparison needs the engine.'));
    return;
  }
  if (!w) { head.textContent = 'Checking'; head.classList.add('is-busy'); box.replaceChildren(el('p', { class: 'empty' }, 'Comparing the move with the engine\u2019s choice.')); return; }
  head.classList.remove('is-busy');
  const side = (score) => evalText(scoreFor(score, w.mover));
  const g = w.grade;
  if (!g) { box.replaceChildren(el('p', { class: 'empty' }, 'No comparison for this move.')); return; }
  head.textContent = w.provisional ? `depth ${g.depth}, looking deeper` : `depth ${g.depth}`;
  head.classList.toggle('is-busy', !!w.provisional);
  // what "depth" means, for a beginner: on hover, and read out with the header
  head.title = `Depth ${g.depth}: the engine looked ${g.depth} moves ahead (each side's move counts as one). Both moves are scored in one search of the position before the move. A move is graded at depth ${GRADE_DEPTH} or more, deeper when it is close.`;
  const kids = [];
  if (w.firstChoice) {
    kids.push(el('p', { class: 'why-verdict' }, text('Playing '), el('b', {}, w.playedSan), text(' was the engine\u2019s first choice.')));
    if (w.bestText) kids.push(el('div', { class: 'why-block why-block--best' }, el('h3', {}, el('span', {}, 'Its line'), el('span', { class: 'sc' }, side(w.before))), el('p', { class: 't-mono' }, w.bestText)));
    box.replaceChildren(...kids);
    return;
  }
  const quality = gradeWords(g.class);
  const pct = (x) => `${Math.round(x * 100)}%`;
  const fell = g.class === 'excellent' || g.class === 'good'
    ? ` The engine\u2019s choice was ${w.bestSan}.`
    : `: ${sideName(w.mover)}\u2019s winning chances fell from ${pct(w.expectedBefore)} to ${pct(w.expectedAfter)}.`;
  kids.push(el('p', { class: 'why-verdict' }, el('b', {}, w.playedSan), text(` was ${quality}${fell}`)));
  if (w.shownAt) {
    kids.push(el('p', { class: 'why-small' }, `It was the engine\u2019s first choice at depth ${w.shownAt}, before it looked deeper. At depth ${g.depth} it prefers ${w.bestSan}.`));
  }
  const block = (cls, title, san, score, sentences, line, fallback) => el('div', { class: `why-block ${cls}` },
    el('h3', {}, el('span', {}, title), el('span', { class: 'san' }, san), el('span', { class: 'sc' }, score)),
    ...(sentences.length ? sentences.map((s) => el('p', {}, s)) : [el('p', { class: 'is-quiet' }, fallback)]),
    ...(line ? [el('p', { class: 't-mono' }, line)] : []));
  kids.push(block('why-block--played', 'Played', w.playedSan, side(w.after), w.playedSentences ?? [],
    w.replyText ? `Then: ${w.replyText}` : '', 'No checked board fact singles this move out; compare the scores.'));
  kids.push(block('why-block--best', 'Engine\u2019s choice', w.bestSan, side(w.before), w.betterSentences ?? [],
    w.bestText, 'No checked board fact singles this move out; compare the scores.'));
  box.replaceChildren(...kids);
}

function renderMoves() {
  const box = $('#moves');
  const rows = moveRows(state.game);
  if (!rows.length) {
    box.replaceChildren(el('p', { class: 'empty' }, 'No moves yet. Drag a piece, or load a game.'));
    return;
  }
  const cell = (m) => {
    if (!m) return el('span', { class: 'gap' });
    const b = el('button', { type: 'button', 'data-ply': String(m.ply) }, m.san);
    if (m.ply === state.ply) b.setAttribute('aria-current', 'step');
    return b;
  };
  const kids = [];
  for (const r of rows) kids.push(el('span', { class: 'n' }, `${r.number}.`), cell(r.white), cell(r.black));
  box.replaceChildren(...kids);
  keepInBox(box, box.querySelector('[aria-current]'));
}

/**
 * Scroll `box` (and nothing else) so `item` is inside it. scrollIntoView would also scroll the window when the
 * box is below the fold, which made the page jump while moving (#341).
 */
function keepInBox(box, item) {
  if (!item || box.scrollHeight <= box.clientHeight) return;
  const b = box.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  if (r.top < b.top) box.scrollTop -= b.top - r.top;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
}

// ------------------------------------------------------------------ the coach

const COACH_KEY = 'analysis.coach.hidden';

let stopAsking = null;
const coach = createCoachPanel($('#coach'), {
  onSelect: () => syncMarks(),
  onShow: (script) => { if (preview.start(script, state.game.fens[state.ply])) marks.set([]); },
  pointAt: (square) => squareSpot($('#board'), square, null) ?? $('#board'),
  onAsk: (on) => {
    stopAsking?.();
    stopAsking = null;
    if (on) {
      flow.cancel();
      stopAsking = listenForPiece((square) => {
        stopAsking?.();
        stopAsking = null;
        const fen = state.game.fens[state.ply];
        const facts = pieceFacts(fen, square);
        if (!facts) return;
        coach.answer(scriptFrom({ key: `piece-${square}`, kind: 'piece', title: facts.title, chip: square, fen, mood: 'thinking', items: facts.sentences }));
      }, () => { stopAsking?.(); stopAsking = null; coach.setAsking(false); resumeCoach(); });
    } else resumeCoach();
    syncMarks();
  },
  onHide: (hidden) => {
    try { localStorage.setItem(COACH_KEY, hidden ? '1' : '0'); } catch { /* the choice is only not kept */ }
    if (hidden) flow.cancel(); else resumeCoach();
    renderEngine();
    syncMarks();
  },
});
const flowOn = () => !coach.hidden && !coach.asking;
const flow = createCoachFlow({
  panel: coach, coachEngine: pageEngine,
  ctx: () => ({
    fen: state.game.fens[state.ply],
    sans: state.game.start === START_FEN ? state.game.sans.slice(0, state.ply) : null, // theory is read from the starting position only
    best: state.result.best, engine: state.engineState,
  }),
});

/** Give the coach back its words (after a piece question, unfolding). */
function resumeCoach() {
  if (coach.hidden || coach.asking) return;
  coach.setMode('explain');
  flow.modeChanged();
}

// ------------------------------------------------------------------ input

$('#moves').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ply]');
  if (b) go(Number(b.dataset.ply));
});
$('#lines').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-uci]');
  if (b) playOnBoard(b.dataset.uci);
});
$('#nav-start').addEventListener('click', () => go(0));
$('#nav-prev').addEventListener('click', () => go(state.ply - 1));
$('#nav-next').addEventListener('click', () => go(state.ply + 1));
$('#nav-end').addEventListener('click', () => go(state.game.moves.length));
$('#flip').addEventListener('click', flip);
function flip() { board.flip(); renderEngine(); }

for (const [id, key] of [['#tog-best', 'best'], ['#tog-threat', 'threat']]) {
  $(id).addEventListener('click', () => {
    state.show[key] = !state.show[key];
    $(id).setAttribute('aria-pressed', String(state.show[key]));
    syncMarks();
  });
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey && e.key.startsWith('Arrow')) return;
  if (e.target.closest('input, textarea, select, dialog')) return;
  if (preview.active && e.key === 'Escape') { showPosition({ animate: false }); syncMarks(); return; }
  if (preview.active && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); preview.step(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if (e.key === 'ArrowLeft') { e.preventDefault(); go(state.ply - 1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); go(state.ply + 1); }
  else if (e.key === 'Home') { e.preventDefault(); go(0); }
  else if (e.key === 'End') { e.preventDefault(); go(state.game.moves.length); }
  else if (e.key === 'f' || e.key === 'F') flip();
});

function load(raw) {
  const error = $('#paste-error');
  const result = readInput(raw);
  $('#paste').setAttribute('aria-invalid', String(!result.ok));
  error.hidden = result.ok;
  if (!result.ok) { error.textContent = result.error; return false; }
  state.game = result.game;
  state.ply = result.kind === 'pgn' ? result.game.moves.length : 0;
  board.setOrientation('white');
  showPosition({ animate: false });
  render();
  analyse();
  return true;
}

$('#load').addEventListener('click', () => load($('#paste').value));
$('#paste').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) load($('#paste').value); });
$('#paste').addEventListener('input', () => { $('#paste-error').hidden = true; $('#paste').removeAttribute('aria-invalid'); });
$('#start').addEventListener('click', () => { $('#paste').value = ''; load(START_FEN); });
$('#sample').addEventListener('click', () => { $('#paste').value = SAMPLE; load(SAMPLE); go(6, { force: true }); });
$('#copy').addEventListener('click', async () => {
  const b = $('#copy');
  try { await navigator.clipboard.writeText(state.game.fens[state.ply]); b.dataset.tip = 'Copied'; } catch { b.dataset.tip = 'Select and copy'; }
  b.classList.add('is-tipping');
  setTimeout(() => { b.dataset.tip = 'Copy the FEN'; b.classList.remove('is-tipping'); }, 1600);
});

// ------------------------------------------------------------------ start

if (q.get('fen')) { $('#paste').value = q.get('fen'); load(q.get('fen')); } else if (q.get('sample')) { $('#paste').value = SAMPLE; load(SAMPLE); go(6, { force: true }); }
{
  let hidden = q.get('coach') === 'off';
  if (!q.get('coach')) { try { hidden = localStorage.getItem(COACH_KEY) === '1'; } catch { /* not kept */ } }
  coach.setHidden(hidden);
}
render();
resumeCoach();
startEngine();
