// The puzzle page (#214, story CB-21).
//
// Solve on the board. The opponent's moves are played for you, a wrong move
// slides back with a gentle word, and a streak counts the puzzles you solved
// with no wrong move and no help. Which gap, whose positions and which band
// come from the URL (see puzzles.html).
//
// Rules of a puzzle: solver.js. Choosing the puzzles: data.js. The engine is
// not used to check a move: the answers are in the data (the engine's move for
// your own mistakes, the Lichess solution otherwise).
//
// The evaluation bar (#318) is hidden until the first move, right or wrong, and
// then follows every position on the board (evalbar.js, live.js: Stockfish,
// node limits only). When the puzzle is over it can be analysed: its moves can
// be stepped through from the first position on, both sides can be moved
// freely (free.js), and the engine's top lines follow (js/replay/lines.js).

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { createLinePreview } from '../board/linepreview.js';
import { createFeedback, landing } from '../board/feedback.js';
import { play, voiceOf, soundOn, setSoundOn } from '../board/sound.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import { reasonNodes, moveNumber } from '../report/gallery.js';
import { durationMs } from '../board/motion.js';
import { Run } from './solver.js';
import { GAP_ORDER, setInfo, PuzzleData, readParams, buildQueue, levelOf } from './data.js';
import { newBand, bandOf, adapt, nudged, choose, playerRating, ratingSource, MAX_NUDGE } from './band.js';
import { THEMES, themeInfo, isTheme, groupOf, gridOf, LEVELS, levelByRating, adaptTheme, clampClimb } from './themes.js';
import { weakAreas, starterAreas, pickSet, reasonFor } from './foryou.js';
import { LOG_KEY, readLog, addLog, readIds } from './log.js';
import { pageDone, doneFirst, positionKey, puzzleKey } from '../practice/done.js';
import { openingToRepair } from '../report/mistakes.js';
import { miniBoard } from '../review/miniboard.js';
import { readResultsSoon, sourceNote } from '../plan/stored.js';
import { sample as sampleReport } from '../report/results.js';
import { UNNAMED } from '../report/names.js';
import { ownFromStored } from './own.js';
import { createPool } from '../engine/pool.js';
import { scoreWords } from '../analysis/helpers.js';
import { evalText } from '../analysis/depth.js';
import { EvalBar } from './evalbar.js';
import { LiveEval } from './live.js';
import { FreeLine } from './free.js';
import { ExploreSearch } from '../replay/explore.js';
import { createEngineLines, waitingInfo } from '../replay/lines.js';
import { createCoach } from '../coach/panel.js';
import { createCoachEngine } from '../coach/engine.js';

const $ = (sel) => document.querySelector(sel);
const root = document.documentElement;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const store = {
  get(k) { try { return localStorage.getItem(STORAGE_PREFIX + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(STORAGE_PREFIX + k, v); } catch { /* private mode */ } },
};

/** How many themes a mixed queue (all checkmates, all endgames) is made of. */
const MIXED_THEMES = 6;

const params = readParams(location.search);
// The player's own flagged positions when the start page stored them (#232), else the sample's.
const stored = await readResultsSoon();
/** Saved as one small number each: how far the player nudged the band, and how far up it the target has climbed. */
const savedInt = (k) => { const n = Number.parseInt(store.get(k), 10); return Number.isFinite(n) ? n : 0; };
const saveBand = () => {
  const [nudge, climb] = S.tab !== 'gaps' ? ['theme-nudge', 'theme-climb'] : ['puzzle-nudge', 'puzzle-climb'];
  store.set(nudge, String(B().nudge));
  store.set(climb, String(B().climb));
};
const colorName = (c) => (c === 'w' || c === 'white' ? 'White' : 'Black');
const split = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });

// ------------------------------------------------------------------ state

const S = {
  data: null,
  gap: params.gap,
  source: params.source,
  tab: params.tab, // 'you', 'gaps' or 'themes'
  you: null, // the "For you" set: {areas, starter, results: [true for clean, by place in the queue]}
  theme: params.theme, // the open Lichess theme id on the Themes tab, or null for the grid
  family: null, // with the opening theme: one opening family, {id, name}
  themeIndex: null,
  again: false, // the player asked to go through practised positions again
  b: null, // the band state of the gap puzzles (band.js), set below
  tb: null, // the band state of the theme puzzles: the same shape, and the climb may go below the band
  queue: [],
  index: 0,
  puzzle: null,
  run: null,
  board: null,
  marks: null,
  feedback: null, // the tick or cross on the board (#372)
  busy: true,
  epoch: 0, // bumped whenever the puzzle changes, so late timers do nothing
  hintShown: 0,
  streak: Number.parseInt(store.get('puzzle-streak'), 10) || 0,
  best: Number.parseInt(store.get('puzzle-best'), 10) || 0,
  first: true,
  bar: null,
  live: null, // the bar's number while solving
  explore: null, // the bar's number and the engine's lines once the puzzle is over
  start: { ply: 0, last: null }, // the question: how many moves the board had made, and the squares of the last
  engineGone: false, // Stockfish could not be started: no bar, and a line that says so
  free: null, // the FreeLine once the puzzle is over
  endText: '', // what the line under the board says at the puzzle's own position
  whyMarks: null,
};

/** The band state in use: "For you" and the Themes tab share one of their own, so the two tabs do not move each other's level. */
const B = () => (S.tab === 'gaps' ? S.b : S.tb);

// ------------------------------------------------------------------ what was practised before

const practised = pageDone();
/** A position of a game is itself, whatever led to it; a database puzzle is its id. */
const keyOf = (q) => (q.kind === 'own' ? positionKey(q.fen) : puzzleKey(q.id));

/** Whether a key was practised before, here or in find the move; also from the lists kept before there was one for both. */
function practisedBefore() {
  const ids = [...readLog(store.get(LOG_KEY)).map((e) => e[0]), ...(S.theme ? readIds(store.get(`theme-done-${S.theme}`)) : [])];
  const old = new Set(ids.map(puzzleKey));
  return (key) => old.has(key) || practised.has(key);
}

/**
 * The queue with what was practised before in front, so the count goes on from there, and the place to start: the
 * first new one, or a later one the address asks for. All of it is new when the player wants to go through it again.
 */
function setQueue(queue, index) {
  const { list, from } = doneFirst(queue, keyOf, S.again ? () => false : practisedBefore());
  S.queue = list;
  S.index = Math.min(Math.max(index, from, 0), list.length - 1);
  return from < list.length; // is there anything left to do?
}

// ------------------------------------------------------------------ the engine and the bar

let enginePromise = null;
/** Stockfish, started once and only when it is first needed (or warmed up at the start). The bar and the coach share its workers. */
const getEngine = () => (enginePromise ??= createPool({ size: 2 }).ready);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function engineUnavailable() {
  S.engineGone = true;
  S.bar.setVisible(false);
  S.bar.el.hidden = true; // and its place on a phone is given back
  engineLines.none('');
  const note = $('#engine-note');
  note.textContent = 'The evaluation bar needs Stockfish, which could not be started here. The puzzle works without it.';
  note.hidden = false;
}

/**
 * Evaluate the position on the board. The first call after a puzzle starts slides the bar in, so a move,
 * right or wrong, is what shows it. Resolves to the first score, or null.
 */
function evalHere() {
  if (S.engineGone) return Promise.resolve(null);
  S.bar.setOrientation(S.board.orientation);
  S.bar.setVisible(true);
  if (S.free) { S.explore.explore(S.board.fen()); return Promise.resolve(null); }
  return S.live.evaluate(S.board.fen());
}

/** No position on the board needs the engine any more. */
function stopEngine() {
  S.live?.stop();
  S.explore?.stop();
}

