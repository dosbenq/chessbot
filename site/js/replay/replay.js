// The replay page (#213, story CB-20): replay a game, stop at each flagged
// moment, ask for a better move. The rules are in session.js; this file is the
// board, the panel and the keyboard.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { PRODUCT_NAME } from '../app/config.js';
import { GAPS } from '../report/copy.js';
import { SAMPLE_GAMES } from './sample.js';
import { niceDate } from './stored.js';
import { createSession, chooseFromQuery, listMoments, nearestMoment, spellLine, parseUci } from './session.js';
import { GOOD_LOSS, CRITICAL_GAP, costPoints } from './analysis.js';
import { loadEngine } from './engine.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { gamesFromStored, replayGame } from './stored.js';
import { loadMoreGames, createAnalyser } from '../app/background.js';
import { loadResults } from '../app/results.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
const STEP_MS = 450;
const LINE_PLIES = 6; // moves of the engine's line shown in the review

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
// Other games to open. No counts: how many positions a game will ask about is only known once it is checked.
const otherGames = (except = null) => replayable().filter((g) => g.id !== except);
const gameList = (except = null) => `<ul class="rp-games" role="list">${otherGames(except).map((g) => `<li><a href="?game=${g.id}" class="rp-game"><span class="t-mono">${esc(gameLabel(g))}</span><span>${esc(g.white.name)} v ${esc(g.black.name)}</span></a></li>`).join('')}</ul>`;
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

// ---------------------------------------------------------------- which positions to ask about (#292)
// Each flagged position is analysed once (analysis.js). It is asked only when it is critical: the best
// move stands out from the second best by CRITICAL_GAP, or the move played was a Mistake or a Blunder.
// The engine's best move and line replace the recorded ones, so what is shown is what is judged.

for (const b of document.querySelectorAll('#transport button')) b.disabled = true;
const flagged = listMoments(game, gap);
const engine = await loadEngine();

const fromRecord = () => flagged.filter((m) => m.record.drop >= CRITICAL_GAP - 1e-9);

const quiet = []; // flagged positions that are not asked, with their analysis: a link to one still shows it
async function chooseMoments() {
  if (!engine) return fromRecord();
  const out = [];
  try {
    for (const [i, m] of flagged.entries()) {
      panel.innerHTML = `<p class="t-overline rp-over">Getting ready</p><h2 class="rp-h2">Checking the positions</h2>
        <p class="rp-text" role="status">Stockfish is looking at position ${i + 1} of ${flagged.length} to find the ones worth asking about.</p>`;
      const p = await engine.analysis.prepare(m);
      if (p.critical) out.push({ ...m, prep: p, record: { ...m.record, best: p.best, best_line: p.line.slice(0, LINE_PLIES) } });
      else quiet.push({ ...m, prep: p });
    }
  } catch {
    quiet.length = 0;
    return fromRecord(); // a broken engine must not stop the page
  }
  return out;
}
const chosen = await chooseMoments();

if (!chosen.length) {
  $('#transport').hidden = true;
  $('#track').hidden = true;
  const left = otherGames(game.id).length;
  panel.innerHTML = `<h2 class="rp-h2">Nothing critical in this game</h2><p class="rp-text">None of the flagged positions needs a find-the-move question: there are several good moves in each, or the move played was fine.${left ? ' Try another game.' : ''}</p>${left ? gameList(game.id) : ''}`;
  $('#engine-note').textContent = '';
  await new Promise(() => {});
}

const useEngine = !!engine;
const session = createSession({ game, gap, moments: chosen, judge: useEngine ? (m, u) => engine.analysis.judge(m.record.fen, m.record.best, u) : undefined });
const steps = session.steps;
const total = game.moves.length;

// ---------------------------------------------------------------- state

