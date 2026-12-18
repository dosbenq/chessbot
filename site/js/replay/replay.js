// The replay page (#213, story CB-20): replay a game, stop at each flagged
// moment, ask for a better move. The rules are in session.js; this file is the
// board, the panel and the keyboard.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { PRODUCT_NAME } from '../app/config.js';
import { GAPS } from '../report/copy.js';
import { SAMPLE_GAMES } from './sample.js';
import { niceDate } from './stored.js';
import { createSession, chooseFromQuery, spellLine, parseUci, playOut, MARGIN } from './session.js';
import { loadEngine } from './engine.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { gamesFromStored, replayGame } from './stored.js';
import { loadMoreGames, createAnalyser } from '../app/background.js';
import { loadResults } from '../app/results.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
const STEP_MS = 650;

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
$('[data-brand]').setAttribute('aria-label', `${PRODUCT_NAME}, home`);
document.title = `${document.title} · ${PRODUCT_NAME}`;

// ---------------------------------------------------------------- theme

const themeButton = $('#theme-toggle');
const currentTheme = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const labelTheme = () => themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try { localStorage.setItem('gf-theme', next); } catch { /* private mode */ }
  labelTheme();
});
labelTheme();

// ---------------------------------------------------------------- setup

const panel = $('#panel');
// The player's own games when the start page stored them (#232), else the sample games.
const stored = readResults();
const own = stored.state === 'real';
const GAMES = own ? gamesFromStored(stored.results) : SAMPLE_GAMES;
const choice = chooseFromQuery(GAMES, location.search, { own });
const gameLabel = (g) => (own ? `Game ${Number(g.id) + 1}` : g.id);
const replayable = () => GAMES.filter((g) => g.moments.length);
const gameList = () => `<ul class="rp-games" role="list">${replayable().map((g) => `<li><a href="?game=${g.id}" class="rp-game"><span class="t-mono">${esc(gameLabel(g))}</span><span>${esc(g.white.name)} v ${esc(g.black.name)}</span><span class="t-subtle">${g.moments.length} flagged ${g.moments.length === 1 ? 'moment' : 'moments'}</span></a></li>`).join('')}</ul>`;
const noteEl = $('#sample-note');
noteEl.textContent = sourceNote(stored, {
  what: 'the games on this page',
  sampleNote: 'Sample games: the players, ratings and dates are made up. The positions and their checked reasons are real output of the gap classifier.',
});

// ---------------------------------------------------------------- more of your games (#273)
// Other recent games of an account import, listed from a cached list; one is analysed only when it is clicked.

const dateText = (d) => (d ? niceDate(d.replace(/-/g, '.')) : 'No date');
const RESULT_WORD = { win: 'Won', loss: 'Lost', draw: 'Drew', unknown: 'No result' };
const sectionEl = $('#more-games');
const analyser = createAnalyser();
let more = null; // {games, fetchedAt, stale}
let moreProblem = '';
let loading = false;
let rowNote = new Map(); // pgn -> message under a row
const analysedHere = new Set(); // games added on this visit that have nothing to replay: the row stays, marked

