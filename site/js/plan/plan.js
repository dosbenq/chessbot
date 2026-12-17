// The learning path page (#244, story CB-33; the plan before that was #216).
//
// Builds the path from the player's stored results (else the sample report) and
// the three course summaries, draws it as stages and as weeks, and keeps the
// pace and the ticks in the browser. A tick redraws the lists and puts the
// keyboard focus back on the same control.

import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import { SAMPLE } from '../report/sample.js';
import { EARLY_GAMES, GAPS, UNITS } from '../report/copy.js';
import { KINDS, RESCAN, PHASE_NOTE, compareLine } from './copy.js';
import { browserStorage } from './progress.js';
import { readResults, sourceNote } from './stored.js';
import { PACE_LIMITS, buildPath, loadSummaries, doneSet, todayOf, count, newerResults } from './path.js';
import { createPathStore } from './pathstore.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const WORDS = ['no', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const word = (n) => WORDS[n] || String(n);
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
const stored = readResults();
const real = stored.state === 'real';
const results = real ? stored.results : null;
const report = real ? results.report : SAMPLE;
// One key per player, so a new analysis keeps the finished steps.
const store = createPathStore(browserStorage(), `${STORAGE_PREFIX}path-${report.player.site || 'sample'}-${report.player.username}`);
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

let path = null;
let done = new Set();
let view = 'stages';
const userOpen = new Map();
let announce = '';

function rebuild() {
  path = buildPath({ report, results, summaries, pace: store.pace, gameBase: real ? 1 : 0 });
  done = doneSet(path, ticked(), localStore);
}

// ------------------------------------------------------------------- pieces

const RING_R = 15;
const RING_C = 2 * Math.PI * RING_R;

function ring(frac, complete) {
  const wrap = el('span', `ring${complete ? ' is-done' : ''}`);
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 36 36"><circle class="ring-track" cx="18" cy="18" r="${RING_R}"/><circle class="ring-arc" cx="18" cy="18" r="${RING_R}" stroke-dasharray="${(RING_C * frac).toFixed(2)} ${RING_C.toFixed(2)}" transform="rotate(-90 18 18)"/></svg><span class="ring-check">${CHECK}</span>`;
  return wrap;
}

const metaLine = (s) => `${s.meta} · about ${s.minutes} min`;
const stageOf = (id) => path.stages.find((x) => x.id === id);

function row(s, { fid = s.id } = {}) {
  const li = el('li', 'sess');
  li.dataset.id = s.id;
  const on = done.has(s.id);
  li.classList.toggle('is-done', on);

  const label = el('label', 'tick');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = on;
  box.dataset.fid = fid;
  box.addEventListener('change', () => toggle([s.id], box.checked, s));
  const mark = el('span', 'tick-box');
  mark.innerHTML = CHECK;
  mark.setAttribute('aria-hidden', 'true');
  label.append(box, mark, el('span', 'sr-only', `Done: ${s.title}, ${s.meta}`));

  const text = el('div', 'sess-text');
  const top = el('p', 'sess-top');
  const kind = el('span', `kind kind--${s.kind || 'lesson'}`);
  kind.innerHTML = icon(s.kind || 'lesson');
  top.append(kind, el('span', 'sess-title', s.title));
  text.append(top);
  if (s.why) text.append(el('p', 'sess-detail', s.why));
  text.append(el('p', 'sess-meta', metaLine(s)));

  const open = el('a', 'btn btn--ghost sess-open');
  open.href = s.href;
  open.innerHTML = `<span>Open</span>${ARROW}`;
  open.setAttribute('aria-label', `Open: ${s.title}, ${metaLine(s)}`);
  li.append(label, text, open);
  return li;
}

