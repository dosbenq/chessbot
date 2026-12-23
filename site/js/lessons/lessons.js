// The lessons of the openings page (#290, story CB-25; #369): a library of guided opening lessons and a player
// with a coach. The openings page mounts this the first time the view is opened, and owns the address.
//
// The content is data (./data/, one file per lesson, listed in catalog.js) and the walk through it is
// ./model.js. This file is the page: the board, the arrows, the coach's speech, the step dots, the
// controls and the progress. Nothing here decides what is legal; the board and chess.js do.

import { Chess } from '../../vendor/chess.js/chess.js';
import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { durationMs } from '../board/motion.js';
import { LESSONS, findLesson, nextLesson } from './catalog.js';
import { compile, formatLine } from './model.js';
import { miniBoard } from '../review/miniboard.js';
import { Progress, browserStorage } from './progress.js';
import { createAvatar, moodFor, pieces, sentences } from './coach.js';

const $ = (sel) => document.querySelector(sel);
const SIDE = { white: 'White', black: 'Black' };
const SVG = 'http://www.w3.org/2000/svg';
// Lucide "history" (ISC licence): the games already played.
const GAMES_ICON = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const progress = new Progress(browserStorage(), LESSONS.map((l) => l.id));

let host = null; // the page: {gamesIn(openingId) -> count, navigate(lessonId | null), onGames(openingId)}

const S = {
  shown: false, // the view is on: the keys are the lesson's only then
  lesson: null,
  plan: null, // compile(lesson)
  i: 0, // the step on show
  reached: 0, // the furthest step shown, so far
  solved: new Map(), // step -> {idx, fen, last, san}: the questions answered
  token: 0, // bumped at every change of step, so late timers do nothing
  hint: 0,
  pv: null, // the side line on show (an index into the step's previews), or null
  skipped: false, // opened in the middle by an address with ?step=, and not yet walked from the start
  interacted: false, // nothing animates before the first click or key
  viaKey: false, // the last input was the keyboard, so focus may move
  board: null,
  marks: null,
  avatar: null,
  layers: new Map(),
};
window.lessons = S; // for the browser checks

const reduce = () => durationMs('--dur-move') === 0;
const beat = (ms) => (reduce() ? Math.min(ms, 120) : ms);
const GAP = 440; // between two moves of one step: long enough to see each one land

function later(token, ms, fn) {
  if (ms <= 0) { if (token === S.token) fn(); return; }
  setTimeout(() => { if (token === S.token) fn(); }, ms);
}

const samePlace = (a, b) => a.split(' ').slice(0, 4).join(' ') === b.split(' ').slice(0, 4).join(' ');
const markList = (list = []) => list.map((m) => (m.square ? { square: m.square, color: m.color } : { from: m.from, to: m.to, color: m.color }));

// ------------------------------------------------------------------ the library

function icon(inner, cls) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.5');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = inner;
  return s;
}

const questionsIn = (lesson) => lesson.steps.filter((s) => s.ask).length;

/** The opening a card shows: the position after its first three moves each, with the last one washed. */
const THUMB_PLIES = 6;
function openingPosition(lesson) {
  const chess = new Chess(lesson.start);
  let last = null;
  for (const san of compile(lesson).sans.slice(0, THUMB_PLIES)) {
    const m = chess.move(san);
    last = [m.from, m.to];
  }
  return { fen: chess.fen(), last };
}

/** Point a link at the player's own games in a lesson's opening: the same page, so it opens without a load. */
function gamesLink(link, lesson) {
  const n = host.gamesIn(lesson.openingId);
  link.href = `openings.html#${lesson.openingId}`;
  link.title = `Your ${n === 1 ? 'game' : `${n} games`} in the ${lesson.title}`;
  link.setAttribute('aria-label', link.title);
  link.onclick = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    host.onGames(lesson.openingId);
  };
}