/** Wait ``ms``, then continue only if the puzzle has not changed meanwhile. */
function later(ms, fn) {
  const epoch = S.epoch;
  setTimeout(() => { if (epoch === S.epoch) fn(); }, ms);
}

/** The sound of the verdict comes just after the piece is heard on its square. */
const VERDICT_AFTER = 70;
/** How long a tick is seen before the opponent answers, and a cross at least before the piece goes back. The same
    with reduced motion: they take as long to read. */
const TICK_MS = 620;
const CROSS_MS = 650;

/** A pause that follows the reduced-motion setting: moves land at once, so the pause is shorter. */
const beat = (ms) => (durationMs('--dur-move') > 0 ? ms : Math.min(ms, 200));

// ------------------------------------------------------------------ status

function say(head, sub = '', tone = '') {
  $('#status-head').textContent = head;
  $('#status-sub').textContent = sub;
  $('#status').dataset.tone = tone;
}

function renderStreak() {
  $('#streak-num').textContent = String(S.streak);
  $('#streak-best').textContent = S.best > 0 ? `Best ${S.best}` : '';
  $('#streak').title = 'Puzzles solved in a row with no wrong move or hint';
  $('#streak').classList.toggle('is-live', S.streak > 0);
}

function setStreak(n) {
  S.streak = n;
  if (n > S.best) { S.best = n; store.set('puzzle-best', String(n)); }
  store.set('puzzle-streak', String(n));
  renderStreak();
  $('#streak').classList.toggle('is-up', n > 0);
}

function renderProgress() {
  const n = S.queue.length;
  const i = Math.min(S.index + 1, n);
  const bar = $('#progress');
  bar.setAttribute('aria-label', `Puzzle ${i} of ${n}`);
  bar.innerHTML = '';
  const track = el('span', 'pz-track');
  const fill = el('span', 'pz-fill');
  fill.style.transform = `scaleX(${n ? i / n : 0})`;
  track.appendChild(fill);
  bar.append(el('span', 'pz-count t-mono', `${i} of ${n}`), track);
}

function renderTags(p) {
  const tags = $('#tags');
  tags.innerHTML = '';
  if (p.kind === 'own') {
    const o = p.own;
    tags.append(el('span', 'tag tag--accent', 'From your games'));
    tags.append(el('span', 'tag t-mono', `Game ${o.gameNo ?? o.game} · move ${o.moveNumber}`));
    if (o.label) tags.append(el('span', `tag ${o.difficulty.hard ? 'tag--warning' : ''}`.trim(), o.label));
  } else if (S.tab === 'you') {
    // The idea is not named before the puzzle is over: finding it is the exercise.
    tags.append(el('span', 'tag tag--accent', S.you.starter ? 'Warm-up' : 'Picked for you'), el('span', 'tag', `Rated ${p.rating}`));
  } else {
    const lvl = levelOf(p.rating, bandOf(B()).target, S.bandWidth);
    tags.append(el('span', 'tag', S.tab === 'themes' ? themeInfo(S.theme).name : 'Lichess puzzle'));
    tags.append(el('span', `tag ${lvl.tone === 'accent' ? 'tag--accent' : lvl.tone === 'warning' ? 'tag--warning' : ''}`.trim(),
      `Level ${lvl.range} · ${lvl.relation}`));
  }
}

function setActions({ solved }) {
  $('#btn-hint').hidden = solved;
  $('#btn-show').hidden = solved;
  $('#btn-next').hidden = !solved;
  const last = S.index >= S.queue.length - 1;
  $('#btn-next').textContent = last ? 'Finish' : 'Next puzzle';
}

// ------------------------------------------------------------------ puzzle

function sanLine(fen, ucis) {
  const c = new Chess(fen);
  return ucis.map((u) => c.move(split(u)).san);
}

function startPuzzle(i, { animateSetup }) {
  S.epoch += 1;
  S.index = i;
  S.busy = true;
  S.hintShown = 0;
  const p = (S.puzzle = S.queue[i]);
  S.run = new Run(p.steps);
  stopEngine();
  S.bar.setVisible(false); // no spoilers: the bar comes back with the first move
  S.free = null;
  S.whyMarks = null;
  coach.reset();
  coach.clearComment();
  $('#free').hidden = true;
  $('#streak').classList.remove('is-up');
  S.feedback.clear({ fade: false });
  S.marks.clear({ fade: false });
  $('#why').hidden = true;
  $('#why').innerHTML = '';

  const setup = S.run.setup();
  // The side to move once the setup has been played is the solver.
  const probe = new Chess(p.fen);
  const lastSetup = setup.map((u) => probe.move(split(u)));
  const solver = probe.turn() === 'w' ? 'white' : 'black';
  p.solver = solver;

  const board = S.board;
  board.setMovableColor('none');
  board.setOrientation(solver);
  S.bar.setOrientation(solver);
  if (setup.length && !animateSetup) {
    board.setPosition(probe.fen(), { animate: false, lastMove: [lastSetup.at(-1).from, lastSetup.at(-1).to] });
  } else {
    board.setPosition(p.fen, { animate: false });
  }

  renderTags(p);
  renderProgress();
  setActions({ solved: false });
  $('#btn-hint').disabled = false;
  $('#turn-chip').dataset.side = solver;
  $('#turn-text').textContent = `${colorName(solver)} to move`;
  const who = colorName(solver);
  if (p.kind === 'own') {
    say(`Find the better move for ${who}`,
      'In the game a different move was played here. The engine prefers another.');
  } else if (lastSetup.length) {
    say(`Find the best move for ${who}`, `${colorName(lastSetup.at(-1).color)} has just played ${lastSetup.at(-1).san}.`);
  } else {
    say(`Find the best move for ${who}`, '');
  }

  const ready = () => { S.busy = false; S.start = { ply: board.chess.history().length, last: board.lastMove }; board.setMovableColor(solver); };
  if (setup.length && animateSetup) {
    // Show the position the opponent was in, then let their move slide in.
    later(beat(420), () => {
      for (const u of setup) { const m = split(u); board.move(m.from, m.to, m.promotion); }
      later(beat(220), ready);
    });
  } else {
    ready();
  }
  history.replaceState(null, '', url());
}

function url() {
  const q = new URLSearchParams(location.search);
  // ``theme`` is a puzzle theme here or the colour theme (light, dark): only a puzzle theme is ours to change.
  if (isTheme(q.get('theme'))) q.delete('theme');
  if (S.tab !== 'themes') q.delete('family');
  if (S.again && S.tab !== 'you' && (S.tab === 'gaps' || S.theme)) q.set('again', '1'); else q.delete('again');
  if (S.tab === 'you') {
    for (const k of ['gap', 'source', 'n']) q.delete(k);
    q.set('tab', 'you');
    return `${location.pathname}?${q}`;
  }
  if (S.tab === 'themes') {
    q.delete('gap');
    q.delete('source');
    q.delete('n');
    if (S.family) q.set('family', S.family.id); else q.delete('family');
    if (S.theme) { q.set('theme', S.theme); q.set('n', String(S.index + 1)); q.delete('tab'); } else q.set('tab', 'themes');
    return `${location.pathname}?${q}`;
  }
  q.delete('tab');
  q.set('gap', S.gap);
  q.set('source', S.source);
  q.set('n', String(S.index + 1));
  return `${location.pathname}?${q}`;
}