function gapBlock(g) {
  const li = el('li', 'g');
  li.id = g.type;
  const rank = el('span', 'g-rank', String(g.rank).padStart(2, '0'));
  rank.setAttribute('aria-hidden', 'true');
  const body = el('section', 'g-body');
  body.setAttribute('aria-labelledby', `g-${g.type}`);
  const head = el('div', 'g-head');
  const text = el('div');
  text.append(el('span', 't-overline g-kicker', `Gap ${g.rank} · ${g.short}`));
  const h = el('h4', 'g-name', g.name);
  h.id = `g-${g.type}`;
  text.append(h, el('p', 'g-compare', compareLine(g, report.player.nextBand)));
  const steps = stageOf('gaps').steps.filter((s) => s.gap === g.type);
  const prog = el('div', 'g-prog');
  const pips = el('span', 'pips');
  pips.setAttribute('aria-hidden', 'true');
  pips.append(...steps.map((s) => el('i', done.has(s.id) ? 'on' : '')));
  const c = count(steps, done);
  prog.append(pips, el('span', 'g-count t-num', `${c.done} of ${c.total}`));
  head.append(text, prog);
  const ol = el('ol', 'sess-list');
  ol.setAttribute('role', 'list');
  ol.append(...steps.map((s) => row(s)));
  body.append(head, ol);
  li.append(rank, body);
  return li;
}

function stageItem(st) {
  const c = count(st.steps, done);
  const complete = st.state === 'ready' && c.total > 0 && c.done === c.total;
  const li = el('li', `stage${complete ? ' is-complete' : ''}${st.state === 'soon' ? ' is-soon' : ''}`);
  li.id = `stage-${st.id}`;
  const det = el('details', 'stage-box');
  det.dataset.stage = st.id;
  det.open = userOpen.has(st.id) ? userOpen.get(st.id) : !complete;

  const sum = el('summary', 'stage-head');
  sum.dataset.fid = `stage:${st.id}`;
  // Only the player's own click counts as a choice; a finished stage collapses by itself until then.
  sum.addEventListener('click', () => userOpen.set(st.id, !det.open));
  sum.append(ring(c.total ? c.done / c.total : 0, complete));
  const text = el('span', 'stage-text');
  text.append(el('span', 't-overline', `Stage ${st.n}`), el('span', 'stage-title', st.title));
  const sub = st.state === 'soon' && st.id !== 'gaps' ? 'Coming soon' : complete ? 'Finished' : st.headline;
  if (sub) text.append(el('span', 'stage-sub', sub));
  sum.append(text);
  const cnt = el('span', 'stage-count t-num', st.state === 'soon' ? '' : `${c.done} of ${c.total}`);
  sum.append(cnt);
  det.append(sum);

  const body = el('div', 'stage-body');
  if (st.state === 'soon') {
    body.append(el('p', 'stage-soon', st.id === 'gaps'
      ? 'No gap was found in these games, so there is nothing to fix yet.'
      : 'This course is not ready yet. It will show its steps here as soon as it is.'));
  } else if (st.id === 'gaps') {
    const ol = el('ol', 'g-list');
    ol.setAttribute('role', 'list');
    ol.append(...st.gaps.map(gapBlock));
    body.append(ol);
  } else {
    if (st.order && st.order.games > 0) body.append(el('p', 'stage-why', `${st.order.games} of your ${plural(st.order.of, 'lost game', 'lost games')} turned in the ${st.title.toLowerCase()}.`));
    const ol = el('ol', 'sess-list');
    ol.setAttribute('role', 'list');
    ol.append(...st.steps.map((s) => row(s)));
    body.append(ol);
  }
  det.append(body);
  li.append(det);
  return li;
}

function weekView() {
  const wrap = el('div', 'weeks');
  const today = todayOf(path, done);
  for (const w of path.weeks) {
    const sec = el('section', 'week');
    const h = el('h3', 'week-h', `Week ${w.week}`);
    h.id = `week-${w.week}`;
    sec.setAttribute('aria-labelledby', h.id);
    sec.append(h);
    const ol = el('ol', 'wk-list');
    ol.setAttribute('role', 'list');
    for (const s of w.sessions) {
      const all = s.steps.every((x) => done.has(x.id));
      const li = el('li', `wk${all ? ' is-done' : ''}${today === s ? ' is-today' : ''}`);
      const head = el('p', 'wk-head');
      head.append(el('span', 'wk-n t-num', `Session ${s.n}`), el('span', 'wk-stage', stageOf(s.stage).title));
      if (today === s) head.append(el('span', 'tag tag--accent', 'Today'));
      else if (all) head.append(el('span', 'tag tag--success', 'Done'));
      li.append(head);
      const ul = el('ul', 'wk-steps');
      ul.setAttribute('role', 'list');
      for (const x of s.steps) ul.append(el('li', done.has(x.id) ? 'is-done' : '', x.title));
      li.append(ul, el('p', 'wk-min t-num', `About ${s.minutes} min`));
      ol.append(li);
    }
    sec.append(ol);
    wrap.append(sec);
  }
  return wrap;
}

