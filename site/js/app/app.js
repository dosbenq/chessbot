// The site shell: home, username entry, import and analysis progress
// (#191 stage 1, story CB-8). See index.html for how to serve it and for the
// query parameters that reach every state.
//
// States (written to <body data-state> for tests and the dev switch):
//   idle, typing, invalid          home, the field empty / being typed / with a problem
//   submitting                     home, looking the player up
//   unknown                        home, the player was not found
//   importing, analysing           progress
//   done, empty, network, cancelled   outcome

import { PRODUCT_NAME, SITES, DEFAULT_SITE, STORAGE_PREFIX, BUILD_COMMAND } from './config.js';
import { mountNav } from '../nav/nav.js';
import { PRESETS, DEFAULT_PRESET, FIRST_REPORT_GAMES, createDepthPicker } from './depth.js';
import { parseInput, validate } from './username.js';
import { createAdapter, wantsMock, GAP_TYPES } from './adapter.js';
import { splitPgn, TIME_CHOICES } from './importers.js';
import { createLiveView } from '../live/live.js';
import { LiveFeeder } from './live-feeder.js';
import { FETCH_SHARE, trueFraction, Smoother, Estimator, formatRemaining, formatDuration } from './progress.js';
import { Picture } from './picture.js';
import { rankByImpact } from '../report/data.js';
import { devState, mountDevBar } from './dev.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const root = document.documentElement;
const params = new URLSearchParams(location.search);

const HINT = ''; // the field's placeholder already says a profile link works

// ------------------------------------------------------------------ helpers