/** The user moved a piece, or the coach did for them (``shown``). */
function onMove(m, { source, shown = false }) {
  if (source === 'user' && S.free) { freeMoved(m); return; }
  if (source !== 'user' || S.busy || !S.run) return;
  coach.reset();
  const uci = m.from + m.to + (m.promotion || '');
  const mate = S.board.chess.isCheckmate();
  const r = S.run.attempt(uci, { mate });
  S.busy = true;
  S.board.setMovableColor('none');
  const looked = evalHere(); // the bar slides in on the first move, whether it was right or not
  let wrongScore = null; // what the bar was told about the wrong move

  if (!r.ok) {
    if (S.streak > 0) setStreak(0);
    play('wrong', { delay: S.feedback.wrong(m) + VERDICT_AFTER });
    const n = S.run.mistakes;
    const own = S.puzzle.kind === 'own';
    say(n === 1 ? 'Not that one.' : 'Still not it.',
      n === 1
        ? (own ? 'The engine prefers a different move here. Take another look.' : 'Take another look.')
        : 'A hint is one tap away if you would like one.',
      'wrong');
    // The wrong move stays on the board until the bar has said how it stands, so the player sees why it was wrong.
    const epoch = S.epoch;
    looked.then((score) => {
      if (epoch !== S.epoch) return;
      if (score && S.run.mistakes === n) {
        wrongScore = score;
        const sub = $('#status-sub');
        sub.textContent = `${sub.textContent} After that move the bar reads ${evalText(score)}. ${scoreWords(score)}`;
      }
    });
    Promise.race([looked, delay(2500)]).then(() => {
      if (epoch !== S.epoch) return;
      later(CROSS_MS, () => {
        S.feedback.clear();
        S.board.undo();
        S.busy = false;
        S.board.setMovableColor(S.puzzle.solver);
        // No search of the puzzle position: that would show the answer (a mate, say). The bar keeps the
        // wrong move's number, dimmed, until the next move, so it matches the sentence.
        S.live.stop();
        if (wrongScore) S.bar.set(wrongScore);
        S.bar.busy();
        later(0, () => { if (S.board.el.matches(':focus-within')) S.board.el.focus({ preventScroll: true }); });
      });
    });
    return;
  }
  // A move the coach played is not the player's: no tick for it. One the coach only told them gets a plain tick.
  const solved = r.done && !S.run.revealed;
  if (!shown) play(solved ? 'solved' : 'right', { delay: S.feedback.right(m, { last: solved }) + VERDICT_AFTER });
  afterRight(r);
}

/** A correct move was made (by the player or shown): play the replies, then finish or wait for the next move. */
function afterRight(r) {
  const board = S.board;
  S.busy = true;
  board.setMovableColor('none');
  if (r.done) return finish();
  say('Yes.', 'Your opponent replies.', 'right');
  later(TICK_MS, () => {
    S.feedback.clear();
    let sans = [];
    const c = new Chess(board.fen());
    for (const u of r.replies) {
      const m = split(u);
      sans.push(c.move(m).san);
      board.move(m.from, m.to, m.promotion);
    }
    later(beat(240), () => {
      say('Good. Keep going.', `${colorName(c.turn() === 'w' ? 'b' : 'w')} played ${sans.join(', ')}. Your move.`, 'right');
      coach.reset();
      S.busy = false;
      board.setMovableColor(S.puzzle.solver);
      evalHere();
    });
  });
}

function finish() {
  const run = S.run;
  const p = S.puzzle;
  S.board.setMovableColor('none');
  setActions({ solved: true });
  S.endText = run.revealed ? 'Solution shown' : 'Solved';
  $('#turn-text').textContent = S.endText;
  if (run.revealed) {
    say('That was the move.', 'A shown move does not count towards your streak.', 'shown');
  } else if (run.clean) {
    setStreak(S.streak + 1);
    say('Solved.', 'First try, no help.', 'solved');
  } else {
    const how = run.hints && !run.mistakes ? 'With a hint.' : `${run.mistakes + 1} tries.`;
    say('Solved.', `${how} It does not add to your streak.`, 'solved');
  }
  practised.add(keyOf(p));
  if (p.kind === 'own') showWhy(p);
  else {
    // Lichess puzzles move the band: up after a clean solve, down after two misses in a row.
    // Every finished puzzle is also logged, whichever tab it came from: "For you" reads what it says about each theme.
    store.set(LOG_KEY, JSON.stringify(addLog(readLog(store.get(LOG_KEY)), p, run.clean)));
    if (p.area) {
      S.you.results[S.index] = run.clean;
      showArea(p.area);
    } else if (S.tab === 'themes') {
      S.tb = adaptTheme(S.tb, run.clean);
    } else S.b = adapt(S.b, run.clean);
    saveBand();
    renderBand();
  }
  if (S.tab === 'gaps') renderPicker(); // one fewer to do
  later(60, () => $('#btn-next').focus({ preventScroll: true }));
  startFree();
}

/** After a "For you" puzzle: the idea it was about, and why it was picked. */
function showArea(area) {
  const why = $('#why');
  const reason = S.you.starter ? themeInfo(area.theme).blurb : reasonFor(area);
  why.replaceChildren(el('p', 'pz-why-head', areaName(area)), el('p', 'pz-why-reason', reason));
  why.hidden = false;
}

/** After an own-mistake puzzle: what was played, and the classifier's reason, word for word. */
function showWhy(p) {
  const o = p.own;
  const why = $('#why');
  why.innerHTML = '';
  const played = `${moveNumber(o.moveNumber, o.color)}${o.playedSan}`;
  const head = el('p', 'pz-why-head');
  head.append('In your game you played ');
  head.append(el('span', 'san', played));
  head.append('.');
  why.append(head, el('p', 'pz-why-key'));
  const key = why.lastChild;
  key.append(keyItem('green', 'The engine\u2019s move'), keyItem('red', 'Your move'));
  const reason = el('p', 'pz-why-reason');
  reason.append(reasonNodes(o.reason));
  why.append(reason);
  why.hidden = false;
  const m1 = split(o.best), m2 = split(o.played);
  S.whyMarks = [{ from: m2.from, to: m2.to, color: 'red' }, { from: m1.from, to: m1.to, color: 'green' }];
  later(60, drawWhy);
}

/** The two arrows of an own-position puzzle, on the question and on its answer: your move in red, the engine's in green. */
function drawWhy() {
  if (S.whyMarks && (!S.free || S.free.atPuzzle || S.free.atStart)) for (const m of S.whyMarks) S.marks.add(m);
}

function keyItem(color, text) {
  const s = el('span', 'pz-key');
  s.append(el('i', `pz-key-dot pz-key-dot--${color}`), text);
  return s;
}

function onHint() {
  const run = S.run;
  if (!run || run.done || S.busy) return;
  S.hintShown += 1;
  const want = split(run.solution());
  run.hint();
  S.marks.clear({ fade: false });
  if (S.hintShown === 1) {
    S.marks.add({ square: want.from, color: 'green' });
    say('Look at this piece.', 'The ring shows which piece moves. Press Hint again to see where.', 'hint');
  } else {
    S.marks.add({ from: want.from, to: want.to, color: 'green' });
    say('The move is on the board.', 'Play it, or press Show the move.', 'hint');
    $('#btn-hint').disabled = true;
  }
}

function onShow() {
  const run = S.run;
  if (!run || run.done || S.busy) return;
  S.board.cancelInteraction();
  if (S.streak > 0) setStreak(0);
  const r = run.reveal();
  const m = split(r.uci);
  S.busy = true;
  S.board.setMovableColor('none');
  S.board.move(m.from, m.to, m.promotion);
  evalHere(); // showing the move is a guess given up: the bar comes in
  // A line with more moves: the replies and your next moves are not played for you.
  if (!r.done) {
    S.run.revealed = false; // only the shown move is given away; the rest is still yours to find
    S.run.hints += 1;
    afterRight(r);
  } else {
    finish();
  }
}

function onNext() {
  if (S.index >= S.queue.length - 1) return showDone();
  if (S.puzzle.kind === 'lichess' && S.tab !== 'you') {
    // The rest of the set is chosen again for where the target is now.
    S.queue = [...S.queue.slice(0, S.index + 1), ...choose(S.queue.slice(S.index + 1), B())];
    if (S.index >= S.queue.length - 1) return showDone();
  }
  startPuzzle(S.index + 1, { animateSetup: true });
}