function todayCard(next, allDone) {
  const body = $('#today-body');
  body.replaceChildren();
  if (!next) {
    body.append(el('p', 't-overline', 'Today'));
    const h = el('h2', 'today-title', allDone ? 'Every step is done.' : 'No steps yet.');
    h.id = 'today-title';
    body.append(h);
    body.append(el('p', 'today-detail', 'Last stage: analyse your newest games and compare them with this report.'));
    const actions = el('div', 'today-actions');
    const a = el('a', 'btn btn--primary btn--lg', 'Go to the re-scan');
    a.href = '#rescan';
    actions.append(a);
    body.append(actions);
    return;
  }
  const st = stageOf(next.stage);
  body.append(el('p', 't-overline', `Today · session ${next.n} of ${path.sessions.length} · week ${next.week}`));
  const h = el('h2', 'today-title', `Stage ${st.n}: ${st.title}`);
  h.id = 'today-title';
  body.append(h);
  body.append(el('p', 'today-gap', `${plural(next.steps.length, 'step', 'steps')} · about ${next.minutes} min`));
  const ol = el('ol', 'sess-list today-steps');
  ol.setAttribute('role', 'list');
  ol.append(...next.steps.map((s) => row(s, { fid: `today:${s.id}` })));
  body.append(ol);
  const firstOpen = next.steps.find((s) => !done.has(s.id));
  const actions = el('div', 'today-actions');
  const go = el('a', 'btn btn--primary btn--lg');
  go.href = firstOpen.href;
  go.innerHTML = `Start today's session ${ARROW}`;
  const all = el('button', 'btn btn--lg', 'Mark the session as done');
  all.type = 'button';
  all.dataset.fid = 'today-all';
  all.addEventListener('click', () => toggle(next.steps.map((s) => s.id), true, null, `Session ${next.n}`));
  actions.append(go, all);
  body.append(actions);
}

// ------------------------------------------------------------- live updates

function refresh() {
  const focused = document.activeElement?.dataset?.fid;
  const total = path.steps.length;
  const doneN = path.steps.filter((s) => done.has(s.id)).length;
  const next = todayOf(path, done);

  $('#progress-done').textContent = String(doneN);
  $('#progress-of').textContent = `of ${total} steps done`;
  $('#progress-fill').style.transform = `scaleX(${total ? doneN / total : 0})`;
  $('#progress').dataset.complete = String(total > 0 && doneN === total);

  $('#pace-sum').textContent = `${plural(path.sessions.length, 'session', 'sessions')} over about ${plural(path.weeks.length, 'week', 'weeks')}.`;
  $('#path-sub').textContent = 'Work through the stages in this order. Tick a step when you have done it; the next session follows.';

  $('#stage-list').replaceChildren(...path.stages.map(stageItem));
  $('#week-view').replaceChildren(weekView());
  todayCard(next, total > 0);
  $('#reset').hidden = doneN === 0;
  $('#keep-note').textContent = store.saved ? '' : 'Ticks cannot be kept in this browser, so they last until you leave this page.';
  $('#live').textContent = announce;
  announce = '';
  restoreFocus(focused);
}

// A redraw replaces the lists; put the focus back where it was (or on the stage heading if the step is now hidden).
function restoreFocus(fid) {
  if (!fid) return;
  let t = [...document.querySelectorAll('[data-fid]')].find((e) => e.dataset.fid === fid);
  if (t && t.closest('details:not([open])')) t = t.closest('details').querySelector('summary');
  if (!t && fid.startsWith('today:')) t = $('#today-body .btn--primary');
  if (t) t.focus({ preventScroll: true });
}

function toggle(ids, on, step, label) {
  store.setDone(ids, on);
  done = doneSet(path, ticked(), localStore);
  const next = todayOf(path, done);
  const what = step ? step.title : label;
  announce = on
    ? `Done: ${what}. ${next ? `Next: stage ${stageOf(next.stage).n}, ${stageOf(next.stage).title}, session ${next.n}.` : 'That was the last step.'}`
    : `Not done: ${what}.`;
  refresh();
}

// -------------------------------------------------------------------- views