const store = {
  get(k) { try { return localStorage.getItem(STORAGE_PREFIX + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(STORAGE_PREFIX + k, v); } catch { /* private mode */ } },
};

function reducedMotion() {
  const m = root.dataset.motion;
  if (m === 'reduce') return true;
  if (m === 'full') return false;
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function durationMs(name) {
  const v = getComputedStyle(root).getPropertyValue(name).trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmt = new Intl.NumberFormat('en');

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const ICONS = {
  done: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10.5l3.25 3.25L15 6.5"/></svg>',
  cancelled: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M7.5 6v8M12.5 6v8"/></svg>',
  network: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.75 7.75a10.5 10.5 0 0 1 14.5 0M5.5 10.75a6.5 6.5 0 0 1 9 0M8.25 13.6a2.6 2.6 0 0 1 3.5 0"/><path d="M3.5 3.5l13 13"/></svg>',
  empty: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.25" y="3.25" width="13.5" height="13.5" rx="2.5"/><path d="M3.25 11.5h3.5l1.25 2h4l1.25-2h3.5"/></svg>',
};

// ------------------------------------------------------------------ elements

const form = $('#entry');
const input = $('#username');
const message = $('#entry-message');
const goLabel = $('.go-label');
const views = { home: $('#view-home'), progress: $('#view-progress'), outcome: $('#view-outcome') };
const announcer = $('#announcer');
const pgnBox = $('#pgn-box');
const pgnText = $('#pgn-text');
const pgnFile = $('#pgn-file');
const pgnStatus = $('#pgn-status');
const useOther = $('#use-other');
const liveHost = $('#live');
const mock = wantsMock();

mountNav($('#site-header'), { current: 'start', productName: PRODUCT_NAME });
document.title = `${PRODUCT_NAME} · ${document.title}`;

const picture = new Picture($('#hero-board'), {
  kicker: $('#caption-kicker'),
  text: $('#caption-text'),
  reset: $('#caption-reset'),
});

const ui = {
  site: DEFAULT_SITE,
  time: TIME_CHOICES.includes(store.get('time')) ? store.get('time') : 'all',
  view: 'home',
  run: null,
  adapterOptions: { mock, scenario: params.get('mock') || 'ok', speed: Number(params.get('speed')) || 1, device: params.get('device') || 'ok' },
};

const savedDepth = store.get('depth');
const depth = createDepthPicker($('#depth'), {
  initial: PRESETS[params.get('depth')] ? params.get('depth') : PRESETS[savedDepth] ? savedDepth : DEFAULT_PRESET,
  onChange: (id) => store.set('depth', id),
});

/** Time a small search on this device, once, so the cards can show estimates. */
let calibration = null;
async function calibrate(options = ui.adapterOptions) {
  calibration?.abort();
  const mine = (calibration = new AbortController());
  depth.setStatus('measuring');
  try {
    const adapter = await createAdapter(options);
    const { msPerGame } = await adapter.calibrate({ signal: mine.signal });
    if (calibration === mine) depth.setStatus('ready', msPerGame);
  } catch (err) {
    if (calibration === mine && err?.code !== 'aborted') {
      depth.setStatus('failed');
      // With no engine the cards cannot be timed and a run cannot start: say why, and how to fix it.
      if (err?.code === 'no-engine') $('#depth-note').textContent = `The analysis engine is not built here. Developers: run ${BUILD_COMMAND}, then reload.`;
    }
  }
}

function setState(name) {
  document.body.dataset.state = name;
}

function announce(text) {
  announcer.textContent = '';
  requestAnimationFrame(() => { announcer.textContent = text; });
}

// ------------------------------------------------------------------ views

let viewTimer = null;

/** Cross-fade to a view (opacity only, --dur-page). ``instant`` skips the fade. */
function showView(name, { instant = false, focus = null } = {}) {
  const next = views[name];
  const prev = views[ui.view];
  ui.view = name;
  if (viewTimer) {
    clearTimeout(viewTimer.id);
    viewTimer.finish();
  }
  if (prev === next) {
    next.hidden = false;
    if (focus) focus.focus({ preventScroll: true });
    return;
  }
  const dur = instant ? 0 : durationMs('--dur-page');
  next.hidden = false;
  next.inert = false;
  prev.inert = true;
  const finish = () => {
    prev.hidden = true;
    prev.inert = false;
    prev.classList.remove('is-entering', 'is-leaving');
    next.classList.remove('is-entering', 'is-entering-from');
    viewTimer = null;
  };
  if (dur > 0) {
    next.classList.add('is-entering-from');
    void next.offsetWidth; // start the fade from opacity 0
    prev.classList.add('is-leaving');
    next.classList.add('is-entering');
    next.classList.remove('is-entering-from');
    viewTimer = { id: setTimeout(finish, dur), finish };
  } else {
    finish();
  }
  // A phone may be scrolled down to the board; bring the new view into sight.
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: reducedMotion() || instant ? 'instant' : 'smooth' });
  if (focus) focus.focus({ preventScroll: true });
}

// ------------------------------------------------------------------ the form

function setSite(id) {
  ui.site = id;
  for (const b of $$('#site-switch button')) b.setAttribute('aria-pressed', String(b.dataset.site === id));
  const pgn = id === 'pgn';
  $('#username-label').textContent = pgn ? 'Your name as it appears in the games (optional)' : `Your ${SITES[id].label} username`;
  input.placeholder = pgn ? 'Your name in the games (optional)' : 'Username or profile link';
  pgnBox.hidden = !pgn;
  for (const e of $$('[data-out="site"]')) e.textContent = SITES[id].label;
  // A PGN is read as given: it may come from anywhere, and the two sites draw the lines differently.
  $('#time-box').hidden = pgn;
  showTimeNote();
  showHint();
  syncOther();
}

/** Which games the choice leaves out or takes in, for the chosen site. */
function showTimeNote() {
  const slow = ui.site === 'lichess' ? 'Classical' : 'Daily';
  $('#time-note').textContent = ui.time !== 'all' ? `${slow} games are read only with All.`
    : ui.site === 'lichess' ? 'All includes classical games, not correspondence.' : 'All includes daily games.';
}

function setTime(id) {
  ui.time = id;
  for (const b of $$('#time-switch button')) b.setAttribute('aria-pressed', String(b.dataset.timeClass === id));
  showTimeNote();
}

for (const b of $$('#time-switch button')) {
  b.addEventListener('click', () => {
    if (busy()) return;
    setTime(b.dataset.timeClass);
    store.set('time', ui.time);
  });
}

/** The line under the field: a hint for the chosen source. */
function showHint() {
  if (ui.site === 'pgn') setMessage('', 'hint', 'Leave it empty and we use the name that plays in most of the games.');
  else setMessage('', 'hint');
}

/** "Use a different account": only while the field holds a remembered name. */
function syncOther() {
  useOther.hidden = !(input.value && !busy() && ui.site !== 'pgn' && ui.view === 'home');
}

useOther.addEventListener('click', () => {
  input.value = '';
  check(false);
  syncOther();
  input.focus();
});

/** Read the games in the box: how many, and whether they are usable. */
function pgnCount() {
  return pgnText.value.trim() ? splitPgn(pgnText.value).length : 0;
}

function syncPgn() {
  const n = pgnCount();
  pgnStatus.textContent = n ? `${plural(n, 'game')} found. Nothing leaves your browser.` : 'No games yet. Nothing leaves your browser.';
}
pgnText.addEventListener('input', syncPgn);
pgnFile.addEventListener('change', async () => {
  const f = pgnFile.files?.[0];
  if (!f) return;
  if (f.size > 60 * 1024 * 1024) { pgnStatus.textContent = 'That file is very large. Cut it down to your recent games and try again.'; return; }
  pgnStatus.textContent = `Reading ${f.name}…`;
  try {
    pgnText.value = await f.text();
    syncPgn();
  } catch {
    pgnStatus.textContent = 'We could not read that file.';
  }
  pgnFile.value = '';
});

function setMessage(text, tone, hint = HINT) {
  message.textContent = text || hint;
  message.dataset.tone = text ? tone : 'hint';
  input.setAttribute('aria-invalid', String(tone === 'error' && !!text));
}

/** Check the field. While typing (final false) only clear problems are mentioned, gently. */
function check(final) {
  const { username } = parseInput(input.value);
  const v = validate(username, ui.site, { final });
  if (ui.site === 'pgn') setMessage(v.message, final ? 'error' : 'note', 'Leave it empty and we use the name that plays in most of the games.');
  else setMessage(v.message, final ? 'error' : 'note');
  syncOther();
  if (!busy()) setState(v.message ? 'invalid' : username || ui.site === 'pgn' ? 'typing' : 'idle');
  return { ...v, username };
}

for (const b of $$('#site-switch button')) {
  b.addEventListener('click', () => {
    if (busy()) return;
    setSite(b.dataset.site);
    if (input.value) check(false);
    store.set('site', b.dataset.site);
  });
}

input.addEventListener('input', () => {
  if (busy()) return;
  const { username, site } = parseInput(input.value);
  if (site) {
    // A pasted profile link: keep only the name and follow the link's site.
    input.value = username;
    if (site !== ui.site) {
      setSite(site);
      const v = validate(username, site, { final: false });
      if (v.message) setMessage(v.message, 'note');
      else setMessage(`Switched to ${SITES[site].label} from the link.`, 'hint');
      setState(v.message ? 'invalid' : 'typing');
      return;
    }
  }
  check(false);
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy()) return;
  const v = check(true);
  if (!v.ok) {
    input.focus();
    return;
  }
  input.value = v.username;
  if (ui.site === 'pgn') {
    if (!pgnCount()) {
      setMessage('Paste your games or choose a PGN file first.', 'error');
      pgnText.focus();
      return;
    }
  } else {
    store.set('last', JSON.stringify({ site: ui.site, username: v.username }));
  }
  start(v.username);
});

