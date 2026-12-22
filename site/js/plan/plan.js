// The plan page (#288; the learning path before that was #244, the plan #216).
//
// Builds the path from the player's stored results (else the sample report) and
// the three course summaries, then shows one thing to do: the "Today" card with
// the next exercise, its position and one button, and the path as a vertical
// timeline of steps with the current one open. Every exercise link carries
// ?from=plan&step=&item= and the route (route.js) is saved so an exercise page
// can lead on to the next one (handoff.js). The ticks and the (closed) pace are
// kept in the browser; when the player comes back from an exercise the plan
// re-reads them. A tick redraws the list and puts the keyboard focus back on the
// same control.

import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import { sample } from '../report/results.js';
import { OPENING_SET } from '../report/names.js';
import { repairFor } from '../report/mistakes.js';
import { EARLY_GAMES, GAPS, UNITS } from '../report/copy.js';
import { Board } from '../board/board.js';
import { RESCAN } from './copy.js';
import { SAMPLE_GAMES } from '../replay/sample.js';
import { browserStorage } from './progress.js';
import { readResultsSoon, sourceNote } from './stored.js';
import { PACE_LIMITS, buildPath, loadSummaries, doneSet, newerResults } from './path.js';
import { planSteps, nextExercise } from './steps.js';
import { createPathStore } from './pathstore.js';
import { withPlan, writeRoute } from './route.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const ICONS = {
  replay: '<path d="M4 10a6 6 0 1 0 2-4.5"/><path d="M4 3.5v3h3"/>',
  puzzles: '<rect x="3.5" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="11" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="3.5" y="11" width="5.5" height="5.5" rx="1"/><path d="M11 13.75h5.5M13.75 11v5.5"/>',
  play: '<path d="M6.5 4.5l9 5.5-9 5.5z"/>',
  // A page with a line under it: a lesson.
  lesson: '<path d="M5 3.5h7l3 3v10H5z"/><path d="M8 11h4M8 14h4"/>',
};
const icon = (kind) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[kind] || ICONS.lesson}</svg>`;
const ARROW = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9.5M8.5 4l4 4-4 4"/></svg>';
const CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

const niceShort = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

// --------------------------------------------------------------------- state

// The player's own results when the start page stored them, else the sample.
const stored = await readResultsSoon();
const real = stored.state === 'real';
const results = real ? stored.results : null;
const report = real ? results.report : sample();
// One key per player, so a new analysis keeps the finished steps.
const storage = browserStorage();
const storeKey = `${STORAGE_PREFIX}path-${report.player.site || 'sample'}-${report.player.username}`;
let store = createPathStore(storage, storeKey);
const ticked = () => store.ticked();
const localStore = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();

// A path built on older results is rebuilt on the newer ones; the ticks stay.
if (real) {
  const newer = newerResults(store.snapshot, results);
  const snapshot = { savedAt: results.savedAt || '', games: report.games.analysed };
  if (newer) store.setSnapshot(snapshot, { games: newer.games });
  else if (!store.snapshot) store.setSnapshot(snapshot);
}

// Stubs and real modules alike: a missing file rejects and the stage says "coming soon".
const summaries = await loadSummaries(results, {
  openings: () => import('../openings/summary.js'),
  middlegame: () => import('../middlegame/summary.js'),
  endgames: () => import('../endgames/summary.js'),
});

const repair = real ? await repairFor(report.positions, results.games) : null;

const MAX_PIPS = 8;
let path = null;
let done = new Set();
let steps = [];
let nextBoard = null;
const userOpen = new Map();
let announce = '';

function rebuild() {
  path = buildPath({ report, results, summaries, pace: store.pace, gameBase: real ? 1 : 0, repair });
  replan();
}

function replan() {
  done = doneSet(path, ticked(), localStore);
  steps = planSteps(path, done, { sampleGames: real ? null : SAMPLE_GAMES, games: results?.games || [], positions: report.positions });
  // The exercise links carry where they were opened from, so the page can lead back.
  for (const st of steps) for (const it of st.items) it.href = withPlan(it.href, st.id, it.id);
}

/** Save the order of the exercises for the exercise pages (handoff.js). */
function saveRoute() {
  writeRoute(storage, {
    key: storeKey,
    items: steps.filter((s) => !s.soon).flatMap((s) => s.items.map((x) => ({ step: s.id, id: x.id, title: x.title, href: x.href, label: x.open, done: x.done }))),
  });
}

// ------------------------------------------------------------------- pieces

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** One exercise inside a step: a tick, what it is, what it asks, and a link that opens it. */
function row(item, { fid = item.id, focus = '' } = {}) {
  const li = el('li', 'sess');
  li.dataset.id = item.id;
  li.classList.toggle('is-done', item.done);

  const label = el('label', 'tick');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = item.done;
  box.dataset.fid = fid;
  box.addEventListener('change', () => toggle(item, box.checked));
  const mark = el('span', 'tick-box');
  mark.innerHTML = CHECK;
  mark.setAttribute('aria-hidden', 'true');
  label.append(box, mark, el('span', 'sr-only', `Done: ${item.title}`));

  const text = el('div', 'sess-text');
  const top = el('p', 'sess-top');
  const kind = el('span', `kind kind--${item.kind}`);
  kind.innerHTML = icon(item.kind);
  // One line: the lesson in full, and as much of the game as there is room for.
  // A course lesson has its own title, which may wrap as before.
  const gapItem = item.kind === 'replay' || item.kind === 'puzzles' || item.kind === 'play';
  const name = el('span', `sess-title${gapItem ? ' sess-title--name' : ''}`, item.lesson);
  if (gapItem) name.title = item.title;
  if (item.game) name.append(el('span', 'sr-only', ', '), el('span', 'sess-game', item.game));
  top.append(kind, name);
  text.append(top);
  const detail = item.detail || '';
  // The step's focus is already said once, on the "Today" card: a row does not repeat it.
  if (detail && detail !== focus) text.append(el('p', 'sess-detail', cap(detail)));

  // An icon button: the row already says what the exercise is; the tooltip says what opens.
  const open = el('a', 'btn btn--icon sess-open');
  open.href = item.href;
  open.innerHTML = ARROW;
  open.setAttribute('aria-label', `${item.open}: ${item.title}`);
  open.title = item.open;
  li.append(label, text, open);
  return li;
}

/**
 * What a step holds. A gap step shows it as the exercise icons with a count each (the same icons
 * as its rows), with the words for screen readers; a course step says it in a few words.
 */
function contentsLine(st) {
  const line = el('span', 'pstep-contents', cap(st.contents));
  if (st.kind !== 'gap') return line;
  line.replaceChildren(el('span', 'sr-only', cap(st.contents)));
  const kinds = [...new Set(st.items.map((x) => x.kind))];
  for (const k of kinds) {
    const chip = el('span', 'pstep-chip');
    chip.setAttribute('aria-hidden', 'true');
    chip.title = st.contents;
    const ic = el('span', `kind kind--${k}`);
    ic.innerHTML = icon(k);
    chip.append(ic, el('span', 't-num', String(st.items.filter((x) => x.kind === k).length)));
    line.append(chip);
  }
  return line;
}

function stepItem(st, current) {
  const li = el('li', `pstep pstep--${st.state}${current ? ' is-current' : ''}`);
  li.id = st.id;
  const det = el('details', 'pstep-box');
  det.dataset.step = st.id;
  det.open = userOpen.has(st.id) ? userOpen.get(st.id) : current;
  if (st.state === 'soon') det.open = false;

  const sum = el('summary', 'pstep-head');
  sum.dataset.fid = `step:${st.id}`;
  // Only the player's own click counts as a choice; until then the step to do now is the open one.
  sum.addEventListener('click', () => userOpen.set(st.id, !det.open));
  const num = el('span', 'pstep-n t-num');
  num.setAttribute('aria-hidden', 'true');
  if (st.state === 'done') num.innerHTML = CHECK; else num.textContent = String(st.n);
  const text = el('span', 'pstep-text');
  const title = el('span', 'pstep-title', st.title);
  text.append(title);
  if (st.contents) text.append(contentsLine(st));
  sum.append(num, text);
  if (st.state !== 'soon') {
    const prog = el('span', 'pstep-prog');
    const pips = el('span', 'pips');
    pips.setAttribute('aria-hidden', 'true');
    // Past eight exercises the dashes would crowd the summary: the count alone says it.
    if (st.items.length <= MAX_PIPS) pips.append(...st.items.map((x) => el('i', x.done ? 'on' : '')));
    // With the dashes showing, the count is for screen readers; past eight it is shown instead.
    const count = el('span', `pstep-count t-num${st.items.length <= MAX_PIPS ? ' sr-only' : ''}`, `${st.done} of ${st.total}`);
    prog.append(pips, count);
    sum.append(prog);
  }
  det.append(sum);

  const body = el('div', 'pstep-body');
  // Why this step is here: behind the "?", so the open step shows its exercises first.
  const why = [];
  if (st.headline) why.push(cap(st.headline) + '.');
  if (st.because) why.push(cap(st.because) + '.');
  if (st.kind === 'gap') {
    const g = path.stages[0].gaps.find((x) => x.type === st.id);
    why.push(`${UNITS[GAPS[g.type]?.unit ?? 'games'].yours(g.games, g.measured)}.`); // the opening step is no gap
  }
  if (why.length) {
    const line = el('div', 'pstep-why has-help');
    const d = el('details', 'help');
    const q = el('summary', '', '?');
    q.setAttribute('aria-label', `Why this step: ${st.title}`);
    q.title = 'Why this step';
    const box = el('div', 'help-body');
    box.append(...why.map((t) => el('p', 'pstep-because', t)));
    d.append(q, box);
    line.append(el('span', 'pstep-why-label', 'Why'), d);
    body.append(line);
  }
  const ol = el('ol', 'sess-list');
  ol.setAttribute('role', 'list');
  ol.append(...st.items.map((x) => row(x, { focus: st.focus })));
  body.append(ol);
  if (st.state !== 'soon') det.append(body);
  li.append(det);
  return li;
}

// The one exercise to do now: its position, what it asks, and a button that opens it.
function nextCard(next) {
  const body = $('#next-body');
  nextBoard?.destroy();
  nextBoard = null;
  body.replaceChildren();
  body.className = `next-in${next && next.fen ? ' has-board' : ''}`;
  if (!next) {
    body.append(el('p', 't-overline', 'Today'));
    const h = el('h2', 'next-title', steps.length ? 'Every exercise is done.' : 'Nothing to do yet.');
    h.id = 'next-title';
    body.append(h, el('p', 'next-why', 'The last step is to analyse your newest games and compare them with this report.'));
    const actions = el('div', 'next-actions');
    const a = el('a', 'btn btn--primary btn--lg', 'Go to the re-scan');
    a.href = '#rescan';
    a.addEventListener('click', () => { $('#more').open = true; });
    actions.append(a);
    body.append(actions);
    return;
  }
  const { item } = next;
  if (next.fen) {
    const frame = el('div', 'next-board');
    const b = el('div');
    frame.append(b);
    body.append(frame);
    nextBoard = new Board(b, { fen: next.fen, orientation: next.orientation, movableColor: 'none', coordinates: false });
    b.inert = true;
    b.removeAttribute('tabindex');
    b.setAttribute('aria-label', `The position: ${next.orientation} to move`);
    b.setAttribute('role', 'img');
  }
  const text = el('div', 'next-text');
  text.append(el('p', 't-overline', 'Today'));
  const h = el('h2', 'next-title', item.lesson);
  h.id = 'next-title';
  text.append(h);
  if (item.game) text.append(el('p', 'next-game', item.game));
  text.append(el('p', 'next-why', next.why));
  text.append(el('p', 'next-meta t-num', `${item.minutes} min`)); // the step is the one open on the right
  const actions = el('div', 'next-actions');
  const go = el('a', 'btn btn--primary btn--lg');
  go.href = item.href;
  go.dataset.fid = 'next-go';
  go.innerHTML = `${next.label} ${ARROW}`;
  actions.append(go);
  text.append(actions);
  body.append(text);
}

// ------------------------------------------------------------- live updates

function refresh() {
  const focused = document.activeElement?.dataset?.fid;
  const all = steps.flatMap((s) => s.items);
  const total = all.length;
  const doneN = all.filter((x) => x.done).length;
  const next = nextExercise(steps);

  $('#progress-done').textContent = String(doneN);
  $('#progress-of').textContent = `of ${total} done`;
  $('#progress-fill').style.transform = `scaleX(${total ? doneN / total : 0})`;
  $('#progress').dataset.complete = String(total > 0 && doneN === total);

  const { perWeek, minutes } = store.pace;
  $('#pace-now').textContent = `Now ${perWeek} sessions a week, ${minutes} minutes each.`;
  $('#pace-sum').textContent = `${plural(path.sessions.length, 'session', 'sessions')} over about ${plural(path.weeks.length, 'week', 'weeks')}.`;

  $('#step-list').replaceChildren(...steps.map((s) => stepItem(s, !!next && next.step.id === s.id)));
  nextCard(next);
  saveRoute();
  $('#reset').hidden = doneN === 0;
  $('#keep-note').textContent = store.saved ? '' : 'Ticks cannot be kept in this browser, so they last until you leave this page.';
  $('#live').textContent = announce;
  announce = '';
  restoreFocus(focused);
}

// A redraw replaces the lists; put the focus back where it was (or on the step heading if the exercise is now hidden).
function restoreFocus(fid) {
  if (!fid) return;
  let t = [...document.querySelectorAll('[data-fid]')].find((e) => e.dataset.fid === fid);
  if (t && t.closest('details:not([open])')) t = t.closest('details').querySelector('summary');
  if (t) t.focus({ preventScroll: true });
}

function toggle(item, on) {
  store.setDone([item.id], on);
  replan();
  const next = nextExercise(steps);
  announce = on
    ? `Done: ${item.title}. ${next ? `Next: ${next.item.title}, step ${next.step.n}, ${next.step.title}.` : 'That was the last exercise.'}`
    : `Not done: ${item.title}.`;
  refresh();
}

// Back from an exercise (or ticked in another tab): read the progress again and redraw.
function resync() {
  // Compare what counts as done, including exercises finished on their own pages (their doneKey), not only the plan's ticks.
  const key = (set) => [...set].sort().join();
  const before = key(done);
  store = createPathStore(storage, storeKey);
  if (key(doneSet(path, ticked(), localStore)) === before) return;
  replan();
  announce = 'Your progress was updated.';
  refresh();
}

// -------------------------------------------------------------------- pace

function fillPace() {
  const mk = (sel, values, cur, fmt) => {
    sel.replaceChildren(...values.map((v) => { const o = el('option', '', fmt(v)); o.value = String(v); o.selected = v === cur; return o; }));
  };
  const range = (lo, hi, step = 1) => Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  mk($('#pace-week'), range(...PACE_LIMITS.perWeek), store.pace.perWeek, (v) => String(v));
  mk($('#pace-min'), range(...PACE_LIMITS.minutes, 5), store.pace.minutes, (v) => `${v} min`);
}

function onPace() {
  store.setPace({ perWeek: $('#pace-week').value, minutes: $('#pace-min').value });
  rebuild();
  announce = `Pace set: ${store.pace.perWeek} sessions a week, about ${store.pace.minutes} minutes each. ${plural(path.sessions.length, 'session', 'sessions')}.`;
  refresh();
}

// ------------------------------------------------------------------- render

function render() {
  rebuild();
  for (const e of document.querySelectorAll('[data-out="user"]')) e.textContent = report.player.username;
  const note = $('#sample-note');
  note.textContent = sourceNote(stored, {
    what: 'the positions and games in this plan',
    sampleNote: 'Sample plan: it is built from the sample report, so the player and the counts are made up. The positions are real.',
  });
  note.classList.toggle('is-own', real);

  if (store.note) {
    $('#replan-text').textContent = store.note.games > 0
      ? `Your plan was updated with ${plural(store.note.games, 'more game', 'more games')}. Exercises you finished are still finished.`
      : 'Your plan was updated with your newest analysis. Exercises you finished are still finished.';
    $('#replan-note').hidden = false;
  }
  $('#replan-ok').addEventListener('click', () => { store.dismissNote(); $('#replan-note').hidden = true; $('#live').textContent = 'Note dismissed.'; });

  fillPace();
  $('#pace-week').addEventListener('change', onPace);
  $('#pace-min').addEventListener('change', onPace);

  $('#rescan-title').textContent = RESCAN.title;
  $('#rescan-lead').textContent = RESCAN.lead('When you have done the steps above');
  $('#rescan-steps').append(...RESCAN.steps.map((t) => el('li', '', t)));
  $('#rescan-caution').textContent = RESCAN.caution;
  const base = $('#rescan-base');
  base.append(el('p', 'rs-base-h t-overline', real && results.savedAt ? `Where you start (${niceShort(results.savedAt)})` : 'Where you start'));
  const dl = el('dl', 'rs-list');
  for (const g of path.stages[0].gaps.filter((x) => !x.phase)) { // the next report compares gaps, not phases
    const unit = UNITS[GAPS[g.type].unit].axis;
    const wrap = el('div');
    wrap.append(el('dt', '', g.short));
    const dd = el('dd', 't-num');
    dd.append(el('b', '', String(g.you)), ` ${unit}`);
    wrap.append(dd);
    dl.append(wrap);
  }
  base.append(dl);
  base.append(el('p', 'rs-note', `Counted over your last ${report.games.analysed} games. A new count from fewer than ${EARLY_GAMES} games is an early signal.`));

  $('#reset').addEventListener('click', onReset);
  refresh();
  addEventListener('pageshow', (e) => { if (e.persisted) resync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resync(); });
  addEventListener('storage', () => resync());
  window.addEventListener('hashchange', () => focusGap(false));
  focusGap(true);
}

// plan.html#<gap> (the report links here): open that step, scroll to it and mark it.
// Only the gaps in the plan have a step; any other hash is left to the browser.
function focusGap(first) {
  const hash = decodeURIComponent(location.hash.slice(1));
  // A link from before #366 names the opening step; without one the openings course is the nearest.
  const id = hash === OPENING_SET && !steps.some((s) => s.id === hash) ? 'openings' : hash;
  const step = id && steps.find((s) => (s.kind === 'gap' || hash === OPENING_SET) && s.id === id);
  for (const e of document.querySelectorAll('.pstep.is-target')) e.classList.remove('is-target');
  if (!step) return;
  const target = document.getElementById(id);
  const det = target.querySelector('details');
  if (det && !det.open) { det.open = true; userOpen.set(id, true); }
  target.classList.add('is-target');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
  target.scrollIntoView({ block: 'start', behavior: first || reduce ? 'auto' : 'smooth' });
  $('#live').textContent = `Showing the step "${step.title}".`;
}

// "Clear my ticks" asks twice, without a dialog: the button changes, and goes back after a few seconds.
let resetTimer = 0;
function onReset() {
  const b = $('#reset');
  if (b.dataset.armed !== 'true') {
    b.dataset.armed = 'true';
    b.textContent = 'Press again to clear';
    resetTimer = setTimeout(disarm, 4000);
    return;
  }
  disarm();
  store.clear();
  replan();
  announce = 'Ticks cleared.';
  refresh();
}
function disarm() {
  clearTimeout(resetTimer);
  const b = $('#reset');
  b.dataset.armed = 'false';
  b.textContent = 'Clear my ticks';
}

// ------------------------------------------------------------------- chrome

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
$('.brand').setAttribute('aria-label', `${PRODUCT_NAME}, home`);
document.title = `${document.title} · ${PRODUCT_NAME}`;

const themeButton = $('#theme-toggle');
const currentTheme = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const labelTheme = () => themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try { localStorage.setItem(`${STORAGE_PREFIX}theme`, next); } catch { /* private mode */ }
  labelTheme();
});
labelTheme();

render();