function renderLibrary() {
  const n = progress.count();
  $('#count').textContent = n === LESSONS.length ? `All ${LESSONS.length} lessons done.` : `${n} of ${LESSONS.length} lessons done.`;
  // One lesson to start with: the one not done yet that you play most, else the first not done.
  const todo = LESSONS.filter((l) => !progress.isDone(l.id));
  const start = todo.reduce((best, l) => (host.gamesIn(l.openingId) > host.gamesIn(best.openingId) ? l : best), todo[0]);
  const list = $('#cards');
  list.replaceChildren();
  for (const l of LESSONS) {
    const done = progress.isDone(l.id);
    const li = el('li');
    const card = el('article', 'ls-card card');
    card.dataset.lesson = l.id;
    const side = el('span', 'ls-side');
    const chip = el('span', 'ls-chip');
    chip.dataset.side = l.side;
    side.append(chip, `You play ${SIDE[l.side]}`);
    const top = el('div', 'ls-card-top');
    top.append(side);
    if (done) {
      const tick = el('span', 'ls-tick');
      tick.append(icon('<path d="M4.5 10.5l3.5 3.5 7.5-8"/>'), 'Done');
      top.append(tick);
    }
    const title = el('h2', 'ls-card-title', l.title);
    title.id = `card-${l.id}`;
    // The opening on a small board says what a paragraph used to; the words stay for screen readers.
    const thumb = el('div', 'ls-thumb');
    const at = openingPosition(l);
    thumb.innerHTML = miniBoard(at.fen, { orientation: l.side, marks: at.last || [] });
    thumb.title = l.blurb;
    const text = el('p', 'sr-only', l.blurb);
    text.id = `blurb-${l.id}`;
    card.setAttribute('aria-describedby', text.id);
    const foot = el('div', 'ls-card-foot');
    const meta = el('span', 'ls-meta', `${l.steps.length} steps · ${l.minutes} min`);
    meta.title = `${questionsIn(l)} questions`;
    const open = el('button', `btn${l === start ? ' btn--primary' : ''}`, done ? 'Do it again' : 'Start');
    open.type = 'button';
    open.dataset.open = l.id;
    open.setAttribute('aria-label', `${done ? 'Do again' : 'Start'}: ${l.title}`);
    open.addEventListener('click', () => go(l.id));
    foot.append(meta);
    // Only for an opening you have played: a link to no games is a dead end.
    if (host.gamesIn(l.openingId)) {
      const link = el('a', 'btn ls-card-games', 'Your games');
      link.insertAdjacentHTML('afterbegin', GAMES_ICON);
      gamesLink(link, l);
      foot.append(link);
    }
    foot.append(open);
    const head = el('div', 'ls-card-head');
    head.append(top, title);
    card.append(thumb, head, text, foot);
    li.append(card);
    list.append(li);
  }
  const note = $('#saved-note');
  note.hidden = progress.saved;
  note.textContent = progress.saved ? '' : 'This browser would not let the page save your progress, so it will be forgotten when you leave.';
}

// ------------------------------------------------------------------ the coach's speech

/** One text of the lesson as a bubble layer: a sentence at a time, moves in the mono face. */
function layer(key, text) {
  const p = el('p', 'ls-layer');
  p.dataset.key = key;
  sentences(text).forEach((s, k) => {
    const span = el('span', 'say');
    span.style.setProperty('--i', String(k));
    for (const part of pieces(s)) span.append(part.san ? el('span', 'san', part.text) : part.text);
    p.append(span, k < sentences(text).length - 1 ? ' ' : '');
  });
  S.layers.set(key, p);
  p.dataset.plain = text;
  return p;
}

function buildBubble(lesson) {
  S.layers = new Map();
  const bubble = $('#bubble');
  bubble.replaceChildren();
  lesson.steps.forEach((s, i) => {
    bubble.append(layer(`t${i}`, s.say));
    (s.previews || []).forEach((pv, k) => bubble.append(layer(`p${i}.${k}`, pv.say)));
    if (!s.ask) return;
    s.ask.answers.forEach((a, j) => bubble.append(layer(`a${i}.${j}`, a.say)));
    bubble.append(layer(`n${i}`, s.ask.nudge));
    for (const [san, text] of Object.entries(s.ask.nudges || {})) bubble.append(layer(`n${i}:${san}`, text));
  });
}

function speak(key, { mood = 'talk', asking = false } = {}) {
  const on = S.layers.get(key);
  for (const l of S.layers.values()) { l.classList.remove('is-on', 'is-speaking'); }
  on.classList.add('is-on');
  if (S.interacted) { void on.offsetWidth; on.classList.add('is-speaking'); }
  S.avatar.dataset.mood = mood;
  $('#bubble').dataset.asking = String(asking);
  $('#announce').textContent = asking ? `${on.dataset.plain} Your move.` : on.dataset.plain;
}

// ------------------------------------------------------------------ the lesson player