function busy() {
  return form.classList.contains('is-busy');
}

function setBusy(on) {
  form.classList.toggle('is-busy', on);
  form.setAttribute('aria-busy', String(on));
  input.readOnly = on;
  depth.setDisabled(on);
  for (const b of $$('#time-switch button')) b.disabled = on;
  pgnText.readOnly = on;
  pgnFile.disabled = on;
  goLabel.textContent = on ? (ui.site === 'pgn' ? 'Reading' : 'Looking up') : 'Find my gaps';
  if (on) syncOther();
  if (on) {
    message.dataset.tone = 'hint';
    message.textContent = ui.site === 'pgn' ? 'Reading your games\u2026' : `Looking for ${input.value} on ${SITES[ui.site].label}\u2026`;
    input.setAttribute('aria-invalid', 'false');
  }
}

// ------------------------------------------------------------------ a run

let runs = 0;

async function start(username, adapterOptions = ui.adapterOptions, limit = depth.limit) {
  const pgn = ui.site === 'pgn' ? pgnText.value : '';
  // Answer the press in this frame; the adapter loads while the label already says so.
  const token = {};
  ui.run = token;
  setBusy(true);
  setState('submitting');
  const adapter = await createAdapter({ ...adapterOptions, nodes: depth.nodes });
  if (ui.run !== token) return null;
  const run = {
    id: ++runs,
    username,
    site: ui.site,
    timeClass: ui.site === 'pgn' ? 'all' : ui.time,
    adapter,
    controller: new AbortController(),
    counts: { fetchDone: 0, fetchTotal: 0, analyseDone: 0, analyseTotal: 0, fetched: false, games: 0 },
    smoother: new Smoother(),
    estimator: new Estimator(),
    findings: new Map(),
    limit,
    first: FIRST_REPORT_GAMES,
    firstReached: false,
    gaps: 0,
    quarter: 0,
    finished: false,
    live: null,
  };
  ui.run = run;
  const now = () => (adapter.now ? adapter.now() : performance.now());
  run.now = now;
  adapter
    .run({ site: run.site, username, limit: run.limit, timeClass: run.timeClass, signal: run.controller.signal, pgnText: pgn }, (ev) => {
      if (ui.run === run) onEvent(run, ev);
    })
    .then((summary) => { if (ui.run === run) finish(run, summary); })
    .catch((err) => { if (ui.run === run) fail(run, err); });
  return run;
}

function stepState(name, state, value) {
  const li = $(`.step[data-step="${name}"]`);
  li.dataset.state = state;
  if (value !== undefined) li.querySelector('.step-value').textContent = value;
}