function renderMore() {
  if (!more && !loading && !moreProblem) { sectionEl.hidden = true; return; }
  sectionEl.hidden = false;
  const s = analyser.state;
  const busy = analyser.busy;
  const rows = (more?.games || []).map((g, i) => {
    const mine = busy && s.pgn === g.pgn;
    const note = rowNote.get(g.pgn) || '';
    const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
    const label = `${esc(g.opponent)}${g.color ? `, you played ${g.color}` : ''}`;
    return `<li><button type="button" class="rp-more-row${mine ? ' is-running' : ''}" data-i="${i}" ${busy || analysedHere.has(g.pgn) ? 'disabled' : ''} aria-label="Analyse the game against ${label}">
      <span class="rp-more-date t-mono">${esc(dateText(g.date))}</span>
      <span class="rp-more-opp">${esc(g.opponent)}<span class="rp-more-colm">${g.color ? ` · ${g.color === 'white' ? 'White' : 'Black'}` : ''}</span></span>
      <span class="rp-more-col t-subtle">${g.color ? (g.color === 'white' ? 'White' : 'Black') : ''}</span>
      <span class="rp-more-res rp-more-res--${g.result}">${RESULT_WORD[g.result]}</span>
      <span class="rp-more-act">${mine ? `Move ${Math.max(1, s.done)} of ${s.total}` : analysedHere.has(g.pgn) ? 'Analysed' : 'Analyse'}</span>
      ${mine ? `<span class="rp-more-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${s.total}" aria-valuenow="${s.done}"><span style="width:${pct}%"></span></span>` : ''}
    </button>${note ? `<p class="rp-more-note t-caption" role="status">${esc(note)}</p>` : ''}</li>`;
  }).join('');
  const status = loading ? 'Looking for more of your games.'
    : moreProblem ? moreProblem
    : !more.games.length ? 'No other recent games to add.'
    : `${more.games.length - analysedHere.size} more ${more.games.length - analysedHere.size === 1 ? 'game' : 'games'}, newest first. Pick one to analyse it; it joins your path and opens here.${more.stale ? ' Could not refresh just now, so this list may be out of date.' : ''}`;
  sectionEl.innerHTML = `<div class="rp-more-head"><h2 class="rp-h2" id="more-h">More of your games</h2>
    <button type="button" class="btn btn--ghost" data-act="refresh" ${loading || busy ? 'disabled' : ''}>Refresh</button></div>
    <p class="rp-text" id="more-status" role="status">${esc(status)}</p>
    ${rows ? `<ul class="rp-more-list" role="list">${rows}</ul>` : ''}`;
}

async function refreshMore(force = false) {
  loading = true;
  moreProblem = '';
  renderMore();
  try {
    const r = await loadMoreGames({ force });
    more = r.applicable ? r : null;
  } catch (err) {
    moreProblem = `Could not fetch more of your games just now: ${err?.message || 'offline'}`;
  }
  loading = false;
  renderMore();
}

sectionEl.addEventListener('click', async (e) => {
  if (e.target.closest('[data-act=refresh]')) return refreshMore(true);
  const row = e.target.closest('.rp-more-row');
  if (!row || analyser.busy || !more) return;
  const g = more.games[Number(row.dataset.i)];
  if (!g) return;
  rowNote.delete(g.pgn);
  const unsub = analyser.subscribe(renderMore);
  const run = analyser.analyse(g.pgn);
  renderMore();
  try {
    const r = await run;
    const results = loadResults();
    const added = results?.games.find((x) => x.index === r.index);
    const game = added && replayGame(added, results.report.positions);
    if (game?.moments.length) { location.href = `?game=${r.index}`; return; }
    rowNote.set(g.pgn, 'Analysed and added to your path. No flagged moments in this game, so there is nothing to replay.');
    analysedHere.add(g.pgn);
  } catch (err) {
    rowNote.set(g.pgn, err?.code === 'space' ? 'The browser has no room left to keep this game. Your other games are unchanged.' : `Could not analyse this game: ${err?.message || err}`);
  }
  unsub();
  renderMore();
});

if (own) refreshMore(false);

if (!choice.game) {
  $('#transport').hidden = true;
  $('#track').hidden = true;
  $('#kicker').textContent = 'Replay';
  new Board($('#board'), { movableColor: 'none' });
  const left = replayable().length;
  panel.innerHTML = `<h2 class="rp-h2">Nothing to replay here</h2><p class="rp-text">${esc(choice.problem || 'No game was chosen.')} ${left ? `Pick one of ${own ? 'your' : 'the sample'} games.` : 'None of the games analysed has a moment to replay.'}</p>${left ? gameList() : ''}`;
  $('#engine-note').textContent = '';
  await new Promise(() => {}); // nothing else to set up; the page is complete
}

const { game, gap } = choice;
const color = game.player === 'black' ? 'black' : 'white';
let engine = null;
let judgeImpl = null;
const session = createSession({ game, gap, judge: (m, u) => (judgeImpl ? judgeImpl(m, u) : Promise.resolve({ accepted: u === m.record.best })) });
const steps = session.steps;
const total = game.moves.length;

const board = new Board($('#board'), {
  orientation: color,
  movableColor: 'none',
  onMove: (m) => onUserMove(m),
});
const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
$('#board').setAttribute('aria-label', `Chess board, ${color} at the bottom`);