// ------------------------------------------------------------------ free play

/** The puzzle is over: its moves can be stepped through, both sides can be moved, and the engine follows every position. */
function startFree() {
  const own = S.board.chess.history({ verbose: true }).slice(S.start.ply);
  S.free = new FreeLine({
    fen: own[0].before,
    lastMove: S.start.last,
    moves: own.map((m) => ({ uci: m.from + m.to + (m.promotion || ''), san: m.san, fen: m.after })),
  });
  S.board.setMovableColor('both');
  renderFree();
  $('#free').hidden = false;
  S.live.stop();
  evalHere();
}

/** The player made a move after the puzzle. */
function freeMoved(m, { engine = false } = {}) {
  const before = S.free.fen;
  const uci = m.from + m.to + (m.promotion || '');
  S.free.push({ uci, san: m.san, fen: S.board.fen() });
  S.marks.clear();
  S.feedback.clear();
  coach.reset();
  if (!engine) coach.comment({ fen: before, uci }); // a word on the player's own move, not on a line the coach played
  renderFree();
  evalHere();
}

/** Show the position ``i`` moves into the free line (0 is the question). */
function freeGo(i) {
  const f = S.free;
  if (!f) return;
  const from = f.index;
  f.goTo(i);
  if (f.index !== from) showFree({ animate: Math.abs(f.index - from) === 1 });
}

/** Put the free line's position on the board, with everything that belongs to it. */
function showFree({ animate }) {
  const f = S.free;
  S.board.cancelInteraction();
  S.board.setPosition(f.fen, { animate, lastMove: f.lastMove });
  play('move');
  S.marks.clear({ fade: false });
  S.feedback.clear({ fade: false });
  coach.reset();
  coach.clearComment();
  drawWhy();
  renderFree();
  evalHere();
}

function renderFree() {
  const f = S.free;
  $('#free-back').disabled = !f.canBack;
  $('#free-fwd').disabled = !f.canForward;
  $('#btn-restore').disabled = f.atPuzzle;
  // A position that is over has nothing to analyse: the link opens the one before it.
  const last = f.index && S.board.chess.isGameOver() ? (f.moves[f.index - 2]?.fen ?? f.base.fen) : f.fen;
  $('#link-analyse').href = `analysis.html?fen=${encodeURIComponent(last)}`;
  $('#turn-text').textContent = f.atPuzzle ? S.endText : `${colorName(S.board.turn())} to move`;
  const list = $('#free-line');
  list.hidden = f.length === 0;
  list.replaceChildren(...f.items().map((it) => {
    const li = el('li');
    if (it.n) li.append(el('span', 'pz-mv-n', it.n));
    const b = el('button', 'pz-mv', it.san);
    b.type = 'button';
    b.setAttribute('aria-current', String(it.i === f.index));
    b.addEventListener('click', () => freeGo(it.i));
    li.append(b);
    return li;
  }));
}

// Once the puzzle is over the arrows step through the free line, wherever the focus is.
document.addEventListener('keydown', (e) => {
  if (!S.free || $('#stage').hidden || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.target.closest?.('input, textarea, select, dialog, [contenteditable]')) return;
  const to = { ArrowLeft: S.free.index - 1, ArrowRight: S.free.index + 1, Home: 0, End: S.free.length }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  freeGo(to);
});

$('#free-back').addEventListener('click', () => freeGo(S.free.index - 1));
$('#free-fwd').addEventListener('click', () => freeGo(S.free.index + 1));
$('#btn-restore').addEventListener('click', () => {
  const f = S.free;
  const from = f.fen;
  f.toPuzzle();
  if (f.fen !== from) showFree({ animate: false });
  else renderFree();
});

// ------------------------------------------------------------------ the engine's lines

let linesInfo = waitingInfo();
const preview = createLinePreview();
function clearPreview() {
  preview.hide();
  S.marks.clear({ fade: false });
  drawWhy();
}
const engineLines = createEngineLines({
  list: $('#free-lines'), head: $('#free-lines-head'), depth: $('#free-depth'), note: $('#free-note'),
  onPlay: (line, j) => { clearPreview(); playSteps(line.steps, j); },
  // the next move is an arrow on the board; a later one is a small board of where the line has got to
  onHover: (line, j, mv) => {
    const s = line.steps[j];
    if (j === 0) S.marks.set([{ from: s.from, to: s.to, color: 'amber' }]);
    else preview.show(mv, { fen: s.fen, uci: s.uci, orientation: S.board.orientation });
  },
  onLeave: clearPreview,
});

/** Play moves of the engine or the coach on the free board, up to the ``k``-th. */
function playSteps(steps, k) {
  for (const st of steps.slice(0, k + 1)) {
    const m = S.board.move(st.from, st.to, st.uci[4]);
    if (!m) break;
    freeMoved(m, { engine: true });
  }
}

// ------------------------------------------------------------------ the coach (#332)

let coachEngine = null;
/** The moves still to find, with the replies between them: the puzzle's own line from the board's position. */
const puzzleLine = () => (S.run && !S.run.done ? S.run.steps.slice(S.run.i).map((x) => x.uci) : null);
const coach = createCoach($('#coach'), {
  engine: () => (S.engineGone ? null : coachEngine),
  context: () => {
    if (!S.board || !S.puzzle) return null;
    if (S.free) return { fen: S.board.fen(), showEval: true };
    if (S.busy || !S.run || S.run.done) return null;
    // While solving: the bar is not shown yet, so neither is the engine's number; the puzzle's line is the answer.
    return { fen: S.board.fen(), showEval: false, line: puzzleLine() };
  },
  setMarks: (list) => S.marks.set(list),
  onLevel: (level) => {
    // The move itself, while solving, counts as shown: like "Show the move", it ends the streak.
    if (level === 3 && S.run && !S.run.done && !S.free) {
      S.run.revealed = true;
      if (S.streak > 0) setStreak(0);
    }
  },
  onPlay: (steps, k) => {
    if (S.free) {
      playSteps(steps, k);
      return;
    }
    // While solving: the first move is the answer, played as if by hand.
    if (S.busy || !S.run || S.run.done) return;
    const st = steps[0];
    const m = S.board.move(st.from, st.to, st.uci[4]);
    if (m) onMove(m, { source: 'user', shown: true });
  },
});

// ------------------------------------------------------------------ views