function openLesson(lesson, { step = 0, focus = false } = {}) {
  S.lesson = lesson;
  S.plan = compile(lesson);
  S.solved = new Map();
  S.token += 1;
  const last = lesson.steps.length - 1;
  step = Math.max(0, Math.min(last, step));
  // Opening in the middle (an address with ?step=): the questions before it count as answered.
  for (let k = 0; k < step; k += 1) {
    const st = S.plan.steps[k];
    if (st.answers) S.solved.set(k, { idx: 0, fen: st.after.fen, last: st.after.last, san: st.answers[0].san });
  }
  S.reached = step;
  S.skipped = step > 0;

  $('.ls').dataset.view = 'lesson';
  $('#stage').hidden = false;
  document.title = `${lesson.title} · Openings`;
  $('#lesson-title').textContent = lesson.title;
  $('.ls-games').hidden = !host.gamesIn(lesson.openingId);
  gamesLink($('#link-games'), lesson);
  buildBubble(lesson);
  buildDots(lesson);

  if (!S.board) {
    S.board = new Board($('#ls-board'), { orientation: lesson.side, movableColor: 'none', stepKeys: true, onMove });
    S.marks = createMarks(S.board, { clearOnPress: false, clearOnMove: false });
    S.avatar = createAvatar();
    $('#avatar').append(S.avatar);
  }
  S.board.setOrientation(lesson.side);
  S.marks.clear({ fade: false });
  S.board.setPosition(S.plan.steps[step].before.fen, { animate: false });
  arrive(step, 'jump', { quiet: true });
  if (focus) $('#lesson-title').focus({ preventScroll: true });
}

function buildDots(lesson) {
  const dots = $('#dots');
  dots.replaceChildren();
  lesson.steps.forEach((s, i) => {
    const li = el('li');
    const b = el('button', 'ls-dot');
    b.type = 'button';
    b.dataset.step = String(i);
    if (s.ask) b.classList.add('is-ask');
    b.addEventListener('click', () => { S.interacted = true; if (i !== S.i && i <= S.reached) arrive(i, i === S.i + 1 ? 'forward' : i < S.i ? 'back' : 'jump'); });
    li.append(b);
    dots.append(li);
  });
}

/** Show step ``i``. ``dir``: 'forward' plays its moves one by one; 'back' and 'jump' set the position (pieces still slide). */
function arrive(i, dir = 'jump', { quiet = false } = {}) {
  const spec = S.lesson.steps[i];
  const step = S.plan.steps[i];
  const token = ++S.token;
  const answered = S.solved.get(i);
  S.i = i;
  S.reached = Math.max(S.reached, i);
  S.hint = 0;
  S.pv = null;
  const asking = !!step.answers && !answered;
  const isLast = i === S.lesson.steps.length - 1;
  if (i === 0) S.skipped = false;
  // A lesson opened at its last step by an address is not done until it has been walked from the start.
  if (isLast && !S.skipped && progress.complete(S.lesson.id)) renderLibrary();

  const shown = answered ? `a${i}.${answered.idx}` : `t${i}`;
  const marks = answered
    ? (S.lesson.steps[i].ask.answers[answered.idx].marks ?? (answered.idx === 0 ? spec.ask.marks : []))
    : spec.marks;
  speak(shown, { mood: moodFor({ asking, answered: !!answered || isLast, marks }), asking });

  S.board.cancelInteraction();
  S.board.setMovableColor('none');
  S.marks.clear({ fade: !quiet });
  updateControls();
  renderPreviews();

  const finish = () => {
    S.marks.set(markList(marks));
    if (asking) S.board.setMovableColor(step.turn === 'w' ? 'white' : 'black');
    updateLine();
  };

  const prev = S.plan.steps[i - 1];
  if (dir === 'forward' && prev && step.moves.length && !answered) {
    // The moves of this step, one after the other, from where the last step left the board.
    let t = 0;
    if (!samePlace(S.board.fen(), prev.after.fen)) {
      S.board.setPosition(prev.after.fen, { animate: true, lastMove: prev.after.last });
      t = beat(260);
    }
    step.moves.forEach((m, k) => later(token, t + k * beat(GAP), () => { S.board.move(m.from, m.to, m.promotion); updateLine(k + 1); }));
    later(token, t + (step.moves.length - 1) * beat(GAP) + beat(220), finish);
  } else {
    const at = answered || step.before;
    S.board.setPosition(at.fen, { animate: !quiet, lastMove: at.last });
    finish();
  }
  updateLine();
}

/** The moves so far, in words: "1. e4 e5 2. Nf3". ``played`` is how many of the step's moves are on the board yet. */
function updateLine(played = null, sideLine = 0) {
  const step = S.plan.steps[S.i];
  const answered = S.solved.get(S.i);
  let sans = step.arrived;
  if (played !== null) sans = step.arrived.slice(0, step.arrived.length - step.moves.length + played);
  else if (answered) sans = [...step.arrived, answered.san];
  // A side line on show: its moves (so far) follow the lesson's.
  if (S.pv !== null) sans = [...sans, ...step.previews[S.pv].moves.slice(0, sideLine).map((m) => m.san)];
  $('#line-moves').textContent = sans.length ? formatLine(sans) : 'Starting position';
}

