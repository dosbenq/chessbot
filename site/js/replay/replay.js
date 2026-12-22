// The replay page (#213, story CB-20): replay a game, stop at each flagged
// moment, ask for a better move. The rules are in session.js; this file is the
// board, the panel and the keyboard.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { createLinePreview } from '../board/linepreview.js';
import { PRODUCT_NAME } from '../app/config.js';
import { GAPS } from '../report/copy.js';
import { SAMPLE_GAMES } from './sample.js';
import { niceDate } from './stored.js';
import { createSession, chooseFromQuery, listMoments, nearestMoment, spellLine, parseUci } from './session.js';
import { GOOD_LOSS, CRITICAL_GAP } from './analysis.js';
import { GRADE_DEPTH } from '../engine/grade.js';
import { numberedLine } from './explain.js';
import { whyGood, whyWrong, plainReason } from './why.js';
import { createBadges, ICONS } from './badge.js';
import { loadEngine } from './engine.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { gamesFromStored, replayGame } from './stored.js';
import { loadMoreGames, createAnalyser } from '../app/background.js';
import { loadResults } from '../app/results.js';
import { createGameList } from '../gamelist/cards.js';
import { outcomeFor } from '../gamelist/result.js';
import { finalFen } from '../review/games.js';
import { miniBoard } from '../review/miniboard.js';
import { parsePgn } from '../gaps/pgn.js';
import { moveUci } from '../gaps/board.js';
import { EvalBar, terminalScore } from '../puzzles/evalbar.js';
import { FreeLine } from '../puzzles/free.js';
import { ExploreSearch, seedLine, playEngineLine } from './explore.js';
import { createEngineLines, insteadOfLines, waitingInfo } from './lines.js';
import { createCoach } from '../coach/panel.js';
import { createCoachEngine } from '../coach/engine.js';
import { threatOf } from '../coach/guide.js';
import { pageDone, positionKey, quietKey } from '../practice/done.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const prefersReduced = () => root.dataset.motion === 'reduce' || (root.dataset.motion !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);
const STEP_MS = 450;
const LINE_PLIES = 6; // moves of the engine's line shown in the review
const LINE_MAX = 10; // plies of any line played on the board: the best one and the refutations alike
const cut = (ucis) => (ucis || []).slice(0, LINE_MAX);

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
// The report's mistake types (#326) when that module is on the site; without it ``?type=`` is ignored.
let mistakes = null;
try { mistakes = await import('../report/mistakes.js'); } catch { mistakes = null; }
const classify = typeof mistakes?.classifyMistake === 'function' ? mistakes.classifyMistake : null;
// Positions practised before, here or in the puzzles, are not asked again; ``again=1`` asks for all of them.
const practised = pageDone();
const wantAll = new URLSearchParams(location.search).get('again') === '1';
let quickOnly = false; // no engine: only the positions whose record is bad enough are asked
/** Is there anything to ask here that was not asked before? */
const isNew = ({ record }) => !practised.has(positionKey(record.fen)) && !practised.has(quietKey(record.fen)) && (!quickOnly || record.drop >= CRITICAL_GAP - 1e-9);
const isDone = (record) => !wantAll && !isNew({ record });
const choice = chooseFromQuery(GAMES, location.search, { own, classify, isDone });
const gameLabel = (g) => (own ? `Game ${Number(g.id) + 1}` : g.id);
const replayable = () => GAMES.filter((g) => g.moments.length);
// Other games to open. No counts: how many positions a game will ask about is only known once it is checked.
// Those with nothing new are left out while others have something.
const hasNew = (g) => listMoments(g).some(isNew);
const otherGames = (except = null) => {
  const all = replayable().filter((g) => g.id !== except);
  const fresh = all.filter(hasNew);
  return fresh.length ? fresh : all;
};
/** In the panel: the way to the list of games under the board. */
const gameList = () => `<div class="rp-actions"><a class="btn" href="#more-games">Pick another ${own ? '' : 'sample '}game</a></div>`;
$('#sample-short').textContent = own ? 'From your games' : 'Sample games';
const noteEl = $('#sample-note');
noteEl.textContent = sourceNote(stored, {
  what: 'the games on this page',
  sampleNote: 'Sample games: the players, ratings and dates are made up. The positions and their checked reasons are real output of the gap classifier.',
});

// ---------------------------------------------------------------- other games (#273, #408)
// Under the board, two lists in the page's full width: the games that can be practised now (analysed, with a
// flagged moment), and for an account import its other recent games, which are checked first, one when it is
// clicked. Cards are ../gamelist/cards.js, the same as on the review page.

const dateText = (d) => (d ? niceDate(d.replace(/-/g, '.')) : 'No date');
const OUTCOME = { win: 'won', loss: 'lost', draw: 'drawn', unknown: 'unknown' };
const LISTED = 6; // cards of each list before "Show more"
const sectionEl = $('#more-games');
const analyser = createAnalyser();
let more = null; // {games, fetchedAt, stale}
let moreProblem = '';
let loading = false;
let rowNote = new Map(); // pgn -> message under a card
const analysedHere = new Set(); // games added on this visit that have nothing to replay: the card stays, marked
let lists = null; // {ready, more}: the two lists once they are on the page

/** The position a game ended in as a small board, or nothing when its moves cannot be read. */
function lastPosition(moves, side) {
  if (!moves.length) return '';
  const last = moves[moves.length - 1];
  return miniBoard(finalFen(moves), { orientation: side === 'black' ? 'black' : 'white', marks: [last.slice(0, 2), last.slice(2, 4)] });
}

/** A game that can be practised now. The line names its gaps; how many positions it asks is only known once they are checked. */
function readyCard(g) {
  const opponent = g.player === 'black' ? g.white : g.black;
  const gaps = [...new Set(g.moments.map((m) => GAPS[m.gap.label]?.short).filter(Boolean))];
  return {
    key: g.id, cls: 'rp-game', href: `?game=${encodeURIComponent(g.id)}`,
    opponent: opponent.name, rating: opponent.rating, date: g.date, color: g.player, plies: g.moves.length,
    outcome: outcomeFor(g.result, g.player), action: 'Practise',
    info: () => esc(gaps.slice(0, 2).join(', ') || 'Mistakes'),
    thumb: () => lastPosition(g.moves, g.player),
  };
}

/** One of the account's other recent games: its moves are only read for the small board. */
function moreCard(g) {
  const s = analyser.state;
  const mine = analyser.busy && s.pgn === g.pgn;
  const done = analysedHere.has(g.pgn);
  return {
    key: g.pgn, game: g, cls: 'rp-more-row',
    opponent: g.opponent, date: dateText(g.date), color: g.color, outcome: OUTCOME[g.result],
    action: done ? 'Checked' : 'Check and practise',
    disabled: analyser.busy || done, busy: mine ? { done: s.done, total: s.total || 1 } : null, note: rowNote.get(g.pgn),
    thumb: () => { try { return lastPosition(parsePgn(g.pgn).moves.map((m) => moveUci(m.move)), g.color); } catch { return ''; } },
  };
}

function mountGames() {
  sectionEl.innerHTML = `<h2 class="rp-h2" id="more-h">Practise another game</h2>
    <section class="rp-group" id="ready-games" aria-labelledby="ready-h"><h3 class="rp-h3" id="ready-h">Ready to practise</h3>
      <p class="rp-text">${own ? 'Your games that are already checked and have a mistake to work on.' : 'Sample games with a mistake to work on.'}</p><div></div></section>
    <section class="rp-group" id="unchecked-games" aria-labelledby="unchecked-h" hidden><div class="rp-more-head"><h3 class="rp-h3" id="unchecked-h">Not checked yet</h3>
      <button type="button" class="btn btn--ghost" data-act="refresh">Refresh</button></div>
      <p class="rp-text" id="more-status" role="status"></p><div></div></section>`;
  const [ready, unchecked] = sectionEl.querySelectorAll('.rp-group > div:last-child');
  lists = {
    ready: createGameList(ready, { page: LISTED }),
    more: createGameList(unchecked, { page: LISTED, onPick: (c) => checkGame(c.game) }),
  };
}