const opp = color === 'white' ? game.black : game.white;
const me = color === 'white' ? game.white : game.black;
$('#kicker').innerHTML = `Replay${own ? ` · ${esc(gameLabel(game))}` : ''} · <span class="rp-names"><span class="t-mono">${esc(me.name)}</span> v <span class="t-mono">${esc(opp.name)}</span></span>${game.date ? ` · ${esc(game.date)}` : ''}${gap && GAPS[gap] ? ` · ${esc(GAPS[gap].short)}` : ''}`;

// ---------------------------------------------------------------- state

let cursor = 0;
let mode = 'replay'; // 'replay', 'ask', 'review', 'done'
let timer = null;
let tab = 'better';
let note = ''; // the feedback line under the hints
let noteTone = '';
let judging = false;

const stop = () => (session.current ? session.current.ply : total);
const moveLabel = (k) => { // k plies played: the label of the last one
  if (!k) return 'Start position';
  const n = Math.ceil(k / 2);
  return `${n}${k % 2 ? '.' : '...'} ${steps[k].san}`;
};
const numbered = (fen, ply0, list) => list.map((m, i) => {
  const whiteMoved = m.color === 'w';
  const n = Math.floor((ply0 + i) / 2) + 1;
  return { ...m, label: whiteMoved ? `${n}. ${m.san}` : (i === 0 ? `${n}... ${m.san}` : m.san) };
});

function showPly(k, animate = true) {
  cursor = k;
  marks.clear({ fade: false });
  board.setPosition(steps[k].fen, { animate: animate && !prefersReduced() ? true : false, lastMove: k ? [steps[k].from, steps[k].to] : null });
  drawTrack();
}

function drawTrack() {
  const el = $('#track');
  const pct = (k) => `${(k / total) * 100}%`;
  const s = session.summary();
  el.innerHTML = `<span class="rp-fill" style="width:${pct(cursor)}"></span>` + session.moments.map((m, i) => {
    const o = s.items[i].outcome;
    return `<span class="rp-mark rp-mark--${o}${i === session.index && mode !== 'replay' && mode !== 'done' ? ' is-now' : ''}" style="left:${pct(m.ply)}"></span>`;
  }).join('');
  const where = cursor ? `Move ${Math.ceil(cursor / 2)} of ${Math.ceil(total / 2)}` : 'Start of the game';
  el.setAttribute('aria-label', `${where}. ${session.moments.length} flagged ${session.moments.length === 1 ? 'moment' : 'moments'}, ${s.items.filter((it) => it.outcome !== 'open').length} answered.`);
}

// ---------------------------------------------------------------- transport

const play = $('#t-play');
function setPlaying(on) {
  clearInterval(timer);
  timer = null;
  play.classList.toggle('is-playing', on);
  play.setAttribute('aria-label', on ? 'Pause the replay' : 'Play the replay');
  if (on) timer = setInterval(() => stepForward(), STEP_MS);
}
function stepForward() {
  if (mode !== 'replay') return;
  const next = cursor + 1;
  if (next >= stop()) {
    showPly(stop());
    enterAsk();
  } else {
    showPly(next);
  }
  syncTransport();
}
function stepBack() {
  if (mode !== 'replay' || cursor === 0) return;
  setPlaying(false);
  showPly(cursor - 1);
  syncTransport();
}
function syncTransport() {
  const live = mode === 'replay';
  $('#t-start').disabled = !live || cursor === 0;
  $('#t-back').disabled = !live || cursor === 0;
  $('#t-fwd').disabled = !live;
  play.disabled = !live;
  $('#t-skip').disabled = !live || cursor >= stop();
  if (live) renderReplay();
}
play.addEventListener('click', () => setPlaying(!timer));
$('#t-fwd').addEventListener('click', () => { setPlaying(false); stepForward(); });
$('#t-back').addEventListener('click', stepBack);
$('#t-start').addEventListener('click', () => { setPlaying(false); showPly(0); syncTransport(); });
$('#t-skip').addEventListener('click', () => { setPlaying(false); showPly(stop()); enterAsk(); syncTransport(); });

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (mode === 'replay') {
    if (e.key === 'ArrowRight' && !e.target.closest('.cb-board')) { setPlaying(false); stepForward(); e.preventDefault(); }
    else if (e.key === 'ArrowLeft' && !e.target.closest('.cb-board')) { stepBack(); e.preventDefault(); }
    else if (e.key === ' ' && e.target === document.body) { setPlaying(!timer); e.preventDefault(); }
  }
});