function updateControls() {
  const last = S.lesson.steps.length - 1;
  const step = S.plan.steps[S.i];
  const answered = S.solved.has(S.i);
  const asking = !!step.answers && !answered;

  $('#tags').replaceChildren(
    el('span', 'tag tag--accent', `You play ${SIDE[S.lesson.side]}`),
    ...(progress.isDone(S.lesson.id) && S.i === last ? [el('span', 'tag tag--success', 'Done')] : []),
    el('span', 'tag t-mono', `${S.i + 1} / ${last + 1}`),
  );

  [...$('#dots').querySelectorAll('.ls-dot')].forEach((b, k) => {
    const isCurrent = k === S.i;
    b.disabled = k > S.reached;
    b.classList.toggle('is-seen', k <= S.reached);
    b.classList.toggle('is-solved', S.solved.has(k));
    if (isCurrent) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    const q = S.lesson.steps[k].ask ? ', a question' : '';
    b.setAttribute('aria-label', `Step ${k + 1} of ${last + 1}${q}${S.solved.has(k) ? ', answered' : ''}`);
  });

  $('#btn-back').disabled = S.i === 0;
  const next = $('#btn-next');
  if (S.i === last) {
    const n = nextLesson(S.lesson.id);
    next.textContent = n ? `Next lesson: ${n.title}` : 'All lessons';
    next.disabled = false;
  } else {
    next.textContent = 'Next';
    next.disabled = asking;
  }
  $('#btn-hint').hidden = !asking;
  $('#btn-show').hidden = !asking;
  $('#btn-hint').disabled = S.hint >= 2;
  $('#keys-ask').textContent = asking ? ', and play your move on the board' : '';
}

// ------------------------------------------------------------------ side lines ("the common reply is ...")

/** The buttons under the coach: one per side line of the step, and a way back to the lesson while one is on show. */
function renderPreviews() {
  const host = $('#previews');
  host.replaceChildren();
  const step = S.plan.steps[S.i];
  const asking = !!step.answers && !S.solved.has(S.i);
  const list = asking ? [] : step.previews;
  host.hidden = !list.length;
  list.forEach((pv, k) => {
    if (S.pv === k) return;
    const b = el('button', 'btn ls-pv', pv.label);
    b.type = 'button';
    b.dataset.preview = String(k);
    b.addEventListener('click', () => showPreview(k));
    host.append(b);
  });
  if (S.pv !== null) {
    const b = el('button', 'btn btn--primary ls-pv-back', 'Back to the lesson');
    b.type = 'button';
    b.id = 'btn-lesson';
    b.addEventListener('click', backToLesson);
    host.prepend(b);
  }
}

/** Play a side line on the board, with its own arrows and words. The lesson itself is left untouched. */
function showPreview(k) {
  S.interacted = true;
  const i = S.i;
  const step = S.plan.steps[i];
  const pv = step.previews[k];
  const spec = S.lesson.steps[i].previews[k];
  const token = ++S.token;
  S.pv = k;
  speak(`p${i}.${k}`, { mood: moodFor({ marks: spec.marks }) });
  S.marks.clear({ fade: true });
  renderPreviews();
  updateLine(null, 0);
  let t = 0;
  if (!samePlace(S.board.fen(), pv.from.fen)) {
    S.board.setPosition(pv.from.fen, { animate: true, lastMove: pv.from.last });
    t = beat(260);
  }
  pv.moves.forEach((m, n) => later(token, t + n * beat(GAP), () => { S.board.move(m.from, m.to, m.promotion); updateLine(null, n + 1); }));
  later(token, t + (pv.moves.length - 1) * beat(GAP) + beat(220), () => {
    S.marks.set(markList(spec.marks));
    $('#btn-lesson')?.focus({ preventScroll: true });
  });
}

/** Take the side line back: the board returns to the lesson's position and the lesson's own words and arrows. */
function backToLesson() {
  S.interacted = true;
  if (S.pv === null) return;
  arrive(S.i, 'back');
}

// ------------------------------------------------------------------ steps, answers

function next() {
  S.interacted = true;
  const last = S.lesson.steps.length - 1;
  if (S.i === last) { go(nextLesson(S.lesson.id)?.id ?? null); return; }
  const step = S.plan.steps[S.i];
  if (step.answers && !S.solved.has(S.i)) return;
  arrive(S.i + 1, 'forward');
}

function back() {
  S.interacted = true;
  if (S.pv !== null) { backToLesson(); return; }
  if (S.i > 0) arrive(S.i - 1, 'back');
}

