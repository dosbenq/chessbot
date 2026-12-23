// The openings page (#241, story CB-30; one page for everything about openings since #369). Four views share one
// address (views.js):
//   your openings   from the player's stored games, one opening at a time with a board walkthrough,
//                   each of the player's moves in the usual line checked, the weak one named with Pip's "Why?" and
//                   "Show me" (../analysis/openings-ui.js), else the place single games went wrong and the engine's
//                   best line from there (searched here, at node limits). The counting is in repertoire.js, the
//                   engine side in lines.js, "Practise" in practise.js; the DOM is here;
//   repair          repair-ui.js (#324);
//   prepare         prep-view.js (#341) and lessons  ../lessons/lessons.js (#290), loaded when first opened.
// A view's board and engine searches start when the view is first shown, and stop when another one is.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { readResults, sourceNote } from '../plan/stored.js';
import { spellLine, parseUci } from '../replay/session.js';
import { startStockfish } from '../engine/stockfish.js';
import { standing, capital, changeWords, chanceNote, plainReason } from '../report/words.js';
import { coachTopic } from './coachwords.js';
import { createPool } from '../engine/pool.js';
import { CachedEngine } from '../analysis/analysis.js';
import { buildRepertoire, findOpening, gamesFromStored, usualLine, troubleSpot } from './repertoire.js';
import { sampleGames } from './sample.js';
import { bestLine, explainMove, NODES } from './lines.js';
import { createPractise } from './practise.js';
import { checkUsualLine, checkedLine, ownMoves, scriptOfBranch } from '../analysis/openings-ui.js';
import { JUDGE_NODES, BRANCH_GAP } from '../analysis/myopenings.js';
import { createCoachPanel } from '../analysis/coach-panel.js';
import { sameSpot } from '../analysis/preview.js';
import { squareSpot } from '../coach/pointing.js';
import { mountRepair } from './repair-ui.js';
import { readAddress, addressOf, lessonFor } from './views.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? root.dataset.motion !== 'full' : root.dataset.motion === 'reduce';
const START = new Chess().fen();
const COLOR = { white: 'White', black: 'Black' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Lucide icons (ISC licence), inline: repeat, wrench, play, book-open.
const svg = (d) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  practise: svg('<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>'),
  repair: svg('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
  lesson: svg('<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>'),
  play: svg('<polygon points="6 3 20 12 6 21 6 3"/>'),
};
const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (p) => `${p > 0 ? '+' : p < 0 ? '\u2212' : ''}${Math.abs(p).toFixed(1)}`;
const NARROW = '(max-width: 1080px)';

// ---------------------------------------------------------------- data

const read = readResults();
const own = read.state === 'real';
let games = own ? gamesFromStored(read.results) : [];
const usingSample = !games.length;
if (usingSample) games = sampleGames();
const rep = buildRepertoire(games);
const savedGaps = own ? read.results.report.positions : [];

$('#source-short').textContent = own && !usingSample ? `From your ${plural(games.length, 'game')}` : 'Sample games';
$('#source-note').textContent = own && !usingSample
  ? sourceNote(read, { what: 'the openings on this page' })
  : `${own ? 'None of your stored games could be read, so this shows sample games. ' : ''}${sourceNote(own ? { state: 'missing' } : read, {
    sampleNote: 'Sample games: the players and results are made up; the first four are real output of the gap classifier, three Italian Game games carry invented analysis so the repair view has something to show, the rest are short made-up lines without analysis.',
  })}`.trim();

// ---------------------------------------------------------------- the engine

let engine = null;
let engineStart = null;

/** The page's engine, started when a view first needs it and shared by all of them. Rejects when there is none. */
function pageEngine() {
  if (!engineStart) {
    engineStart = createPool({ start: () => startStockfish() }).ready.then((pool) => {
      engine = new CachedEngine(pool);
      $('#engine-note').innerHTML = `<span class="has-help">The engine is ready. It runs in your browser. ${help('How hard the engine looks', `<p>It searches ${JUDGE_NODES.toLocaleString('en-US')} nodes for each check of your usual line and ${NODES.toLocaleString('en-US')} for other lines.</p>`)}</span>`;
      return engine;
    });
    engineStart.catch((e) => {
      $('#engine-note').textContent = e?.code === 'no-engine'
        ? 'The engine is not built here, so best lines come from the analysis saved with your games.'
        : 'The engine did not start, so best lines come from the analysis saved with your games.';
    });
  }
  return engineStart;
}
/** The same, for the views that go on without one: null when there is none. */
const engineOrNull = () => pageEngine().catch(() => null);

// ---------------------------------------------------------------- the views

const storage = (() => { try { return window.localStorage; } catch { return null; } })();
const repairHref = (id) => location.pathname + addressOf(location.search, { view: 'repair', id });
const repair = mountRepair({
  rep, savedGaps, sample: usingSample, getEngine: engineOrNull, reduced: prefersReduced, storage,
  onAddress: (id) => { looking = id; history.replaceState(null, '', location.pathname + addressOf(location.search, { view: 'repair', id })); },
  onRepertoire: (id) => open({ view: 'repertoire', id }, { focus: true }),
});

const TITLES = { repertoire: `${document.title} · Gapfinder`, repair: 'Repair · Openings', prepare: 'Prepare · Openings', lessons: 'Lessons · Openings' };
let current = null; // the view on show
let turn = 0; // bumped at every change of view, so a view that loads late does not open over another
let looking = null; // the id of the opening last looked at, which the next view opens on
let lessons = null;
let prepare = null;
const loading = {}; // the views that load when first opened: name -> promise, so none is mounted twice

/** Go to a view: the address first (Back comes back), then the view. */
function open(to, how = {}) {
  const other = to.view !== current;
  history.pushState(null, '', location.pathname + addressOf(location.search, to));
  show(to, how);
  if (other && !how.focus) window.scrollTo({ top: 0 });
}

async function show({ view, id = null, step = 0, fen = null }, { focus = false } = {}) {
  const mine = ++turn;
  if (current !== view) {
    if (current === 'repertoire') { stopPractise({ keepBoard: true }); stopShowing(); stopSearch(); }
    if (current === 'repair') repair.hide();
    if (current === 'prepare') prepare?.hide();
    if (current === 'lessons') lessons?.hide();
  }
  current = view;
  for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  for (const v of Object.keys(TITLES)) $(`#${v}-view`).hidden = v !== view;
  $('#source').hidden = view !== 'repertoire' && view !== 'repair';
  // In a lesson the page's heading steps back and the board starts high; "All lessons" brings it back.
  $('#main').dataset.inLesson = String(view === 'lessons' && !!id);
  document.title = TITLES[view];
  if (view === 'repertoire') showRepertoire(id, { focus });
  else if (view === 'repair') repair.open(id, { focus });
  else if (view === 'prepare') {
    prepare ??= await (loading.prepare ??= import('./prep-view.js')
      .then((m) => m.mountPrepare({ games, mine: usualLines(), getEngine: pageEngine, reduced: prefersReduced })));
    if (mine === turn) prepare.show({ position: fen, opening: (looking ?? first()?.id ?? '').split('--')[0] || null });
  } else {
    lessons ??= await (loading.lessons ??= import('../lessons/lessons.js').then((m) => m.mountLessons({
      gamesIn: (openingId) => (usingSample ? 0 : findOpening(rep, openingId)?.games ?? 0),
      navigate: (lesson) => open({ view: 'lessons', id: lesson }),
      onGames: (openingId) => open({ view: 'repertoire', id: openingId }, { focus: true }),
    })));
    if (mine === turn) lessons.show(id, { step });
  }
}

/** The player's openings with a usual line, most played first, for the Prepare view. */
function usualLines() {
  return [...rep.white.families, ...rep.black.families]
    .sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
    .map((f) => ({ id: f.id, name: f.name, color: f.color, ucis: usualLine(f.games_list) }))
    .filter((f) => f.ucis.length);
}

// ---------------------------------------------------------------- your openings: state

let board = null; // made when the view is first shown
let marks = null;
let color = 'white';
let sel = null; // the family or variation shown
let model = null; // what the panel shows, see modelOf()
let view = { src: 'usual', k: 0 };
let eng = { state: 'idle' };
let practise = null;
let timer = null;
let token = 0;
let control = null; // stops the check of the usual line that is running
let touched = false; // the player moved the board of this opening: a late answer does not move it again
let lineShown = false; // "Show me" was pressed: the better line is written out
let showing = null; // the timer of "Show me"
const cache = new Map();
const checks = new Map(); // opening id -> the weak move of its usual line, or null when every move holds up

// ---------------------------------------------------------------- tree

function barParts(o) {
  const part = (n, c) => (n ? `<i class="${c}" style="flex:${n}"></i>` : '');
  return `${part(o.wins, 'w')}${part(o.draws, 'd')}${part(o.losses, 'l')}`;
}

function bar(o) {
  if (!o.scored) return '';
  return `<span class="op-bar" role="img" aria-label="${o.wins} won, ${o.draws} drawn, ${o.losses} lost">${barParts(o)}</span>`;
}

// Inside a figure's <dl> only dt and dd may sit beside the wrapper divs, so the bar is a dd and says its own numbers.
function figureBar(o) {
  if (!o.scored) return '';
  return `<dd class="op-bar"><span class="sr-only">${o.wins} won, ${o.draws} drawn, ${o.losses} lost</span>${barParts(o)}</dd>`;
}

function rowHtml(o, current, { variation = false } = {}) {
  const tags = (o.mostPlayed ? '<span class="tag tag--accent">Most played</span>' : '') + (o.costliest ? '<span class="tag tag--danger">Costs you most</span>' : '');
  const meta = [plural(o.games, 'game'), o.score === null ? 'no results' : pct(o.score)].join(' \u00b7 ');
  return `<a class="op-row" href="#${o.id}" aria-current="${current}">
    <span class="op-name">${esc(o.name)}</span><span class="op-eco t-mono">${esc(o.eco)}</span>
    ${variation ? '' : `<span class="op-tags">${tags}</span>`}${bar(o)}<span class="op-meta t-mono">${esc(meta)}</span></a>`;
}

function renderTree() {
  const list = rep[color].families;
  if (!list.length) {
    $('#tree').innerHTML = `<p class="op-empty">No games as ${COLOR[color]} in the games analysed.</p>`;
    return;
  }
  $('#tree').innerHTML = `<ul class="op-list">${list.map((f) => {
    const open = sel && (sel.id === f.id || sel.family === f.name) && sel.color === f.color;
    const vars = open && f.variations.length
      ? `<ul class="op-vars" aria-label="Variations of ${esc(f.name)}">${f.variations.map((v) => `<li>${rowHtml(v, sel.id === v.id, { variation: true })}</li>`).join('')}</ul>` : '';
    return `<li>${rowHtml(f, sel && sel.id === f.id)}${vars}</li>`;
  }).join('')}</ul>`;
  for (const b of document.querySelectorAll('#colours button')) b.setAttribute('aria-pressed', String(b.dataset.color === color));
}

// ---------------------------------------------------------------- what to show for one opening

/** The walkthrough, the place it goes wrong and where the engine is asked, for an opening. */
function modelOf(o) {
  const path = checkedLine(o.games_list);
  const steps = spellLine(START, path);
  const followed = o.games_list.filter((g) => path.every((u, i) => g.ucis[i] === u)).length;
  const spot = troubleSpot(o.games_list);
  let target;
  if (spot) {
    const r = spot.record;
    target = { fen: r.fen, played: r.move, san: r.san, ply: r.ply, moveNumber: r.move_number, savedBest: r.best, savedLine: r.best_line, spot };
  } else {
    target = { fen: steps.length ? steps[steps.length - 1].fen : START, played: null, spot: null };
  }
  // target: what the panel is about; goal: what the games alone show; weak: the weak move of the usual line, once checked.
  return { path, steps, followed, spot, target, goal: target, weak: null, held: false };
}

/** "1. e4 e5 2. Nf3" chip labels for steps that start from ``fen``. */
function labelled(fen, steps) {
  const f = fen.split(' ');
  let n = Number(f[5]) || 1;
  let whiteToMove = f[1] !== 'b';
  return steps.map((s, i) => {
    const label = whiteToMove ? `${n}. ${s.san}` : (i === 0 ? `${n}... ${s.san}` : s.san);
    if (!whiteToMove) n += 1;
    whiteToMove = !whiteToMove;
    return { ...s, label };
  });
}

function chips(group, fen, steps, withStart, weakPly = null) {
  const items = labelled(fen, steps);
  const on = (k) => (view.src === group && view.k === k ? ' is-on' : '');
  return `<ol class="op-line" aria-label="${group === 'usual' ? 'Your usual line' : 'The engine line'}">
    ${withStart ? `<li><button type="button" class="op-chip${on(0)}" data-src="${group}" data-k="0" aria-pressed="${view.src === group && view.k === 0}">${withStart}</button></li>` : ''}
    ${items.map((m, i) => `<li><button type="button" class="op-chip t-mono${i === weakPly ? ' is-weak' : ''}${on(i + 1)}" data-src="${group}" data-k="${i + 1}" aria-pressed="${view.src === group && view.k === i + 1}"${i === weakPly ? ' title="The weak move"' : ''}>${esc(m.label)}${i === weakPly ? '<span class="sr-only">, the weak move</span>' : ''}</button></li>`).join('')}</ol>`;
}

// ---------------------------------------------------------------- panel

/** A small "?" that opens what the panel leaves out (css/app.css, `.help`). */
function help(label, html) {
  return `<details class="help"><summary aria-label="${esc(label)}" title="${esc(label)}">?</summary><div class="help-body">${html}</div></details>`;
}

// Three stat tiles: a figure over a short label. Wins, draws and losses are the bar under the games.
function figures(o) {
  const left = o.eval.expected === null ? null : capital(standing(o.eval.expected));
  return `<dl class="op-figures">
    <div class="op-figure"><dt>Games</dt><dd class="t-num">${o.games}</dd>${figureBar(o)}</div>
    <div class="op-figure"><dt>Your score</dt><dd class="t-num" title="${o.scored ? `${plural(o.scored, 'game')} with a result` : 'Unfinished games'}">${o.score === null ? '\u2014' : pct(o.score)}</dd></div>
    <div class="op-figure"><dt>After opening</dt><dd>${left ?? '\u2014'}</dd></div></dl>`;
}

function usualHtml() {
  const { steps, followed } = model;
  if (!steps.length) return '<p class="op-text">Your games here share no first move yet, so there is no usual line.</p>';
  const all = sel.games_list.length;
  const note = followed === all ? '' : `<p class="op-text op-sub">${followed} of ${plural(all, 'game')} follow it.</p>`;
  return `${note}${chips('usual', START, steps, 'Start', model.weak?.ply ?? null)}`;
}

/** The "?" of the figures, beside the line they are about: what "After opening" means, with the engine's number. */
function leftHelp(o) {
  const { pawns, from } = o.eval;
  return help('About "After opening"', pawns === null ? '<p>Where you stood after the opening is not in the saved records.</p>'
    : `<p>"After opening" is where you stood, on average, as your games left the named line (${from === o.games ? 'all games' : `${from} of ${o.games} games`}).</p><p>The engine\u2019s figure is ${signed(pawns)} pawns for you.</p>`);
}

/** The weak move of the usual line: Pip's card (put in by renderWrong), the better line once it is asked for. */
function weakHtml() {
  const g = model.goal;
  const other = model.spot && !(sameSpot(g.fen, model.weak.fen) && g.played === model.weak.played);
  return `<div class="op-h3row has-help"><h3 class="op-h3">Where it goes wrong</h3>${help('How this was found', `<p>The engine checked your moves in this line in order. This is the first that it rates at least ${(BRANCH_GAP / 100).toFixed(1)} of a pawn below its own choice (${JUDGE_NODES.toLocaleString('en-US')} nodes per search).</p>`)}</div>
    <div id="line-coach-slot"></div><div id="better-line">${lineShown ? betterHtml() : ''}</div>
    ${other ? `<p class="op-text op-sub"><button type="button" class="op-link" data-act="other">Also in ${model.spot.count === 1 ? 'one game' : `${model.spot.count} games`}: move ${g.moveNumber}, <span class="t-mono">${esc(g.san)}</span></button></p>` : ''}`;
}

const betterHtml = () => chips('best', model.target.fen, spellLine(model.target.fen, eng.line), 'The position');

function wrongHtml() {
  const { spot, target } = model;
  if (eng.state === 'checking') {
    return `<h3 class="op-h3">Your line against the engine</h3>
      <p class="op-status op-working" role="status">Checking your usual line<span id="check-n" class="t-num" aria-hidden="true"></span></p>`;
  }
  if (target === model.weak) return weakHtml();
  const san = (uci) => spellLine(target.fen, [uci])[0]?.san || uci;
  let head;
  let headHelp;
  let body;
  if (spot) {
    const change = changeWords(spot.record.expected_before, spot.record.expected_after);
    head = 'Where it goes wrong';
    headHelp = help('About this move', `<p>${spot.count === 1 ? 'In one game' : `In ${spot.count} of ${plural(spot.total, 'game')}`} your first flagged move or big drop was at move ${target.moveNumber}: <span class="t-mono">${esc(target.san)}</span>. ${chanceNote(spot.record.expected_before, spot.record.expected_after)}</p>`);
    body = `<p class="op-text op-move">Move ${target.moveNumber}: <span class="t-mono">${esc(target.san)}</span> <span class="tag tag--danger">${change}</span></p>`;
  } else {
    head = 'What to play next';
    headHelp = help('Why this position', `<p>None of your games here had a flagged move or a big drop before move 15.${model.held ? ' The engine found nothing clearly better than your own moves in the usual line.' : ''} This is the end of that line.</p>`);
    body = '';
  }
  let engineHtml;
  if (eng.state === 'working') engineHtml = '<p class="op-status op-working" role="status">The engine is looking for the best line.</p>';
  else if (eng.state === 'none') engineHtml = '<p class="op-status" role="status">The engine is not available here, and there is no saved line for this position.</p>';
  else if (eng.state === 'failed') engineHtml = '<p class="op-status is-bad" role="status">The engine could not search this position.</p>';
  else if (eng.state === 'ready' || eng.state === 'saved') {
    const line = spellLine(target.fen, eng.line);
    const bestSan = line[0] ? line[0].san : san(eng.best);
    const lead = eng.same
      ? `The engine agrees with <span class="t-mono">${esc(target.san)}</span>; its line continues:`
      : target.played ? `${eng.weak ? 'The engine would play' : 'Better is'} <span class="t-mono">${esc(bestSan)}</span>.` : `${model.held ? 'Your usual line holds up. ' : ''}The engine's line from here:`;
    const little = !eng.same && eng.state === 'ready' && eng.weak
      ? `<p class="op-text op-reason">The search here finds little or no difference between <span class="t-mono">${esc(target.san)}</span> and <span class="t-mono">${esc(bestSan)}</span>, so treat the earlier flag with care.</p>` : '';
    engineHtml = `${little}${eng.reason ? `<p class="op-text op-reason">${esc(eng.reason)}</p>` : ''}
      <p class="op-text">${lead}</p>
      ${chips('best', target.fen, line, target.played ? 'The position' : 'From here')}
      <p class="op-status t-caption">${eng.state === 'ready' ? 'Searched in your browser.' : 'The engine is not available here: this is the line saved with your analysis.'}</p>`;
  } else engineHtml = '';
  const back = model.weak ? `<p class="op-text op-sub"><button type="button" class="op-link" data-act="weak">Back to your usual move, <span class="t-mono">${esc(model.weak.san)}</span></button></p>` : '';
  return `<div class="op-h3row has-help"><h3 class="op-h3">${head}</h3>${headHelp}</div>${body}${engineHtml}${back}`;
}

function actionsHtml() {
  if (practise) return practiseHtml();
  const canPractise = (eng.state === 'ready' || eng.state === 'saved') && spellLine(model.target.fen, eng.line).length > 0;
  const play = `play.html?fen=${encodeURIComponent(model.target.fen)}&side=${color}`;
  const fix = repair.spotFor(sel.id);
  const lesson = lessonFor(sel.id);
  return `<div class="op-actions">
    <button type="button" class="btn btn--primary" data-act="practise" aria-label="Practise this line" title="Practise this line" ${canPractise ? '' : 'disabled'}>${ICON.practise}Practise</button>
    ${fix ? `<a class="btn" href="${repairHref(fix.id)}" data-act="repair" data-id="${esc(fix.id)}" aria-label="Repair this opening" title="Repair this opening">${ICON.repair}Repair</a>` : ''}
    ${lesson ? `<a class="btn" href="${location.pathname + addressOf(location.search, { view: 'lessons', id: lesson })}" data-act="lesson" data-id="${lesson}" aria-label="Lesson on this opening" title="Lesson on this opening">${ICON.lesson}Lesson</a>` : ''}
    <a class="btn" href="${play}" aria-label="Play it out from here" title="Play it out from here">${ICON.play}Play it out</a></div>`;
}

function practiseHtml() {
  const mineTotal = practise.total;
  const n = Math.min(practise.found + 1, mineTotal);
  return `<div class="op-practise">
    <h3 class="op-h3">Practise this line</h3>
    <p class="op-text" id="pr-text">${practise.done ? '' : `Find your move ${n} of ${mineTotal}. Move a piece on the board.`}</p>
    <p class="op-status" id="pr-status" role="status"></p>
    <div class="op-actions">
      <button type="button" class="btn" data-act="hint" ${practise.done ? 'disabled' : ''}>Hint</button>
      <button type="button" class="btn" data-act="again">Start again</button>
      <button type="button" class="btn btn--ghost" data-act="stop">Stop practising</button></div>
    <p class="op-keys t-caption">Keys: <kbd>Esc</kbd> stops practising.</p></div>`;
}

function renderPanel() {
  const o = sel;
  const name = o.family ? `${o.family}: ${o.name}` : o.name;
  $('#panel').innerHTML = `
    <div><p class="t-overline op-over">${COLOR[o.color]} \u00b7 <span class="t-mono">${esc(o.eco)}</span></p>
    <h2 class="op-name-h">${esc(name)}</h2></div>
    ${figures(o)}
    <section class="op-sec" aria-labelledby="h-usual"><div class="op-h3row has-help"><h3 class="op-h3" id="h-usual">Your usual line</h3>${leftHelp(o)}</div><div id="usual">${usualHtml()}</div></section>
    <section class="op-sec" id="wrong">${wrongHtml()}</section>
    <div id="actions">${actionsHtml()}</div>`;
}

function renderWrong() {
  $('#wrong').innerHTML = wrongHtml();
  $('#usual').innerHTML = usualHtml();
  $('#actions').innerHTML = actionsHtml();
  $('#line-coach-slot')?.replaceWith(lineCoach().root);
}

// ---------------------------------------------------------------- Pip on the weak move

let pip = null;
let speaking = false; // the page gives Pip his words: the board is moved by the page then, not by his marks

/** Pip's card for the weak move, made once: the coach of the analysis board without its "ask" button and topics. */
function lineCoach() {
  if (pip) return pip;
  const box = document.createElement('section');
  box.className = 'coach op-coach an';
  box.id = 'line-coach';
  box.setAttribute('aria-label', 'Coach');
  const i = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  box.innerHTML = `<div class="coach-row">
      <button type="button" class="coach-face" id="line-coach-face" aria-expanded="true" aria-controls="line-coach-body"></button>
      <div class="coach-body" id="line-coach-body">
        <div class="coach-bubble" id="line-coach-bubble">
          <div class="coach-title" id="line-coach-title"></div>
          <div class="coach-lines" id="line-coach-lines"></div>
          <p class="coach-note" id="line-coach-note" hidden></p>
          <div class="coach-actions">
            <button type="button" class="btn btn--sm" id="line-coach-show" hidden>${i('<polygon points="6 3 20 12 6 21 6 3"/>')}Show me</button>
            <button type="button" class="btn btn--sm coach-why" id="line-coach-why" hidden>${i('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>')}Why?</button>
            <span class="coach-count" id="line-coach-count" aria-hidden="true"></span>
            <button type="button" class="btn btn--sm btn--primary coach-next" id="line-coach-next"><span>Next</span>${i('<path d="m9 18 6-6-6-6"/>')}</button>
          </div>
        </div>
        <div class="sr-only" id="line-coach-announce" role="status"></div>
      </div>
      <button type="button" id="line-coach-ask" hidden></button>
    </div>
    <div class="coach-chips" id="line-coach-chips" hidden></div>`;
  pip = createCoachPanel(box, {
    ids: 'line-coach',
    // "Why?" and "Next": the board goes back to the position the sentence is about, and draws it.
    onSelect: () => { if (!speaking && model?.weak && model.target === model.weak) { touched = true; stopPractise({ keepBoard: true }); setView('best', 0); } },
    onShow: showBetter,
    pointAt: (square) => squareSpot($('#board'), square, null) ?? $('#board'),
  });
  return pip;
}

/** "Show me": the better line is written out and the board plays it, one move after another. */
function showBetter() {
  if (model.target !== model.weak || eng.state !== 'ready') return;
  touched = true;
  stopPractise({ keepBoard: true });
  revealLine();
  setView('best', 0, { animate: false });
  // On a phone the board is a screen above the button: bring it back, or the line plays unseen.
  const box = $('#board').getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight) $('#board').scrollIntoView({ block: 'center', behavior: prefersReduced() ? 'auto' : 'smooth' });
  const last = spellLine(model.target.fen, eng.line).length;
  const next = () => {
    const k = view.k + 1;
    setView('best', k);
    if (k < last) showing = setTimeout(next, prefersReduced() ? 900 : 700);
  };
  if (last) showing = setTimeout(next, 300);
}