function show(view) {
  $('#stage').hidden = view !== 'stage';
  $('#empty').hidden = view !== 'empty';
  $('#themes').hidden = view !== 'themes';
  $('#you').hidden = view !== 'you';
  $('#levels').hidden = view !== 'themes' && view !== 'you';
  // The gap pickers belong to their own tab; on the Themes tab only the level control stays, and only beside a puzzle.
  // A "For you" set is fixed once it has started, so it has none.
  $('#blk-source').hidden = S.tab !== 'gaps';
  $('#blk-gap').hidden = S.tab !== 'gaps';
  $('#pick').hidden = view === 'themes' || S.tab === 'you';
  for (const b of $('#tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === S.tab));
}

function empty(head, sub, actions = []) {
  S.epoch += 1;
  show('empty');
  $('#empty-head').textContent = head;
  $('#empty-sub').textContent = sub;
  const box = $('#empty-actions');
  box.innerHTML = '';
  for (const a of actions) {
    if (a.href) {
      const l = el('a', `btn ${a.primary ? 'btn--primary' : ''}`.trim(), a.label);
      l.href = a.href;
      box.append(l);
    } else {
      const b = el('button', `btn ${a.primary ? 'btn--primary' : ''}`.trim(), a.label);
      b.type = 'button';
      b.addEventListener('click', a.run);
      box.append(b);
    }
  }
  const first = box.firstElementChild;
  if (first) later(60, () => first.focus({ preventScroll: true }));
}

/** Everything in the open set is done; ``before``: it was when the page came to it. */
function showDone({ before = false } = {}) {
  if (!before) play('complete');
  if (S.tab === 'you') { showSetDone(); return; }
  const solved = S.queue.length;
  const went = before ? 'You have already done' : 'You went through';
  const again = { label: 'Go through them again', run: () => select({ index: 0, again: true }) };
  if (S.tab === 'themes') {
    empty('That is every puzzle in this theme.',
      `${went} all ${solved} ${themeInfo(S.theme).name.toLowerCase()} puzzles we have.` + (S.streak > 0 ? ` Your streak is ${S.streak}.` : ''),
      [
        { label: 'Pick another theme', primary: true, run: () => openThemes() },
        again,
      ]);
    return;
  }
  empty('That is the set.',
    `${went} all ${solved} ${S.source === 'own' ? 'positions from your games' : 'puzzles'} for ${setInfo(S.gap).short.toLowerCase()}.`
    + (S.streak > 0 ? ` Your streak is ${S.streak}.` : ''),
    [
      { label: S.source === 'own' ? 'Try Lichess puzzles' : 'Try another gap', primary: true, run: () => (S.source === 'own' ? select({ source: 'lichess' }) : select({ gap: nextGap() })) },
      again,
      { label: 'Back to your report', href: 'report.html' },
    ]);
}

const nextGap = () => GAP_ORDER[(GAP_ORDER.indexOf(S.gap) + 1) % GAP_ORDER.length];

/** Show the gap's puzzles or the open theme's, whichever tab is on. */
const select = (opts) => (S.tab === 'themes' ? selectTheme(S.theme, opts) : selectGap(opts));

async function selectGap({ gap = S.gap, source = S.source, index = 0, again = false } = {}) {
  S.gap = gap;
  S.again = again;
  const mine = (S.epoch += 1);
  const own = S.data.own(gap);
  const l = await S.data.lichess(gap);
  if (mine !== S.epoch) return; // something else was opened meanwhile
  // With no source asked for: the player's own positions while there are new ones.
  const was = practisedBefore();
  S.source = source || (own.some((o) => !was(positionKey(o.fen))) ? 'own' : 'lichess');
  S.bandWidth = l.bandWidth || 200;
  const left = setQueue(S.source === 'own'
    ? buildQueue('own', own, S.b.base)
    : buildQueue('lichess', choose(l.puzzles, S.b), bandOf(S.b).target), index);
  renderBand();
  renderPicker();
  renderHeading(l);
  if (!S.queue.length) {
    const g = setInfo(S.gap);
    if (S.gap === UNNAMED) {
      // Nothing says what these moves have in common, so no puzzle is claimed to train them.
      empty(S.source === 'own' ? 'Every costly move here has a clear cause.' : 'No puzzles fit these moves.',
        S.source === 'own' ? 'You can practise them by cause instead.' : 'The board shows no common idea behind them, so we cannot pick puzzles that train it. Your own positions are still here.',
        [S.source === 'own' ? { label: 'Try another gap', primary: true, run: () => select({ gap: nextGap() }) }
          : { label: 'Your own positions', primary: true, run: () => select({ source: 'own' }) },
         { label: 'Back to your report', href: 'report.html' }]);
    } else if (S.source === 'own') {
      empty(`No ${g.short.toLowerCase()} in the games we looked at.`,
        'None of your flagged moves fell under this gap, so there is nothing of yours to practise. That is good news. Lichess puzzles can still sharpen it.',
        [{ label: 'Try Lichess puzzles', primary: true, run: () => select({ source: 'lichess' }) },
         { label: 'Back to your report', href: 'report.html' }]);
    } else {
      empty('No puzzles here yet.',
        l.sample
          ? `The built puzzle files are not here yet, and the small sample has nothing near ${bandOf(S.b).low}. Positions from your own games still work.`
          : 'This gap has no puzzles in your band. Try the easier control, or another gap.',
        [{ label: 'Your own positions', primary: true, run: () => select({ source: 'own' }) },
         { label: 'Back to your report', href: 'report.html' }]);
    }
    history.replaceState(null, '', url());
    return;
  }
  if (!left) {
    showDone({ before: true });
    history.replaceState(null, '', url());
    return;
  }
  show('stage');
  startPuzzle(S.index, { animateSetup: !S.first });
  S.first = false;
}

/** The heading's one line, and what it leaves out behind the "?" (css/app.css). */
function setLead(line, more) {
  $('#pz-lead').textContent = line;
  $('#pz-lead-more').textContent = more;
  $('#pz-lead-help').hidden = !more;
  if (!more) $('#pz-lead-help').open = false;
}

function renderHeading(l) {
  $('#pz-kicker').replaceChildren('Practice \u00b7 ', link('your gap report', 'report.html'));
  const g = setInfo(S.gap);
  $('#pz-title').textContent = g.short;
  setLead(`${g.name}.`, S.source === 'own'
    ? 'These are positions from your games where the engine found a better move.'
    : 'Puzzles with the same kind of idea, from your rating up to your next band.');
  const note = $('#sample-note');
  note.textContent = S.source === 'own'
    ? sourceNote(stored, { what: 'these positions', sampleNote: S.data.sample.sampleNote })
    : (l.note || '');
  note.hidden = !note.textContent;
  $('#credit').textContent = S.source === 'lichess' ? l.credit : '';
}

async function renderPicker() {
  const box = $('#pick-gap');
  if (!box.children.length) {
    for (const gap of GAP_ORDER) {
      const b = el('button', 'pz-gap');
      b.type = 'button';
      b.dataset.gap = gap;
      b.append(el('span', 'pz-gap-name', setInfo(gap).short), el('span', 'pz-gap-n t-mono'));
      b.addEventListener('click', () => { if (gap !== S.gap) select({ gap, source: S.source }); });
      box.append(b);
    }
  }
  const was = practisedBefore();
  for (const b of box.children) {
    const on = b.dataset.gap === S.gap;
    b.setAttribute('aria-pressed', String(on));
    const kind = S.source;
    const all = kind === 'own' ? S.data.own(b.dataset.gap) : choose((await S.data.lichess(b.dataset.gap)).puzzles, S.b);
    const { list, from } = doneFirst(all, (p) => keyOf({ ...p, kind }), was);
    const n = list.length - from; // what is new; a tick when all of it is done
    const finished = list.length > 0 && n === 0;
    b.querySelector('.pz-gap-n').textContent = finished ? '\u2713' : String(n);
    b.classList.toggle('is-none', list.length === 0);
    b.setAttribute('aria-label', `${setInfo(b.dataset.gap).short} ${finished ? 'all done' : `${n} ${n === 1 ? 'puzzle' : 'puzzles'}`}`);
  }
  for (const b of $('#pick-source').children) b.setAttribute('aria-pressed', String(b.dataset.source === S.source));
}

// ------------------------------------------------------------------ band

function renderBand() {
  const { low, high, target } = bandOf(B());
  // The level only orders Lichess puzzles; own positions are ranked by how hard they are, so the control is not shown for them.
  $('#band').hidden = S.tab === 'gaps' && S.source === 'own';
  if (S.tab === 'themes') {
    $('#band-range').textContent = `Around ${target}`;
    const moved = S.tb.nudge === 0 ? '' : ` ${Math.abs(S.tb.nudge)} ${S.tb.nudge < 0 ? 'easier' : 'harder'} than that.`;
    $('#band-note').textContent = `From ${themeWhere()}.${moved} Harder after clean solves, easier after misses.`;
    $('#band-easier').disabled = S.tb.nudge <= -MAX_NUDGE;
    $('#band-harder').disabled = S.tb.nudge >= MAX_NUDGE;
    return;
  }
  $('#band-range').textContent = `${low} to ${high}`;
  const where = params.band ? 'the address of this page' : S.b.fromPlayer ? ratingSource(stored.state === 'real' ? stored.results : null) : 'a typical player, since no rating was found';
  const moved = S.b.nudge === 0 ? '' : ` ${Math.abs(S.b.nudge)} ${S.b.nudge < 0 ? 'easier' : 'harder'} than that.`;
  $('#band-note').textContent = `Starts at ${low}, from ${where}.${moved} Now around ${target}.`;
  $('#band-easier').disabled = S.b.nudge <= -MAX_NUDGE;
  $('#band-harder').disabled = S.b.nudge >= MAX_NUDGE;
}

function nudgeBand(dir) {
  if (S.tab === 'themes') S.tb = { ...nudged(S.tb, dir), run: 0 };
  else S.b = nudged(S.b, dir);
  saveBand();
  select({ index: 0, again: S.again });
}

// ------------------------------------------------------------------ themes (#323)

function link(text, href, run) {
  const a = el('a', 'pz-back', text);
  a.href = href;
  if (run) a.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); run(); });
  return a;
}