let cursor = 0;
let mode = 'replay'; // 'replay', 'ask', 'review', 'done'
let timer = null;
let tab = 'better';
let note = ''; // the feedback line under the hints
let noteTone = '';
let judging = false;
let showPlayed = false; // the move made in the game, drawn only when asked for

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
    return `<span class="rp-mark rp-mark--${o}${i === session.index && mode !== 'replay' && mode !== 'done' && mode !== 'quiet' ? ' is-now' : ''}" style="left:${pct(m.ply)}"></span>`;
  }).join('');
  const where = cursor ? `Move ${Math.ceil(cursor / 2)} of ${Math.ceil(total / 2)}` : 'Start of the game';
  el.setAttribute('aria-label', `${where}. ${session.moments.length} critical ${session.moments.length === 1 ? 'moment' : 'moments'}, ${s.items.filter((it) => it.outcome !== 'open').length} answered.`);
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
    <p class="t-overline rp-over">${n} critical ${n === 1 ? 'moment' : 'moments'} in this game</p>
    <h2 class="rp-h2">${first ? 'Replay your game' : esc(moveLabel(cursor))}</h2>
    <p class="rp-text">${first
      ? 'The game plays through and stops where the move matters. Then it is your turn to find it.'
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
  showPlayed = false;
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
    <button type="button" class="btn btn--ghost" data-act="played" aria-pressed="${showPlayed}">What was played?</button>
  </div>`;
}

function renderAsk() {
  const m = session.current;
  const { record } = m;
  const side = record.color === 'white' ? 'White' : 'Black';
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${session.index + 1} of ${session.moments.length} · move ${record.move_number}</p>
    <h2 class="rp-h2">Find the move</h2>
    <p class="rp-text">${side} to move. Move a piece on the board to answer.${showPlayed ? ` In the game, <span class="t-mono rp-played">${esc(record.san)}</span> was played.` : ''}</p>
    ${hintsHtml()}
    <p class="rp-note ${noteTone}" id="note" role="status">${esc(note)}</p>`;
  panel.querySelector('[data-act=hint]').addEventListener('click', onHint);
  panel.querySelector('[data-act=giveup]').addEventListener('click', onGiveUp);
  panel.querySelector('[data-act=played]').addEventListener('click', onPlayed);
}

function setNote(text, tone = '') {
  note = text;
  noteTone = tone;
  const el = $('#note');
  if (el) { el.textContent = text; el.className = `rp-note ${tone}`; }
}

/** The marks of the question: the latest hint, and the move played in the game only while it is asked for. */
function drawQuestionMarks() {
  const hints = session.shownHints();
  const list = hints.length ? hints[hints.length - 1].marks.map((x) => ({ ...x })) : [];
  if (showPlayed) {
    const p = parseUci(session.current.record.move);
    list.push({ from: p.from, to: p.to, color: 'red' });
  }
  marks.set(list);
}

function onHint() {
  const h = session.hint();
  if (!h) return;
  drawQuestionMarks();
  renderAsk();
  panel.querySelector('[data-act=hint]').focus({ preventScroll: true });
}

function onPlayed() {
  showPlayed = !showPlayed;
  drawQuestionMarks();
  renderAsk();
  panel.querySelector('[data-act=played]').focus({ preventScroll: true });
}

async function onUserMove(m) {
  if (mode !== 'ask' || judging) return;
  const uci = m.from + m.to + (m.promotion || '');
  judging = true;
  board.setMovableColor('none');
  setNote(useEngine ? 'Checking with the engine.' : '');
  const r = await session.submit(uci);
  judging = false;
  if (r.accepted) return enterReview(r);
  board.undo();
  board.setMovableColor(color);
  const where = useEngine ? '' : ' Without the engine only the recorded move is accepted.';
  const cost = r.engine && Number.isFinite(r.loss) ? `: it gives up ${costPoints(r.loss)} points of expected score against the best move` : '';
  setNote(`${r.verdict === 'played' ? 'That is the move played in the game, and it is not good enough' : 'That is not it'}${cost}.${where} Try again, or ask for a hint.`, 'is-bad');
}