function renderReady() {
  if (!lists) mountGames();
  const cards = otherGames(choice.game?.id ?? null).map(readyCard);
  $('#ready-games').hidden = !cards.length;
  lists.ready.set(cards);
  sectionEl.hidden = $('#ready-games').hidden && $('#unchecked-games').hidden;
}

function renderMore({ only = null } = {}) {
  if (!lists) mountGames();
  $('#unchecked-games').hidden = !more && !loading && !moreProblem;
  sectionEl.hidden = $('#ready-games').hidden && $('#unchecked-games').hidden;
  const left = (more?.games.length ?? 0) - analysedHere.size;
  $('#more-status').textContent = loading ? 'Looking for more of your games.'
    : moreProblem ? moreProblem
    : !more?.games.length ? 'No other recent games to add.'
    : `${left} more recent ${left === 1 ? 'game' : 'games'} from your account. Pick one: it is checked for mistakes first, then it opens here.${more.stale ? ' Could not refresh just now, so this list may be out of date.' : ''}`;
  sectionEl.querySelector('[data-act=refresh]').disabled = loading || analyser.busy;
  if (only) lists.more.update(moreCard(only)); // each checked move: one card changes, not the list
  else lists.more.set((more?.games || []).map(moreCard));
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

sectionEl.addEventListener('click', (e) => { if (e.target.closest('[data-act=refresh]')) refreshMore(true); });

async function checkGame(g) {
  if (analyser.busy || !more) return;
  rowNote.delete(g.pgn);
  const run = analyser.analyse(g.pgn);
  renderMore();
  const unsub = analyser.subscribe(() => renderMore({ only: g }));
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
}

renderReady();
if (own) refreshMore(false);

if (!choice.game) {
  $('#transport').hidden = true;
  $('#track').hidden = true;
  $('#kicker').textContent = 'Replay';
  new Board($('#board'), { movableColor: 'none' });
  const left = replayable().length;
  panel.innerHTML = `<h2 class="rp-h2">Nothing to replay here</h2><p class="rp-text">${esc(choice.problem || 'No game was chosen.')} ${left ? `Pick one of ${own ? 'your' : 'the sample'} games below.` : 'None of the games analysed has a moment to replay.'}</p>${left ? gameList() : ''}`;
  $('#engine-note').textContent = '';
  await new Promise(() => {}); // nothing else to set up; the page is complete
}

const { game, gap } = choice;
/** " · Missed forks · 3 positions" for ?type=, or the short note when none matched. */
function typeLabel() {
  if (choice.typeNote) return ` · ${esc(choice.typeNote)}`;
  if (!choice.type) return '';
  const n = listMoments(game, gap, choice.filter).length;
  const name = mistakes?.TYPES?.[choice.type]?.name || choice.type.replace(/_/g, ' ');
  return ` · ${esc(name)} · ${n} position${n === 1 ? '' : 's'}`;
}
const color = game.player === 'black' ? 'black' : 'white';

let stepping = () => false; // whether Left and Right step through moves; set once the page's state exists, below
const board = new Board($('#board'), {
  orientation: color,
  movableColor: 'none',
  stepKeys: () => stepping(),
  onMove: (m) => onUserMove(m),
});
const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
$('#board').setAttribute('aria-label', `Chess board, ${color} at the bottom`);

const opp = color === 'white' ? game.black : game.white;
const me = color === 'white' ? game.white : game.black;
$('#kicker').innerHTML = `Replay${own ? ` · ${esc(gameLabel(game))}` : ''} · <span class="rp-names"><span class="t-mono">${esc(me.name)}</span> v <span class="t-mono">${esc(opp.name)}</span></span>${game.date ? ` · ${esc(game.date)}` : ''}${gap && GAPS[gap] ? ` · ${esc(GAPS[gap].short)}` : ''}${typeLabel()}`;

// ---------------------------------------------------------------- which positions to ask about (#292)
// Each flagged position is screened once with a quick search (analysis.js). It is asked only when it is
// critical: the best move stands out from the second best by CRITICAL_GAP, or the move played was a
// Mistake or a Blunder. A position that is asked is then searched deeply (DEEP_LIMIT, #311, depth since #347): that search
// gives the best move, the verdict, the evaluations and the lines, and is kept, so the verdict never
// changes. The engine's best move and line replace the recorded ones, so what is shown is what is judged.

for (const b of document.querySelectorAll('#transport button')) b.disabled = true;
const flagged = listMoments(game, gap, choice.filter);
const engine = await loadEngine();
quickOnly = !engine;

const fromRecord = () => flagged.filter((m) => m.record.drop >= CRITICAL_GAP - 1e-9);

const quiet = []; // flagged positions that are not asked, with their analysis: a link to one still shows it
async function chooseMoments() {
  if (!engine) return fromRecord();
  const out = [];
  try {
    panel.innerHTML = `<p class="t-overline rp-over">Getting ready</p><h2 class="rp-h2">Checking the positions</h2>
      <p class="rp-text" role="status">Stockfish is picking the positions worth asking about.</p>`;
    // all at once: the engine's workers share them (#385)
    const prepared = await Promise.all(flagged.map((m) => engine.analysis.prepare(m)));
    for (const [i, m] of flagged.entries()) {
      const p = prepared[i];
      if (p.critical) out.push({ ...m, prep: p, record: { ...m.record, best: p.best, best_line: p.line.slice(0, LINE_PLIES) } });
      else { quiet.push({ ...m, prep: p }); practised.add(quietKey(m.record.fen)); }
    }
  } catch {
    quiet.length = 0;
    return fromRecord(); // a broken engine must not stop the page
  }
  return out;
}
const critical = await chooseMoments();
// A position practised before is only asked when the link names it, or when all of them are asked for again.
const linkedPly = !choice.jump ? null : choice.ply !== null ? choice.ply : flagged[Math.min(choice.start, flagged.length - 1)]?.ply ?? null;
const linked = linkedPly === null ? null : flagged[nearestMoment(flagged, linkedPly)];
const chosen = critical.filter((m) => wantAll || !practised.has(positionKey(m.record.fen)) || m.ply === linked?.ply);
// A link to a position that is not asked still opens it, whatever was practised (enterQuiet).
if (!chosen.length && linked && !critical.some((m) => m.ply === linked.ply)) chosen.push(...critical);
/** The first other game with something new of the same kind, for "Next game"; null when there is none. */
const nextGame = () => GAMES.find((g) => g.id !== game.id && listMoments(g, gap, choice.filter).some(isNew)) || null;
/** This page's address for another game, or for the same one with every position asked again. */
function gameHref(g, { again = false } = {}) {
  const q = new URLSearchParams(location.search);
  for (const k of ['ply', 'moment', 'from', 'step', 'item', 'again']) q.delete(k);
  q.set('game', g.id);
  if (again) q.set('again', '1');
  return `?${q}`;
}

if (!chosen.length && critical.length) {
  $('#transport').hidden = true;
  $('#track').hidden = true;
  const next = nextGame();
  panel.innerHTML = `<h2 class="rp-h2">All done in this game</h2><p class="rp-text">You have already practised ${critical.length === 1 ? 'its one position' : `all ${critical.length} of its positions`}, here or in the puzzles.</p>
    <div class="rp-actions">
      ${next ? `<a class="btn btn--primary btn--lg" href="${esc(gameHref(next))}">Next game</a>` : ''}
      <a class="btn ${next ? '' : 'btn--primary btn--lg'}" href="${esc(gameHref(game, { again: true }))}">Go through them again</a>
    </div>`;
  $('#engine-note').textContent = '';
  await new Promise(() => {});
}

if (!chosen.length) {
  $('#transport').hidden = true;
  $('#track').hidden = true;
  const left = otherGames(game.id).length;
  panel.innerHTML = `<h2 class="rp-h2">Nothing critical in this game</h2><p class="rp-text">None of the flagged positions needs a find-the-move question: there are several good moves in each, or the move played was fine.${left ? ' Try another game.' : ''}</p>${left ? gameList() : ''}`;
  $('#engine-note').textContent = '';
  await new Promise(() => {});
}

const useEngine = !!engine;
const session = createSession({ game, gap, moments: chosen, judge: useEngine ? judgeDeep : undefined });
const steps = session.steps;
const total = game.moves.length;

// ---------------------------------------------------------------- the deep search of an asked position (#311)

const deepOf = new Map(); // ply -> the deep preparation: {best, line, ranked, ...}
const deepRuns = new Map(); // ply -> its promise (one search each, however often it is asked for)
const deepLevel = new Map(); // ply -> 'high' | 'low': a prefetch moves up when the player arrives at its position

/** Search an asked position deeply, once. ``priority: 'low'`` for a prefetch that must not hold up a verdict. */
function deepFor(m, priority = 'high') {
  if (!useEngine) return Promise.resolve(null);
  if (priority === 'high' && deepLevel.get(m.ply) !== 'high') { deepLevel.set(m.ply, 'high'); if (deepRuns.has(m.ply)) engine.wake(); }
  else if (!deepLevel.has(m.ply)) deepLevel.set(m.ply, 'low');
  if (!deepRuns.has(m.ply)) {
    const record = session.moments.find((x) => x.ply === m.ply)?.record || m.record;
    const level = () => deepLevel.get(m.ply) || 'high';
    deepRuns.set(m.ply, engine.deep.prepare({ record }, { priority: level, skipLoss: true }).then((p) => {
      Object.assign(record, { best: p.best, best_line: p.line });
      deepOf.set(m.ply, p);
      // The move of the game is what a player tries first when they miss, and what "What was played?" shows: value it too.
      engine.deep.evaluate(record.fen, record.move, level).catch(() => {});
      return p;
    }).catch(() => null)); // a broken search leaves the quick one's answer in place
  }
  return deepRuns.get(m.ply);
}

/** The verdict on a try. The position's deep search comes first: it says what the best move is. */
async function judgeDeep(m, uci) {
  await deepFor(m);
  return engine.deep.judge(m.record.fen, m.record.best, uci);
}

// While the replay plays, the positions it will stop at are searched ahead, in order (the engine's workers share them).
if (useEngine) for (const m of session.moments) deepFor(m, 'low');

// ---------------------------------------------------------------- state

let cursor = 0;
let mode = 'replay'; // 'replay', 'ask', 'peek' (a line on the board during a question), 'review', 'look', 'done', 'quiet'
let timer = null;
let note = ''; // the feedback line under the hints
let noteTone = '';
let judging = false;
let lastWrong = null; // the latest wrong try of this moment: {uci, san, text, ev, evBest}
let tries = []; // every different wrong try of this moment, for the review

const stop = () => (session.current ? session.current.ply : total);
const moveLabel = (k) => { // k plies played: the label of the last one
  if (!k) return 'Start position';
  const n = Math.ceil(k / 2);
  return `${n}${k % 2 ? '.' : '...'} ${steps[k].san}`;
};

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

/** Say something to a screen reader without moving focus. */
function say(text) {
  const el = $('#live');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}
const pause = (ms) => new Promise((r) => setTimeout(r, prefersReduced() ? Math.min(ms, 60) : ms));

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
  if (e.defaultPrevented || e.target.closest('input, textarea, select, dialog') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (mode === 'replay') {
    if (e.key === 'ArrowRight') { setPlaying(false); stepForward(); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { stepBack(); e.preventDefault(); }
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
      ? 'It plays through and stops where the move matters. Then you find it.'
      : `Next stop: move ${Math.floor(stop() / 2) + 1}, ${color === 'white' ? 'White' : 'Black'} to move. ${stop() - cursor} ${stop() - cursor === 1 ? 'move' : 'moves'} to go.`}</p>
    ${first ? '<div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="start">Start the replay</button></div>' : ''}
    <p class="rp-keys t-caption">Keys: <kbd>Space</kbd> play or pause, <kbd>←</kbd> <kbd>→</kbd> step.</p>`;
  const b = panel.querySelector('[data-act=start]');
  if (b) b.addEventListener('click', () => { setPlaying(true); stepForward(); });
}


// ---------------------------------------------------------------- the board shows every answer (#311)
// An answer is a move on the board: the piece moves, a tick or a cross lands on its square, and a wrong
// move goes back. Lines (the best one, other good moves, what the game played, why a try fails) are
// played on the board and stepped through; nothing is ever drawn as an arrow instead of a move.

const badges = createBadges(board, { reduced: prefersReduced });
const VIEW_STEP_MS = 850;
const triesByPly = new Map(); // ply -> the wrong tries of that moment, newest last
const triesFor = (ply) => { if (!triesByPly.has(ply)) triesByPly.set(ply, []); return triesByPly.get(ply); };

const sanOf = (fen, uci) => spellLine(fen, [uci])[0]?.san || uci;

// The hand-off from the plan (#308): "Next: <exercise>" after an answer. The module may not exist yet.
const params = new URLSearchParams(location.search);
const fromPlan = params.get('from') === 'plan';
let handoff = null;
const handoffReady = fromPlan ? import('../plan/handoff.js').then((m) => { handoff = m; }, () => {}) : Promise.resolve();
function planNext() {
  if (!fromPlan) return null;
  try { const r = handoff?.planReturn?.(params); if (r) return r; } catch { /* fall through to the plain link */ }
  return { nextHref: 'plan.html', label: 'Back to your plan' };
}
// The moment the link opened is ``linked`` (the nearest flagged one), so that is what counts as done, not the raw ply of the link.
const linkedHere = (m) => !linked || m.ply === linked.ply;
function markPlanDone(m) {
  if (!fromPlan || !linkedHere(m)) return;
  const step = params.get('step');
  const item = params.get('item');
  if (step && item) { try { handoff?.markDone?.(step, item); } catch { /* the plan keeps its own progress */ } }
}

// ---------------------------------------------------------------- panel: ask

const FINISHING = 'Stockfish is finishing its look at this position.';

/** Is the deep search of this position done (or is there no engine to wait for)? */
const ready = (m) => !useEngine || deepOf.has(m.ply);

/** Wait for the deep search of the question, and say so. False when the player has moved on meanwhile. */
async function whenReady(m) {
  setNote(FINISHING);
  for (const b of panel.querySelectorAll('[data-act=hint], [data-act=giveup]')) b.disabled = true;
  await deepFor(m);
  if (mode !== 'ask' || session.current !== m || judging) return false;
  for (const b of panel.querySelectorAll('[data-act=hint], [data-act=giveup]')) b.disabled = false;
  return true;
}

async function enterAsk() {
  setPlaying(false);
  mode = 'ask';
  exitExplore();
  coach.reset();
  coach.clearComment();
  note = '';
  noteTone = '';
  judging = false;
  lastWrong = null;
  stopView();
  view = null;
  badges.hide({ fade: false });
  board.setMovableColor('none');
  marks.clear({ fade: false });
  drawTrack();
  const m = session.current;
  // The player thinks while the position is searched in depth (#385): only the answer, the hints and the coach need it.
  deepFor(m).then(() => threatIn(m)); // looked up while the player thinks: the words on a try may need it
  if (!ready(m)) {
    deepFor(m).then(() => {
      if (session.current !== m || !['ask', 'peek'].includes(mode)) return;
      if (note === FINISHING) setNote('');
      if (!judging) coach.setEnabled(true); // else once the verdict is in (renderAsk)
    });
  }
  board.setMovableColor(color);
  renderAsk();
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
    <button type="button" class="btn btn--ghost" data-act="played" ${judging ? 'disabled' : ''}>What was played?</button>
  </div>`;
}

/** The feedback card of a wrong try: a cross, what goes wrong, and a way to see it on the board. Never a score (#405). */
function wrongHtml() {
  if (!lastWrong) return '';
  const w = lastWrong;
  return `<div class="rp-result rp-result--bad" role="status">
    <span class="rp-result-icon" aria-hidden="true">${ICONS.bad}</span>
    <div class="rp-result-body">
      <p class="rp-result-h">Not quite</p>
      <p class="rp-text">${w.played ? 'This is the move that was played. ' : ''}${w.pending ? '<span class="rp-wait"><span class="rp-spin" aria-hidden="true"></span><span>Looking at why.</span></span>' : esc(w.text)}</p>
      ${w.line && w.line.length > 1 ? '<button type="button" class="btn" data-act="refute">Show what happens</button>' : ''}
    </div></div>`;
}

function renderAsk() {
  const m = session.current;
  coach.setEnabled(ready(m) && !judging);
  const { record } = m;
  const side = record.color === 'white' ? 'White' : 'Black';
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${session.index + 1} of ${session.moments.length} · move ${record.move_number}</p>
    <h2 class="rp-h2">Find the move</h2>
    <p class="rp-text">${side} to move. Move a piece on the board to answer.${lastWrong ? ' Try again, or ask for a hint.' : ''}</p>
    <div id="wrong">${wrongHtml()}</div>
    ${hintsHtml()}
    <p class="rp-note ${noteTone}" id="note">${esc(note)}</p>`;
  panel.querySelector('[data-act=hint]').addEventListener('click', onHint);
  panel.querySelector('[data-act=giveup]').addEventListener('click', onGiveUp);
  panel.querySelector('[data-act=played]').addEventListener('click', () => enterPeek('game'));
  $('#wrong').addEventListener('click', (e) => { if (e.target.closest('[data-act=refute]')) enterPeek('try'); });
}

function setNote(text, tone = '') {
  note = text;
  noteTone = tone;
  const el = $('#note');
  if (el) { el.textContent = text; el.className = `rp-note ${tone}`; }
}

/** The marks of the question: the latest hint. */
function drawQuestionMarks() {
  const hints = session.shownHints();
  marks.set(hints.length ? hints[hints.length - 1].marks.map((x) => ({ ...x })) : []);
}

async function onHint() {
  if (!ready(session.current) && !(await whenReady(session.current))) return;
  const h = session.hint();
  if (!h) return;
  drawQuestionMarks();
  renderAsk();
  panel.querySelector('[data-act=hint]').focus({ preventScroll: true });
}

/** The best move's evaluation in the deep search, from White's side; null before it is done. */
function bestScore(m) {
  const top = deepOf.get(m.ply)?.ranked?.[0];
  if (!top) return null;
  const sign = m.record.color === 'white' ? 1 : -1;
  return top.mate !== null && top.mate !== undefined ? { cp: null, mate: sign * top.mate } : { cp: sign * top.cp, mate: null };
}

/** What the other side threatens in an asked position, or null: a short search, remembered by the coach's engine. */
async function threatIn(m) {
  const { fen } = m.record;
  const best = deepOf.get(m.ply)?.line;
  if (!coachEngine || !best?.length) return null;
  try { return threatOf(fen, { fen, lines: [{ ucis: best, score: bestScore(m) }] }, await coachEngine.threat(fen)); } catch { return null; }
}

/** Why ``uci`` is not good enough in the position of ``m``, given what the deep search found after it. */
async function reasonAgainst(m, uci, ev) {
  const p = deepOf.get(m.ply);
  return whyWrong({ fen: m.record.fen, uci, line: ev.line, ev, bestLine: p?.line || m.record.best_line || [], evBest: p?.ranked?.[0] || null, threat: await threatIn(m) });
}

/** Why a wrong try fails, from the deep search (cached by the judge already). */
async function describeTry(m, uci, verdict) {
  const fen = m.record.fen;
  const base = { uci, san: sanOf(fen, uci), played: verdict === 'played' };
  if (!useEngine) return { ...base, text: 'That is not the move the analysis found.' };
  try {
    const ev = await engine.deep.evaluate(fen, uci);
    const text = await reasonAgainst(m, uci, ev) || 'There is a better move here. Look at what the other side can answer.';
    return { ...base, line: cut(ev.line), text };
  } catch {
    return { ...base, text: 'That is not good enough here.' };
  }
}

async function onUserMove(m) {
  if (ex.on && (mode === 'review' || mode === 'look')) return onFreeMove(m);
  if (mode !== 'ask' || judging) return;
  const uci = m.from + m.to + (m.promotion || '');
  const moment = session.current;
  judging = true;
  board.setMovableColor('none');
  marks.clear({ fade: false });
  lastWrong = null;
  setNote(useEngine ? 'Checking with the engine.' : '');
  for (const b of panel.querySelectorAll('.rp-actions .btn')) b.disabled = true;
  badges.show(m.to, 'pending');
  // The piece has slid to its square (and stays there); the verdict lands once it has arrived.
  const [r] = await Promise.all([session.submit(uci), pause(260)]);
  if (r.verdict === 'closed' || session.current !== moment) { judging = false; badges.hide({ fade: false }); return; }
  if (r.accepted) {
    badges.show(m.to, 'good');
    answerBadge = { ply: moment.ply, square: m.to };
    say(r.verdict === 'best' ? 'Best move!' : 'Good move, also strong.');
    judging = false;
    return enterReview(r);
  }
  badges.show(m.to, 'bad');
  badges.shake(m.to);
  say('Not quite.');
  const detail = describeTry(moment, uci, r.verdict);
  await pause(780);
  if (session.current !== moment || mode !== 'ask') { badges.hide({ fade: false }); return; }
  board.undo();
  badges.hide();
  // The next try need not wait for the words on this one: they fill in when the search behind them is done.
  const w = { uci, san: sanOf(moment.record.fen, uci), played: r.verdict === 'played', text: '', pending: true };
  w.done = detail.then((d) => { Object.assign(w, d, { pending: false }); });
  lastWrong = w;
  const mine = triesFor(moment.ply);
  const at = mine.findIndex((t) => t.uci === uci);
  if (at < 0) mine.push(w); else mine[at] = w;
  judging = false;
  note = '';
  noteTone = '';
  board.setMovableColor(color);
  renderAsk();
  await w.done;
  if (mode !== 'ask' || lastWrong !== w || session.current !== moment) return;
  const card = $('#wrong');
  if (card) keepFocus(card, () => { card.innerHTML = wrongHtml(); });
  if (!judging) say(w.text);
}

async function onGiveUp() {
  if (!ready(session.current) && !(await whenReady(session.current))) return;
  practised.add(positionKey(session.current.record.fen));
  session.giveUp(); // showing the answer is not finding it: the plan item stays open
  enterReview({ verdict: 'missed' });
}

// ---------------------------------------------------------------- lines on the board

let view = null; // {fen0, ply0, rows, row, steps, k, timer, badge: {rowId, square} | null}
let answerBadge = null; // the tick of the answer just given: {ply, square}

function stopView() {
  if (view?.timer) { clearInterval(view.timer); view.timer = null; }
}

/** Remember which control of ``el`` has focus, and give it back after ``fn`` redrew it. */
function keepFocus(el, fn) {
  const a = document.activeElement;
  const key = a && el.contains(a) ? ['data-v', 'data-ply', 'data-row'].map((n) => (a.hasAttribute(n) ? `[${n}="${a.getAttribute(n)}"]` : '')).join('') : '';
  fn();
  if (key) el.querySelector(key)?.focus({ preventScroll: true });
}

const followLabel = (row) => (row?.id === 'game' ? 'Show what happened next' : row?.kind === 'try' ? 'Show what happens' : 'Show the follow-up');

function renderViewer() {
  const el = $('#viewer');
  if (!el || !view?.row) return;
  const len = view.steps.length;
  const { k } = view;
  const nums = numberedLine(view.steps, view.ply0);
  const playing = !!view.timer;
  keepFocus(el, () => {
    el.innerHTML = `<div class="rp-vctl" role="group" aria-label="Step through the line">
        <button type="button" class="btn btn--ghost rp-icon" data-v="first" aria-label="Back to the position" ${k === 0 ? 'disabled' : ''}><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4v12M15 4.5v11L8 10z"/></svg></button>
        <button type="button" class="btn btn--ghost rp-icon" data-v="prev" aria-label="Previous move" ${k === 0 ? 'disabled' : ''}><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5"/></svg></button>
        <button type="button" class="btn btn--ghost rp-icon" data-v="next" aria-label="Next move" ${k >= len ? 'disabled' : ''}><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5"/></svg></button>
        <button type="button" class="btn rp-vplay" data-v="play" ${len ? '' : 'disabled'}>${playing ? 'Pause' : k >= len && len ? 'Play it again' : followLabel(view.row)}</button>
      </div>
      <ol class="rp-line" aria-label="${esc(view.row.tag)}: the moves">
        <li><button type="button" class="rp-chip${k === 0 && !view.detached ? ' is-on' : ''}" data-ply="0">Position</button></li>
        ${nums.map((s, i) => `<li><button type="button" class="rp-chip t-mono${k === i + 1 && !view.detached ? ' is-on' : ''}" data-ply="${i + 1}">${esc(s.label)}</button></li>`).join('')}
      </ol>
      <p class="rp-hintline t-caption">Keys: <kbd>←</kbd> <kbd>→</kbd> step through the moves.</p>`;
  });
}

function renderRows() {
  const el = $('#rows');
  if (!el || !view) return;
  keepFocus(el, () => {
    el.innerHTML = view.rows.map((r) => {
      const on = r === view.row && !view.detached;
      return `<li><button type="button" class="rp-row rp-row--${r.kind}${on ? ' is-on' : ''}" data-row="${esc(r.id)}" aria-pressed="${on}">
        <span class="rp-row-tag rp-row-tag--${r.kind}">${esc(r.tag)}</span><span class="rp-row-san t-mono">${esc(sanOf(view.fen0, r.uci))}</span></button>
        ${on && r.why && !r.primary ? `<p class="rp-row-why">${esc(r.why)}</p>` : ''}</li>`;
    }).join('');
  });
}

/** Show ply ``k`` of the selected line on the board; the piece slides. */
function setView(k, { animate = true } = {}) {
  const { steps: st } = view;
  view.k = Math.max(0, Math.min(st.length, k));
  const at = view.k;
  marks.clear({ fade: false });
  board.setPosition(at === 0 ? view.fen0 : st[at - 1].fen, { animate: animate && !prefersReduced(), lastMove: at ? [st[at - 1].from, st[at - 1].to] : null });
  renderViewer();
  syncBadge();
  exFollow();
}

/** The tick belongs to the answer: it shows on the answer's own square while that line stands at its first move, and nowhere else. */
function syncBadge() {
  const b = view?.badge;
  if (b && view.row?.id === b.rowId && view.k === 1) {
    if (badges.shown !== b.square) badges.show(b.square, 'good');
  } else {
    badges.hide();
  }
}

/**
 * Select a line. By default the board goes back to the position and plays the line's first move, so the
 * move is seen; with ``settle`` the board is already there (the answer was just played) and nothing moves.
 */
function selectRow(id, { k = 1, settle = false } = {}) {
  const row = view.rows.find((r) => r.id === id);
  if (!row) return;
  stopView();
  view.row = row;
  view.steps = spellLine(view.fen0, row.ucis);
  view.k = 0;
  renderRows();
  if (settle) return setView(Math.min(k, view.steps.length), { animate: false });
  board.setPosition(view.fen0, { animate: false });
  renderViewer();
  setView(Math.min(k, view.steps.length));
}

function playView() {
  if (view.timer) { stopView(); return renderViewer(); }
  const len = view.steps.length;
  if (!len) return;
  if (view.k >= len) { board.setPosition(view.fen0, { animate: false }); view.k = 0; }
  const tick = () => {
    setView(view.k + 1);
    if (view.k >= len) { stopView(); renderViewer(); }
  };
  view.timer = setInterval(tick, VIEW_STEP_MS);
  tick();
}

panel.addEventListener('click', (e) => {
  if (!view) return;
  const v = e.target.closest('[data-v]');
  const ply = e.target.closest('[data-ply]');
  const row = e.target.closest('[data-row]');
  if (v) {
    const what = v.dataset.v;
    if (what === 'play') return playView();
    stopView();
    setView(what === 'first' ? 0 : what === 'prev' ? view.k - 1 : view.k + 1);
  } else if (ply) {
    stopView();
    setView(Number(ply.dataset.ply));
  } else if (row) {
    selectRow(row.dataset.row);
  }
});

/** A line is on the board to step through: the review's, the explorer's, or one opened during a question. */
const lineOpen = () => ['review', 'look', 'peek'].includes(mode) && !!(view?.row || ex.on);
stepping = () => mode === 'replay' || lineOpen();

document.addEventListener('keydown', (e) => {
  if (!lineOpen() || e.defaultPrevented) return;
  if (e.target.closest('input, textarea, select, dialog') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const exploring = ex.on && mode !== 'peek';
  const at = exploring ? ex.line.index : view.k;
  const len = exploring ? ex.line.length : view.steps.length;
  const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? len : null;
  if (to === null) return;
  e.preventDefault();
  if (exploring) return goExplore(to);
  stopView();
  setView(to);
});

const gameWhy = new Map(); // ply -> what the move of the game did wrong, or that it was fine

/** Say why the move of the game was wrong, or that it was fine (it is searched only when it is looked at). '' when unknown. */
async function explainGame(moment) {
  const { ply, record } = moment;
  if (!useEngine || gameWhy.has(ply)) return gameWhy.get(ply) ?? '';
  try {
    await deepFor(moment); // the reason is told against the best move
    const ev = await engine.deep.evaluate(record.fen, record.move);
    const top = deepOf.get(ply)?.ranked?.[0];
    const why = top && top.points - ev.points <= GOOD_LOSS + 1e-9 ? 'It was a good move too.' : await reasonAgainst(moment, record.move, ev);
    if (why) gameWhy.set(ply, why);
    return why;
  } catch { return ''; }
}

/** The same for a summary or a review: what the board shows, else the reason stored with the game unless it is only a number. */
const gameReason = (moment) => {
  const why = gameWhy.get(moment.ply); // a sentence about the position; the stored reason names the move itself
  return why ? `${sanOf(moment.record.fen, moment.record.move)} was played. ${why}` : plainReason(moment.gap.reason);
};

const gameRow = (moment) => {
  const { record } = moment;
  const reply = record.reply_line || [];
  return { id: 'game', kind: 'game', tag: 'In the game', uci: record.move, ucis: [record.move, ...reply] };
};

// ---------------------------------------------------------------- the explorer (#325)
// After the verdict (a right answer, a good one, or the answer shown) the board is free: both sides can be
// moved, legal moves only, and every position reached is searched for the evaluation bar and the top engine
// lines. A line of the review, stepped through, and the player's own moves are one and the same line of moves
// (ex.line), so the arrows, Back and Forward work the same on both.

const bar = new EvalBar($('#bar'));
bar.setOrientation(color);
const exEl = $('#explore');
const ex = { on: false, line: null, free: false, back: false }; // free: the player has left the review's own line
let exInfo = waitingInfo();
const exSearch = useEngine ? new ExploreSearch({
  analyse: (req) => engine.search({ ...req, priority: 'first' }),
  onStart: () => { bar.busy(); exInfo = waitingInfo(exInfo.score); renderLines(); },
  onUpdate: (u) => {
    // the explorer's lines are grading searches: the coach grades a move played from them by the same search
    if (u.result) coachEngine?.offer(u.fen, u.result);
    if (!ex.on) return;
    exInfo = { lines: u.lines, depth: u.depth, over: u.over, failed: false, waiting: false, final: u.final, provisional: u.provisional, score: u.score };
    bar.set(u.score);
    renderLines();
  },
  onUnavailable: () => { exInfo = { ...exInfo, failed: true, waiting: false }; renderLines(); },
}) : null;

// Nothing of the engine is shown while the move is being looked for (#405). Once it is answered the bar and the lines are
// there, so a variation is never tried blind (#417); they can be hidden, and the choice is kept in this browser.
const SCORES_KEY = 'gf-replay-scores';
let showScores = true;
try { showScores = localStorage.getItem(SCORES_KEY) !== 'off'; } catch { /* private mode */ }
const scoresButton = $('#ex-scores');
scoresButton.hidden = !useEngine;

/** The bar, the lines and their button follow the choice. */
function syncScores() {
  bar.setVisible(useEngine && showScores);
  scoresButton.textContent = showScores ? 'Hide engine scores' : 'Show engine scores';
}
function searchHere() {
  if (showScores) exSearch?.explore(ex.line.fen);
  else exSearch?.stop();
}
scoresButton.addEventListener('click', () => {
  showScores = !showScores;
  try { localStorage.setItem(SCORES_KEY, showScores ? 'on' : 'off'); } catch { /* not kept */ }
  exInfo = waitingInfo();
  syncScores();
  renderLines();
  searchHere();
});

function enterExplore(v) {
  ex.on = true;
  ex.free = false;
  ex.back = v.back;
  ex.line = new FreeLine({ fen: v.moment.record.fen, lastMove: null });
  exInfo = waitingInfo();
  exEl.hidden = false;
  $('#transport').hidden = true;
  syncScores();
  board.setMovableColor('both');
  renderExplore();
}

/** The explorer sits in the panel right under the verdict (#418); its home is under the board, hidden. */
const exHome = exEl.nextElementSibling;
function dockExplore(slot) {
  if (slot) slot.append(exEl);
  else if (exEl.nextElementSibling !== exHome) exHome.before(exEl);
}

function exitExplore() {
  if (!ex.on) return;
  ex.on = false;
  exSearch?.stop();
  coach.reset();
  coach.clearComment();
  exEl.hidden = true;
  dockExplore(null); // the panel is about to be written again
  $('#transport').hidden = false;
  bar.setVisible(false); // no spoilers: it comes back with the next verdict
  board.cancelInteraction();
  marks.clear({ fade: false });
}

/** The board shows a new position of the explorer: say so to the bar, the lines and the controls. */
function exPositionChanged() {
  // While the review steps through its own line the coach's words stay (the answer the coach showed, say);
  // once the player moves on their own, guidance about another position goes.
  if (ex.free) coach.reset(ex.line.fen);
  renderExplore();
  searchHere();
}

/** The review's line is being stepped through: the explorer stands on the same moves. */
function exFollow() {
  if (!ex.on || !view) return;
  ex.free = false;
  view.detached = false;
  seedLine(ex.line, view.steps, view.k);
  exPositionChanged();
}

/** Leave the review's line: from here on the moves are the player's own. */
function exDetach() {
  stopView();
  if (!ex.free) ex.line.moves.splice(ex.line.index); // the rest of the review's line is not the player's
  ex.free = true;
  if (view) { view.detached = true; renderRows(); renderViewer(); }
  badges.hide();
  marks.clear({ fade: false });
}

function onFreeMove(m) {
  exDetach();
  const before = ex.line.fen;
  const uci = m.from + m.to + (m.promotion || '');
  ex.line.push({ uci, san: m.san, fen: board.fen() });
  exPositionChanged();
  coach.comment({ fen: before, uci });
}

/** Show the position ``i`` moves into the explorer's line (0 is the position of the question). */
function goExplore(i) {
  if (!ex.free && view?.row) { stopView(); return setView(i); }
  const f = ex.line;
  const from = f.index;
  f.goTo(i);
  if (f.index === from) return;
  exDetach();
  coach.clearComment();
  board.cancelInteraction();
  board.setPosition(f.fen, { animate: Math.abs(f.index - from) === 1 && !prefersReduced(), lastMove: f.lastMove });
  exPositionChanged();
}

/** Play an engine line up to its ``j``-th move on the board. */
function playEngineTo(l, j) {
  if (!ex.on) return;
  exDetach();
  hoverClear();
  const from = ex.line.index;
  playEngineLine(ex.line, l, j);
  board.cancelInteraction();
  board.setPosition(ex.line.fen, { animate: ex.line.index - from === 1 && !prefersReduced(), lastMove: ex.line.lastMove });
  exPositionChanged();
}

/** A move of an engine line: the next one as an arrow on the board, a later one as a small board of where it leads. */
function hoverLine(l, j, mv) {
  const s = l.steps[j];
  if (j === 0) marks.set([{ from: s.from, to: s.to, color: 'amber' }]);
  else preview.show(mv, { fen: s.fen, uci: s.uci, orientation: board.orientation });
}
const preview = createLinePreview();
function hoverClear() {
  preview.hide();
  marks.set([]);
}

function renderExplore() {
  const f = ex.line;
  $('#ex-back').disabled = !f.canBack;
  $('#ex-fwd').disabled = !f.canForward;
  $('#ex-restore').disabled = f.atPuzzle;
  const { last } = session;
  $('#ex-next').textContent = ex.back ? 'Back to the summary' : last ? 'Summary' : 'Next position';
  const list = $('#ex-moves');
  list.hidden = !ex.free || f.length === 0;
  list.replaceChildren(...f.items().map((it) => {
    const li = document.createElement('li');
    if (it.n) { const n = document.createElement('span'); n.className = 'rp-ex-n'; n.textContent = it.n; li.append(n); }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rp-ex-mv';
    b.dataset.i = String(it.i);
    b.textContent = it.san;
    b.setAttribute('aria-current', String(it.i === f.index));
    li.append(b);
    return li;
  }));
  renderLines();
}

const engineLines = createEngineLines({
  list: $('#ex-lines'), head: exEl.querySelector('.rp-ex-head'), depth: $('#ex-depth'), note: $('#ex-note'),
  onPlay: playEngineTo, onHover: hoverLine, onLeave: hoverClear,
});
function renderLines() {
  if (useEngine && !showScores) {
    const over = terminalScore(ex.line.fen);
    engineLines.none(over ? insteadOfLines({ over: true, score: over }) : '');
  } else if (useEngine) engineLines.show(ex.line.fen, exInfo);
  else engineLines.none('Stockfish is not fetched here, so there is no evaluation or engine lines. The pieces can still be moved.');
}

exEl.addEventListener('click', (e) => {
  const own = e.target.closest('.rp-ex-mv');
  if (own) goExplore(Number(own.dataset.i));
});
$('#ex-back').addEventListener('click', () => goExplore(ex.line.index - 1));
$('#ex-fwd').addEventListener('click', () => goExplore(ex.line.index + 1));
$('#ex-restore').addEventListener('click', () => goExplore(0));
$('#ex-next').addEventListener('click', () => (ex.back || session.last ? enterDone() : onNext()));

// ---------------------------------------------------------------- the coach (#332)
// "Guide me" works on the question (the deep search's own best line is the answer, so the coach and the
// verdict never disagree; the move itself counts as showing the answer) and on every position of the
// explorer after it. A free move in the explorer gets a word from the coach.

const coachEngine = useEngine ? createCoachEngine((req) => engine.search(req)) : null;
const coach = createCoach($('#coach'), {
  engine: () => coachEngine,
  scores: false, // reasons, not evaluations (#405)
  context: () => {
    if (mode === 'ask' && !judging && session.current) {
      const m = session.current;
      const deep = deepOf.get(m.ply);
      const line = deep?.line || m.record.best_line || (m.record.best ? [m.record.best] : null);
      return { fen: m.record.fen, showEval: false, line: line?.length ? line : null, score: bestScore(m), solving: true };
    }
    if (ex.on) return { fen: ex.line.fen, showEval: false };
    return null;
  },
  setMarks: (list) => marks.set(list),
  onLevel: (level) => {
    if (level === 3 && mode === 'ask') onGiveUp(); // the answer is shown: the review opens, the board is free
  },
  onPlay: (steps, k) => {
    if (!ex.on) return;
    exDetach();
    hoverClear();
    const from = ex.line.index;
    playEngineLine(ex.line, { steps }, k);
    board.cancelInteraction();
    board.setPosition(ex.line.fen, { animate: ex.line.index - from === 1 && !prefersReduced(), lastMove: ex.line.lastMove });
    exPositionChanged();
  },
});

// ---------------------------------------------------------------- panel: a line during a question

/** Play a line on the board without leaving the question: what was played, or why a try fails. */
function enterPeek(kind) {
  coach.reset();
  const m = session.current;
  const { record } = m;
  const row = kind === 'game' ? gameRow(m) : (() => {
    const w = lastWrong;
    return { id: `try-${w.uci}`, kind: 'try', tag: 'Your try', uci: w.uci, ucis: cut(w.line), why: w.text };
  })();
  mode = 'peek';
  setPlaying(false);
  board.setMovableColor('none');
  marks.clear({ fade: false });
  view = { fen0: record.fen, ply0: record.ply, rows: [row], row: null, steps: [], k: 0, timer: null };
  const title = kind === 'game' ? 'What was played' : `After ${sanOf(record.fen, row.uci)}`;
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${session.index + 1} of ${session.moments.length} · move ${record.move_number}</p>
    <h2 class="rp-h2">${esc(title)}</h2>
    <p class="rp-text" id="peek-text">${kind === 'game' ? `<span class="t-mono">${esc(sanOf(record.fen, record.move))}</span> was played here. Step through what followed.` : esc(row.why)}</p>
    <div id="viewer"></div>
    <div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="back">Back to the question</button></div>`;
  panel.querySelector('[data-act=back]').addEventListener('click', leavePeek);
  selectRow(row.id);
  if (kind === 'game') {
    explainGame(m).then((why) => {
      const el = $('#peek-text');
      if (why && el && view?.rows[0] === row) el.innerHTML += ` ${esc(why)}`;
    });
  }
  panel.focus({ preventScroll: true });
}

function leavePeek() {
  stopView();
  view = null;
  const { record } = session.current;
  mode = 'ask';
  board.setPosition(record.fen, { animate: !prefersReduced(), lastMove: null });
  board.setMovableColor(color);
  renderAsk();
  drawQuestionMarks();
  panel.focus({ preventScroll: true });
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
  // Nothing is asked here, so looking at the position is the exercise: the plan item is done, and the plan goes on.
  markPlanDone(m);
  const plan = fromPlan && linkedHere(m) ? planNext() : null;
  const render = (list) => {
    panel.innerHTML = `
      <p class="t-overline rp-over">Move ${record.move_number} · not asked</p>
      <h2 class="rp-h2">Several moves work here</h2>
      <p class="rp-text">${side} to move. ${list
        ? `Good moves: <span class="t-mono">${list.map((u) => esc(sanOf(record.fen, u))).join(', ')}</span>. None of them is clearly better than the others, so this position is not a find-the-move question.`
        : 'This position is not a find-the-move question: nothing in it is clearly better than the rest.'}</p>
      <div class="rp-actions">
        ${plan ? `<a class="btn btn--primary btn--lg" href="${esc(plan.nextHref)}" data-act="plan">${esc(plan.label)}</a>` : ''}
        <button type="button" class="btn ${plan ? '' : 'btn--primary btn--lg'}" data-act="critical">${session.moments.length === 1 ? 'Replay to the critical moment' : 'Replay to the critical moments'}</button>
      </div>`;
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

let viewing = null; // {moment, entry: the outcome of that moment, r, back: came from the summary}

function enterReview(r) {
  mode = 'review';
  coach.setEnabled(true);
  board.setMovableColor('none'); // free again once the review is on the screen (enterExplore)
  practised.add(positionKey(session.current.record.fen));
  if (r.verdict !== 'missed') markPlanDone(session.current);
  openReview({ moment: session.current, entry: session.outcomes[session.index], r, back: false });
}

/** The lines of a review: what was answered first, then the best move, other good moves, wrong tries, the game. */
async function reviewRows(moment, entry) {
  const { record } = moment;
  const fen = record.fen;
  const { best } = record;
  const p = deepOf.get(moment.ply) || null;
  const answer = entry.answer;
  const ranked = p?.ranked || [];
  const asEv = (c) => (c ? { cp: c.cp, mate: c.mate } : null);
  const threat = await threatIn(moment);
  const withWhy = (row, ev) => { row.why = whyGood({ fen, line: row.ucis, ev, threat, best: row.id === 'best' }); return row; };

  const bestUcis = cut(p?.line?.length ? p.line : record.best_line || []);
  const bestRow = withWhy({ id: 'best', kind: 'best', tag: 'Best', uci: best, ucis: bestUcis[0] === best ? bestUcis : [best, ...bestUcis] }, asEv(ranked[0]));
  const rows = [bestRow];

  let yours = null;
  if (answer && answer !== best) {
    let ev = null;
    if (useEngine) { try { ev = await engine.deep.evaluate(fen, answer); } catch { ev = null; } }
    yours = withWhy({ id: 'answer', kind: 'yours', tag: 'Your move', uci: answer, ucis: ev?.line?.length ? cut(ev.line) : [answer] }, asEv(ev));
    rows.unshift(yours);
  }
  const top = ranked[0];
  for (const c of ranked.slice(1)) {
    if (!top || top.points - c.points > GOOD_LOSS + 1e-9 || c.uci === answer || rows.filter((r) => r.kind === 'alt').length >= 3) continue;
    rows.push(withWhy({ id: `alt-${c.uci}`, kind: 'alt', tag: 'Also good', uci: c.uci, ucis: cut(c.line) }, asEv(c)));
  }
  for (const t of triesFor(moment.ply)) {
    if (t.uci === answer || rows.some((r) => r.uci === t.uci)) continue;
    const row = { id: `try-${t.uci}`, kind: 'try', tag: 'Your try', uci: t.uci };
    const fill = () => Object.assign(row, { ucis: t.line?.length ? cut(t.line) : [t.uci], why: t.text });
    fill();
    if (t.pending) t.done.then(() => { fill(); if (view?.rows.includes(row)) renderRows(); }); // still being worked out
    rows.push(row);
  }
  const g = gameRow(moment);
  const same = rows.find((r) => r.uci === g.uci);
  if (same) same.tag += ' · in the game';
  else rows.push(g);
  (yours || bestRow).primary = true;
  return rows;
}

function resultHtml(v, rows) {
  const { moment, entry } = v;
  const { record } = moment;
  const primary = rows.find((r) => r.primary);
  const best = rows.find((r) => r.id === 'best');
  const bestSan = sanOf(record.fen, record.best);
  const missed = entry.answer === null;
  const equal = !missed && entry.answer !== record.best;
  const hints = entry.hints;
  const how = missed ? 'Not found' : entry.outcome === 'found' ? 'No hints' : `${hints} ${hints === 1 ? 'hint' : 'hints'}`;
  const tone = missed ? 'warning' : entry.outcome === 'found' ? 'success' : 'warning';
  let text;
  if (equal) text = `${primary.why || `${sanOf(record.fen, entry.answer)} works.`} It is about as good as ${bestSan}, the first choice.`;
  else text = best.why || `The best move here is ${bestSan}.`;
  const icon = missed ? '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h11m-4.5-4.5L15 10l-4.5 4.5"/></svg>' : ICONS.good;
  return `<div class="rp-result rp-result--${missed ? 'info' : 'good'}">
    <span class="rp-result-icon" aria-hidden="true">${icon}</span>
    <div class="rp-result-body">
      <p class="rp-result-h" role="status">${missed ? 'Here is the best move' : equal ? 'Good move, also strong' : 'Best move!'}</p>
      <p class="rp-text">${esc(text.trim())}</p>
      <span class="tag tag--${tone}">${esc(how)}</span>
    </div></div>`;
}

function actionsHtml(v) {
  const { back } = v;
  const { last } = session;
  if (back) return '<div class="rp-actions"><button type="button" class="btn btn--primary btn--lg" data-act="summary">Back to the summary</button></div>';
  const plan = planNext();
  const next = last ? 'See the summary' : 'Next position';
  return `<div class="rp-actions">
    ${plan ? `<a class="btn btn--primary btn--lg" href="${esc(plan.nextHref)}" data-act="plan">${esc(plan.label)}</a>` : ''}
    <button type="button" class="btn ${plan ? '' : 'btn--primary btn--lg'}" data-act="${last ? 'summary' : 'next'}">${next}</button>
    ${!last ? `<button type="button" class="btn btn--ghost" data-act="summary">See the summary</button>` : ''}
  </div>`;
}

/** What was wrong with the move of the game. */
function gameHtml(moment) {
  const text = gameReason(moment);
  return text ? `<h3 class="rp-h3">In the game</h3><p class="rp-text rp-reason">${esc(text)}</p>` : '';
}

/** The review of one moment: right after answering it, or from the summary (``back``). */
async function openReview(v) {
  viewing = v;
  stopView();
  const { moment } = v;
  const { record, gap: g } = moment;
  dockExplore(null);
  if (useEngine && !deepOf.has(moment.ply)) {
    panel.innerHTML = '<p class="rp-text rp-wait" role="status"><span class="rp-spin" aria-hidden="true"></span>Looking closely at this position.</p>';
    await deepFor(moment);
    if (viewing !== v) return;
  }
  const rows = await reviewRows(moment, v.entry);
  if (viewing !== v) return;
  const fresh = !v.back && v.entry.answer !== null; // the answer is on the board already
  panel.innerHTML = `
    <p class="t-overline rp-over">Moment ${moment.index + 1} of ${session.moments.length} · ${esc(GAPS[g.label]?.short || g.label.replace(/_/g, ' '))}</p>
    ${resultHtml(v, rows)}
    <div id="ex-slot"></div>
    <h3 class="rp-h3">Look at it on the board</h3>
    <ul class="rp-rows" id="rows" role="list"></ul>
    <div id="viewer"></div>
    <div class="rp-ingame" id="in-game">${useEngine && !gameWhy.has(moment.ply) ? '' : gameHtml(moment)}</div>
    ${actionsHtml(v)}`;
  const primary = rows.find((r) => r.primary);
  view = { fen0: record.fen, ply0: record.ply, rows, row: null, steps: [], k: 0, timer: null, badge: fresh && answerBadge?.ply === moment.ply ? { rowId: primary.id, square: answerBadge.square } : null };
  panel.querySelector('[data-act=next]')?.addEventListener('click', onNext);
  panel.querySelector('[data-act=summary]')?.addEventListener('click', enterDone);
  dockExplore($('#ex-slot'));
  enterExplore(v);
  if (fresh) selectRow(primary.id, { k: 1, settle: true });
  else if (prefersReduced()) selectRow(primary.id, { k: 1 });
  else { selectRow(primary.id, { k: 0, settle: false }); setTimeout(() => { if (view?.row === primary && view.k === 0 && mode !== 'done') setView(1); }, 380); }
  if (fresh) say(`${primary.tag === 'Best' ? 'Best move' : 'Good move'}. ${rows.find((r) => r.id === 'best')?.why || ''}`);
  // the move found is the one that was played: nothing was wrong with it
  if (moment.record.move === moment.record.best) $('#in-game').replaceChildren();
  else explainGame(moment).then(() => { const el = $('#in-game'); if (viewing === v && el) el.innerHTML = gameHtml(moment); });
  panel.focus({ preventScroll: true });
}

function onNext() {
  exitExplore();
  stopView();
  view = null;
  badges.hide({ fade: false });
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

/** Put the question of moment ``i`` on the board, without the game before it. */
function askMoment(i) {
  session.jump(i);
  showPly(stop(), false);
  enterAsk();
  syncTransport();
}

function enterDone() {
  mode = 'done';
  exitExplore();
  setPlaying(false);
  stopView();
  view = null;
  badges.hide({ fade: false });
  marks.clear({ fade: false });
  board.setMovableColor('none');
  showPly(cursor, false);
  syncTransport();
  const s = session.summary();
  const word = { found: 'Found', hinted: 'With hints', missed: 'Missed', open: 'Not answered' };
  const card = (it, i) => {
    const { record } = it.moment;
    const open = it.outcome === 'open'; // not answered yet: the card asks the question and gives nothing away
    return `<li><button type="button" class="rp-card" data-i="${i}" aria-label="${open ? `Find the move at moment ${i + 1}` : `Look at moment ${i + 1} again: the best move was ${esc(sanOf(record.fen, record.best))}`}">
      <span class="rp-mini" data-i="${i}" aria-hidden="true"></span>
      <span class="rp-card-body">
        <span class="rp-card-top"><span class="rp-dot rp-mark--${it.outcome}" aria-hidden="true"></span><span class="rp-res-word">${word[it.outcome]}</span></span>
        <span class="rp-card-best">${open ? 'Find the move' : `Best: <span class="t-mono">${record.move_number}${record.color === 'white' ? '.' : '...'} ${esc(sanOf(record.fen, record.best))}</span>`}</span>
        ${open || !gameReason(it.moment) ? '' : `<span class="rp-card-why">${esc(gameReason(it.moment))}</span>`}
      </span></button></li>`;
  };
  const next = nextGame();
  renderReady(); // some games may have nothing new left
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
      ${next ? `<a class="btn btn--primary btn--lg" href="${esc(gameHref(next))}" data-act="next-game">Next game</a>` : ''}
      <button type="button" class="btn ${next ? '' : 'btn--primary btn--lg'}" data-act="again">Replay again</button>
      ${own ? `<a class="btn" href="review.html?game=${encodeURIComponent(game.id)}">Full game review</a>` : ''}
      <a class="btn btn--ghost" href="report.html">Back to the report</a>
    </div>
    ${otherGames(game.id).length ? `${gameList()}` : ''}`;
  for (const m of minis) m.destroy();
  minis = [];
  for (const el of panel.querySelectorAll('.rp-mini')) {
    const { moment: { record }, outcome } = s.items[Number(el.dataset.i)];
    const mini = new Board(el, { fen: record.fen, orientation: color, movableColor: 'none', coordinates: false });
    const b = parseUci(record.best);
    if (outcome !== 'open') createMarks(mini, { clearOnPress: false, clearOnMove: false }).set([{ from: b.from, to: b.to, color: 'green' }]);
    minis.push(mini);
  }
  panel.querySelector('.rp-cards').addEventListener('click', (e) => {
    const c = e.target.closest('.rp-card');
    if (!c) return;
    const i = Number(c.dataset.i);
    const entry = session.outcomes[i];
    const moment = session.moments[i];
    if (!entry) { askMoment(i); return; }
    mode = 'look';
    const verdict = entry.answer === null ? 'missed' : entry.answer === moment.record.best ? 'best' : 'equal';
    openReview({ moment, entry, r: { verdict }, back: true });
  });
  panel.querySelector('[data-act=again]').addEventListener('click', () => {
    session.restart();
    triesByPly.clear();
    mode = 'replay';
    showPly(0);
    syncTransport();
    panel.focus({ preventScroll: true });
  });
  panel.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- engine note

$('#engine-note').textContent = useEngine
  ? `Stockfish checks every answer, to depth ${GRADE_DEPTH} or deeper. The best move is right, and so is any move about as good. Only positions with one clear best move, or where a mistake was made, are asked.`
  : 'Stockfish is not fetched here, so only the recorded best move is accepted as an answer. Fetch it with sh scripts/fetch_stockfish.sh to accept other good moves.';

// ---------------------------------------------------------------- start

// A link names a position: ``ply`` directly, or ``moment`` as the n-th flagged moment. Open that position.
// If it is one that is not asked, show it and say why; never ask about a different position instead.
const askedAt = linked ? session.moments.findIndex((m) => m.ply === linked.ply) : -1;
await handoffReady;
showPly(0, false);
if (askedAt >= 0) {
  askMoment(askedAt);
} else if (linked) {
  enterQuiet(linked);
} else {
  syncTransport();
}