const knownRating = () => params.band ?? playerRating(stored.state === 'real' ? stored.results : null);
const savedLevel = () => { const n = Number.parseInt(store.get('theme-level'), 10); return levelByRating(n) ? n : null; };

/** The theme band state, from the player's rating, else the level they picked, else the default. Keeps the saved nudge and climb. */
function newThemeBand({ fresh = false } = {}) {
  const rating = knownRating() ?? savedLevel();
  const b = newBand({ rating, nudge: fresh ? 0 : savedInt('theme-nudge') });
  return { ...b, climb: fresh ? 0 : clampClimb(savedInt('theme-climb')), run: 0 };
}

const themeWhere = () => {
  if (params.band) return 'the address of this page';
  if (S.tb.fromPlayer && knownRating() === null) return `the level you picked, ${levelByRating(savedLevel()).name.toLowerCase()}`;
  return S.tb.fromPlayer ? ratingSource(stored.state === 'real' ? stored.results : null) : 'a typical player, since no rating was found';
};

/** The grid of themes. */
async function openThemes({ push = true } = {}) {
  S.tab = 'themes';
  S.theme = null;
  S.family = null;
  S.epoch += 1;
  stopEngine();
  try {
    S.themeIndex ??= await S.data.themeIndex();
  } catch {
    empty('The themes could not be loaded.',
      'The theme files are read over http, from the data folder of this site. Serve the site folder (python -m http.server -d site 8000) and open the page from there.',
      [{ label: 'Back to your gaps', primary: true, run: () => openGaps() }]);
    return;
  }
  show('themes');
  $('#pz-title').textContent = 'Practice by theme';
  setLead('Pick an idea to practise.', 'Puzzles near your rating. They get harder as you solve them cleanly and easier after misses.');
  $('#pz-kicker').replaceChildren('Practice \u00b7 ', link('your gap report', 'report.html'));
  const note = $('#sample-note');
  note.textContent = S.themeIndex.sample ? S.themeIndex.sampleNote : '';
  note.hidden = !note.textContent;
  showCredit();
  renderLevel();
  renderGrid();
  const next = url();
  if (push && next !== location.pathname + location.search) history.pushState(null, '', next);
  else history.replaceState(null, '', next);
}

// ------------------------------------------------------------------ for you

const areaName = (a) => (a.family ? `Opening tactics: ${a.family.name}` : themeInfo(a.theme).name);
/** The player's flagged positions; the sample report's are somebody else's, so they never count. */
const flagged = () => (stored.state === 'real' ? stored.results.report.positions : []);

/** The opening family most of the area's mistakes come from, when there are puzzles for it: {id, name}, else null. */
async function familyOfArea(area) {
  if (!area.games || !S.themeIndex.openings?.length) return null;
  try {
    const names = await import('../openings/names.js'); // a large table, only loaded when an opening is to be named
    const id = openingToRepair(area.games.positions, stored.results.games || [], names.defaultNamer, names)?.id;
    return S.themeIndex.openings.find((o) => id === `white-${o.id}` || id === `black-${o.id}`) || null;
  } catch {
    return null;
  }
}

/** What the next set is made of, and why. */
async function openYou({ push = true } = {}) {
  // The tab only changes once the set is ready: until then the puzzle on the board still belongs to its own tab.
  const mine = (S.epoch += 1);
  stopEngine();
  try {
    S.themeIndex ??= await S.data.themeIndex();
    const counts = new Map(S.themeIndex.themes.map((e) => [e.id, e.count]));
    const opts = { positions: flagged(), log: readLog(store.get(LOG_KEY)), base: bandOf({ ...S.tb, climb: 0 }).low, has: (id) => counts.get(id) > 0 };
    let areas = weakAreas(opts);
    const starter = !areas.length;
    if (starter) areas = starterAreas(opts);
    const lists = await Promise.all(areas.map(async (a) => {
      if (a.theme === 'opening') a.family = await familyOfArea(a);
      return (await (a.family ? S.data.opening(a.family.id) : S.data.theme(a.theme))).puzzles;
    }));
    if (mine !== S.epoch) return;
    const was = practisedBefore();
    let set = pickSet(areas, lists, (id) => was(puzzleKey(id)));
    const repeat = !set.length; // every one of them is done: then they come round again, and the page says so
    if (repeat) set = pickSet(areas, lists);
    S.you = { areas, starter, set, repeat, results: [] };
  } catch {
    if (mine !== S.epoch) return;
    S.tab = 'you';
    S.theme = null;
    S.family = null;
    empty('The puzzles could not be loaded.', 'Check your connection and try again.',
      [{ label: 'Try again', primary: true, run: () => openYou({ push: false }) }]);
    return;
  }
  S.tab = 'you';
  S.theme = null;
  S.family = null;
  const { areas, starter, set, repeat } = S.you;
  // A warm-up because nothing is known, or because what is known points at no one idea: the page says which.
  const known = stored.state === 'real' || readLog(store.get(LOG_KEY)).length >= set.length;
  show('you');
  $('#pz-title').textContent = !starter ? 'Picked for you' : known ? 'No weak spot stands out' : 'Find your weak spots';
  setLead(repeat && set.length ? 'You have done every puzzle for these ideas, so they come round again.' : starter ? `${set.length} puzzles on the common ideas.` : `${set.length} puzzles on what costs you most.`,
    starter && known
      ? 'Nothing in your games or puzzle results points at one idea, so this set covers the common ones.'
      : starter
      ? 'Not enough is known about your play yet. Analyse your games, or solve a few puzzles, and the next set is matched to what goes wrong.'
      : 'From the flagged moves in your analysed games and from your puzzle results. Ideas you start to solve get fewer puzzles, ideas you miss get more.');
  $('#pz-kicker').replaceChildren('Practice \u00b7 ', link('your gap report', 'report.html'));
  const note = $('#sample-note');
  note.textContent = S.themeIndex.sample ? S.themeIndex.sampleNote : '';
  note.hidden = !note.textContent;
  showCredit();
  renderLevel();
  $('#btn-start').textContent = `Start ${set.length} puzzles`;
  $('#btn-start').disabled = !set.length;
  $('#you-analyse').hidden = stored.state === 'real';
  const drawn = new Set(); // one mistake can stand behind two themes: each row draws a different one where it can
  // A warm-up has no findings to list: the button is the page.
  $('#areas').replaceChildren(...(starter ? [] : areas.map((a) => areaRow(a, set.filter((x) => x.area === a).length, drawn))));
  $('#areas').hidden = starter;
  const next = url();
  if (push && next !== location.pathname + location.search) history.pushState(null, '', next);
  else history.replaceState(null, '', next);
}