/** The player moved a piece on a question step (the board reports its own, scripted moves as `api`, which are ignored here). */
function onMove(m, { source } = {}) {
  if (source !== 'user') return;
  const step = S.plan?.steps[S.i];
  if (!step?.answers || S.solved.has(S.i)) return;
  S.interacted = true;
  const idx = step.answers.findIndex((a) => a.san === m.san);
  if (idx >= 0) { accept(idx, m); return; }
  // Not one of the answers: say why, let the move be seen, then take it back.
  const token = S.token;
  S.board.setMovableColor('none');
  const key = S.layers.has(`n${S.i}:${m.san}`) ? `n${S.i}:${m.san}` : `n${S.i}`;
  speak(key, { mood: 'ask', asking: true });
  S.marks.clear({ fade: true });
  later(token, beat(520), () => {
    S.board.undo();
    S.board.setMovableColor(step.turn === 'w' ? 'white' : 'black');
  });
}

function accept(idx, m) {
  const i = S.i;
  const spec = S.lesson.steps[i];
  const a = spec.ask.answers[idx];
  S.solved.set(i, { idx, fen: S.board.fen(), last: [m.from, m.to], san: m.san });
  S.board.setMovableColor('none');
  S.marks.set(markList(a.marks ?? (idx === 0 ? spec.ask.marks : [])));
  speak(`a${i}.${idx}`, { mood: 'cheer' });
  updateControls();
  updateLine();
  $('#btn-next').focus({ preventScroll: true });
}

function hint() {
  S.interacted = true;
  const step = S.plan.steps[S.i];
  if (!step.answers || S.solved.has(S.i) || S.hint >= 2) return;
  const a = step.answers[0];
  S.hint += 1;
  S.marks.set(S.hint === 1 ? [{ square: a.from, color: 'amber' }] : [{ from: a.from, to: a.to, color: 'amber' }]);
  updateControls();
}

function show() {
  S.interacted = true;
  const step = S.plan.steps[S.i];
  if (!step.answers || S.solved.has(S.i)) return;
  const a = step.answers[0];
  S.board.setMovableColor('none');
  const m = S.board.move(a.from, a.to, a.promotion);
  if (m) accept(0, m);
}

// ------------------------------------------------------------------ the view

/** Ask the page for a lesson, or for the library (null). It changes the address and calls ``show``. */
function go(id) {
  S.interacted = true;
  host.navigate(id);
}

function showLibrary({ focus = false } = {}) {
  const was = S.lesson;
  S.token += 1;
  S.lesson = null;
  $('.ls').dataset.view = 'library';
  $('#stage').hidden = true;
  document.title = 'Lessons · Openings';
  renderLibrary();
  if (focus && was) $(`[data-open="${was.id}"]`)?.focus({ preventScroll: false });
}

/** Mount once: renders into the openings page's #lessons-view. */
export function mountLessons(page) {
  host = page;
  return {
    /** Show a lesson, or the library when ``id`` names none. ``step`` counts from 0. */
    show(id = null, { step = 0 } = {}) {
      const again = S.shown;
      S.shown = true;
      const lesson = id ? findLesson(id) : null;
      const focus = again && S.viaKey;
      if (!lesson) { showLibrary({ focus }); return; }
      if (S.lesson?.id === lesson.id) { // still open: back from another view, the place in it is kept
        if (!again) { document.title = `${lesson.title} · Openings`; arrive(S.i, 'jump', { quiet: true }); }
        return;
      }
      openLesson(lesson, { step, focus });
      if (S.interacted) window.scrollTo({ top: 0 });
    },
    /** Another view is on: nothing of a lesson goes on in the background. */
    hide() {
      S.shown = false;
      S.token += 1;
      S.board?.cancelInteraction();
    },
    get lesson() { return S.lesson?.id ?? null; },
  };
}

// ------------------------------------------------------------------ events

$('#btn-next').addEventListener('click', next);
$('#btn-back').addEventListener('click', back);
$('#btn-hint').addEventListener('click', hint);
$('#btn-show').addEventListener('click', show);
$('#btn-all').addEventListener('click', () => go(null));

document.addEventListener('pointerdown', () => { S.interacted = true; S.viaKey = false; }, { capture: true });
document.addEventListener('keydown', () => { S.viaKey = true; }, { capture: true });

document.addEventListener('keydown', (e) => {
  if (!S.shown || !S.lesson || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const t = e.target;
  if (t.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
  e.preventDefault();
  if (e.key === 'ArrowRight') { if (!$('#btn-next').disabled) next(); } else back();
});