function onGiveUp() {
  session.giveUp();
  enterReview({ verdict: 'missed' });
}

// ---------------------------------------------------------------- panel: a position that is not asked

/** A linked position that has several good moves: show it with the good moves, and offer the replay. */
async function enterQuiet(m) {
  mode = 'quiet';
  setPlaying(false);
  board.setMovableColor('none');
  marks.clear({ fade: false });
  showPly(m.ply, false);
  syncTransport();
  const { record } = m;
  const side = record.color === 'white' ? 'White' : 'Black';
  const render = (list) => {
    panel.innerHTML = `
      <p class="t-overline rp-over">Move ${record.move_number} · not asked</p>
      <h2 class="rp-h2">Several moves work here</h2>
      <p class="rp-text">${side} to move. ${list
        ? `Good moves: <span class="t-mono">${list.map((u) => esc(sanOf(record.fen, u))).join(', ')}</span>. None of them is clearly better than the others, so this position is not a find-the-move question.`
        : 'This position is not a find-the-move question: nothing in it is clearly better than the rest.'}</p>
      <div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="critical">${session.moments.length === 1 ? 'Replay to the critical moment' : 'Replay to the critical moments'}</button></div>`;
    panel.querySelector('[data-act=critical]').addEventListener('click', () => {
      session.restart();
      mode = 'replay';
      showPly(0, false);
      syncTransport();
      panel.focus({ preventScroll: true });
    });
  };
  render(null);
  panel.focus({ preventScroll: true });
  if (!useEngine || !m.prep) return;
  try {
    const list = [m.prep.best, ...(await engine.analysis.alsoGood(record.fen, m.prep.best))];
    if (mode === 'quiet') render(list);
  } catch { /* the plain text stays */ }
}

// ---------------------------------------------------------------- panel: review

let viewing = null; // {moment, entry: the outcome of that moment, r: verdict, back: came from the summary}

function lines(record) {
  return {
    better: spellLine(record.fen, record.best_line),
    game: spellLine(record.fen, [record.move, ...record.reply_line]),
  };
}

function enterReview(r) {
  mode = 'review';
  openReview({ moment: session.current, entry: session.outcomes[session.index], r, back: false });
}

/** The review of one moment: right after answering it, or from the summary (``back``). */
function openReview(v) {
  viewing = v;
  tab = 'better';
  board.setMovableColor('none');
  renderReview();
  goLine(0);
  drawTrack();
  panel.focus({ preventScroll: true });
}

function showArrows(record) {
  const b = parseUci(record.best);
  marks.set([{ from: b.from, to: b.to, color: 'green' }]);
}

const sanOf = (fen, uci) => spellLine(fen, [uci])[0]?.san || uci;

function verdictHtml() {
  const { moment, entry, r } = viewing;
  const { record } = moment;
  const bestSan = sanOf(record.fen, record.best);
  const hints = entry.hints;
  if (r.verdict === 'missed') return `<span class="tag tag--danger">Missed</span><p class="rp-text">The best move was <span class="t-mono">${esc(bestSan)}</span>.</p>`;
  const found = r.verdict === 'equal' ? 'Good move' : 'Found it';
  const how = entry.outcome === 'found' ? found : `${found} with ${hints} ${hints === 1 ? 'hint' : 'hints'}`;
  const answer = r.verdict === 'equal' ? `<span class="t-mono">${esc(sanOf(record.fen, entry.answer))}</span> is good too. ` : '';
  return `<span class="tag ${entry.outcome === 'found' ? 'tag--success' : 'tag--warning'}">${how}</span><p class="rp-text">${answer}The best move was <span class="t-mono">${esc(bestSan)}</span>.</p>`;
}