function revealLine() {
  if (lineShown || model.target !== model.weak) return;
  lineShown = true;
  $('#better-line').innerHTML = betterHtml();
}

function stopShowing() {
  clearTimeout(showing);
  showing = null;
}

/** Talk about the weak move of the usual line, or about what single games show. */
function turnTo(target) {
  stopPractise({ keepBoard: true });
  touched = true;
  lineShown = false;
  model.target = target;
  view = { src: 'best', k: 0 };
  loadLine();
  setView('best', 0, { animate: false });
}

// ---------------------------------------------------------------- the board

function setView(src, k, { animate = true } = {}) {
  stopShowing();
  view = { src, k };
  marks.clear({ fade: false });
  const t = model.target;
  let caption = '';
  const opts = (last) => ({ animate: animate && !prefersReduced(), lastMove: last ? [last.from, last.to] : null });
  if (src === 'usual') {
    const s = k ? model.steps[k - 1] : null;
    board.setPosition(s ? s.fen : START, opts(s));
    const l = k ? labelled(START, model.steps)[k - 1].label : 'Start position';
    caption = k ? `After ${l}` : 'Start position';
  } else {
    const line = eng.line ? spellLine(t.fen, eng.line) : [];
    const s = k ? line[k - 1] : null;
    board.setPosition(s ? s.fen : t.fen, opts(s));
    if (!k) {
      const arrows = [];
      const best = eng.best || t.savedBest;
      if (t.played) {
        const p = parseUci(t.played);
        arrows.push({ from: p.from, to: p.to, color: 'red' });
      }
      if (best && best !== t.played) {
        const b = parseUci(best);
        arrows.push({ from: b.from, to: b.to, color: 'green' });
      }
      const said = t === model.weak && pip && !pip.hidden && sameSpot(pip.marks.fen, t.fen) ? pip.marks.list : null;
      marks.set(said ?? arrows);
      const lead = !said || said === t.script.lines[0].marks; // a later sentence draws its own marks
      caption = t === model.weak && !lead ? `Move ${t.moveNumber}, before your ${t.san}.` : t === model.weak ? `Move ${t.moveNumber}: your ${t.san} in red, ${eng.line ? spellLine(t.fen, [best])[0]?.san : 'the better move'} in green.` : t.played ? `Move ${t.moveNumber}: you played ${t.san} (red)${best && best !== t.played ? `; the engine prefers ${spellLine(t.fen, [best])[0]?.san || best} (green)` : ''}.` : 'The end of your usual line.';
    } else caption = `The engine line, after ${labelled(t.fen, line)[k - 1].label}.`;
  }
  $('#caption').textContent = caption;
  for (const b of document.querySelectorAll('.op-chip')) {
    const on = b.dataset.src === src && Number(b.dataset.k) === k;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

// ---------------------------------------------------------------- the engine's line for the opening

async function lineFor(t) {
  const key = `${t.fen}|${t.played || ''}`;
  if (cache.has(key)) return cache.get(key);
  let out;
  if (!engine) {
    if (t.savedLine && t.savedLine.length) {
      const saved = savedGaps.find((p) => p.record.fen === t.fen && p.record.move === t.played);
      out = { state: 'saved', best: t.savedBest, line: t.savedLine, reason: saved ? plainReason(saved.gap.reason, saved.record) : null, same: false };
    } else out = { state: 'none' };
    return out; // not cached: the engine may still arrive
  }
  try {
    let r = t.played ? await explainMove(engine, { fen: t.fen, played: t.played, san: t.san, ply: t.ply, moveNumber: t.moveNumber }, { nodes: NODES }) : null;
    let same = false;
    if (!r) {
      same = !!t.played;
      const b = await bestLine(engine, t.fen, { nodes: NODES });
      r = b ? { best: b.best, line: b.line, reason: null } : null;
    }
    out = r ? { state: 'ready', best: r.best, line: r.line, reason: plainReason(r.reason, { expected_before: r.before, expected_after: r.after }) || null, same, weak: !!r.weak, drop: r.drop } : { state: 'none' };
  } catch {
    out = { state: 'failed' };
  }
  cache.set(key, out);
  return out;
}

/** No answer of a search that is running is shown any more, and the check of the usual line stops. */
function stopSearch() {
  token += 1;
  control?.abort();
  control = null;
}

/** The weak move of this opening's usual line, null when every move holds up; undefined when it could not be checked. */
async function weakMove(o, isStale) {
  if (checks.has(o.id)) return checks.get(o.id);
  control = new AbortController();
  const all = ownMoves(model.path, o.color);
  let branch;
  try {
    branch = await checkUsualLine({
      games: o.games_list, color: o.color, engine, signal: control.signal, isStale,
      onMove: (n) => { const el = $('#check-n'); if (el && !isStale()) el.textContent = `move ${n} of ${all}`; },
    });
  } catch { return undefined; }
  if (!branch || (branch.ply === null && !branch.checked)) return undefined;
  const weak = branch.ply === null ? null : {
    fen: branch.fen, played: branch.played.uci, san: branch.played.san, ply: branch.ply, moveNumber: Math.floor(branch.ply / 2) + 1,
    savedBest: branch.best.uci, spot: null, script: scriptOfBranch({ id: o.id, name: o.name, games: o.games_list }, branch),
  };
  checks.set(o.id, weak);
  return weak;
}

async function loadLine() {
  stopSearch();
  const mine = token;
  const isStale = () => mine !== token;
  const known = checks.has(sel.id);
  eng = { state: known || !model.path.length ? 'working' : 'checking' };
  if (!(known && model.target === checks.get(sel.id))) renderWrong();
  await engineOrNull();
  if (isStale()) return;
  if (engine && !model.weak && model.path.length) {
    const weak = await weakMove(sel, isStale);
    if (isStale()) return;
    model.held = weak === null;
    if (weak) { model.weak = weak; model.target = weak; }
    eng = { state: 'working' };
    if (!weak) renderWrong();
  }
  const t = model.target;
  const result = t === model.weak ? { state: 'ready', best: t.savedBest, line: t.script.show, reason: null, same: false } : await lineFor(t);
  if (isStale()) return;
  eng = result;
  if (t === model.weak) {
    speaking = true;
    lineCoach().setHidden(false);
    pip.speak([coachTopic(t.script)], { key: t.script.key });
    speaking = false;
  }
  renderWrong();
  // The board turns to the weak move by itself, unless the player is already looking at something else.
  if (t === model.weak && !touched) setView('best', 0);
  else if (view.src === 'best') setView('best', view.k, { animate: false });
}

// ---------------------------------------------------------------- practising

function stopPractise({ keepBoard = false } = {}) {
  clearTimeout(timer);
  timer = null;
  if (!practise) return;
  practise = null;
  board.setMovableColor('none');
  if (!keepBoard) setView('best', 0, { animate: false });
  $('#actions').innerHTML = actionsHtml();
}

function say(text, bad = false) {
  const el = $('#pr-status');
  if (el) { el.textContent = text; el.className = `op-status${bad ? ' is-bad' : ''}`; }
}

function startPractise() {
  stopShowing();
  touched = true;
  const t = model.target;
  practise = createPractise({ fen: t.fen, line: eng.line, color });
  view = { src: 'practise', k: 0 };
  marks.clear({ fade: false });
  board.setPosition(t.fen, { animate: false });
  $('#caption').textContent = 'Practising: find each of your moves.';
  $('#actions').innerHTML = actionsHtml();
  advance();
  $('#actions [data-act=hint]')?.focus({ preventScroll: true });
}

/** Play the other side's moves until it is the player's turn, or the line ends. */
function advance() {
  if (!practise) return;
  if (practise.done) return finishPractise();
  if (practise.isMine) {
    board.setMovableColor(color);
    $('#pr-text').textContent = `Find your move ${Math.min(practise.found + 1, practise.total)} of ${practise.total}. Move a piece on the board.`;
    return;
  }
  board.setMovableColor('none');
  const mine = token;
  timer = setTimeout(() => {
    if (!practise || mine !== token) return;
    const s = practise.reply();
    if (s) board.setPosition(s.fen, { animate: !prefersReduced(), lastMove: [s.from, s.to] });
    advance();
  }, prefersReduced() ? 0 : 500);
}

function finishPractise() {
  board.setMovableColor('none');
  $('#pr-text').textContent = `You found all ${plural(practise.total, 'move')} of the line.`;
  say('Done. Start again, or play it out from here.');
  $('#actions [data-act=hint]').disabled = true;
}

function onUserMove(m) {
  if (!practise || !practise.isMine) return;
  const uci = m.from + m.to + (m.promotion || '');
  const r = practise.submit(uci);
  if (!r.ok) {
    board.undo();
    marks.clear({ fade: false });
    say('That is not the move in this line. Try again, or ask for a hint.', true);
    return;
  }
  marks.clear({ fade: false });
  say('');
  advance();
}

function onHint() {
  const h = practise && practise.hint();
  if (!h) return;
  marks.set(h.arrow ? [{ from: h.arrow.from, to: h.arrow.to, color: 'amber' }] : [{ square: h.square, color: 'amber' }]);
  say(h.text);
}

// ---------------------------------------------------------------- selecting

function select(o, { focus = false } = {}) {
  stopPractise({ keepBoard: true });
  clearTimeout(timer);
  stopShowing();
  touched = false;
  lineShown = false;
  sel = o;
  looking = o.id;
  color = o.color;
  model = modelOf(o);
  eng = { state: 'idle' };
  board.setOrientation(color);
  renderTree();
  renderPanel();
  view = { src: 'usual', k: 0 };
  const last = model.steps.length;
  if (last) setView('usual', last, { animate: false }); else setView('usual', 0, { animate: false });
  loadLine();
  if (focus) {
    const d = $('#detail');
    if (matchMedia(NARROW).matches) d.scrollIntoView({ block: 'start', behavior: prefersReduced() ? 'auto' : 'smooth' });
    d.focus({ preventScroll: true });
  }
}

/** Show the view: the opening asked for, else the one it was left on, else the one that costs most. */
function showRepertoire(id, { focus = false } = {}) {
  if (!board) {
    board = new Board($('#board'), { orientation: 'white', movableColor: 'none', stepKeys: () => !practise, onMove: (m) => onUserMove(m) });
    marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
  }
  const o = (id && findOpening(rep, id)) || findOpening(rep, looking) || first();
  if (o) { select(o, { focus }); return; }
  renderTree();
  $('#panel').innerHTML = '<p class="op-text">There are no games to read openings from yet. Analyse your games on the start page.</p>';
  board.setPosition(START, { animate: false });
}

const first = () => defaultFor('white') || defaultFor('black');

function defaultFor(c) {
  const list = rep[c].families;
  return list.find((f) => f.costliest) || list[0] || null;
}

function selectColor(c) {
  color = c;
  const o = defaultFor(c);
  if (o) { history.replaceState(null, '', location.pathname + addressOf(location.search, { view: 'repertoire', id: o.id })); select(o); return; }
  stopPractise({ keepBoard: true });
  sel = null;
  renderTree();
  $('#panel').innerHTML = `<p class="op-text">None of the games analysed was played as ${COLOR[c]}, so there is no repertoire to show here.</p>`;
  board.setOrientation(c);
  board.setPosition(START, { animate: false });
  $('#caption').textContent = '';
}

// ---------------------------------------------------------------- events

$('#colours').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-color]');
  if (b && b.dataset.color !== color) selectColor(b.dataset.color);
});