// ---------------------------------------------------------------- panel: replay

function renderReplay() {
  const n = session.moments.length;
  const first = cursor === 0 && !timer;
  panel.innerHTML = `
    <p class="t-overline rp-over">${n} flagged ${n === 1 ? 'moment' : 'moments'} in this game</p>
    <h2 class="rp-h2">${first ? 'Replay your game' : esc(moveLabel(cursor))}</h2>
    <p class="rp-text">${first
      ? 'The game plays through and stops at each move the analysis flagged. Then it is your turn to find a better one.'
      : `Next stop: move ${Math.floor(stop() / 2) + 1}, ${color === 'white' ? 'White' : 'Black'} to move. ${stop() - cursor} ${stop() - cursor === 1 ? 'move' : 'moves'} to go.`}</p>
    ${first ? '<div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="start">Start the replay</button></div>' : ''}
    <p class="rp-keys t-caption">Keys: <kbd>Space</kbd> play or pause, <kbd>←</kbd> <kbd>→</kbd> step.</p>`;
  const b = panel.querySelector('[data-act=start]');
  if (b) b.addEventListener('click', () => { setPlaying(true); stepForward(); });
}

// ---------------------------------------------------------------- panel: ask

function enterAsk() {
  setPlaying(false);
  mode = 'ask';
  note = '';
  noteTone = '';
  judging = false;
  board.setMovableColor(color);
  marks.clear({ fade: false });
  renderAsk();
  drawTrack();
  panel.focus({ preventScroll: true });
}

function hintsHtml() {
  const shown = session.shownHints();
  const done = shown.length >= 3;
  return `<ol class="rp-hints" aria-label="Hints">${[1, 2, 3].map((i) => {
    const h = shown[i - 1];
    const label = ['Which piece', 'Which square', 'The move'][i - 1];
    return `<li class="rp-hint${h ? ' is-open' : ''}"><span class="rp-hint-n t-mono">${i}</span><span class="rp-hint-body"><span class="rp-hint-label">${label}</span>${h ? `<span class="rp-hint-text">${esc(h.text)}</span>` : ''}</span></li>`;
  }).join('')}</ol>
  <div class="rp-actions">
    <button type="button" class="btn" data-act="hint" ${done || judging ? 'disabled' : ''}>${done ? 'No more hints' : `Show hint ${shown.length + 1} of 3`}</button>
    <button type="button" class="btn btn--ghost" data-act="giveup" ${judging ? 'disabled' : ''}>Show the answer</button>
  </div>`;
}