/** Show the live view (once per run, at the first finished game) and swap it in for the picture. */
function ensureLive(run) {
  if (run.live) return run.live;
  liveHost.replaceChildren();
  const view = createLiveView(liveHost, { total: run.counts.analyseTotal });
  const scale = params.has('livepace') ? Number(params.get('livepace')) : 1;
  run.live = { view, feeder: new LiveFeeder(view, { scale: reducedMotion() ? Math.min(scale, 0.5) : scale }) };
  liveHost.hidden = false;
  document.body.dataset.live = 'on';
  announce('Showing your games as they are checked.');
  return run.live;
}

/** Back to the picture: the live view comes down. */
function leaveLive(run) {
  if (run?.live) {
    run.live.feeder.stop();
    run.live = null;
  }
  liveHost.hidden = true;
  liveHost.replaceChildren();
  document.body.removeAttribute('data-live');
}

function enterProgress(run) {
  leaveLive(null);
  for (const e of $$('[data-out="user"]')) e.textContent = run.username || 'your games';
  for (const e of $$('[data-out="site"]')) e.textContent = SITES[run.site].label;
  $('#progress-title').textContent = 'Downloading your games';
  $('#fetch-name').textContent = `Download recent ${run.timeClass === 'all' ? '' : `${run.timeClass} `}games`;
  stepState('lookup', 'done', 'Found');
  stepState('fetch', 'active', '');
  stepState('analyse', 'pending', '');
  $('#finding-list').replaceChildren();
  $('#findings-empty').hidden = false;
  $('#findings-title').textContent = 'First findings';
  $('[data-out="gaps"]').textContent = '';
  $('#estimate').textContent = formatRemaining(null);
  setBatch(run, 'waiting');
  $('#pct').textContent = '0%';
  $('#bar').setAttribute('aria-valuenow', '0');
  $('#bar').setAttribute('aria-valuetext', 'Starting');
  $('#bar-fill').style.transform = 'translateX(-100%)';
  setBusy(false);
  setState('importing');
  showView('progress', { focus: $('#progress-title') });
  picture.startReading(run.username, run.limit);
  announce(`Found ${run.username} on ${SITES[run.site].label}. Downloading games.`);
  loop(run);
}

/**
 * The "first report" line and its mark on the bar. The report is built from the
 * first batch of games and sharpens as the rest finish, so the bar says where
 * that first batch ends.
 */
function setBatch(run, phase) {
  const note = $('#batch');
  const text = $('#batch-text');
  const mark = $('#bar-mark');
  const total = run.counts.analyseTotal;
  const first = run.first;
  const single = phase !== 'waiting' && total <= first;
  note.hidden = false;
  note.dataset.reached = String(phase === 'reached' && !single);
  mark.hidden = phase === 'waiting' || single;
  if (!mark.hidden) mark.style.left = `${(FETCH_SHARE + (1 - FETCH_SHARE) * (first / total)) * 100}%`;
  if (phase === 'waiting') text.textContent = `Your first report comes after ${first} games. It sharpens as more games finish.`;
  else if (single) text.textContent = `Your report is ready when all ${plural(total, 'game')} are checked.`;
  else if (phase === 'analysing') text.textContent = `First report after ${first} games. It sharpens as the other ${total - first} finish.`;
  else text.textContent = `First report ready, from ${first} games. It is sharpening as the other ${total - first} finish.`;
}

function onEvent(run, ev) {
  const c = run.counts;
  switch (ev.type) {
    case 'found':
      enterProgress(run);
      break;
    case 'fetch':
      c.fetchDone = ev.done;
      c.fetchTotal = ev.total;
      c.games = ev.games;
      if (ev.interrupted) run.interrupted = true;
      // A filtered walk back can pass many months with nothing to count: say which one is being read.
      stepState('fetch', 'active', [ev.month && `Month ${ev.month} of ${ev.months}`, ev.games && plural(ev.games, 'game')].filter(Boolean).join(' \u00b7 '));
      break;
    case 'fetched':
      c.fetched = true;
      c.games = ev.games;
      c.analyseTotal = ev.games;
      stepState('fetch', 'done', plural(ev.games, 'game'));
      stepState('analyse', 'active', `0 of ${ev.games}`);
      $('#progress-title').textContent = 'Checking every move';
      setState('analysing');
      run.estimator.add(run.now(), 0, ev.games);
      run.first = Math.min(run.first, ev.games);
      setBatch(run, 'analysing');
      announce(run.interrupted ? `The download was cut off after ${plural(ev.games, 'game')}. Checking every move.`
        : run.timeClass !== 'all' && ev.games < run.limit
        ? `Only ${plural(ev.games, `${run.timeClass} game`)} found; you asked for ${run.limit}. Checking every move.`
        : `${plural(ev.games, 'game')} downloaded. Checking every move.`);
      break;
    case 'analyse': {
      c.analyseDone = Math.max(c.analyseDone, ev.done);
      c.analyseTotal = ev.total;
      stepState('analyse', 'active', `${Math.floor(c.analyseDone)} of ${ev.total}`);
      run.estimator.add(run.now(), c.analyseDone, ev.total);
      if (!run.firstReached && c.analyseDone >= run.first) {
        run.firstReached = true;
        setBatch(run, 'reached');
        if (ev.total > run.first) announce(`Your first report is ready, from ${run.first} games. It sharpens as more games finish.`);
      }
      if (ev.game) picture.feed(ev.game, ev.total);
      const q = Math.floor((c.analyseDone / ev.total) * 4);
      if (q > run.quarter && q < 4) {
        run.quarter = q;
        const left = run.estimator.remaining(run.now());
        announce(`${Math.floor(c.analyseDone)} of ${ev.total} games checked. ${formatRemaining(left)}.`);
      }
      break;
    }
    case 'loaded':
      picture.addLoaded(ev.games);
      break;
    case 'game':
      ensureLive(run).feeder.push(ev.game);
      break;
    case 'finding':
      addFinding(run, ev.finding);
      break;
    default:
      break;
  }
}