/** One theme of the set: a position (the player's own when a game is the reason), its name, why, and how many puzzles. */
function areaRow(area, n, drawn) {
  const li = el('li');
  const card = el('a', 'pz-theme pz-area');
  card.href = `?theme=${area.theme}${area.family ? `&family=${area.family.id}` : ''}`;
  card.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); selectTheme(area.theme, { push: true, family: area.family?.id }); });
  const thumb = el('span', 'pz-theme-thumb');
  thumb.setAttribute('aria-hidden', 'true');
  const mistakes = (area.games?.positions || []).map((p) => p.record).sort((a, b) => b.drop - a.drop);
  const own = mistakes.find((r) => !drawn.has(r.fen)) || mistakes[0];
  if (own) drawn.add(own.fen);
  const t = S.themeIndex.themes.find((e) => e.id === area.theme).thumb;
  thumb.innerHTML = own
    ? miniBoard(own.fen, { orientation: own.color, arrow: { from: own.move.slice(0, 2), to: own.move.slice(2, 4) } })
    : miniBoard(t.fen, { orientation: t.side });
  thumb.classList.toggle('is-mistake', Boolean(own));
  const text = el('span', 'pz-theme-text');
  text.append(el('span', 'pz-theme-name', areaName(area)), el('span', 'pz-area-why', reasonFor(area)),
    el('span', 'pz-theme-n', `${n} ${n === 1 ? 'puzzle' : 'puzzles'} in this set`));
  card.append(thumb, text);
  li.append(card);
  return li;
}

function startSet() {
  const { set } = S.you;
  if (!set.length) return;
  S.source = 'lichess';
  S.queue = buildQueue('lichess', set.map((x) => x.puzzle), 0, { keepOrder: true }).map((q, i) => ({ ...q, area: set[i].area }));
  S.you.results = [];
  history.pushState(null, '', url()); // so Back returns to the overview
  setLead('', '');
  show('stage');
  startPuzzle(0, { animateSetup: true });
}

/** The end of a set: how each idea went, and the next set, which has already taken it into account. */
function showSetDone() {
  const { results, areas } = S.you;
  const clean = results.filter(Boolean).length;
  const missed = areas.filter((a) => S.queue.some((q, i) => q.area === a && !results[i])).map(areaName);
  const sub = !missed.length ? 'Every one first try. The next set is harder.'
    : `To work on: ${missed.length > 4 ? `${missed.slice(0, 4).join(', ')} and more` : missed.join(', ')}. The next set takes this into account.`;
  empty(`${clean} of ${S.queue.length} solved first try.`, sub, [
    { label: 'Next set', primary: true, run: async () => { await openYou({ push: false }); if (!$('#you').hidden) startSet(); } },
    { label: 'See what comes next', run: () => openYou({ push: false }) },
  ]);
}

/** What Easier or Harder, beside a theme's puzzles, has done to the level; '' when untouched. */
const nudgeWords = () => (S.tb.nudge ? `, set ${Math.abs(S.tb.nudge)} ${S.tb.nudge < 0 ? 'easier' : 'harder'} in Themes` : '');

function renderLevel() {
  const known = knownRating();
  $('#level').hidden = known !== null;
  const k = $('#level-known');
  k.hidden = known === null;
  if (known !== null) k.textContent = `Puzzles are picked near ${bandOf({ ...S.tb, climb: 0 }).low}, from ${themeWhere()}${nudgeWords()}.`;
  if (known !== null) return;
  const seg = $('#level-seg');
  const mine = savedLevel();
  if (!seg.children.length) {
    for (const l of LEVELS) {
      const b = el('button', '', l.name);
      b.type = 'button';
      b.dataset.rating = String(l.rating);
      b.addEventListener('click', () => {
        store.set('theme-level', String(l.rating));
        store.set('theme-climb', '0');
        S.tb = newThemeBand({ fresh: true });
        if (S.tab === 'you') openYou({ push: false }); // the set is chosen again for the new level
        else renderLevel();
      });
      seg.append(b);
    }
  }
  for (const b of seg.children) b.setAttribute('aria-pressed', String(Number(b.dataset.rating) === mine));
  $('#level-note').textContent = mine === null
    ? `No rating was found in your games, so puzzles start around ${S.tb.base} until you choose.`
    : `Puzzles start around ${bandOf({ ...S.tb, climb: 0 }).low}${nudgeWords()}. They move with you as you solve.`;
}

function renderGrid() {
  const box = $('#theme-grid');
  box.replaceChildren(...gridOf(S.themeIndex.themes).map((g) => {
    const sec = el('section', 'pz-group');
    const h = el('h2', 'pz-group-name t-overline', g.name);
    h.id = `grp-${g.id}`;
    sec.setAttribute('aria-labelledby', h.id);
    const list = el('ul', 'pz-theme-list');
    const have = g.themes.filter((t) => t.count > 0);
    const none = g.themes.filter((t) => !t.count);
    if (have.length > 1 && groupOf(g.id)) {
      const all = el('a', 'pz-group-all', `Mixed ${g.name.toLowerCase()} queue`);
      all.href = `?theme=${g.id}`;
      all.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); selectTheme(g.id, { push: true }); });
      h.append(' ', all);
    }
    for (const t of have) {
      const li = el('li');
      const card = el('a', 'pz-theme');
      if (t.count) {
        card.href = `?theme=${t.id}`;
        card.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); selectTheme(t.id, { push: true }); });
      }
      const thumb = el('span', 'pz-theme-thumb');
      thumb.setAttribute('aria-hidden', 'true');
      // The position only: an arrow here would give the answer away before the player has looked.
      if (t.thumb) thumb.innerHTML = miniBoard(t.thumb.fen, { orientation: t.thumb.side });
      const text = el('span', 'pz-theme-text');
      text.append(el('span', 'pz-theme-name', t.name), el('span', 'pz-theme-n t-mono', t.count ? `${t.count} ${t.count === 1 ? 'puzzle' : 'puzzles'}` : 'None in this set'),
        el('span', 'pz-theme-blurb', t.blurb));
      card.append(thumb, text);
      li.append(card);
      list.append(li);
    }
    sec.append(h);
    if (have.length) sec.append(list);
    if (none.length) sec.append(el('p', 'pz-theme-none t-caption', `Not in this set yet: ${none.map((t) => t.name).join(', ')}.`));
    return sec;
  }));
}

/** The credit line, unless the sample note under the board already says where the puzzles come from. */
function showCredit() {
  const credit = S.themeIndex.credit || '';
  $('#credit').textContent = S.themeIndex.sample ? '' : credit;
}

/** A theme (or group) the set has no puzzle for: say so plainly and offer somewhere to go. */
function noPuzzles(info, group) {
  const related = group ? null : THEMES.find((t) => t.group === info.group && t.id !== info.id
    && S.themeIndex.themes.some((e) => e.id === t.id && e.count > 0));
  $('#pz-title').textContent = info.name;
  setLead('', '');
  $('#pz-kicker').replaceChildren('Practice \u00b7 ', link('All themes', '?tab=themes', () => openThemes()));
  const note = $('#sample-note');
  note.textContent = S.themeIndex.sample ? S.themeIndex.sampleNote : '';
  note.hidden = !note.textContent;
  showCredit();
  empty(`No ${info.name.toLowerCase()} puzzles in this set yet.`,
    `${info.blurb} None of the puzzles on this site shows this idea yet.`,
    [
      { label: 'All themes', primary: true, run: () => openThemes() },
      ...(related ? [{ label: `Try ${related.name.toLowerCase()}`, run: () => selectTheme(related.id, { push: true }) }] : []),
    ]);
  $('#pick').hidden = true;
  history.replaceState(null, '', `?theme=${info.id}`);
}

