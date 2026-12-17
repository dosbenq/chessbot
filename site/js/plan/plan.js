// The plan page (#216, story CB-19).
//
// Builds the plan from a report (today the sample in site/js/report/sample.js),
// draws it, and keeps the ticks in the browser. Ticking updates the page in
// place, so the keyboard focus stays where it was.
//
// Query parameters (for review and screenshots): start=YYYY-MM-DD.

import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import { SAMPLE } from '../report/sample.js';
import { EARLY_GAMES, GAPS, UNITS } from '../report/copy.js';
import { buildPlan, todaySession, tally, isIsoDate } from './build.js';
import { KINDS, GOALS, RESCAN, compareLine } from './copy.js';
import { createProgress, browserStorage } from './progress.js';
import { readResults, sourceNote } from './stored.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const params = new URLSearchParams(location.search);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const WORDS = ['no', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'];
const word = (n) => WORDS[n] || String(n);

const ICONS = {
  // A game stepping back: the replay.
  replay: '<path d="M4 10a6 6 0 1 0 2-4.5"/><path d="M4 3.5v3h3"/>',
  // Four squares, one of them lifted: a puzzle.
  puzzles: '<rect x="3.5" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="11" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="3.5" y="11" width="5.5" height="5.5" rx="1"/><path d="M11 13.75h5.5M13.75 11v5.5"/>',
  // A play triangle.
  play: '<path d="M6.5 4.5l9 5.5-9 5.5z"/>',
};
const icon = (kind) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[kind]}</svg>`;
const ARROW = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9.5M8.5 4l4 4-4 4"/></svg>';
const CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

function localIso(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const niceDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const niceShort = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

// --------------------------------------------------------------------- state

// The player's own results when the start page stored them, else the sample.
const stored = readResults();
const report = stored.state === 'real' ? stored.results.report : SAMPLE;
// A new analysis (a new savedAt) starts a new plan; the same results keep their ticks.
const key = `${STORAGE_PREFIX}plan-${report.player.site}-${report.player.username}${stored.state === 'real' ? `-${stored.results.savedAt || ''}` : ''}`;
// The ids do not depend on the start date, so a first build finds them.
const ids = buildPlan(report, { start: '2000-01-01' }).sessions.map((s) => s.id);
const progress = createProgress(browserStorage(), key, ids);

const urlStart = params.get('start');
const start = isIsoDate(urlStart) ? urlStart : progress.start || localIso();
if (!isIsoDate(urlStart)) progress.setStart(start);
const plan = buildPlan(report, { start, gameBase: stored.state === 'real' ? 1 : 0 });
const byId = new Map(plan.sessions.map((s) => [s.id, s]));

// ------------------------------------------------------------------- pieces

const refs = { rows: new Map(), pips: new Map(), counts: new Map() };

function metaLine(s) {
  return `${KINDS[s.kind].name} · about ${s.minutes} min`;
}

function todayCard(s, tl) {
  const body = $('#today-body');
  body.replaceChildren();
  if (!s) {
    body.append(el('p', 't-overline', 'Today'));
    const h = el('h2', 'today-title', `All ${word(tl.all.total).toLowerCase()} sessions are done.`);
    h.id = 'today-title';
    body.append(h);
    body.append(el('p', 'today-detail', `Nothing more to do until ${niceDate(plan.rescan)}. Then re-scan your games and see how each gap looks now.`));
    const actions = el('div', 'today-actions');
    const a = el('a', 'btn btn--primary btn--lg', 'Go to the re-scan');
    a.href = '#rescan';
    actions.append(a);
    body.append(actions);
    return;
  }
  const g = plan.gaps.find((x) => x.type === s.gap);
  body.append(el('p', 't-overline', `Today · session ${s.seq} of ${plan.sessions.length}`));
  const h = el('h2', 'today-title', s.title);
  h.id = 'today-title';
  body.append(h);
  const sub = el('p', 'today-gap');
  sub.append(el('span', `kind kind--${s.kind}`), `${KINDS[s.kind].name}`);
  sub.firstChild.innerHTML = icon(s.kind);
  sub.append(el('span', 'dot-sep', '·'), `${g.short} · about ${s.minutes} min`);
  body.append(sub);
  body.append(el('p', 'today-detail', s.detail));
  body.append(el('p', 'today-how', KINDS[s.kind].how));
  const actions = el('div', 'today-actions');
  const go = el('a', 'btn btn--primary btn--lg');
  go.href = s.href;
  go.innerHTML = `Start the session ${ARROW}`;
  const done = el('button', 'btn btn--lg', 'Mark as done');
  done.type = 'button';
  done.addEventListener('click', () => toggle(s.id, true, { focus: 'today' }));
  actions.append(go, done);
  body.append(actions);
}

function row(s) {
  const li = el('li', 'sess');
  li.dataset.id = s.id;

  const label = el('label', 'tick');
  const box = el('input');
  box.type = 'checkbox';
  box.addEventListener('change', () => toggle(s.id, box.checked, { focus: 'row' }));
  const mark = el('span', 'tick-box');
  mark.innerHTML = CHECK;
  mark.setAttribute('aria-hidden', 'true');
  label.append(box, mark, el('span', 'sr-only', `Done: ${s.title}, ${KINDS[s.kind].name}`));

  const text = el('div', 'sess-text');
  const top = el('p', 'sess-top');
  const kind = el('span', `kind kind--${s.kind}`);
  kind.innerHTML = icon(s.kind);
  top.append(kind, el('span', 'sess-title', s.title));
  const now = el('span', 'tag tag--accent now', 'Today');
  now.hidden = true;
  top.append(now);
  text.append(top, el('p', 'sess-detail', s.detail), el('p', 'sess-meta', `${KINDS[s.kind].short} · about ${s.minutes} min · day ${s.day}`));

  const open = el('a', 'btn btn--ghost sess-open');
  open.href = s.href;
  open.innerHTML = `<span>Open</span>${ARROW}`;
  open.setAttribute('aria-label', `Open: ${s.title}, ${metaLine(s)}`);

  li.append(label, text, open);
  refs.rows.set(s.id, { li, box, now });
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
  const h = el('h3', 'g-name', g.name);
  h.id = `g-${g.type}`;
  text.append(h);
  text.append(el('p', 'g-compare', compareLine(g, plan.player.nextBand)));

  const prog = el('div', 'g-prog');
  const pips = el('span', 'pips');
  pips.setAttribute('aria-hidden', 'true');
  const list = g.sessions.map(() => el('i'));
  pips.append(...list);
  refs.pips.set(g.type, list);
  const count = el('span', 'g-count t-num');
  refs.counts.set(g.type, count);
  prog.append(pips, count);
  head.append(text, prog);

  const ol = el('ol', 'sess-list');
  ol.setAttribute('role', 'list');
  ol.append(...g.sessions.map(row));
  body.append(head, ol);
  li.append(rank, body);
  return li;
}

// ------------------------------------------------------------- live updates

let announce = '';

function refresh() {
  const done = progress.done();
  const tl = tally(plan, done);
  const next = todaySession(plan, done);

  $('#progress-done').textContent = String(tl.all.done);
  $('#progress-of').textContent = `of ${tl.all.total} sessions done`;
  $('#progress-fill').style.transform = `scaleX(${tl.all.total ? tl.all.done / tl.all.total : 0})`;
  $('#progress').dataset.complete = String(tl.all.done === tl.all.total);

  for (const s of plan.sessions) {
    const r = refs.rows.get(s.id);
    const on = done.has(s.id);
    r.box.checked = on;
    r.li.classList.toggle('is-done', on);
    const isNow = next && next.id === s.id;
    r.li.classList.toggle('is-today', !!isNow);
    r.now.hidden = !isNow;
  }
  for (const g of plan.gaps) {
    const t = tl.byGap[g.type];
    refs.counts.get(g.type).textContent = `${t.done} of ${t.total}`;
    g.sessions.forEach((s, i) => refs.pips.get(g.type)[i].classList.toggle('on', done.has(s.id)));
  }
  todayCard(next, tl);
  $('#reset').hidden = tl.all.done === 0;
  $('#keep-note').textContent = progress.saved ? '' : 'Ticks cannot be kept in this browser, so they last until you leave this page.';
  $('#live').textContent = announce;
  announce = '';
}

function toggle(id, on, { focus } = {}) {
  progress.set(id, on);
  const s = byId.get(id);
  const next = todaySession(plan, progress.done());
  announce = on
    ? `Done: ${s.title}. ${next ? `Next: ${next.title}, ${metaLine(next)}.` : 'That was the last session.'}`
    : `Not done: ${s.title}.`;
  refresh();
  if (focus === 'today') $('#today-body .btn--primary')?.focus({ preventScroll: true });
}

// ------------------------------------------------------------------- render

function render() {
  const n = plan.sessions.length;
  for (const e of document.querySelectorAll('[data-out="user"]')) e.textContent = report.player.username;
  $('#plan-title').textContent = `${word(n)} short sessions, easiest first.`;
  $('#plan-lead').textContent = `Your three biggest gaps each get their own series: find the move in your own games, then puzzles, then play a position out. `
    + `One session a day is about ${Math.round(plan.sessions.reduce((a, s) => a + s.minutes, 0) / n)} minutes and fits inside two weeks.`;
  const note = $('#sample-note');
  note.textContent = sourceNote(stored, {
    what: 'the positions and games in this plan',
    sampleNote: 'Sample plan: it is built from the sample report, so the player and the counts are made up. The positions are real.',
  });
  note.classList.toggle('is-own', stored.state === 'real');

  $('#gaps-sub').textContent = 'Do them in this order. Tick a session when you have done it; the next one becomes today\'s.';
  $('#gap-list').append(...plan.gaps.map(gapBlock));

  $('#rescan-title').textContent = RESCAN.title;
  $('#rescan-lead').textContent = RESCAN.lead(niceDate(plan.rescan));
  $('#rescan-steps').append(...RESCAN.steps.map((t) => el('li', '', t)));
  $('#rescan-caution').textContent = RESCAN.caution;

  const base = $('#rescan-base');
  base.append(el('p', 'rs-base-h t-overline', `Where you start (${niceShort(plan.start)})`));
  const dl = el('dl', 'rs-list');
  for (const g of plan.gaps) {
    const unit = UNITS[GAPS[g.type].unit].axis;
    const wrap = el('div');
    wrap.append(el('dt', '', g.short));
    const dd = el('dd', 't-num');
    dd.append(el('b', '', String(g.you)), ` ${unit}`, el('span', 'rs-vs', ` · at ${plan.player.nextBand}: ${g.next}`));
    wrap.append(dd);
    dl.append(wrap);
  }
  base.append(dl);
  base.append(el('p', 'rs-note', `Counted over your last ${report.games.analysed} games. A new count from fewer than ${EARLY_GAMES} games is an early signal.`));

  $('#reset').addEventListener('click', onReset);
  refresh();
  window.addEventListener('hashchange', () => focusGap(false));
  focusGap(true);
}

// plan.html#<gap> (the report links here): scroll to that gap's series and mark it.
// Only the gaps in the plan have a series; any other hash is left to the browser.
function focusGap(first) {
  const id = decodeURIComponent(location.hash.slice(1));
  const target = id && plan.gaps.some((g) => g.type === id) ? document.getElementById(id) : null;
  for (const e of document.querySelectorAll('.g.is-target')) e.classList.remove('is-target');
  if (!target) return;
  target.classList.add('is-target');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
  target.scrollIntoView({ block: 'start', behavior: first || reduce ? 'auto' : 'smooth' });
  announce = `Showing the series for ${plan.gaps.find((g) => g.type === id).short}.`;
  $('#live').textContent = announce;
  announce = '';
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
  progress.clear();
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