function addFinding(run, f) {
  run.gaps += 1;
  const list = $('#finding-list');
  let entry = run.findings.get(f.type);
  if (!entry) {
    const li = el('li', 'finding');
    const name = el('span', 'finding-name', GAP_TYPES[f.type]?.label || f.label);
    const count = el('span', 'finding-count');
    const track = el('span', 'finding-track');
    const fill = el('span', 'finding-fill');
    track.setAttribute('aria-hidden', 'true');
    track.append(fill);
    li.append(name, count, track);
    entry = { li, count, fill, n: 0 };
    run.findings.set(f.type, entry);
    list.append(li); // in order of first appearance: rows never jump about
    $('#findings-empty').hidden = true;
    if (run.findings.size === 1) announce(`First gap found: ${name.textContent.toLowerCase()}.`);
    // "new" marks the latest new kind of gap, for a moment; at most one at a time.
    for (const x of run.findings.values()) x.li.classList.remove('is-new');
    li.classList.add('is-new');
    clearTimeout(run.newTimer);
    run.newTimer = setTimeout(() => li.classList.remove('is-new'), 2400);
  }
  entry.n += 1;
  entry.count.textContent = String(entry.n);
  entry.li.setAttribute('aria-label', `${entry.li.firstChild.textContent}: ${plural(entry.n, 'time')}`);
  const max = Math.max(...[...run.findings.values()].map((x) => x.n));
  for (const x of run.findings.values()) x.fill.style.transform = `translateX(${(x.n / max - 1) * 100}%)`;
  $('[data-out="gaps"]').textContent = `${plural(run.gaps, 'gap')} so far`;
}

