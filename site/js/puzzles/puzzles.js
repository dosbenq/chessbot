// The puzzle page (#214, story CB-21).
//
// Solve on the board. The opponent's moves are played for you, a wrong move
// slides back with a gentle word, and a streak counts the puzzles you solved
// with no wrong move and no help. Which gap, whose positions and which band
// come from the URL (see puzzles.html).
//
// Rules of a puzzle: solver.js. Choosing the puzzles: data.js. No engine is
// used: the answers are in the data (the engine's move for your own mistakes,
// the Lichess solution otherwise).

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import { GAPS } from '../report/copy.js';
import { reasonNodes, moveNumber } from '../report/gallery.js';
import { durationMs } from '../board/motion.js';
import { Run } from './solver.js';
import { GAP_ORDER, PuzzleData, readParams, buildQueue, levelOf } from './data.js';
import { newBand, bandOf, adapt, nudged, choose, playerRating, ratingSource, MAX_NUDGE } from './band.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { ownFromStored } from './own.js';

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

const params = readParams(location.search);
// The player's own flagged positions when the start page stored them (#232), else the sample's.
const stored = readResults();
/** Saved as one small number each: how far the player nudged the band, and how far up it the target has climbed. */
const savedInt = (k) => { const n = Number.parseInt(store.get(k), 10); return Number.isFinite(n) ? n : 0; };
const saveBand = () => { store.set('puzzle-nudge', String(S.b.nudge)); store.set('puzzle-climb', String(S.b.climb)); };
const colorName = (c) => (c === 'w' || c === 'white' ? 'White' : 'Black');
const split = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });

// ------------------------------------------------------------------ state

const S = {
  data: null,
  gap: params.gap,
  source: params.source,
  b: null, // the band state (band.js), set below
  queue: [],
  index: 0,
  puzzle: null,
  run: null,
  board: null,
  marks: null,
  busy: true,
  epoch: 0, // bumped whenever the puzzle changes, so late timers do nothing
  hintShown: 0,
  streak: Number.parseInt(store.get('puzzle-streak'), 10) || 0,
  best: Number.parseInt(store.get('puzzle-best'), 10) || 0,
  first: true,
};

/** Wait ``ms``, then continue only if the puzzle has not changed meanwhile. */
function later(ms, fn) {
  const epoch = S.epoch;
  setTimeout(() => { if (epoch === S.epoch) fn(); }, ms);
}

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
  $('#streak-best').textContent = S.best > 0 ? `Best ${S.best}` : 'Solve one with no wrong move or hint';
  $('#streak').classList.toggle('is-live', S.streak > 0);
}

function setStreak(n) {
  S.streak = n;
  if (n > S.best) { S.best = n; store.set('puzzle-best', String(n)); }
  store.set('puzzle-streak', String(n));
  renderStreak();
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
  } else {
    const lvl = levelOf(p.rating, bandOf(S.b).target, S.bandWidth);
    tags.append(el('span', 'tag', 'Lichess puzzle'));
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

  const ready = () => { S.busy = false; board.setMovableColor(solver); };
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
  q.set('gap', S.gap);
  q.set('source', S.source);
  q.set('n', String(S.index + 1));
  return `${location.pathname}?${q}`;
}

/** The user moved a piece. */
function onMove(m, { source }) {
  if (source !== 'user' || S.busy || !S.run) return;
  const uci = m.from + m.to + (m.promotion || '');
  const mate = S.board.chess.isCheckmate();
  const r = S.run.attempt(uci, { mate });
  S.busy = true;
  S.board.setMovableColor('none');

  if (!r.ok) {
    if (S.streak > 0) setStreak(0);
    const n = S.run.mistakes;
    const own = S.puzzle.kind === 'own';
    say(n === 1 ? 'Not that one.' : 'Still not it.',
      n === 1
        ? (own ? 'The engine prefers a different move here. Take another look.' : 'Take another look.')
        : 'A hint is one tap away if you would like one.',
      'wrong');
    later(beat(650), () => {
      S.board.undo();
      S.busy = false;
      S.board.setMovableColor(S.puzzle.solver);
      later(0, () => { if (S.board.el.matches(':focus-within')) S.board.el.focus({ preventScroll: true }); });
    });
    return;
  }
  afterRight(r, { revealed: false });
}