$('#panel').addEventListener('click', (e) => {
  const chip = e.target.closest('.op-chip');
  if (chip) {
    stopPractise({ keepBoard: true });
    touched = true;
    setView(chip.dataset.src, Number(chip.dataset.k));
    chip.focus({ preventScroll: true });
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if ((act === 'repair' || act === 'lesson') && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
    e.preventDefault();
    open({ view: act === 'lesson' ? 'lessons' : 'repair', id: e.target.closest('[data-act]').dataset.id }, { focus: true });
  }
  else if (act === 'other' || act === 'weak') {
    turnTo(act === 'weak' ? model.weak : model.goal);
    $('#wrong [data-act]')?.focus({ preventScroll: true });
  }
  else if (act === 'practise') startPractise();
  else if (act === 'hint') onHint();
  else if (act === 'again') { practise.restart(); marks.clear({ fade: false }); board.setPosition(model.target.fen, { animate: false }); advance(); }
  else if (act === 'stop') { stopPractise(); $('#actions [data-act=practise]')?.focus({ preventScroll: true }); }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && practise) { stopPractise(); $('#actions [data-act=practise]')?.focus({ preventScroll: true }); }
});

// Left and Right walk the line on the board, as its chips do.
document.addEventListener('keydown', (e) => {
  if (current !== 'repertoire' || !model || practise) return;
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
  const len = (view.src === 'usual' ? model.steps : spellLine(model.target.fen, eng.line ?? [])).length;
  const to = { ArrowLeft: view.k - 1, ArrowRight: view.k + 1, Home: 0, End: len }[e.key];
  if (to === undefined || !len) return;
  e.preventDefault();
  if (to < 0 || to > len || to === view.k) return;
  touched = true;
  if (view.src === 'best') revealLine();
  setView(view.src, to);
});

$('#views').addEventListener('click', (e) => {
  const v = e.target.closest('button[data-view]')?.dataset.view;
  if (!v || v === current) return;
  // The view opens on the opening you were looking at (repair: when it has something to repair).
  const id = v === 'repertoire' || (v === 'repair' && looking && repair.spotFor(looking)) ? looking : null;
  open({ view: v, id });
});

// Back and Forward, and a link to another view.
window.addEventListener('popstate', () => {
  const to = readAddress(location.search, location.hash);
  if (to.view === current && (to.view === 'repertoire' || to.view === 'prepare')) return; // an opening of the list: hashchange
  if (to.view === 'repair' && current === 'repair' && to.id === repair.current?.id) return;
  show(to);
});

window.addEventListener('hashchange', () => {
  if (current !== 'repertoire') return;
  const o = findOpening(rep, readAddress(location.search, location.hash).id);
  if (o && (!sel || o.id !== sel.id)) select(o, { focus: true });
});

// The skip link moves the focus and leaves the address alone: here the part after # names an opening or a lesson.
$('.skip').addEventListener('click', (e) => { e.preventDefault(); $('#main').focus(); });

// ---------------------------------------------------------------- start

show(readAddress(location.search, location.hash));