function setView(v) {
  view = v;
  $('#stage-list').hidden = v !== 'stages';
  $('#phase-note').hidden = v !== 'stages' || !path.losses.counted;
  $('#week-view').hidden = v !== 'weeks';
  $('#view-stages').setAttribute('aria-pressed', String(v === 'stages'));
  $('#view-weeks').setAttribute('aria-pressed', String(v === 'weeks'));
}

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
  const n = path.sessions.length;
  for (const e of document.querySelectorAll('[data-out="user"]')) e.textContent = report.player.username;
  $('#plan-title').textContent = `${word(path.stages.length)} stages, ${word(path.weeks.length).toLowerCase()} ${path.weeks.length === 1 ? 'week' : 'weeks'}.`;
  $('#plan-lead').textContent = 'First the leaks in your own games, then openings, middlegame and endgames in the order your lost games call for, then a check on how it went. '
    + `${plural(n, 'session', 'sessions')} of about ${store.pace.minutes} minutes.`;
  const note = $('#sample-note');
  note.textContent = sourceNote(stored, {
    what: 'the positions and games in this path',
    sampleNote: 'Sample path: it is built from the sample report, so the player and the counts are made up. The positions are real.',
  });
  note.classList.toggle('is-own', real);

  if (store.note) {
    $('#replan-text').textContent = store.note.games > 0
      ? `Your path was updated with ${plural(store.note.games, 'more game', 'more games')}. Steps you finished are still finished.`
      : 'Your path was updated with your newest analysis. Steps you finished are still finished.';
    $('#replan-note').hidden = false;
  }
  $('#replan-ok').addEventListener('click', () => { store.dismissNote(); $('#replan-note').hidden = true; announce = 'Note dismissed.'; $('#live').textContent = announce; announce = ''; });

  fillPace();
  $('#pace-week').addEventListener('change', onPace);
  $('#pace-min').addEventListener('change', onPace);
  $('#view-stages').addEventListener('click', () => setView('stages'));
  $('#view-weeks').addEventListener('click', () => setView('weeks'));
  $('#phase-note').textContent = PHASE_NOTE;

  $('#rescan-title').textContent = RESCAN.title;
  $('#rescan-lead').textContent = RESCAN.lead(`After your last session (week ${path.weeks.length || 1})`);
  $('#rescan-steps').append(...RESCAN.steps.map((t) => el('li', '', t)));
  $('#rescan-caution').textContent = RESCAN.caution;
  const base = $('#rescan-base');
  base.append(el('p', 'rs-base-h t-overline', real && results.savedAt ? `Where you start (${niceShort(results.savedAt)})` : 'Where you start'));
  const dl = el('dl', 'rs-list');
  for (const g of path.stages[0].gaps) {
    const unit = UNITS[GAPS[g.type].unit].axis;
    const wrap = el('div');
    wrap.append(el('dt', '', g.short));
    const dd = el('dd', 't-num');
    dd.append(el('b', '', String(g.you)), ` ${unit}`, el('span', 'rs-vs', ` · at ${report.player.nextBand}: ${g.next}`));
    wrap.append(dd);
    dl.append(wrap);
  }
  base.append(dl);
  base.append(el('p', 'rs-note', `Counted over your last ${report.games.analysed} games. A new count from fewer than ${EARLY_GAMES} games is an early signal.`));

  $('#reset').addEventListener('click', onReset);
  setView('stages');
  refresh();
  window.addEventListener('hashchange', () => focusGap(false));
  focusGap(true);
}

// plan.html#<gap> (the report links here): open its stage, scroll to that gap's series and mark it.
// Only the gaps in the path have a series; any other hash is left to the browser.
function focusGap(first) {
  const id = decodeURIComponent(location.hash.slice(1));
  const gaps = path.stages[0].gaps || [];
  const gap = id && gaps.find((g) => g.type === id);
  for (const e of document.querySelectorAll('.g.is-target')) e.classList.remove('is-target');
  if (!gap) return;
  if (view !== 'stages') setView('stages');
  const target = document.getElementById(id);
  const det = target.closest('details');
  if (det && !det.open) { det.open = true; userOpen.set('gaps', true); }
  target.classList.add('is-target');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
  target.scrollIntoView({ block: 'start', behavior: first || reduce ? 'auto' : 'smooth' });
  $('#live').textContent = `Showing the series for ${gap.short}.`;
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
  done = doneSet(path, ticked(), localStore);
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