/** A correct move was made (by the player or shown): play the replies, then finish or wait for the next move. */
function afterRight(r, { revealed }) {
  const board = S.board;
  S.busy = true;
  board.setMovableColor('none');
  if (r.done) return finish();
  say('Yes.', 'Your opponent replies.', 'right');
  later(beat(420), () => {
    let sans = [];
    const c = new Chess(board.fen());
    for (const u of r.replies) {
      const m = split(u);
      sans.push(c.move(m).san);
      board.move(m.from, m.to, m.promotion);
    }
    later(beat(240), () => {
      say('Good. Keep going.', `${colorName(c.turn() === 'w' ? 'b' : 'w')} played ${sans.join(', ')}. Your move.`, 'right');
      S.busy = false;
      board.setMovableColor(S.puzzle.solver);
    });
  });
}

function finish() {
  const run = S.run;
  const p = S.puzzle;
  S.board.setMovableColor('none');
  setActions({ solved: true });
  $('#turn-text').textContent = run.revealed ? 'Solution shown' : 'Solved';
  if (run.revealed) {
    say('That was the move.', 'A shown move does not count towards your streak.', 'shown');
  } else if (run.clean) {
    setStreak(S.streak + 1);
    say('Solved.', 'First try, no help.', 'solved');
  } else {
    const how = run.hints && !run.mistakes ? 'With a hint.' : `${run.mistakes + 1} tries.`;
    say('Solved.', `${how} It does not add to your streak.`, 'solved');
  }
  if (p.kind === 'own') showWhy(p);
  else {
    // Lichess puzzles move the band: up after a clean solve, down after two misses in a row.
    S.b = adapt(S.b, run.clean);
    saveBand();
    renderBand();
  }
  later(60, () => $('#btn-next').focus({ preventScroll: true }));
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
  later(60, () => {
    S.marks.add({ from: m2.from, to: m2.to, color: 'red' });
    S.marks.add({ from: m1.from, to: m1.to, color: 'green' });
  });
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
  // A line with more moves: the replies and your next moves are not played for you.
  if (!r.done) {
    S.run.revealed = false; // only the shown move is given away; the rest is still yours to find
    S.run.hints += 1;
    afterRight(r, { revealed: true });
  } else {
    finish();
  }
}

function onNext() {
  if (S.index >= S.queue.length - 1) return showDone();
  if (S.puzzle.kind === 'lichess') {
    // The rest of the set is chosen again for where the target is now.
    const rest = choose(S.queue.slice(S.index + 1), S.b);
    S.queue = [...S.queue.slice(0, S.index + 1), ...rest];
    if (S.index >= S.queue.length - 1) return showDone();
  }
  startPuzzle(S.index + 1, { animateSetup: true });
}

// ------------------------------------------------------------------ views