/** One animation loop per run: the bar glides, the percentage and estimate follow. */
function loop(run) {
  let last = performance.now();
  let lastText = '';
  let lastPct = -1;
  const fill = $('#bar-fill');
  const bar = $('#bar');
  const frame = (t) => {
    if (ui.run !== run || ui.view !== 'progress') return;
    const dt = Math.min(100, t - last);
    last = t;
    run.smoother.setTarget(trueFraction(run.counts));
    run.smoother.step(dt, reducedMotion());
    const v = run.smoother.value;
    fill.style.transform = `translateX(${(v - 1) * 100}%)`;
    const pct = Math.floor(v * 100 + 1e-6);
    if (pct !== lastPct) {
      lastPct = pct;
      $('#pct').textContent = `${pct}%`;
      bar.setAttribute('aria-valuenow', String(pct));
    }
    const text = run.counts.fetched
      ? formatRemaining(run.finished ? 0 : run.estimator.remaining(run.now()))
      : 'Estimating time left';
    if (text !== lastText) {
      lastText = text;
      $('#estimate').textContent = text;
      bar.setAttribute('aria-valuetext', `${pct}%. ${text}.`);
    }
    if (run.finished && v >= 0.999) {
      run.onFull?.();
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function finish(run, summary) {
  run.finished = true;
  run.counts.analyseDone = run.counts.analyseTotal;
  stepState('analyse', 'done', `${summary.games} of ${summary.games}`);
  picture.stop();
  run.live?.feeder.flush();
  // Let the bar reach the end, so the last thing seen is 100%, then show the result.
  const show = () => {
    if (ui.run !== run) return;
    run.onFull = null;
    setTimeout(() => { if (ui.run === run) showDone(run, summary); }, reducedMotion() ? 0 : durationMs('--dur-page'));
  };
  if (ui.view === 'progress') run.onFull = show;
  else show();
}

function fail(run, err) {
  const code = err?.code || 'network';
  if (code === 'aborted') return;
  picture.stop();
  leaveLive(run);
  if (code === 'unknown-user') {
    ui.run = null;
    setBusy(false);
    showView('home');
    picture.showHero();
    setMessage(`We couldn't find ${run.username} on ${SITES[run.site].label}. Check the spelling, or try ${run.site === 'chesscom' ? 'Lichess' : 'chess.com'}.`, 'error');
    setState('unknown');
    input.focus();
    input.select();
    return;
  }
  setBusy(false);
  if (code === 'no-games') return showEmpty(run, err);
  if (code === 'no-engine') return showNoEngine(run);
  const failedStep = run.counts.fetched ? 'analyse' : run.counts.fetchTotal ? 'fetch' : 'lookup';
  stepState(failedStep, 'failed');
  return showNetwork(run, err);
}

function cancel() {
  const run = ui.run;
  if (!run) return;
  run.controller.abort();
  ui.run = null; // anything the adapter still sends is ignored from now on
  picture.stop();
  leaveLive(run);
  showCancelled(run);
}

$('#cancel').addEventListener('click', cancel);

// ------------------------------------------------------------------ outcomes

function outcome(run, { state, tone, icon, title, lead, actions, level = '', results = null, meta = null, code = null, moment = null }) {
  leaveLive(run);
  for (const e of $$('[data-out="user"]')) e.textContent = run.username || 'your games';
  for (const e of $$('[data-out="site"]')) e.textContent = SITES[run.site].label;
  const mark = $('#outcome-mark');
  mark.dataset.tone = tone;
  mark.innerHTML = ICONS[icon];
  $('#outcome-title').textContent = title;
  $('#outcome-lead').textContent = lead;
  $('#result-level').textContent = level;
  $('#result-level').hidden = !level;
  const list = $('#result-list');
  list.replaceChildren(...(results || []));
  list.hidden = !results;
  const m = $('#result-meta');
  m.textContent = meta || '';
  m.hidden = !meta;
  const c = $('#outcome-code');
  c.textContent = code || '';
  c.hidden = !code;
  const box = $('#outcome-actions');
  box.replaceChildren(...actions);
  setState(state);
  showView('outcome', { focus: $('#outcome-title') });
  if (moment) picture.showMoment(moment); else picture.showHero();
}

function button(text, onClick, { primary = false } = {}) {
  const b = el('button', primary ? 'btn btn--primary' : 'btn', text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function link(text, href, { primary = false } = {}) {
  const a = el('a', primary ? 'btn btn--primary' : 'btn', text);
  a.href = href;
  return a;
}

function backHome({ site = null, clear = false } = {}) {
  ui.run = null;
  if (site) setSite(site);
  if (clear) input.value = '';
  showView('home');
  picture.showHero();
  check(false);
  input.focus();
  if (!clear) input.select();
}

/** The player's costliest flagged move, as a line for the picture. Null when there is none. */
function costliestMoment(results) {
  if (!results) return null;
  const top = [...results.report.positions].sort((a, b) => b.record.drop - a.record.drop)[0];
  if (!top) return null;
  const r = top.record;
  const name = GAP_TYPES[top.gap.label]?.label || top.gap.label;
  const game = results.games.find((g) => g.index === top.game.index);
  const against = game ? (r.color === 'white' ? game.headers.Black : game.headers.White) : '';
  return {
    fen: r.fen,
    color: r.color,
    kicker: 'Your costliest moment',
    text: `Move ${r.move_number}${against ? ` against ${against}` : ''}: you played ${r.san} (${name.toLowerCase()}). This is the position before it.`,
  };
}

/** A gap seen in fewer games than this is not called a habit. */
const HABIT_GAMES = 3;

/**
 * The gaps of a finished run, in the report page's order: the same ranking (rankByImpact), the
 * same "seen at least once" filter. The mock keeps no report, so its tally is used as it comes.
 */
function gapRows(summary) {
  const report = summary.results?.report;
  const rows = report
    ? rankByImpact(report)
    : summary.findings.filter((f) => f.type !== 'other').map((f) => ({ ...f, measured: summary.games }));
  return rows.filter((r) => r.games > 0);
}

const gapLabel = (row) => GAP_TYPES[row.type]?.label || row.label || row.type;

/** The line over the list. ``top`` is what is listed, ``seen`` every gap that showed up at all. */
function doneLead(summary, top, seen) {
  const across = plural(summary.games, 'game');
  if (!top.length) return `Nothing stood out across ${across}.`;
  const habit = (r) => r.games >= HABIT_GAMES;
  if (summary.games < HABIT_GAMES) {
    return `With only ${across}, it is too soon to call anything a habit: that takes the same gap in ${HABIT_GAMES} games.`;
  }
  if (!seen.some(habit)) {
    return `Nothing repeated enough to call a habit: no gap showed up in ${HABIT_GAMES} or more of your ${across}.`;
  }
  const these = `Across your last ${across}, ${top.length === 1 ? 'this cost' : 'these cost'} you the most.`;
  if (habit(top[0])) return `${these} Start with the first.`;
  const first = top.find(habit);
  // A habit can rank below the three listed; name it, so "nothing repeats" is never implied.
  if (!first) return `${these} None of them repeated much; ${gapLabel(seen.find(habit)).toLowerCase()} did, see your report.`;
  return `${these} Start with ${gapLabel(first).toLowerCase()}, which keeps coming back.`;
}

/** "rapid", "bullet and blitz": time controls in a sentence (Lichess writes ultraBullet as one word). */
const controls = (list) => list.map((c) => c.toLowerCase()).join(' and ');

/**
 * The level and where it comes from, in the words the stored results back up, and a plain line when
 * the download broke off or the chosen time control had fewer games than the depth asks for. '' for the mock, which has no level.
 */
function levelText(run, summary) {
  const level = summary.level;
  if (!level) return '';
  const said = [];
  const only = summary.timeClass === 'all' ? null : summary.timeClass;
  if (summary.interrupted) {
    said.push(`The download was cut off, so this covers only the ${plural(summary.found, only ? `${only} game` : 'game')} that arrived. Run it again to get the rest.`);
  } else if (only && summary.found < summary.wanted) {
    said.push(`We found ${plural(summary.found, `${only} game`)}, fewer than the ${summary.wanted} asked for${summary.capped ? ', and did not look further back' : ''}.`);
  }
  const control = level.timeClass && controls([level.timeClass]);
  if (level.rating === null) {
    said.push('These games carry no rating, so no level is shown.');
    return said.join(' ');
  }
  said.push(`Your level: ${control ? `${control} ` : ''}rating ${level.rating}.`);
  if (only) return said.join(' ');
  if (!control) said.push('It is from your newest rated game; these games do not say which time control it was.');
  else if (level.unrated.length) said.push(`Your ${controls(level.unrated)} games have no rating, so it comes from ${control}.`);
  else if (level.tied.length) said.push(`${controls(level.tied)} games were played as often; your ${control} rating is the more recent.`.replace(/^./, (c) => c.toUpperCase()));
  else if (level.games < level.total) said.push(`It is your most played time control here, ${level.games} of ${level.total} games.`);
  return said.join(' ');
}

function showDone(run, summary) {
  const seen = gapRows(summary);
  const top = seen.slice(0, 3);
  const results = top.map((r, i) => {
    const li = el('li', 'result');
    const blurb = GAP_TYPES[r.type]?.blurb || '';
    li.append(
      el('span', 'result-rank', String(i + 1)),
      el('span', 'result-name', gapLabel(r)),
      el('span', 'result-count', `${r.games} of ${r.measured} ${r.type === 'threw_away_win' ? 'winning games' : 'games'}`),
      el('span', 'result-blurb', r.games < HABIT_GAMES ? `Not a habit yet. ${blurb}` : blurb),
    );
    return li;
  });
  const none = top.length === 0;
  const habit = top.find((r) => r.games >= HABIT_GAMES);
  if (summary.username) run.username = summary.username;
  const kept = summary.saved ? summary.saved.ok : true; // the mock keeps nothing and says nothing about it
  outcome(run, {
    state: 'done',
    tone: 'success',
    icon: 'done',
    title: 'Your report is ready',
    lead: doneLead(summary, top, seen),
    level: levelText(run, summary),
    results: none ? null : results,
    meta: `${plural(summary.games, 'game')} · ${fmt.format(summary.moves)} of your moves checked · ${formatDuration(summary.elapsedMs)}${kept ? '' : ' · too large to keep in this browser'}`,
    moment: costliestMoment(summary.results),
    actions: [
      link('See your gaps', 'report.html', { primary: true }),
      link('Start fixing them', 'plan.html'),
      link('Review a game', 'review.html'),
      el('p', 't-caption', kept
        ? 'Kept in this browser only. The plan is built from your own positions.'
        : 'We could not keep the results in this browser (storage is full or blocked), so the report will show its sample until you run this again.'),
    ],
  });
  let said = 'No clear gaps found.';
  if (habit) said = `${habit === top[0] ? 'Your biggest gap' : 'A gap that keeps coming back'} is ${gapLabel(habit).toLowerCase()}.`;
  else if (!none) said = 'Nothing has repeated enough to call a habit.';
  announce(`Your report is ready. ${said}`);
}

function showEmpty(run, err) {
  if (run.site === 'pgn') {
    return outcome(run, {
      state: 'empty',
      tone: 'warning',
      icon: 'empty',
      title: 'No games to read there',
      lead: err?.message || 'We found no games in that text.',
      actions: [button('Change the games', () => backHome(), { primary: true })],
    });
  }
  const other = run.site === 'chesscom' ? 'lichess' : 'chesscom';
  if (run.timeClass !== 'all') {
    return outcome(run, {
      state: 'empty',
      tone: 'warning',
      icon: 'empty',
      title: `No ${run.timeClass} games found`,
      lead: err?.message || `${run.username} has no ${run.timeClass} games on ${SITES[run.site].label}.`,
      actions: [
        button('Read all time controls', () => { setTime('all'); retry(run, 'all'); }, { primary: true }),
        button('Change username', () => backHome()),
      ],
    });
  }
  return outcome(run, {
    state: 'empty',
    tone: 'warning',
    icon: 'empty',
    title: 'No games to read yet',
    lead: `${run.username} has no finished games on ${SITES[run.site].label}. Play a few and come back, or try your ${SITES[other].label} account.`,
    actions: [
      button(`Try ${SITES[other].label}`, () => backHome({ site: other }), { primary: true }),
      button('Change username', () => backHome()),
    ],
  });
}

function showNoEngine(run) {
  outcome(run, {
    state: 'network',
    tone: 'danger',
    icon: 'network',
    title: 'The analysis engine is not here',
    lead: 'Your games are checked by an engine that runs in this browser, and its files are missing from this copy of the site. If you run the site yourself, build them and reload.',
    code: BUILD_COMMAND,
    actions: [button('Try again', () => retry(run), { primary: true })],
  });
}

function showNetwork(run, err) {
  const code = err?.code;
  let title = `Couldn't reach ${SITES[run.site].label}`;
  if (code === 'engine') title = 'The engine stopped';
  else if (code === 'rate-limit') title = `${SITES[run.site].label} asked us to slow down`;
  else if (run.site === 'pgn') title = 'Something went wrong';
  const lead = code === 'engine' || code === 'rate-limit'
    ? `${err.message} Nothing is lost; try again.`
    : `${err?.message || 'The connection dropped.'} Check that you are online, then try again; nothing is lost.`;
  const actions = [
    button('Try again', () => retry(run), { primary: true }),
    button(run.site === 'pgn' ? 'Change the games' : 'Change username', () => backHome()),
  ];
  // When the browser cannot reach the site, a file is the way round.
  if (run.site !== 'pgn' && code !== 'engine') actions.push(button('Use a PGN file instead', () => backHome({ site: 'pgn' })));
  outcome(run, { state: 'network', tone: 'danger', icon: 'network', title, lead, actions });
}

function showCancelled(run) {
  const done = Math.floor(run.counts.analyseDone);
  const total = run.counts.analyseTotal;
  outcome(run, {
    state: 'cancelled',
    tone: 'neutral',
    icon: 'cancelled',
    title: 'Stopped',
    lead: total
      ? `You stopped after ${done} of ${total} games. Nothing was kept, so starting again begins from the top.`
      : 'You stopped before any games were checked. Nothing was kept.',
    actions: [
      button('Start again', () => retry(run), { primary: true }),
      button(run.site === 'pgn' ? 'Change the games' : 'Change username', () => backHome()),
    ],
  });
}

function retry(run, timeClass = run.timeClass) {
  setSite(run.site);
  if (run.site !== 'pgn') setTime(timeClass);
  input.value = run.username;
  showView('home', { instant: true });
  start(run.username);
}

// ------------------------------------------------------------------ theme

const themeButton = $('#theme-toggle');
function currentTheme() {
  return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function labelTheme() {
  themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
}
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  store.set('theme', next);
  labelTheme();
});
labelTheme();

// ------------------------------------------------------------------ start up

function restore() {
  const site = store.get('site');
  if (site && SITES[site]) setSite(site);
  try {
    const last = JSON.parse(store.get('last') || 'null');
    if (last && SITES[last.site] && typeof last.username === 'string') {
      setSite(last.site);
      input.value = last.username;
    }
  } catch { /* ignore a damaged entry */ }
}

const app = { input, form, setSite, check, start, cancel, ui, showView, setState, depth, calibrate };

setSite(ui.site);
setTime(ui.time);
if (mock) $('#foot-note').textContent = 'Not affiliated with chess.com or Lichess. Sample data: the mock adapter is on.';
const jump = params.get('state');
if (jump) {
  devState(jump, app);
} else {
  restore();
  syncOther();
  setState(input.value ? 'typing' : 'idle');
  // Desktop only: on a phone the keyboard would cover the page before it is read.
  if (matchMedia('(pointer: fine)').matches) {
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }
}
if (!jump) calibrate(); // dev states start the measuring themselves
if (params.get('dev')) mountDevBar(jump);