function chipsHtml(record) {
  const list = numbered(record.fen, record.ply, lines(record)[tab]);
  return `<ol class="rp-line" aria-label="${tab === 'better' ? 'The best line' : 'What happened in the game'}">
    <li><button type="button" class="rp-chip${chipSel === 0 ? ' is-on' : ''}" data-ply="0">Start</button></li>
    ${list.map((m, i) => `<li><button type="button" class="rp-chip t-mono${chipSel === i + 1 ? ' is-on' : ''}" data-ply="${i + 1}">${esc(m.label)}</button></li>`).join('')}</ol>`;
}

let chipSel = 0;
function renderReview() {
  const { moment, back, entry } = viewing;
  const { record, gap: g } = moment;
  const last = session.index + 1 >= session.moments.length;
  chipSel = 0;
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${moment.index + 1} of ${session.moments.length} · ${esc(GAPS[g.label]?.short || g.label.replace(/_/g, ' '))}</p>
    <div class="rp-verdict">${verdictHtml()}</div>
    <p class="rp-also t-caption" id="also" role="status" hidden></p>
    <h3 class="rp-h3">Why it mattered</h3>
    <p class="rp-text rp-reason">${esc(g.reason)}</p>
    <div class="rp-linehead">
      <h3 class="rp-h3">The line</h3>
      <div class="seg" role="group" aria-label="Which line">
        <button type="button" data-tab="better" aria-pressed="${tab === 'better'}">Best</button>
        <button type="button" data-tab="game" aria-pressed="${tab === 'game'}">In the game</button>
      </div>
    </div>
    <div id="line">${chipsHtml(record)}</div>
    <div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="next">${back ? 'Back to the summary' : last ? 'See the summary' : 'Continue the replay'}</button></div>`;
  panel.querySelector('[data-act=next]').addEventListener('click', back ? enterDone : onNext);
  for (const b of panel.querySelectorAll('[data-tab]')) b.addEventListener('click', () => {
    tab = b.dataset.tab;
    for (const o of panel.querySelectorAll('[data-tab]')) o.setAttribute('aria-pressed', String(o === b));
    goLine(0);
  });
  panel.querySelector('#line').addEventListener('click', (e) => {
    const c = e.target.closest('[data-ply]');
    if (c) goLine(Number(c.dataset.ply), true);
  });
  fillAlsoGood(viewing, entry.answer);
}

/** "Also good: Nc3, d4": the other moves within GOOD_LOSS of the best, from the same analysis that judged the answer. */
async function fillAlsoGood(v, answer) {
  if (!useEngine) return;
  const { record } = v.moment;
  let list;
  try { list = (await engine.analysis.alsoGood(record.fen, record.best)).filter((u) => u !== answer); } catch { return; } // the verdict already names the answer
  const el = $('#also');
  if (viewing !== v || !el || !list.length) return;
  el.innerHTML = `Also good: <span class="t-mono">${list.map((u) => esc(sanOf(record.fen, u))).join(', ')}</span>`;
  el.hidden = false;
}

function goLine(k, keepFocus = false) {
  const { record } = viewing.moment;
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

let minis = [];

function enterDone() {
  mode = 'done';
  setPlaying(false);
  board.setMovableColor('none');
  showPly(cursor, false);
  syncTransport();
  const s = session.summary();
  const word = { found: 'Found', hinted: 'With hints', missed: 'Missed', open: 'Not answered' };
  const card = (it, i) => {
    const { record, gap: g } = it.moment;
    return `<li><button type="button" class="rp-card" data-i="${i}" aria-label="Look at moment ${i + 1} again: the best move was ${esc(sanOf(record.fen, record.best))}">
      <span class="rp-mini" data-i="${i}" aria-hidden="true"></span>
      <span class="rp-card-body">
        <span class="rp-card-top"><span class="rp-dot rp-mark--${it.outcome}" aria-hidden="true"></span><span class="rp-res-word">${word[it.outcome]}</span></span>
        <span class="rp-card-best">Best: <span class="t-mono">${record.move_number}${record.color === 'white' ? '.' : '...'} ${esc(sanOf(record.fen, record.best))}</span></span>
        <span class="rp-card-why">${esc(g.reason)}</span>
      </span></button></li>`;
  };
  panel.innerHTML = `
    <p class="t-overline rp-over">Summary</p>
    <h2 class="rp-h2">${s.found + s.hinted === s.total ? 'Every moment found' : `${s.found + s.hinted} of ${s.total} found`}</h2>
    <dl class="rp-score">
      <div class="is-found"><dt>No hints</dt><dd class="t-num">${s.found}</dd></div>
      <div class="is-hinted"><dt>With hints</dt><dd class="t-num">${s.hinted}</dd></div>
      <div class="is-missed"><dt>Missed</dt><dd class="t-num">${s.missed}</dd></div>
    </dl>
    <ul class="rp-cards" role="list">${s.items.map(card).join('')}</ul>
    <div class="rp-actions">
      <button type="button" class="btn btn--primary btn--lg" data-act="again">Replay again</button>
      ${own ? `<a class="btn" href="review.html?game=${encodeURIComponent(game.id)}">Full game review</a>` : ''}
      <a class="btn btn--ghost" href="report.html">Back to the report</a>
    </div>
    ${otherGames(game.id).length ? `<details class="rp-more"><summary>${own ? 'Other games of yours' : 'Other sample games'}</summary>${gameList(game.id)}</details>` : ''}`;
  for (const m of minis) m.destroy();
  minis = [];
  for (const el of panel.querySelectorAll('.rp-mini')) {
    const { record } = s.items[Number(el.dataset.i)].moment;
    const mini = new Board(el, { fen: record.fen, orientation: color, movableColor: 'none', coordinates: false });
    const b = parseUci(record.best);
    createMarks(mini, { clearOnPress: false, clearOnMove: false }).set([{ from: b.from, to: b.to, color: 'green' }]);
    minis.push(mini);
  }
  panel.querySelector('.rp-cards').addEventListener('click', (e) => {
    const c = e.target.closest('.rp-card');
    if (!c) return;
    const i = Number(c.dataset.i);
    const entry = session.outcomes[i] || { outcome: 'open', hints: 0, answer: null };
    const moment = session.moments[i];
    mode = 'look';
    const verdict = entry.answer === null ? 'missed' : entry.answer === moment.record.best ? 'best' : 'equal';
    openReview({ moment, entry, r: { verdict }, back: true });
  });
  panel.querySelector('[data-act=again]').addEventListener('click', () => {
    session.restart();
    mode = 'replay';
    showPly(0);
    syncTransport();
    panel.focus({ preventScroll: true });
  });
  panel.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- engine note

$('#engine-note').textContent = useEngine
  ? `Stockfish on: any move within ${Math.round(GOOD_LOSS * 100)} points of expected score of the best is accepted, at ${engine.nodes.toLocaleString('en')} nodes. Only positions with one clear best move, or where a mistake was made, are asked.`
  : 'Stockfish is not fetched here, so only the recorded best move is accepted as an answer. Fetch it with sh scripts/fetch_stockfish.sh to accept other good moves.';

// ---------------------------------------------------------------- start

// A link names a position: ``ply`` directly, or ``moment`` as the n-th flagged moment. Open that position.
// If it is one that is not asked, show it and say why; never ask about a different position instead.
const linkedPly = !choice.jump ? null : choice.ply !== null ? choice.ply : flagged[Math.min(choice.start, flagged.length - 1)]?.ply ?? null;
const linked = linkedPly === null ? null : flagged[nearestMoment(flagged, linkedPly)];
const askedAt = linked ? session.moments.findIndex((m) => m.ply === linked.ply) : -1;
showPly(0, false);
if (askedAt >= 0) {
  session.jump(askedAt);
  showPly(stop(), false);
  enterAsk();
  syncTransport();
} else if (linked) {
  enterQuiet(linked);
} else {
  syncTransport();
}