function show(view) {
  $('#stage').hidden = view !== 'stage';
  $('#empty').hidden = view !== 'empty';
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

function showDone() {
  const solved = S.queue.length;
  empty('That is the set.',
    `You went through all ${solved} ${S.source === 'own' ? 'positions from your games' : 'puzzles'} for ${GAPS[S.gap].short.toLowerCase()}.`
    + (S.streak > 0 ? ` Your streak is ${S.streak}.` : ''),
    [
      { label: 'Go through them again', primary: true, run: () => select({ index: 0 }) },
      { label: S.source === 'own' ? 'Try Lichess puzzles' : 'Try another gap', run: () => (S.source === 'own' ? select({ source: 'lichess' }) : select({ gap: nextGap() })) },
      { label: 'Back to your report', href: 'report.html' },
    ]);
}

const nextGap = () => GAP_ORDER[(GAP_ORDER.indexOf(S.gap) + 1) % GAP_ORDER.length];

async function select({ gap = S.gap, source = S.source, index = 0 } = {}) {
  S.gap = gap;
  S.epoch += 1;
  const own = S.data.own(gap);
  const l = await S.data.lichess(gap);
  S.source = source || (own.length ? 'own' : 'lichess');
  S.bandWidth = l.bandWidth || 200;
  S.queue = S.source === 'own'
    ? buildQueue('own', own, S.b.base)
    : buildQueue('lichess', choose(l.puzzles, S.b), bandOf(S.b).target);
  renderBand();
  renderPicker();
  renderHeading(l);
  if (!S.queue.length) {
    const g = GAPS[S.gap];
    if (S.source === 'own') {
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
  show('stage');
  S.index = Math.min(Math.max(index, 0), S.queue.length - 1);
  startPuzzle(S.index, { animateSetup: !S.first });
  S.first = false;
}

function renderHeading(l) {
  const g = GAPS[S.gap];
  $('#pz-title').textContent = g.short;
  $('#pz-lead').textContent = g.name + '. ' + (S.source === 'own'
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
      b.append(el('span', 'pz-gap-name', GAPS[gap].short), el('span', 'pz-gap-n t-mono'));
      b.addEventListener('click', () => { if (gap !== S.gap) select({ gap, source: S.source }); });
      box.append(b);
    }
  }
  for (const b of box.children) {
    const on = b.dataset.gap === S.gap;
    b.setAttribute('aria-pressed', String(on));
    const n = S.source === 'own' ? S.data.own(b.dataset.gap).length : choose((await S.data.lichess(b.dataset.gap)).puzzles, S.b).length;
    b.querySelector('.pz-gap-n').textContent = String(n);
    b.classList.toggle('is-none', n === 0);
    b.setAttribute('aria-label', `${GAPS[b.dataset.gap].short}, ${n} ${n === 1 ? 'puzzle' : 'puzzles'}`);
  }
  for (const b of $('#pick-source').children) b.setAttribute('aria-pressed', String(b.dataset.source === S.source));
}

// ------------------------------------------------------------------ band

function renderBand() {
  const { low, high, target } = bandOf(S.b);
  // The level only orders Lichess puzzles; own positions are ranked by how hard they are, so the control is not shown for them.
  $('#band').hidden = S.source === 'own';
  $('#band-range').textContent = `${low} to ${high}`;
  const where = params.band ? 'the address of this page' : S.b.fromPlayer ? ratingSource(stored.state === 'real' ? stored.results : null) : 'a typical player, since no rating was found';
  const moved = S.b.nudge === 0 ? '' : ` ${Math.abs(S.b.nudge)} ${S.b.nudge < 0 ? 'easier' : 'harder'} than that.`;
  $('#band-note').textContent = `Starts at ${low}, from ${where}.${moved} Now around ${target}.`;
  $('#band-easier').disabled = S.b.nudge <= -MAX_NUDGE;
  $('#band-harder').disabled = S.b.nudge >= MAX_NUDGE;
}

function nudgeBand(dir) {
  S.b = nudged(S.b, dir);
  saveBand();
  select({ index: 0 });
}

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
$('#btn-next').addEventListener('click', onNext);
for (const b of $('#pick-source').children) b.addEventListener('click', () => { if (b.dataset.source !== S.source) select({ source: b.dataset.source }); });
$('#band-easier').addEventListener('click', () => nudgeBand(-1));
$('#band-harder').addEventListener('click', () => nudgeBand(1));
renderStreak();

try {
  S.data = await PuzzleData.load(params.real, stored.state === 'real' ? ownFromStored(stored.results) : null);
} catch (err) {
  empty('The puzzles could not be loaded.',
    'This page reads its puzzles from a file, which browsers only allow over http. Serve the site folder (python -m http.server -d site 8000) and open the page from there.',
    [{ label: 'Back to the start', href: 'index.html', primary: true }]);
  throw err;
}

const rated = params.band ?? playerRating(stored.state === 'real' ? stored.results : null);
S.b = newBand({ rating: rated, nudge: savedInt('puzzle-nudge'), climb: savedInt('puzzle-climb') });

S.board = new Board($('#board'), { movableColor: 'none', onMove });
S.board.el.setAttribute('aria-label', 'Puzzle board');
S.marks = createMarks(S.board);
await select({ gap: params.gap, source: params.source, index: params.n - 1 });
