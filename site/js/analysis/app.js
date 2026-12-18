// The analysis board page (#212, story CB-23): wires the board, the move list, the engine in its
// worker and the panels. The pure parts are in helpers.js and analysis.js (both tested in Node).

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Position } from '../gaps/board.js';
import { startStockfish, FETCH_COMMAND } from '../engine/stockfish.js';
import { runAnalysis, CachedEngine, numberedLine } from './analysis.js';
import {
  START_FEN, readInput, buildGame, withMove, moveRows, scoreWords, barShare, scoreFor, dropWords, severalWords,
} from './helpers.js';
import { STEPS, parseSteps, evalText, evalSpoken, nodesText, progressText } from './depth.js';
import { createCoachPanel } from './coach-panel.js';
import { createCoachFlow } from './coach-flow.js';
import { families, playSans } from './book.js';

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

const board = new Board($('#board'), { fen: START_FEN, movableColor: 'both' });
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

async function startEngine() {
  const notice = $('#engine-notice');
  const absent = (why) => {
    state.engineState = 'absent';
    if (!coach.hidden) flow.positionChanged();
    notice.hidden = false;
    notice.replaceChildren(text(why + ' To get the engine, fetch it once from the repository root and reload: '),
      el('code', {}, FETCH_COMMAND), text('. The board, the move list and the position box work without it.'));
    $('#engine-card').setAttribute('aria-busy', 'false');
    setStatus($('#engine-status'), 'Engine not fetched');
    $('#engine-tag').textContent = 'No engine';
    render();
  };
  try {
    const engine = await startStockfish({ creditIn: $('#engine-card') });
    state.engine = new CachedEngine(engine);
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
  if (!coach.hidden) flow.positionChanged();
  syncMarks();
  if (state.engineState !== 'ready') return;
  const ply = state.ply;
  const previous = ply > 0 ? { fen: state.game.fens[ply - 1], move: state.game.moves[ply - 1] } : null;
  $('#engine-card').setAttribute('aria-busy', 'true');
  setStatus($('#engine-status'), 'Analysing', true);
  runAnalysis({
    engine: state.engine, fen: state.game.fens[ply], previous, steps: state.steps, signal: state.abort.signal,
    isStale: () => run !== state.run,
    onUpdate: (update) => {
      if (update.type === 'error') {
        $('#engine-card').setAttribute('aria-busy', 'false');
        setStatus($('#engine-status'), `Engine error: ${update.message}`);
        return;
      }
      state.result[update.type] = update;
      if (update.type === 'best') {
        state.lastBar = update.score;
        setStatus($('#engine-status'), update.over ? '' : progressText({ depth: update.depth, index: update.step, total: update.steps }), !update.final);
      }
      renderEngine();
      if (update.type === 'why') renderWhy();
      if (update.type === 'best' && !coach.hidden) flow.bestUpdated();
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
  playMove(m.from + m.to + (m.promotion || ''));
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

// ------------------------------------------------------------------ arrows

/** The one move the page points at: only when it is clearly better than the others (or the only one). */
function bestPick() {
  const verdict = state.result.best?.verdict;
  if (!verdict) return null;
  if (verdict.kind !== 'several') return verdict.moves[0];
  return severalWords(verdict.moves).arrow ? verdict.moves[0] : null; // several mates: draw the first
}

function syncMarks() {
  if (!coach.hidden) { marks.set(coach.step?.marks ?? []); return; } // the coach draws what it is talking about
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

function renderEngine() {
  const best = state.result.best;
  const bar = $('#evalbar');
  const white = $('#evalbar-white');
  const label = $('#evalbar-label');
  const score = $('#score');
  const words = $('#score-words');
  const bestEl = $('#best');
  const bestLabel = $('#best-label');
  const lineEl = $('#line');
  const lineRow = $('#line-row');
  const depthEl = $('#score-depth');
  const threatEl = $('#threat');
  const threatRow = $('#threat-row');
  const waiting = state.engineState === 'ready' ? 'Thinking' : state.engineState === 'loading' ? 'Starting the engine' : 'Needs the engine';
  bestEl.className = threatEl.className = '';
  bestLabel.textContent = 'Best move';
  lineRow.hidden = threatRow.hidden = true;
  $('#tog-best').hidden = !bestPick();
  $('#tog-threat').hidden = !state.result.threat?.available;
  $('#toggles').hidden = !coach.hidden || ($('#tog-best').hidden && $('#tog-threat').hidden); // the coach draws the arrows while it is on
  renderLines(best);

  if (!best) {
    // The last number stays on the bar, dimmed, while the next one is searched; with none, the bar waits at the middle.
    bar.classList.add('is-idle');
    const kept = state.lastBar && state.engineState === 'ready' ? state.lastBar : null;
    if (kept) {
      white.style.height = `${barShare(kept)}%`;
      label.textContent = evalText(kept);
      label.dataset.long = label.textContent.length > 4 ? '1' : '';
      label.className = `evalbar-label ${(barShare(kept) >= 50) !== (board.orientation === 'black') ? 'at-bottom' : 'at-top'}`;
    } else label.textContent = '';
    bar.setAttribute('aria-label', `Evaluation bar: ${waiting.toLowerCase()}`);
    score.textContent = '\u00a0';
    words.textContent = '';
    depthEl.textContent = '';
    bestEl.textContent = state.engineState === 'ready' ? 'Thinking' : waiting;
    bestEl.className = 'is-quiet';
    lineEl.textContent = '';
    return;
  }
  bar.classList.remove('is-idle');
  const share = barShare(best.score);
  white.style.height = `${share}%`;
  const text_ = best.checkmate ? (best.turn ? '0-1' : '1-0') : evalText(best.score);
  score.textContent = text_;
  const wordsText = best.checkmate ? `Checkmate. ${best.turn ? 'Black' : 'White'} wins.` : best.over ? 'The game is drawn.' : scoreWords(best.score);
  words.textContent = wordsText;
  label.textContent = text_;
  label.dataset.long = text_.length > 4 ? '1' : ''; // "+10.5" needs a smaller face to fit the bar
  const whiteAhead = share >= 50;
  const flipped = board.orientation === 'black';
  const atBottom = flipped ? !whiteAhead : whiteAhead; // the label sits at the end of the leading side's fill
  label.className = `evalbar-label ${atBottom ? 'at-bottom' : 'at-top'}`;
  depthEl.textContent = best.over ? '' : `depth ${best.depth}`;
  depthEl.title = best.over ? '' : `${nodesText(best.limit)} searched`;
  bar.setAttribute('aria-label', `Evaluation bar: ${best.over ? wordsText : `${evalSpoken(best.score)}, depth ${best.depth}`}`);

  const verdict = best.verdict;
  if (!verdict) {
    bestLabel.textContent = best.over ? 'Result' : 'Best move';
    bestEl.textContent = best.over ? wordsText : 'No move';
    bestEl.className = 'is-quiet';
    lineEl.textContent = '';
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
    lineEl.textContent = best.text;
    lineRow.hidden = !best.text;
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
  const w = state.result.why;
  if (state.ply === 0) {
    box.replaceChildren(el('p', { class: 'empty' }, 'Step to a move, or play one on the board, to see how it compares with the engine\u2019s choice.'));
    return;
  }
  if (state.engineState !== 'ready') {
    box.replaceChildren(el('p', { class: 'empty' }, state.engineState === 'loading' ? 'Waiting for the engine.' : 'The comparison needs the engine.'));
    return;
  }
  if (!w) { head.textContent = 'Checking'; head.classList.add('is-busy'); box.replaceChildren(el('p', { class: 'empty' }, 'Comparing the move with the engine\u2019s choice.')); return; }
  head.classList.remove('is-busy');
  const side = (score) => evalText(scoreFor(score, w.mover));
  const drop = Math.max(0, w.expectedBefore - w.expectedAfter);
  const kids = [];
  if (w.firstChoice) {
    kids.push(el('p', { class: 'why-verdict' }, text('Playing '), el('b', {}, w.playedSan), text(' was the engine\u2019s first choice.')));
    if (w.bestText) kids.push(el('div', { class: 'why-block why-block--best' }, el('h3', {}, el('span', {}, 'Its line'), el('span', { class: 'sc' }, side(w.after))), el('p', { class: 't-mono' }, w.bestText)));
    box.replaceChildren(...kids);
    return;
  }
  const quality = dropWords(drop);
  kids.push(el('p', { class: 'why-verdict' }, el('b', {}, w.playedSan), text(quality ? ` was ${quality}: ${sideName(w.mover)}\u2019s expected score fell from ${w.expectedBefore.toFixed(2)} to ${w.expectedAfter.toFixed(2)}.` : ` is close in value to the engine\u2019s choice, ${w.bestSan}.`)));
  const block = (cls, title, san, score, sentences, line, fallback) => el('div', { class: `why-block ${cls}` },
    el('h3', {}, el('span', {}, title), el('span', { class: 'san' }, san), el('span', { class: 'sc' }, score)),
    ...(sentences.length ? sentences.map((s) => el('p', {}, s)) : [el('p', { class: 'is-quiet' }, fallback)]),
    ...(line ? [el('p', { class: 't-mono' }, line)] : []));
  kids.push(block('why-block--played', 'Played', w.playedSan, side(w.after), w.playedSentences,
    w.replyText ? `Then: ${w.replyText}` : '', 'No checked board fact singles this move out; compare the scores.'));
  kids.push(block('why-block--best', 'Engine\u2019s choice', w.bestSan, side(w.before), w.betterSentences,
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
  box.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------ the coach

const COACH_KEY = 'analysis.coach.hidden';
const FAMILIES = families();
let coachEngineStart = null;

/** A second Stockfish for the coach's own searches (the replies of an opening), so the page's deepening is not held up. */
function coachEngine() {
  if (!coachEngineStart) {
    coachEngineStart = startStockfish().then((engine) => new CachedEngine(engine));
    coachEngineStart.catch(() => { coachEngineStart = null; });
  }
  return coachEngineStart;
}

const coach = createCoachPanel($('#coach'), {
  onSelect: () => syncMarks(),
  onPlay: (uci) => { flow.remember(uci); playOnBoard(uci); },
  onMode: (mode) => { if (mode === coach.mode) return; coach.setMode(mode); flow.modeChanged(); },
  onHide: (hidden) => {
    try { localStorage.setItem(COACH_KEY, hidden ? '1' : '0'); } catch { /* the choice is only not kept */ }
    if (hidden) flow.cancel(); else flow.modeChanged();
    renderEngine();
    syncMarks();
  },
});
const flow = createCoachFlow({
  panel: coach, coachEngine,
  ctx: () => ({
    fen: state.game.fens[state.ply],
    sans: state.game.start === START_FEN ? state.game.sans.slice(0, state.ply) : null, // theory is read from the starting position only
    best: state.result.best, engine: state.engineState,
  }),
});

// Choosing an opening plays its moves on the board; the coach then names it and goes through the replies.
const pickFamily = $('#pick-family');
const pickLine = $('#pick-line');
FAMILIES.forEach((f, i) => pickFamily.append(el('option', { value: String(i) }, f.family)));
pickFamily.addEventListener('change', () => {
  const family = FAMILIES[Number(pickFamily.value)];
  pickLine.replaceChildren(el('option', { value: '' }, family ? 'Main line or a variation' : 'Variation'));
  pickLine.disabled = !family;
  if (!family) return;
  family.lines.slice().sort((a, b) => a.moves.length - b.moves.length || (a.name < b.name ? -1 : 1))
    .forEach((line, i) => pickLine.append(el('option', { value: String(family.lines.indexOf(line)) }, `${line.variation || family.family} (${line.eco}, ${Math.ceil(line.moves.length / 2)} moves)`)));
});
pickLine.addEventListener('change', () => {
  const line = FAMILIES[Number(pickFamily.value)]?.lines[Number(pickLine.value)];
  const ucis = line && playSans(line.moves);
  if (!ucis) return;
  $('#paste').value = '';
  state.game = buildGame(START_FEN, ucis);
  state.ply = ucis.length;
  board.setOrientation('white');
  showPosition({ animate: false });
  render();
  analyse();
});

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
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('input, textarea, select, #board')) return;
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
  try { await navigator.clipboard.writeText(state.game.fens[state.ply]); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy'; }
  setTimeout(() => { b.textContent = 'Copy'; }, 1600);
});

// ------------------------------------------------------------------ start

if (q.get('fen')) { $('#paste').value = q.get('fen'); load(q.get('fen')); } else if (q.get('sample')) { $('#paste').value = SAMPLE; load(SAMPLE); go(6, { force: true }); }
{
  let hidden = q.get('coach') === 'off';
  if (!q.get('coach')) { try { hidden = localStorage.getItem(COACH_KEY) === '1'; } catch { /* not kept */ } }
  coach.setHidden(hidden);
  if (q.get('coach') === 'opening') coach.setMode('opening');
}
render();
if (!coach.hidden) flow.modeChanged();
startEngine();