/** Work through the puzzles of one theme, nearest the player's level first. */
async function selectTheme(id, { index = 0, push = false, again = false, family = id === S.theme ? S.family?.id : null } = {}) {
  if (!isTheme(id)) return openThemes();
  S.tab = 'themes';
  S.theme = id;
  S.again = again;
  const mine = (S.epoch += 1);
  const info = themeInfo(id);
  let doc;
  try {
    S.themeIndex ??= await S.data.themeIndex();
    const have = new Set(S.themeIndex.themes.filter((e) => e.count > 0).map((e) => e.id));
    const group = groupOf(id);
    // A mixed queue reads the group's first themes, the common ones: each file is about 60 KB on the way.
    const ids = group ? THEMES.filter((t) => t.group === group && have.has(t.id)).slice(0, MIXED_THEMES).map((t) => t.id) : have.has(id) ? [id] : [];
    if (!ids.length) {
      if (mine === S.epoch) noPuzzles(info, group);
      return;
    }
    S.family = (id === 'opening' && S.themeIndex.openings?.find((o) => o.id === family)) || null;
    const docs = await Promise.all(ids.map((x) => (S.family ? S.data.opening(S.family.id) : S.data.theme(x))));
    const seen = new Set();
    doc = { bandWidth: docs[0].bandWidth, puzzles: docs.flatMap((d) => d.puzzles).filter((p) => !seen.has(p.id) && seen.add(p.id)) };
  } catch {
    empty('That theme could not be loaded.', 'Its file is missing or this page is not served over http.',
      [{ label: 'All themes', primary: true, run: () => openThemes() }]);
    return;
  }
  if (mine !== S.epoch) return;
  S.source = 'lichess';
  S.bandWidth = doc.bandWidth || 200;
  const left = setQueue(buildQueue('lichess', choose(doc.puzzles, S.tb), bandOf(S.tb).target, { keepOrder: true }), index);
  $('#pz-title').textContent = areaName({ theme: id, family: S.family });
  setLead(info.blurb, `${S.themeIndex.sample ? 'Sample puzzles' : 'Puzzles'} near your level.`);
  $('#pz-kicker').replaceChildren('Practice \u00b7 ', link('All themes', '?tab=themes', () => openThemes()));
  const note = $('#sample-note');
  note.textContent = S.themeIndex.sample ? S.themeIndex.sampleNote : '';
  note.hidden = !note.textContent;
  showCredit();
  renderBand();
  if (!S.queue.length) {
    empty('No puzzles in this theme yet.', 'Try another theme.', [{ label: 'All themes', primary: true, run: () => openThemes() }]);
    return;
  }
  if (push) history.pushState(null, '', url()); // before the puzzle starts: it rewrites this entry with its own number
  if (!left) {
    showDone({ before: true });
    if (!push) history.replaceState(null, '', url());
    return;
  }
  show('stage');
  startPuzzle(S.index, { animateSetup: !S.first });
  S.first = false;
}

/** The gaps tab. */
function openGaps() {
  S.tab = 'gaps';
  S.theme = null;
  return selectGap({ source: null, index: 0 }); // the other tabs' source is not a choice made here
}

function openTab(tab) {
  if (tab === S.tab && !(tab === 'themes' && S.theme) && !(tab === 'you' && $('#you').hidden)) return;
  return { you: openYou, themes: openThemes, gaps: openGaps }[tab]();
}

/** The back and forward buttons of the browser: show what the address says. */
window.addEventListener('popstate', () => {
  const p = readParams(location.search);
  if (p.tab === 'you') return openYou({ push: false });
  if (p.tab === 'themes') return p.theme ? selectTheme(p.theme, { index: p.n - 1, family: p.family || null, again: p.again }) : openThemes({ push: false });
  S.tab = 'gaps';
  S.theme = null;
  return selectGap({ gap: p.gap, source: p.source, index: p.n - 1, again: p.again });
});

// ------------------------------------------------------------------ start

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
$('.brand').setAttribute('aria-label', `${PRODUCT_NAME}, home`);
document.title = `${document.title} · ${PRODUCT_NAME}`;

const themeButton = $('#theme-toggle');
const currentTheme = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const labelTheme = () => themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  store.set('theme', next);
  labelTheme();
});
labelTheme();

$('#btn-hint').addEventListener('click', onHint);
$('#btn-show').addEventListener('click', onShow);
$('#btn-start').addEventListener('click', startSet);
$('#btn-next').addEventListener('click', onNext);
for (const b of $('#pick-source').children) b.addEventListener('click', () => { if (b.dataset.source !== S.source) select({ source: b.dataset.source }); });
for (const b of $('#tabs').children) b.addEventListener('click', () => openTab(b.dataset.tab));
$('#band-easier').addEventListener('click', () => nudgeBand(-1));
$('#band-harder').addEventListener('click', () => nudgeBand(1));
renderStreak();

const renderSound = () => {
  const on = soundOn();
  $('#btn-sound').setAttribute('aria-pressed', String(on));
  $('#btn-sound').title = on ? 'Sound is on' : 'Sound is off';
};
$('#btn-sound').addEventListener('click', () => setSoundOn(!soundOn()));
document.addEventListener('gf:settings', renderSound); // also when it is changed in the settings panel
renderSound();

try {
  S.data = await PuzzleData.load(params.real, ownFromStored(stored.state === 'real' ? stored.results : { report: sampleReport() }));
} catch (err) {
  empty('The puzzles could not be loaded.',
    'This page reads its puzzles from a file, which browsers only allow over http. Serve the site folder (python -m http.server -d site 8000) and open the page from there.',
    [{ label: 'Back to the start', href: 'index.html', primary: true }]);
  throw err;
}

const rated = params.band ?? playerRating(stored.state === 'real' ? stored.results : null);
S.b = newBand({ rating: rated, nudge: savedInt('puzzle-nudge'), climb: savedInt('puzzle-climb') });

S.tb = newThemeBand();

S.board = new Board($('#board'), { movableColor: 'none', stepKeys: () => !!S.free, onMove });
window.puzzles = { S }; // for the browser checks and the console
coachEngine = createCoachEngine((req) => getEngine().then((e) => e.analyse(req)));
S.board.el.setAttribute('aria-label', 'Puzzle board');
S.marks = createMarks(S.board);
S.feedback = createFeedback(S.board);
// Every move on the board is heard as its piece arrives: the player's, the opponent's and the ones after the puzzle.
// A line the coach plays in one go is one knock, not all of them on top of each other.
let knocked = -Infinity;
S.board.el.addEventListener('board:move', ({ detail: { move } }) => {
  const now = performance.now();
  if (now - knocked > 60) play(voiceOf(move), { delay: landing(S.board, move.to) });
  knocked = now;
});
S.bar = new EvalBar($('#bar'));
S.live = new LiveEval({
  getEngine,
  onStart: () => S.bar.busy(),
  onScore: ({ score }) => S.bar.set(score),
  onUnavailable: engineUnavailable,
});
S.explore = new ExploreSearch({
  analyse: (req) => getEngine().then((e) => e.analyse({ ...req, priority: 'first' })),
  onStart: (fen) => { S.bar.busy(); linesInfo = waitingInfo(linesInfo.score); engineLines.show(fen, linesInfo); },
  onUpdate: (u) => {
    if (u.result) coachEngine.offer(u.fen, u.result); // the coach grades a move played from the lines by the same search
    linesInfo = { ...waitingInfo(), ...u, waiting: false };
    S.bar.set(u.score);
    engineLines.show(u.fen, linesInfo);
  },
  onUnavailable: engineUnavailable,
});
if (params.tab === 'you') {
  await openYou({ push: false });
} else if (params.tab === 'themes') {
  if (params.theme) await selectTheme(params.theme, { index: params.n - 1, family: params.family, again: params.again });
  else await openThemes({ push: false });
} else {
  await selectGap({ gap: params.gap, source: params.source, index: params.n - 1, again: params.again });
}

// Start the engine while the player reads the position, so the first number is quick. A failure is told at the first move.
getEngine().catch(() => {});