function renderAsk() {
  const m = session.current;
  const { record } = m;
  const side = record.color === 'white' ? 'White' : 'Black';
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${session.index + 1} of ${session.moments.length} · move ${record.move_number}</p>
    <h2 class="rp-h2">Find a better move</h2>
    <p class="rp-text">${side} to move. In the game you played <span class="t-mono rp-played">${esc(record.san)}</span>, which cost you ${Math.round(record.drop * 100)} points of expected score. Move a piece on the board to answer.</p>
    ${hintsHtml()}
    <p class="rp-note ${noteTone}" id="note" role="status">${esc(note)}</p>`;
  panel.querySelector('[data-act=hint]').addEventListener('click', onHint);
  panel.querySelector('[data-act=giveup]').addEventListener('click', onGiveUp);
}

function setNote(text, tone = '') {
  note = text;
  noteTone = tone;
  const el = $('#note');
  if (el) { el.textContent = text; el.className = `rp-note ${tone}`; }
}

function onHint() {
  const h = session.hint();
  if (!h) return;
  marks.set(h.marks.map((x) => ({ ...x })));
  renderAsk();
  panel.querySelector('[data-act=hint]').focus({ preventScroll: true });
}

async function onUserMove(m) {
  if (mode !== 'ask' || judging) return;
  const uci = m.from + m.to + (m.promotion || '');
  judging = true;
  board.setMovableColor('none');
  setNote(engine ? 'Checking with the engine.' : '');
  const r = await session.submit(uci);
  judging = false;
  if (r.accepted) return enterReview(r, m);
  board.undo();
  board.setMovableColor(color);
  const where = engine ? '' : ' Without the engine only the recorded move is accepted.';
  setNote(r.verdict === 'played'
    ? 'That is the move you played in the game. Try another.'
    : `That is not it${r.engine ? `: it gives up more than ${Math.round(MARGIN * 100)} points of expected score against the best move` : ''}.${where} Try again, or ask for a hint.`, 'is-bad');
}

function onGiveUp() {
  session.giveUp();
  enterReview({ verdict: 'missed' }, null);
}

// ---------------------------------------------------------------- panel: review

function lines(record) {
  return {
    better: spellLine(record.fen, record.best_line),
    game: spellLine(record.fen, [record.move, ...record.reply_line]),
  };
}

function enterReview(r, answer) {
  mode = 'review';
  tab = 'better';
  board.setMovableColor('none');
  const record = session.current.record;
  const outcome = session.outcomes[session.index].outcome;
  renderReview(r, outcome, answer);
  showArrows(record);
  drawTrack();
  panel.focus({ preventScroll: true });
}

function showArrows(record) {
  const b = parseUci(record.best);
  const p = parseUci(record.move);
  marks.set([{ from: b.from, to: b.to, color: 'green' }, { from: p.from, to: p.to, color: 'red' }]);
}

function verdictHtml(r, outcome) {
  const record = session.current.record;
  const bestSan = spellLine(record.fen, [record.best])[0]?.san || record.best;
  const hints = session.outcomes[session.index].hints;
  if (r.verdict === 'missed') return `<span class="tag tag--danger">Missed</span><p class="rp-text">The better move was <span class="t-mono">${esc(bestSan)}</span>.</p>`;
  const how = outcome === 'found' ? 'Found it' : `Found it with ${hints} ${hints === 1 ? 'hint' : 'hints'}`;
  if (r.verdict === 'equal') return `<span class="tag tag--success">${how}</span><p class="rp-text">Not the recorded move, but the engine scores it within ${Math.round(MARGIN * 100)} points of the best, <span class="t-mono">${esc(bestSan)}</span>. Accepted.</p>`;
  return `<span class="tag ${outcome === 'found' ? 'tag--success' : 'tag--warning'}">${how}</span><p class="rp-text">The best move was <span class="t-mono">${esc(bestSan)}</span>.</p>`;
}

function chipsHtml(record) {
  const l = lines(record);
  const list = numbered(record.fen, record.ply, l[tab]);
  const sel = chipSel;
  return `<ol class="rp-line" aria-label="${tab === 'better' ? 'The better line' : 'What happened in the game'}">
    <li><button type="button" class="rp-chip${sel === 0 ? ' is-on' : ''}" data-ply="0">Start</button></li>
    ${list.map((m, i) => `<li><button type="button" class="rp-chip t-mono${sel === i + 1 ? ' is-on' : ''}" data-ply="${i + 1}">${esc(m.label)}</button></li>`).join('')}</ol>`;
}

let chipSel = 0;
function renderReview(r, outcome) {
  const m = session.current;
  const { record, gap: g } = m;
  const last = session.index + 1 >= session.moments.length;
  chipSel = 0;
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${session.index + 1} of ${session.moments.length} · ${esc(GAPS[g.label]?.short || g.label.replace(/_/g, ' '))}</p>
    <div class="rp-verdict">${verdictHtml(r, outcome)}</div>
    <h3 class="rp-h3">Why it mattered</h3>
    <p class="rp-text rp-reason">${esc(g.reason)}</p>
    <div class="rp-linehead">
      <h3 class="rp-h3">The line</h3>
      <div class="seg" role="group" aria-label="Which line">
        <button type="button" data-tab="better" aria-pressed="${tab === 'better'}">Better</button>
        <button type="button" data-tab="game" aria-pressed="${tab === 'game'}">In the game</button>
      </div>
    </div>
    <div id="line">${chipsHtml(record)}</div>
    <div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="next">${last ? 'See the summary' : 'Continue the replay'}</button></div>`;
  panel.querySelector('[data-act=next]').addEventListener('click', onNext);
  for (const b of panel.querySelectorAll('[data-tab]')) b.addEventListener('click', () => {
    tab = b.dataset.tab;
    for (const o of panel.querySelectorAll('[data-tab]')) o.setAttribute('aria-pressed', String(o === b));
    goLine(0);
  });
  panel.querySelector('#line').addEventListener('click', (e) => {
    const c = e.target.closest('[data-ply]');
    if (c) goLine(Number(c.dataset.ply), true);
  });
}

