// The endgames page (#243, story CB-32): a staged course, each position played out against our
// own engine, and the player's own endgame mistakes matched to lessons.
//
// Rules of a position (what counts as success): rules.js. The course: curriculum.js and
// site/data/endgames/lessons.json. Progress: progress.js. The player's own mistakes: own.js.
// The engine is the WebAssembly build, at a fixed number of positions per move (never a clock).

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { durationMs } from '../board/motion.js';
import { PRODUCT_NAME } from '../app/config.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { loadEngine } from '../play/engine.js';
import { curriculum, allLessons, findLesson, nextLesson, positionIds } from './curriculum.js';
import { Progress, browserStorage } from './progress.js';
import { movesKeeping } from './kpk.js';
import { startAttempt, judge, goalSentence, goalLabel, isSlip, scoreOf, sideOf } from './rules.js';
import { ownEndgames, sampleItems, squares } from './own.js';

const $ = (sel) => document.querySelector(sel);
const SIDE = { w: 'White', b: 'Black', white: 'White', black: 'Black' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const params = new URLSearchParams(location.search);
const lessons = allLessons();
const progress = new Progress(browserStorage(), positionIds());
const NODES = curriculum?.engine?.nodes ?? 50000; // the opponent: positions per move
const HINT_NODES = curriculum?.engine?.hintNodes ?? 200000; // hints and the check for a wrong try
const stored = readResults();

// ------------------------------------------------------------------ state

const S = {
  mode: 'lesson', // lesson | own
  lesson: null,
  index: 0, // position within the lesson
  own: null, // the own item being practised
  ownList: [],
  board: null,
  marks: null,
  engine: null, // {analyse} once loaded
  engineState: 'loading', // loading | ready | missing | failed
  attempt: null,
  busy: true,
  over: null, // the verdict that ended the attempt
  token: 0, // bumped when the position changes, so late answers do nothing
  slipped: false,
  slips: 0,
  hinted: 0,
  pre: null, // the engine's answer for the position the player is thinking about
  tries: 0, // wrong moves in an own position
  stageId: null,
};
window.eg = S; // for the browser checks
/** Make a move as the player would (the board's own API reports its moves as `api`, which the page ignores). */
S.userMove = (uci) => {
  const m = S.board.move(uci.slice(0, 2), uci.slice(2, 4), uci[4]);
  return m ? onMove(m, { source: 'user' }) : null;
};

const reduce = () => durationMs('--dur-move') === 0;
const beat = (ms) => (reduce() ? Math.min(ms, 120) : ms);
function later(ms, fn) {
  const token = S.token;
  setTimeout(() => { if (token === S.token) fn(); }, ms);
}

const split = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
function sanOf(fen, uci) {
  try { return new Chess(fen).move(split(uci)).san; } catch { return uci; }
}
const mineOf = (r) => scoreOf(r); // from the side to move

// ------------------------------------------------------------------ status

function say(head, sub = '', tone = '') {
  $('#status-head').textContent = head;
  $('#status-sub').textContent = sub;
  $('#status').dataset.tone = tone;
}

function setActions({ hint = true, back = false, restart = true, next = null }) {
  $('#btn-hint').hidden = !hint;
  $('#btn-back').hidden = !back;
  $('#btn-restart').hidden = !restart;
  const n = $('#btn-next');
  n.hidden = !next;
  if (next) { n.textContent = next.label; n.dataset.go = next.go; }
}

function setTurn(color, text) {
  $('#turn-chip').dataset.side = color === 'b' || color === 'black' ? 'black' : 'white';
  $('#turn-text').textContent = text;
}

// ------------------------------------------------------------------ the course

function stageProgress(stage) {
  const positions = stage.lessons.flatMap((l) => l.positions);
  return progress.count(positions);
}

function renderCourse() {
  const list = $('#stages');
  list.replaceChildren();
  curriculum.stages.forEach((stage, i) => {
    const li = el('li');
    const b = el('button', 'eg-stage-btn');
    b.type = 'button';
    b.dataset.stage = stage.id;
    const c = stageProgress(stage);
    const on = stage.id === S.stageId;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', `Stage ${i + 1}, ${stage.title}, ${c.done} of ${c.total} positions done`);
    b.append(el('span', 'eg-stage-n t-mono', String(i + 1)), el('span', 'eg-stage-name', stage.title), el('span', 'eg-stage-c t-mono', `${c.done}/${c.total}`));
    const fill = el('span', 'eg-stage-bar');
    fill.style.setProperty('--p', c.total ? String(c.done / c.total) : '0');
    b.append(fill);
    b.addEventListener('click', () => { S.stageId = stage.id; openLesson(stage.lessons[0].id, 0); });
    li.append(b);
    list.append(li);
  });

  const box = $('#lessons');
  box.replaceChildren();
  const stage = curriculum.stages.find((s) => s.id === S.stageId);
  if (!stage) return;
  // The stage's one-line summary is the group's tooltip and is read out; the lesson names say the rest.
  box.append(el('p', 'eg-blurb sr-only', stage.blurb));
  box.title = stage.blurb;
  const row = el('div', 'eg-chips');
  for (const l of stage.lessons) {
    const b = el('button', 'eg-lesson-btn');
    b.type = 'button';
    b.dataset.lesson = l.id;
    const done = progress.lessonDone(l);
    const c = progress.count(l.positions);
    b.setAttribute('aria-pressed', String(S.mode === 'lesson' && S.lesson?.id === l.id));
    b.setAttribute('aria-label', `${l.title}, ${c.done} of ${c.total} positions done`);
    b.append(el('span', 'eg-lesson-name', l.title), el('span', `eg-tick${done ? ' is-done' : ''}`, done ? 'Done' : `${c.done}/${c.total}`));
    b.addEventListener('click', () => openLesson(l.id, firstUnsolved(l)));
    row.append(b);
  }
  box.append(row);
}

const firstUnsolved = (l) => Math.max(0, l.positions.findIndex((p) => !progress.isSolved(p.id)));

function renderPositions() {
  const box = $('#positions');
  box.replaceChildren();
  S.lesson.positions.forEach((p, i) => {
    const b = el('button', 'eg-pos-btn');
    b.type = 'button';
    b.dataset.pos = String(i);
    b.setAttribute('aria-pressed', String(S.mode === 'lesson' && i === S.index));
    const solved = progress.isSolved(p.id);
    b.setAttribute('aria-label', `Position ${i + 1}, ${p.title}${solved ? ', solved' : ''}`);
    b.append(el('span', 'eg-pos-n t-mono', String(i + 1)), el('span', 'eg-pos-title', p.title));
    if (solved) b.append(el('span', 'eg-pos-ok', 'Solved'));
    b.addEventListener('click', () => { if (i !== S.index || S.mode !== 'lesson') startPosition(i); });
    box.append(b);
  });
}

function renderLessonText() {
  const l = S.lesson;
  // The stage is the one marked in the course list beside the board; the panel says only the time.
  $('#tags').replaceChildren(el('span', 'tag t-num', `${l.minutes} min`));
  $('#lesson-title').textContent = l.title;
  $('#idea').textContent = l.idea;
  $('#text').replaceChildren(...l.text.map((t) => el('p', '', t)));
  $('#text-box').hidden = false;
  $('#positions').hidden = false;
  $('#goal').hidden = false;
}

function updateSavedNote() {
  const n = $('#saved-note');
  n.hidden = progress.saved;
  n.textContent = progress.saved ? '' : 'This browser would not let the page save your progress, so it will be forgotten when you leave.';
}

// ------------------------------------------------------------------ opening things

function openLesson(id, index = 0) {
  const lesson = findLesson(id);
  if (!lesson) return;
  S.mode = 'lesson';
  S.lesson = lesson;
  S.stageId = lesson.stage.id;
  $('#stage').hidden = false;
  renderCourse();
  renderLessonText();
  startPosition(Math.min(Math.max(index, 0), lesson.positions.length - 1));
}

function url() {
  const q = new URLSearchParams(location.search);
  for (const k of ['lesson', 'pos', 'own']) q.delete(k);
  if (S.mode === 'own') q.set('own', S.own.id);
  else { q.set('lesson', S.lesson.id); q.set('pos', String(S.index + 1)); }
  return `${location.pathname}?${q}`;
}

function startPosition(i) {
  S.mode = 'lesson';
  S.index = i;
  const pos = S.lesson.positions[i];
  S.token += 1;
  S.over = null;
  S.slipped = false;
  S.slips = 0;
  S.hinted = 0;
  S.pre = null;
  S.attempt = startAttempt(pos);
  S.busy = true;
  const side = sideOf(pos.fen);
  S.marks.clear({ fade: false });
  S.board.cancelInteraction();
  S.board.setOrientation(side === 'w' ? 'white' : 'black');
  S.board.setPosition(pos.fen, { animate: false });
  S.board.setMovableColor('none');
  S.board.el.setAttribute('aria-label', `Endgame board, you are ${SIDE[side]}. ${pos.title}.`);
  renderCourse();
  renderPositions();
  $('#goal-chip').textContent = goalLabel(pos.goal);
  $('#goal-chip').className = `tag ${pos.goal === 'draw' ? 'tag--warning' : 'tag--success'}`;
  // The chip already says win or draw; the sentence says how.
  const goal = goalSentence(pos).replace(/^(Win|Draw|Hold the draw): /i, '');
  $('#goal-text').textContent = goal.charAt(0).toUpperCase() + goal.slice(1);
  renderCount();
  $('#panel').dataset.mode = 'lesson';
  setActions({ hint: true, back: false, restart: true });
  $('#btn-hint').disabled = false;
  setTurn(side, `You are ${SIDE[side]}`);
  updateSavedNote();
  history.replaceState(null, '', url());
  if (S.engineState === 'ready') {
    say(pos.title, 'Your move.', '');
    ready();
  } else if (S.engineState === 'loading') {
    say(pos.title, 'Loading the engine.', '');
  } else {
    unavailable();
  }
}

function renderCount() {
  const a = S.attempt;
  if (!a) { $('#goal-count').textContent = ''; return; }
  const used = Math.min(a.played, a.moves);
  $('#goal-count').textContent = `${used} / ${a.moves} moves`;
  $('#goal-count').setAttribute('aria-label', `Your moves: ${used} of ${a.moves}`);
}

function unavailable() {
  S.busy = true;
  S.board.setMovableColor('none');
  const failed = S.engineState === 'failed';
  say(failed ? 'The engine did not start.' : 'The engine is not available here.',
    failed ? 'Reading still works, but there is no one to play against. Reload the page to try again.'
      : 'This page plays against the engine in your browser, and its files have not been built on this site. You can still read the lessons and look at the positions.', 'wrong');
  $('#btn-hint').disabled = true;
}

function ready() {
  S.busy = false;
  S.board.setMovableColor(S.attempt.me === 'w' ? 'white' : 'black');
  preSearch();
}

/** Ask the engine about the position the player is thinking about, in the background. */
function preSearch() {
  if (S.engineState !== 'ready') return;
  const token = S.token;
  const fen = S.board.fen();
  S.pre = { fen, promise: S.engine.analyse({ fen, nodes: HINT_NODES }).then((r) => ({ fen, uci: r.bestmove, mine: mineOf(r), r })).catch(() => null) };
  S.pre.promise.then((v) => { if (token === S.token && S.pre && S.pre.fen === fen) S.pre.value = v; });
}

// ------------------------------------------------------------------ playing

async function onMove(m, { source }) {
  if (source !== 'user' || S.busy || S.over) return;
  if (S.mode === 'own') return onOwnMove(m);
  const a = S.attempt;
  const token = S.token;
  a.played += 1;
  S.busy = true;
  S.board.setMovableColor('none');
  renderCount();
  setActions({ hint: true, back: true, restart: true });
  let verdict = judge(S.board.chess, a);
  if (verdict.state !== 'playing') return finish(verdict);

  say('Your opponent is thinking.', '', '');
  const before = S.pre ? await S.pre.promise : null;
  let reply;
  try { reply = await S.engine.analyse({ fen: S.board.fen(), nodes: NODES }); } catch { reply = null; }
  if (token !== S.token) return;
  if (!reply || reply.bestmove === '0000') { S.engineState = 'failed'; return unavailable(); }

  const wasSlip = before && isSlip(before.mine, -mineOf(reply));
  if (wasSlip) { S.slipped = true; S.slips += 1; }
  await pause(beat(260));
  if (token !== S.token) return;
  const r = split(reply.bestmove);
  S.board.move(r.from, r.to, r.promotion);
  verdict = judge(S.board.chess, a);
  if (verdict.state !== 'playing') return finish(verdict, { slip: wasSlip });

  const left = a.moves - a.played;
  if (wasSlip) {
    say('That gave something away.', 'The engine sees a better move than yours. Take it back and look again, or play on.', 'wrong');
  } else {
    say('Your move.', left <= 3 ? `${left} ${left === 1 ? 'move' : 'moves'} left.` : '', '');
  }
  later(0, () => { if (S.board.el.matches(':focus-within')) S.board.el.focus({ preventScroll: true }); });
  ready();
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function finish(verdict, { slip = false } = {}) {
  S.over = verdict;
  S.busy = true;
  S.board.setMovableColor('none');
  const pos = S.lesson.positions[S.index];
  if (verdict.state === 'success') {
    const first = progress.solve(pos.id);
    renderCourse();
    renderPositions();
    updateSavedNote();
    const more = S.index < S.lesson.positions.length - 1;
    const nl = nextLesson(S.lesson.id);
    const next = more ? { label: 'Next position', go: 'pos' } : nl ? { label: `Next lesson: ${nl.title}`, go: 'lesson' } : null;
    say('Done.', `${verdict.why}${first ? '' : ' Solved before.'}`, 'solved');
    setActions({ hint: false, back: false, restart: true, next });
    setTurn(S.attempt.me, 'Goal reached');
    later(60, () => (next ? $('#btn-next') : $('#btn-restart')).focus({ preventScroll: true }));
  } else {
    say('Not this time.', `${verdict.why} Take back a move, or start again.`, 'wrong');
    setActions({ hint: true, back: true, restart: true });
    S.slipped = true;
    setTurn(S.attempt.me, 'Try again');
    later(60, () => $('#btn-restart').focus({ preventScroll: true }));
  }
  void slip;
}

function onNext() {
  const go = $('#btn-next').dataset.go;
  if (S.mode === 'own') return nextOwn();
  if (go === 'pos') startPosition(S.index + 1);
  else { const nl = nextLesson(S.lesson.id); if (nl) openLesson(nl.id, firstUnsolved(nl)); }
}

function onRestart() {
  if (S.mode === 'own') return startOwn(S.own);
  startPosition(S.index);
}

/** Take back the player's last move, and the reply to it when there is one. */
function onBack() {
  if (S.mode === 'own') return;
  const chess = S.board.chess;
  const me = S.attempt.me;
  if (!chess.history().length || S.busy && !S.over) return;
  S.token += 1; // forget any search still running
  S.marks.clear({ fade: false });
  // Undo the opponent's reply first, if the last move was theirs.
  let last = chess.history({ verbose: true }).at(-1);
  if (last && last.color !== me) { S.board.undo(); last = chess.history({ verbose: true }).at(-1); }
  if (last && last.color === me) S.board.undo();
  S.attempt.played = chess.history({ verbose: true }).filter((m) => m.color === me).length;
  S.over = null;
  renderCount();
  setActions({ hint: true, back: chess.history().length > 0, restart: true });
  say('Taken back.', 'Look again. The hint can show the engine\u2019s move.', '');
  setTurn(me, `You are ${SIDE[me]}`);
  ready();
}

async function onHint() {
  if (S.mode === 'own') return onOwnHint();
  const pos = S.lesson.positions[S.index];
  S.marks.clear({ fade: false });
  S.hinted += 1;
  if (!S.slipped || S.engineState !== 'ready' || S.busy) {
    say('A thought.', pos.hint + (S.engineState === 'ready' && !S.slipped ? ' If you slip, the hint will show the engine\u2019s move.' : ''), 'hint');
    return;
  }
  // After a wrong try: the engine's move for the position on the board.
  const token = S.token;
  const fen = S.board.fen();
  $('#btn-hint').disabled = true;
  const best = S.pre && S.pre.fen === fen && S.pre.value ? S.pre.value
    : await S.engine.analyse({ fen, nodes: HINT_NODES }).then((r) => ({ fen, uci: r.bestmove, mine: mineOf(r) })).catch(() => null);
  if (token !== S.token) return;
  $('#btn-hint').disabled = false;
  if (!best || best.uci === '0000') { say('No hint here.', 'There is no move to show.', 'hint'); return; }
  let uci = best.uci;
  let who = 'The engine\u2019s move.';
  // King and pawn against king: show a move that keeps the exact result, the engine's own when it does.
  const exact = S.attempt.start.exact;
  if (exact && S.board.chess.turn() === S.attempt.me) {
    const keep = movesKeeping(S.board.chess, exact)
      .map((k) => k.from + k.to + (k.promotion || ''));
    if (keep.length && !keep.includes(uci)) { uci = keep[0]; who = 'A move that keeps the result.'; }
  }
  const m = split(uci);
  S.marks.add({ from: m.from, to: m.to, color: 'green' });
  say(who, `${sanOf(fen, uci)} is shown on the board.`, 'hint');
}

// ------------------------------------------------------------------ own mistakes

function startOwn(item) {
  S.mode = 'own';
  S.own = item;
  S.token += 1;
  S.over = null;
  S.tries = 0;
  S.hinted = 0;
  S.slipped = false;
  S.busy = true;
  S.attempt = null;
  S.lesson = item.lesson ? findLesson(item.lesson) : S.lesson || lessons[0];
  $('#stage').hidden = false;
  S.marks.clear({ fade: false });
  S.board.cancelInteraction();
  const side = item.color === 'black' || sideOf(item.fen) === 'b' ? 'black' : 'white';
  S.board.setOrientation(side);
  S.board.setPosition(item.fen, { animate: false });
  S.board.el.setAttribute('aria-label', `Endgame board from your game, you are ${SIDE[side]}.`);
  $('#panel').dataset.mode = 'own';
  const lesson = item.lesson ? findLesson(item.lesson) : null;
  $('#tags').replaceChildren(
    el('span', 'tag tag--accent', item.sample ? 'Sample position' : 'From your games'),
    el('span', 'tag t-mono', item.gameNo ? `Game ${item.gameNo} \u00b7 move ${item.moveNumber}` : `Move ${item.moveNumber}`),
  );
  $('#lesson-title').textContent = 'Find the engine\u2019s move';
  $('#idea').textContent = item.what;
  $('#text-box').hidden = true;
  $('#positions').hidden = true;
  $('#goal').hidden = true;
  setTurn(side, `You are ${SIDE[side]}`);
  say(`Find the better move for ${SIDE[side]}`, 'In the game a different move was played here. The engine prefers another.', '');
  setActions({ hint: true, back: false, restart: true });
  $('#btn-hint').disabled = false;
  S.board.setMovableColor(side);
  S.busy = false;
  void lesson;
  history.replaceState(null, '', url());
  renderCourse();
}

function onOwnMove(m) {
  const item = S.own;
  const uci = m.from + m.to + (m.promotion || '');
  S.busy = true;
  S.board.setMovableColor('none');
  if (uci === item.best) {
    S.over = { state: 'success' };
    S.marks.clear({ fade: false });
    const best = split(item.best);
    S.marks.add({ from: best.from, to: best.to, color: 'green' });
    const played = split(item.played);
    if (item.played !== item.best) later(60, () => S.marks.add({ from: played.from, to: played.to, color: 'red' }));
    const bestSan = sanOf(item.fen, item.best);
    say('That is the engine\u2019s move.', `In your game you played ${item.playedSan}${S.tries ? '' : '. You found the better one first time'}.`, 'solved');
    const lesson = item.lesson ? findLesson(item.lesson) : null;
    setActions({ hint: false, back: false, restart: true, next: S.ownList.length > 1 ? { label: 'Next from your games', go: 'own' } : null });
    if (lesson) addLessonLink(lesson);
    void bestSan;
    return;
  }
  S.tries += 1;
  say(S.tries === 1 ? 'Not that one.' : 'Still not it.', S.tries === 1 ? 'The engine prefers a different move here. Take another look.' : 'A hint is one tap away.', 'wrong');
  later(beat(650), () => {
    S.board.undo();
    S.busy = false;
    S.board.setMovableColor(item.color === 'black' ? 'black' : 'white');
  });
}

function addLessonLink(lesson) {
  const sub = $('#status-sub');
  sub.append(' ');
  const a = el('a', 'eg-link', `Practise this idea: ${lesson.title}`);
  a.href = `endgames.html?lesson=${encodeURIComponent(lesson.id)}`;
  a.addEventListener('click', (e) => { e.preventDefault(); openLesson(lesson.id, firstUnsolved(lesson)); window.scrollTo({ top: 0, behavior: reduce() ? 'auto' : 'smooth' }); });
  sub.append(a);
}

function onOwnHint() {
  const item = S.own;
  const m = split(item.best);
  S.hinted += 1;
  S.marks.clear({ fade: false });
  if (S.hinted === 1) {
    S.marks.add({ square: m.from, color: 'green' });
    say('Look at this piece.', 'The ring shows which piece moves. Press Hint again to see where.', 'hint');
  } else {
    S.marks.add({ from: m.from, to: m.to, color: 'green' });
    say('The move is on the board.', `${sanOf(item.fen, item.best)}. Play it, or start again.`, 'hint');
    $('#btn-hint').disabled = true;
  }
}

function nextOwn() {
  const i = S.ownList.findIndex((x) => x.id === S.own.id);
  startOwn(S.ownList[(i + 1) % S.ownList.length]);
}

// ------------------------------------------------------------------ from your games

async function renderOwn() {
  const real = stored.state === 'real';
  let items = real ? ownEndgames(stored.results, { lessonIds: lessons.map((l) => l.id) }) : [];
  let note;
  if (real) {
    note = sourceNote(stored, { what: 'these endgame moves', sampleNote: '' });
    if (!items.length) note += ' None of the moves flagged in them was in an ending.';
  } else {
    try {
      const res = await fetch(new URL('../../data/endgames/sample-own.json', import.meta.url));
      items = sampleItems(res.ok ? await res.json() : null, lessons.map((l) => l.id));
    } catch { items = []; }
    note = stored.state === 'corrupt'
      ? 'Your saved results could not be read, so this shows sample positions. Analyse your games again on the start page to use your own.'
      : 'Sample positions, made up for the design. Analyse your games on the start page to see your own endgame mistakes here.';
  }
  S.ownList = items;
  $('#own-note').textContent = note;
  const box = $('#own-list');
  box.replaceChildren();
  if (!items.length) {
    box.append(el('p', 'eg-own-empty', real ? 'No endgame mistakes to show. That is good news; the course above is still worth the time.' : 'Nothing to show yet.'));
    return;
  }
  const groups = [];
  for (const l of lessons) {
    const mine = items.filter((it) => it.lesson === l.id);
    if (mine.length) groups.push({ title: l.title, lesson: l, items: mine });
  }
  const general = items.filter((it) => !it.lesson);
  if (general.length) groups.push({ title: 'General endgame practice', lesson: null, items: general });
  for (const g of groups) {
    const section = el('section', 'eg-group');
    const head = el('div', 'eg-group-head');
    head.append(el('h3', 'eg-group-title', g.title), el('span', 'tag t-mono', String(g.items.length)));
    if (g.lesson) {
      const a = el('a', 'eg-link', 'Open the lesson');
      a.href = `endgames.html?lesson=${encodeURIComponent(g.lesson.id)}`;
      a.addEventListener('click', (e) => { e.preventDefault(); openLesson(g.lesson.id, firstUnsolved(g.lesson)); window.scrollTo({ top: 0, behavior: reduce() ? 'auto' : 'smooth' }); });
      head.append(a);
    }
    section.append(head);
    const ul = el('ul', 'eg-items');
    for (const it of g.items) {
      const li = el('li', 'eg-item');
      const info = el('div', 'eg-item-info');
      info.append(el('p', 'eg-item-head', `${it.gameNo ? `Game ${it.gameNo}` : 'Sample'} \u00b7 move ${it.moveNumber}, ${SIDE[it.color]}`));
      const line = el('p', 'eg-item-line');
      line.append('You played ', el('span', 'san', it.playedSan), '; the engine preferred ', el('span', 'san', it.bestSan || sanOf(it.fen, it.best)), '.');
      info.append(line, el('p', 'eg-item-what', it.what));
      const b = el('button', 'btn');
      b.type = 'button';
      b.textContent = 'Try it';
      b.dataset.own = it.id;
      b.setAttribute('aria-label', `Try it: game ${it.gameNo ?? 'sample'}, move ${it.moveNumber}`);
      b.addEventListener('click', () => { startOwn(it); $('#board').scrollIntoView({ block: 'center', behavior: reduce() ? 'auto' : 'smooth' }); });
      li.append(info, b);
      ul.append(li);
    }
    section.append(ul);
    box.append(section);
  }
}

// ------------------------------------------------------------------ start

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
document.title = `${document.title} \u00b7 ${PRODUCT_NAME}`;
$('#btn-hint').addEventListener('click', onHint);
$('#btn-back').addEventListener('click', onBack);
$('#btn-restart').addEventListener('click', onRestart);
$('#btn-next').addEventListener('click', onNext);

if (!curriculum) {
  $('#course').hidden = true;
  $('#own').hidden = true;
  const msg = el('section', 'eg-empty card');
  msg.append(el('p', 'eg-empty-head', 'The endgame course could not be loaded.'),
    el('p', 'eg-empty-sub', 'This page reads its lessons from a file, which browsers only allow over http. Serve the site folder (python -m http.server -d site 8000) and open the page from there.'));
  $('#main').append(msg);
} else {
  S.board = new Board($('#board'), { movableColor: 'none', onMove });
  S.marks = createMarks(S.board);
  const wanted = params.get('lesson');
  S.stageId = (findLesson(wanted) || lessons[0]).stage.id;
  const own = params.get('own');
  renderCourse();
  await renderOwn();
  const ownItem = own ? S.ownList.find((x) => x.id === own) : null;
  if (ownItem) startOwn(ownItem);
  else {
    const lesson = findLesson(wanted) || lessons[0];
    openLesson(lesson.id, params.has('pos') ? Number.parseInt(params.get('pos'), 10) - 1 || 0 : firstUnsolved(lesson));
  }
  // The engine loads after the page is up: reading never waits for it.
  try {
    S.engine = await loadEngine();
    S.engineState = 'ready';
  } catch (e) {
    S.engineState = e && e.code === 'missing' ? 'missing' : 'failed';
  }
  if (S.mode === 'lesson' && !S.over && S.attempt) {
    if (S.engineState === 'ready') { say(S.lesson.positions[S.index].title, 'Your move.', ''); ready(); } else unavailable();
  } else if (S.mode === 'own' && S.engineState !== 'ready') {
    // own positions need no engine: the answer is stored
  }
}