function goLine(k, keepFocus = false) {
  const record = session.current.record;
  const l = lines(record)[tab];
  chipSel = k;
  const fen = k === 0 ? record.fen : l[k - 1].fen;
  board.setPosition(fen, { animate: !prefersReduced(), lastMove: k ? [l[k - 1].from, l[k - 1].to] : null });
  if (k === 0) showArrows(record); else marks.clear({ fade: false });
  $('#line').innerHTML = chipsHtml(record);
  if (keepFocus) panel.querySelector(`[data-ply="${k}"]`)?.focus({ preventScroll: true });
}

function onNext() {
  marks.clear({ fade: false });
  const phase = session.next();
  if (phase === 'done') return enterDone();
  mode = 'replay';
  showPly(cursor, false);
  syncTransport();
  setPlaying(true);
}

// ---------------------------------------------------------------- panel: done

function enterDone() {
  mode = 'done';
  setPlaying(false);
  board.setMovableColor('none');
  drawTrack();
  syncTransport();
  const s = session.summary();
  const word = { found: 'Found', hinted: 'With hints', missed: 'Missed', open: 'Skipped' };
  panel.innerHTML = `
    <p class="t-overline rp-over">Summary</p>
    <h2 class="rp-h2">${s.found === s.total ? 'Every moment found' : `${s.found + s.hinted} of ${s.total} found`}</h2>
    <dl class="rp-score">
      <div class="is-found"><dt>Found</dt><dd class="t-num">${s.found}</dd></div>
      <div class="is-hinted"><dt>With hints</dt><dd class="t-num">${s.hinted}</dd></div>
      <div class="is-missed"><dt>Missed</dt><dd class="t-num">${s.missed}</dd></div>
    </dl>
    <ul class="rp-results" role="list">${s.items.map((it) => `<li><span class="rp-dot rp-mark--${it.outcome}" aria-hidden="true"></span><span class="t-mono">${it.moment.record.move_number}${it.moment.record.color === 'white' ? '.' : '...'} ${esc(it.moment.record.san)}</span><span class="rp-res-gap">${esc(GAPS[it.moment.gap.label]?.short || it.moment.gap.label)}</span><span class="rp-res-word">${word[it.outcome]}</span></li>`).join('')}</ul>
    <div class="rp-actions">
      <button type="button" class="btn btn--primary btn--lg" data-act="again">Replay again</button>
      <a class="btn" href="report.html">Back to the report</a>
    </div>
    <details class="rp-more"><summary>${own ? 'Other games of yours' : 'Other sample games'}</summary>${gameList()}</details>`;
  panel.querySelector('[data-act=again]').addEventListener('click', () => {
    session.restart();
    mode = 'replay';
    showPly(0);
    syncTransport();
    panel.focus({ preventScroll: true });
  });
  panel.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- engine

loadEngine().then((e) => {
  engine = e;
  const el = $('#engine-note');
  if (!e) {
    el.textContent = 'The engine is not built here, so only the recorded best move is accepted as an answer. Build it with scripts/build_wasm.sh to accept other good moves.';
    return;
  }
  judgeImpl = e.judge;
  el.textContent = `Engine on: a move within ${Math.round(MARGIN * 100)} points of expected score of the best, at ${e.nodes.toLocaleString('en')} nodes, is accepted.`;
});

// ---------------------------------------------------------------- start

const startAt = choice.jump ? choice.start + 1 : 0;
showPly(0, false);
if (startAt >= 1 && session.moments.length) {
  session.jump(startAt - 1);
  showPly(stop(), false);
  enterAsk();
  syncTransport();
} else {
  syncTransport();
}
