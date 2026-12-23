// The game review page (#291): the board, the evaluation graph, the summary and the move list. The rules for
// a move's class are in classify.js, the engine run and its cache in analyse.js, the sentences in explain.js.
// Side lines (#333): any move played on the board starts a variation (tree.js), marked by the same engine
// limit as the game (sideengine.js, sideline.js), with the engine's lines deepening on the position shown.
// Every mark, the game's and the side lines', is the shared grading rule's (../engine/grade.js, #347): depth 18
// or more, the move against the best one inside one search, so the move the engine shows is never marked down.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { createLinePreview, watchLineMoves } from '../board/linepreview.js';
import { PRODUCT_NAME } from '../app/config.js';
import { sourceNote } from '../plan/stored.js';
import { startStockfish } from '../engine/stockfish.js';
import { createPool } from '../engine/pool.js';
import { winPercent } from '../engine/score.js';
import { whiteScore, barView } from '../puzzles/evalbar.js';
import { ExploreSearch, EARLY_DEPTH, linesFromResult, numberLine } from '../replay/explore.js';
import { loadGames, mistakesByGame, neighbours, reviewHref, listRow } from './games.js';
import { mountList } from './list.js';
import { walk, reviewGame, readCache, loadReviews, engineCount, compact, MULTIPV, QUICK_DEPTH } from './analyse.js';
import { createGrader, createLook, compactGrade, depthLabel, GRADE_DEPTH, MAX_DEPTH } from '../engine/grade.js';
import { classifyGame, CLASSES, CLASS_BY_ID } from './classify.js';
import { explainMove, reasonFor, sacrificeSentence } from './explain.js';
import { badge } from './symbols.js';
import { miniBoard } from './miniboard.js';
import { graphSvg, plyAt } from './graph.js';
import {
  createTree, addMove, addLine, nextOf, endOf, branchPoint, lineStart, removeLine, layoutList, saveLines, restoreLines,
} from './tree.js';
import { classifySide, explainSide, retryVerdict, RETRY } from './sideline.js';
import { SideEvals, DeepestLines, bestFirst, fenKey } from './sideengine.js';
import { icon, listBadge, shouldReveal, resultMark, finalMoves, reviewStatus } from './ui.js';
import { defaultNamer } from '../openings/names.js';
import { openSettings } from '../settings/settings.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Set an element's markup only when it changed, so a redraw never takes a button from under the pointer or the focus. */
const drawn = new WeakMap();
function setHtml(el, html) {
  if (drawn.get(el) === html) return false;
  drawn.set(el, html);
  el.innerHTML = html;
  return true;
}
const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches || root.dataset.motion === 'reduce';
/** Time between moves when the game plays itself. */
export const STEP_MS = 500;
/** Classes whose row shows the better move at once when it is picked from the list or the summary. */
const SHOW_BEST = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
/** Classes with a better move to show. */
const HAS_BETTER = new Set(['excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder']);
/** Classes that get a dot on the graph. */
const GRAPH_DOTS = new Set(['brilliant', 'great', 'mistake', 'miss', 'blunder']);
/** Where the side lines of a game are kept between visits. */
const LINES_KEY = (id) => `gapfinder.review.lines.v1.${id}`;

const QUICK_TIP = `first look, depth ${QUICK_DEPTH}`;

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
document.title = `${document.title} · ${PRODUCT_NAME}`;

// ---------------------------------------------------------------- which game

const { read, own, games } = loadGames();
const query = new URLSearchParams(location.search);
const game = games.find((g) => g.id === query.get('game'));
await loadReviews(game?.id); // the kept reviews this page shows: this game's, or those of the whole list
$('#source-text').textContent = sourceNote(read, {
  what: 'the games on this page',
  sampleNote: 'Sample games: the players, ratings and dates are made up.',
});

if (!game) {
  $('#grid').hidden = true;
  const list = $('#list');
  list.hidden = false;
  if (games.length) mountList(list, { games, search: location.search, mistakes: own ? mistakesByGame(read.results) : null });
  else list.innerHTML = `<h2 class="rv-h2">Pick a game to review</h2><p class="rv-text">There are no games to review yet. Analyse your games on the start page first.</p><p><a class="btn btn--primary" href="index.html">Analyse my games</a></p>`;
  await new Promise(() => {}); // the list is the whole page
}

// ---------------------------------------------------------------- setup

const moves = game.moves;
const N = moves.length;
const steps = walk(moves); // fen and san of every position, without the engine
const names = { white: game.white, black: game.black };
let orientation = game.player === 'black' ? 'black' : 'white';

// The game and the side lines played from it. Kept per game in this browser.
const tree = createTree(steps, moves);
const node = (id) => tree.nodes.get(id);
try {
  const kept = JSON.parse(localStorage.getItem(LINES_KEY(game.id)));
  if (kept && kept.moves === moves.join(' ')) restoreLines(tree, kept.lines);
} catch { /* nothing kept, or storage blocked */ }
function saveTree() {
  try {
    const lines = saveLines(tree);
    if (lines.length) localStorage.setItem(LINES_KEY(game.id), JSON.stringify({ moves: moves.join(' '), lines }));
    else localStorage.removeItem(LINES_KEY(game.id));
  } catch { /* no room: the lines stay while the page is open */ }
}

const state = {
  at: 'm0', // the node on the board
  cursor: 0, // the game's ply on the board, or the one the side line grows from
  view: 'summary',
  bestShown: false,
  playedShown: false,
  playing: false,
  // classifyGame() of the game as far as it is known: the grades, and the quick look where there is no grade yet.
  // `final[i]` says that the mark of move i + 1 rests on grading searches only; the rest is provisional.
  review: null,
  final: [],
  mixed: [], // the positions `review` was made from
  positions: new Array(N + 1).fill(null), // the grading search of each position, as it comes in
  grades: new Array(N).fill(null), // the grade of each game move, as it comes in
  // The quick look (QUICK_DEPTH) a first review starts with. It fills the summary, the graph, the accuracy and the
  // marks, all shown as provisional, and each grade replaces its part. The engine lines, the arrows, the sentences
  // about a move wait for grades; the position on the board is searched by itself meanwhile.
  quick: { positions: new Array(N + 1).fill(null), grades: new Array(N).fill(null), seen: 0, done: false },
  done: false, // every move is graded
  progress: { done: 0, total: N + 1 },
  problem: '',
  stopped: false, // the engine stopped halfway (else it never started)
  kept: false, // opened from the kept answers, nothing to wait for
  engineName: '',
  liveFailed: false,
  retry: null, // {ply, from, tries: Map(id -> 'found' | 'wrong' | null)} while a game move is retried
};
let timer = 0;
const cur = () => node(state.at);
const onMain = () => cur().main;
/** Every move has a mark, so the numbers of the whole game can be shown (as provisional until `done`). */
const filled = () => state.review?.moves.length === N;
/** The opening comes from the table, not the engine: it is there from the start. */
const opening = N ? defaultNamer.lookup(steps.slice(1).map((s) => s.san)) : null;

// ---- the header card: both players with their accuracy, the result and the opening, on one line

$('#card').hidden = false;
$('#source-text').textContent = [game.date, $('#source-text').textContent].filter(Boolean).join(' · ');
function toggleNote() {
  const note = $('#source-note');
  note.hidden = !note.hidden;
  $('#info').setAttribute('aria-expanded', String(!note.hidden));
}
$('#info').addEventListener('click', toggleNote);
// a name or the opening cut short on a small screen: a tap on the card shows them in full in the note
$('#match').addEventListener('click', toggleNote);

function drawMatch() {
  const side = (c) => {
    const acc = filled() ? state.review.accuracy[c] : null;
    const known = acc !== null && acc !== undefined;
    const rating = names[c].rating ? ` (${names[c].rating})` : '';
    return `<span class="rv-pl rv-pl--${c}" title="${esc(names[c].name)}${rating}"><span class="rv-disc rv-disc--${c}" aria-hidden="true"></span><span class="rv-pl-name">${esc(names[c].name)}</span><span class="rv-pacc rv-pacc--${c}${known ? '' : ' is-wait'}${known && !state.done ? ' is-provisional' : ''}"${known && !state.done ? ` title="Provisional accuracy: ${QUICK_TIP}, until every move is checked"` : ''} aria-label="${known ? `${state.done ? '' : 'provisional '}accuracy ${acc.toFixed(1)}` : 'accuracy not known yet'}">${known ? acc.toFixed(1) : ''}</span></span>`;
  };
  const res = resultMark(game.result);
  const open = opening;
  setHtml($('#match'), `${side('white')}<span class="rv-res"${res ? '' : ' aria-hidden="true"'}>${res || 'v'}</span>${side('black')}${open ? `<span class="rv-open" title="${esc(open.name)} (${esc(open.eco)})">${esc(open.name)}</span>` : ''}`);
  const full = (c) => `${names[c].name}${names[c].rating ? ` (${names[c].rating})` : ''}`;
  $('#match-full').textContent = `${full('white')} v ${full('black')}${res ? `, ${res}` : ''}${open ? `. ${open.name} (${open.eco})` : ''}`;
}

// ---- between games: previous, next and back to the list (plain links, so Back and Forward work)

const where = neighbours(games, game.id);
const looks = location.search;
function stepHtml(g, dir, key) {
  const label = dir === 'prev' ? 'Previous' : 'Next';
  const inner = dir === 'prev' ? `${icon('prev')}<span>${label}</span>` : `<span>${label}</span>${icon('next')}`;
  const cls = `btn btn--ghost rv-gn rv-gn--${dir}`;
  if (!g) return `<span class="${cls}" aria-disabled="true">${inner}</span>`;
  return `<a class="${cls}" href="${esc(reviewHref(g.id, looks))}" rel="${dir}" aria-label="${label} game, v ${esc(listRow(g).opponent)}" data-tip="${label} game · ${key}" aria-keyshortcuts="${key}">${inner}</a>`;
}
function drawGameNav() {
  $('#gamenav').innerHTML = `${stepHtml(where.prev, 'prev', '[')}
    <a class="btn btn--ghost rv-gn rv-gn--all" href="${esc(reviewHref(null, looks))}" data-tip="All games">${icon('list')}<span>All games</span></a>
    <span class="rv-gn-pos" role="status" aria-label="Game ${where.index + 1} of ${where.total}">${where.index + 1} / ${where.total}</span>
    ${stepHtml(where.next, 'next', ']')}`;
}
drawGameNav();
const gotoGame = (g) => { if (g) location.assign(reviewHref(g.id, looks)); };

const board = new Board($('#board'), { orientation, movableColor: 'both', stepKeys: true, onMove: (m, { source }) => { if (source === 'user') onBoardMove(m); } });
const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
const setBoardLabel = () => $('#board').setAttribute('aria-label', `Chess board, ${orientation} at the bottom. Move a piece to try your own line.`);
setBoardLabel();

const moveNo = (ply) => Math.ceil(ply / 2);
const moveLabel = (ply) => `${moveNo(ply)}${ply % 2 ? '.' : '...'} ${steps[ply].san}`;
const nodeLabel = (id) => { const n = node(id); return `${moveNo(n.ply)}${n.ply % 2 ? '.' : '...'} ${n.san}`; };
/** A game move's grade ({class, loss, best, ...}), or null until the grading searches it rests on are done. */
const classOf = (ply) => (state.final[ply - 1] ? state.review.moves[ply - 1] : null);
/** The mark shown for a game move in the list and on the board: its grade, else its quick look ({provisional: true}), else null. */
const markOf = (ply) => classOf(ply) || (state.review?.moves[ply - 1] ? { ...state.review.moves[ply - 1], provisional: true } : null);
const className = (id) => CLASS_BY_ID[id].label;
const pct = (w) => `${Math.round(w)}%`;
const arrowOf = (uci, color) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });

// ---------------------------------------------------------------- side lines: the engine

/** The evaluation of a node's position: the review's own for the game, the side-line search for the rest. */
const evalOf = (id) => {
  const n = node(id);
  if (n.main) return state.positions?.[n.ply] ?? null;
  return sideEvals.get(n.fen) ?? null;
};

let redrawQueued = false;
function redrawSoon() {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => {
    redrawQueued = false;
    settleRetry();
    refreshMoves();
    drawBoard({ animate: false, keep: true });
  });
}

// A few engines for everything the player asks for by moving (#416). The position on the board comes first, then the
// first look at the move that led there, then its grade; what was left behind goes last and never takes the last engine.
let poolStart = null;
const sideEngine = () => {
  if (!poolStart) {
    poolStart = createPool().ready;
    poolStart.catch(() => { poolStart = null; });
  }
  return poolStart;
};
const sideSearch = async (req) => (await sideEngine()).analyse(req);
/** Grades side-line moves by the shared rule, from the deepest search it knows of the position before the move. */
const grader = createGrader(sideSearch, { multipv: MULTIPV });
/** The first look at a side-line move, shown until its grade is there. */
const looker = createLook(sideSearch, { multipv: MULTIPV });
const sideEvals = new SideEvals({
  // a side-line position is searched like a game position (GRADE_DEPTH), and the grader then knows that search too
  engine: sideEngine,
  onResult: (fen, r) => grader.offer(fen, r),
  onEval: redrawSoon,
  priority: 'low',
  onFail: () => refreshMoves(),
});

const sideGrades = new Map(); // "<position>|<move>" -> the grade, or null while it is worked out
const sideLooks = new Map(); // the same for the first look
const gradeKey = (n) => `${fenKey(node(n.parent).fen)}|${n.uci}`;
let gradeFailed = false;

/** The grade of a side-line move (the shared rule's), or null until it is known. */
const sideGrade = (id) => { const n = node(id); return n.main ? null : sideGrades.get(gradeKey(n)) ?? null; };

/** The mark of a side-line move ({class, loss, best, bestSan, depth}): its grade, else its first look ({provisional: true}), else null. */
function sideMark(id) {
  const n = node(id);
  if (n.main) return null;
  const g = sideGrade(id);
  const look = g ? null : sideLooks.get(gradeKey(n));
  if (!g && !look) return null;
  const mark = classifySide({ fen: node(n.parent).fen, uci: n.uci, grade: g ?? look });
  return g ? mark : { ...mark, provisional: true };
}

/** Search what a side-line move needs: a first look and its grade, its position, and its parent's when that is not the game's. */
function wantMarks(id) {
  const n = node(id);
  if (n.main) return;
  const parent = node(n.parent);
  // the position on the board is searched by `live`, which hands its answer over; the others wait in the queue
  if (!parent.main || !state.positions[parent.ply]) sideEvals.want(parent.fen);
  if (id !== state.at) sideEvals.want(n.fen);
  const key = gradeKey(n);
  if (sideGrades.has(key)) return;
  sideGrades.set(key, null);
  const here = (now) => () => (state.at === id ? now : 'low');
  looker.grade(parent.fen, n.uci, { priority: here('first') }).then((g) => { if (g) { sideLooks.set(key, compactGrade(g)); redrawSoon(); } }, () => {});
  grader.grade(parent.fen, n.uci, { priority: here('high') }).then((g) => { sideGrades.set(key, g); redrawSoon(); }, () => { sideGrades.delete(key); gradeFailed = true; refreshMoves(); });
}

// The engine lines of the position on the board, there at once and deeper while it stays (#416): every side-line
// position, and a game position the review has not come to yet. One result is kept per position, the deepest, so
// coming back to a position shows the same numbers.
const deep = new DeepestLines();
let exploring = null; // the position being deepened
// From depth 18 on they are grading searches, the same searches the grader marks a move by.
const live = new ExploreSearch({
  analyse: (req) => sideSearch({ ...req, priority: 'first' }),
  steps: [{ depth: MAX_DEPTH, report: GRADE_DEPTH, early: EARLY_DEPTH }],
  multipv: MULTIPV,
  onStart: () => drawLines(),
  onUpdate: (u) => {
    if (u.result) {
      grader.offer(u.fen, u.result);
      if (u.depth === GRADE_DEPTH && !sideEvals.get(u.fen)) { // the search SideEvals would make: the same depth, the same lines
        const [top] = u.result.lines;
        sideEvals.seed(u.fen, compact({ ...top, bestmove: top.pv[0], lines: u.result.lines }));
        redrawSoon();
      }
    }
    const before = deep.get(u.fen);
    if (deep.offer(u) === before || fenKey(u.fen) !== fenKey(cur().fen)) return;
    drawEval();
    drawArrows();
    drawLines();
  },
  onUnavailable: () => { exploring = null; state.liveFailed = true; drawLines(); },
});

/** Deepen the position `fen`, unless its deepest search is already done or under way. */
function deepen(fen) {
  const key = fenKey(fen);
  if (deep.get(fen)?.final) { live.stop(); exploring = null; return; }
  if (exploring === key) return;
  exploring = key;
  live.explore(fen).finally(() => { if (exploring === key) exploring = null; });
}

/** The live search of a node's position, unless the position's grading search is known and went deeper. */
function deepAt(n) {
  const d = deep.get(n.fen);
  const p = d && !d.over ? evalOf(n.id) : null;
  return p && (p.depth ?? 0) > d.depth ? null : d;
}

/** The lines shown for the position on the board: [{score, text, ucis, steps}], best first, or null while searching. */
function shownLines() {
  const n = cur();
  const d = deepAt(n);
  if (d) return d.lines;
  const p = evalOf(state.at);
  return p && !p.terminal ? bestFirst(linesFromResult(p, n.fen), n.fen) : null;
}

// ---------------------------------------------------------------- what is on the board

/** The node the board shows now: the one before the move while the better move or the played one is drawn. */
const shownId = () => (onMain() && state.cursor && (state.bestShown || state.playedShown) ? `m${state.cursor - 1}` : state.at);

function drawBoard({ animate = true, keep = false } = {}) {
  const id = shownId();
  const n = node(id);
  const last = n.uci ? [n.uci.slice(0, 2), n.uci.slice(2, 4)] : null;
  if (!keep || board.fen() !== n.fen) board.setPosition(n.fen, { animate: animate && !prefersReduced(), lastMove: last });
  drawArrows();
  if (onMain()) drawBadge(id === state.at ? markOf(state.cursor) : null);
  else drawBadge(sideMark(state.at) && { uci: cur().uci, class: sideMark(state.at).class });
  drawEval();
  drawNow();
}

function drawArrows() {
  const arrows = [];
  if (onMain()) {
    const m = classOf(state.cursor);
    if (m && state.bestShown && m.best) arrows.push(arrowOf(m.best, 'green'));
    if (state.playedShown && state.cursor) arrows.push(arrowOf(moves[state.cursor - 1], 'red'));
  } else if (!state.retry || state.retry.tries.get(state.at)) {
    // on a side line the engine's best move is always drawn, as soon as it is known
    const best = shownLines()?.[0]?.ucis?.[0] ?? evalOf(state.at)?.bestmove;
    if (best) arrows.push(arrowOf(best, 'green'));
  }
  marks.set(arrows);
}

function drawBadge(m) {
  const el = $('#badges');
  if (!m) { setHtml(el, ''); return; }
  const file = m.uci.charCodeAt(2) - 97;
  const rank = Number(m.uci[3]) - 1;
  const col = orientation === 'white' ? file : 7 - file;
  const row = orientation === 'white' ? 7 - rank : rank;
  // only a new mark is drawn: the engine's updates come many times a second, and each redraw would play its entrance
  setHtml(el, `<span class="rv-badge" style="left:${((col + 1) * 12.5).toFixed(3)}%;top:${(row * 12.5).toFixed(3)}%">${badge(m.class, { label: false })}</span>`);
}

/** White's score {cp, mate} or {winner} of an evaluation from the side to move in `fen`. */
function whiteOf(p, fen) {
  if (p.mate === 0) return { winner: fen.split(' ')[1] === 'w' ? 'black' : 'white' };
  return whiteScore(p, fen);
}

/** The score shown for the position on the board, White's point of view, or null while it is not known. */
function shownScore() {
  const id = shownId();
  const n = node(id);
  const d = deepAt(n);
  if (d?.score) return d.score;
  const p = evalOf(id) ?? (n.main ? state.quick.positions[n.ply] : null);
  return p ? whiteOf(p, n.fen) : null;
}

function drawEval() {
  const s = shownScore();
  const el = $('#bar');
  el.classList.toggle('is-flipped', orientation === 'black');
  el.classList.toggle('is-idle', !s);
  if (!s) { $('#eval').textContent = ''; $('#bar-num').textContent = ''; el.setAttribute('aria-label', 'Evaluation bar'); return; }
  const v = barView(s, orientation);
  const win = s.winner ? (s.winner === 'white' ? 100 : 0) : winPercent({ score: s.cp, mate: s.mate });
  $('#bar-fill').style.transform = `scaleY(${(win / 100).toFixed(4)})`;
  const num = $('#bar-num');
  // while a move is being looked for, the number would give the answer away
  const asking = !!state.retry && state.at === state.retry.from;
  num.textContent = asking ? '' : v.text;
  num.className = `rv-bar-num at-${v.side} on-${v.ahead}`;
  $('#eval').textContent = asking ? '' : v.text;
  el.setAttribute('aria-label', asking ? 'Evaluation bar' : `Evaluation ${v.text}, ${v.spoken}, white's chances ${pct(win)}`);
}

function drawStrips() {
  const top = orientation === 'white' ? 'black' : 'white';
  const bottom = orientation;
  for (const [el, side] of [[$('#p-top'), top], [$('#p-bottom'), bottom]]) {
    const who = names[side];
    el.innerHTML = `<span class="rv-disc rv-disc--${side}" aria-hidden="true"></span><span class="rv-player-name">${esc(who.name)}</span>${who.rating ? `<span class="rv-player-rating">${who.rating}</span>` : ''}`;
  }
}

// ---------------------------------------------------------------- the graph

const graphEl = $('#graph');
function drawGraph() {
  // its place is kept from the start; the quick look draws it from the left, the grades correct it
  graphEl.hidden = !!state.problem && !state.review;
  graphEl.classList.toggle('is-provisional', !state.done);
  setHtml($('#graph-art'), state.review ? graphSvg(state.review.whiteWin, N) : '');
  setHtml($('#graph-dots'), (state.review?.moves ?? []).filter((m) => GRAPH_DOTS.has(m.class)).map((m) => `<span class="rv-dot is-${m.class}${state.final[m.index] ? '' : ' is-provisional'}" style="left:${(m.ply / N) * 100}%;top:${100 - m.winAfter}%"></span>`).join(''));
  drawNow();
}

function drawNow() {
  const k = state.cursor;
  $('#graph-now').style.left = `${(k / N) * 100}%`;
  const pt = $('#graph-pt');
  const w = state.review?.whiteWin[k];
  pt.hidden = w === undefined;
  if (w !== undefined) { pt.style.left = `${(k / N) * 100}%`; pt.style.top = `${100 - w}%`; }
  graphEl.classList.toggle('is-side', !onMain());
  graphEl.setAttribute('aria-valuenow', String(k));
  graphEl.setAttribute('aria-valuemax', String(N));
  graphEl.setAttribute('aria-valuetext', k ? `${moveLabel(k)}${markOf(k) ? `, ${className(markOf(k).class).toLowerCase()}${markOf(k).provisional ? ' (quick look)' : ''}` : ''}` : 'Start position');
}

/** The move under the pointer, as a small label over the graph: "23. Qxf7 · +1.2 · Blunder". */
function graphTip(k) {
  const tip = $('#graph-tip');
  if (k === null) { tip.hidden = true; return; }
  const p = state.mixed[k];
  const score = p ? barView(whiteOf(p, steps[k].fen), 'white').text : '';
  const m = markOf(k);
  const cls = m && GRAPH_DOTS.has(m.class) ? `<span class="is-${m.class}">${className(m.class)}</span>` : '';
  tip.innerHTML = [k ? `<b>${esc(moveLabel(k))}</b>` : '<b>Start</b>', score && esc(score), cls].filter(Boolean).join('<span class="rv-graph-sep" aria-hidden="true">·</span>');
  tip.hidden = false;
  tip.style.left = `${(k / N) * 100}%`;
  tip.classList.toggle('is-left', k / N > 0.7);
  tip.classList.toggle('is-right', k / N < 0.3);
}

let scrubbing = false;
const plyOf = (e) => { const r = graphEl.getBoundingClientRect(); return plyAt(e.clientX - r.left, r.width, N); };
graphEl.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  scrubbing = true;
  graphEl.setPointerCapture(e.pointerId);
  pause();
  openMoves();
  go(plyOf(e), { animate: false });
  graphTip(state.cursor);
});
graphEl.addEventListener('pointermove', (e) => {
  const k = plyOf(e);
  if (scrubbing && k !== state.cursor) go(k, { animate: false });
  if (scrubbing || e.pointerType === 'mouse') graphTip(k);
});
const endScrub = (e) => { scrubbing = false; if (e.pointerType !== 'mouse') graphTip(null); };
graphEl.addEventListener('pointerup', endScrub);
graphEl.addEventListener('pointercancel', endScrub);
graphEl.addEventListener('pointerleave', () => { if (!scrubbing) graphTip(null); });

// ---------------------------------------------------------------- moving about

/**
 * On a narrow screen the board sits above the panel: after a pick there (a turning point, a move in the list, the
 * follow-up), bring the board back when none of it is on the screen. Never on a wide screen, never for a board that
 * is partly in view, never for a move made on the board (#339: the page used to jump on most moves).
 */
function revealBoard() {
  const el = $('#board');
  const r = el.getBoundingClientRect();
  if (!shouldReveal({ top: r.top, bottom: r.bottom, height: innerHeight, width: innerWidth })) return;
  el.scrollIntoView({ block: 'start', behavior: prefersReduced() ? 'auto' : 'smooth' });
}

/** Show node `id` (a game position or a side-line move). */
function goNode(id, { animate = true, showBest = false, view = null, fromBoard = false, leaveRetry = false } = {}) {
  if (!node(id)) return;
  const prev = state.at;
  const n = node(id);
  const near = n.parent === prev || node(prev)?.parent === id;
  state.at = id;
  state.cursor = node(branchPoint(tree, id)).ply;
  state.bestShown = n.main && showBest && !!classOf(n.ply)?.best;
  state.playedShown = false;
  // a retry lasts while the board is on its position or on a move tried from it, until a move is picked elsewhere
  if (state.retry && (leaveRetry || (id !== state.retry.from && !state.retry.tries.has(id)))) state.retry = null;
  if (view) setView(view);
  drawBoard({ animate: animate && near, keep: fromBoard });
  if (!node(prev)?.main && prev !== id) wantMarks(prev); // left before its search was done: it goes on behind
  if (!n.main) wantMarks(id);
  if (!n.main || (!state.positions[n.ply] && !state.problem)) deepen(n.fen); else { live.stop(); exploring = null; }
  drawMoves();
}

/** Show the game's position after `k` plies. */
function go(k, opts = {}) {
  goNode(`m${Math.max(0, Math.min(N, k))}`, { leaveRetry: true, ...opts });
}

/** A move made on the board: the game's own move follows the game; anything else is a side line. */
function onBoardMove(m) {
  pause();
  const uci = m.from + m.to + (m.promotion || '');
  const from = shownId(); // with the better move drawn, the board stands before the move
  const id = addMove(tree, from, uci);
  if (!id) { drawBoard({ animate: false }); return; }
  if (state.retry && from === state.retry.from && !state.retry.tries.has(id)) state.retry.tries.set(id, node(id).main ? 'wrong' : null); // the game's move again is wrong
  saveTree();
  goNode(id, { view: 'moves', fromBoard: true });
  settleRetry();
  refreshMoves();
}

function pause() {
  clearTimeout(timer);
  state.playing = false;
  syncPlay();
}

function play() {
  if (state.playing) return;
  state.playing = true;
  if (!onMain()) go(state.cursor, { animate: false });
  if (state.cursor >= N) go(0, { animate: false });
  setView('moves');
  syncPlay();
  const tick = () => {
    if (!state.playing) return;
    if (state.cursor >= N) { pause(); return; }
    go(state.cursor + 1);
    if (state.cursor >= N) { pause(); return; }
    timer = setTimeout(tick, STEP_MS);
  };
  timer = setTimeout(tick, state.cursor === 0 ? 0 : STEP_MS);
}

function syncPlay() {
  const b = $('#t-play');
  b.classList.toggle('is-playing', state.playing);
  b.innerHTML = icon(state.playing ? 'pause' : 'play');
  b.setAttribute('aria-label', state.playing ? 'Pause' : 'Play the game through');
  b.dataset.tip = state.playing ? 'Pause · Space' : 'Play · Space';
}
for (const b of document.querySelectorAll('[data-icon]')) b.insertAdjacentHTML('afterbegin', icon(b.dataset.icon));
// on a phone the engine's provenance waits behind a quiet "About the engine" at the end of the page
$('#engine-info').addEventListener('click', () => {
  const open = $('.rv-foot').classList.toggle('is-open');
  $('#engine-info').setAttribute('aria-expanded', String(open));
});
syncPlay();
$('#t-settings').addEventListener('click', openSettings);

const back = () => { pause(); const p = cur().parent; if (p) goNode(p); };
const forward = () => { pause(); const n = nextOf(tree, state.at); if (n) goNode(n); };
const toStart = () => { pause(); goNode('m0', { animate: false }); };
const toEnd = () => { pause(); goNode(endOf(tree, state.at), { animate: false }); };
const backToGame = () => { pause(); goNode(branchPoint(tree, state.at), { animate: false }); };
$('#t-start').addEventListener('click', toStart);
$('#t-back').addEventListener('click', back);
$('#t-fwd').addEventListener('click', forward);
$('#t-end').addEventListener('click', toEnd);
$('#t-play').addEventListener('click', () => (state.playing ? pause() : play()));
$('#t-flip').addEventListener('click', () => {
  orientation = orientation === 'white' ? 'black' : 'white';
  board.setOrientation(orientation);
  setBoardLabel();
  drawStrips();
  drawBoard({ animate: false });
  drawSummary();
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return; // the board used it (keyboard play)
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea, select, dialog')) return;
  if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); gotoGame(e.key === 'ArrowLeft' ? where.prev : where.next); return; }
  const key = { '[': () => gotoGame(where.prev), ']': () => gotoGame(where.next), ArrowLeft: back, ArrowRight: forward, Home: toStart, End: toEnd,
    Escape: () => { if (!onMain()) backToGame(); },
    ' ': () => (state.playing ? pause() : play()), b: () => toggle('best'), B: () => toggle('best') }[e.key];
  if (!key) return;
  if (e.key === ' ' && e.target.closest?.('button, a, [role=slider]')) return; // a focused button keeps its own space
  if (e.key === 'Escape' && onMain()) return;
  e.preventDefault();
  key();
});

// ---------------------------------------------------------------- the side panel

function setView(view) {
  state.view = view;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  $('#view-summary').hidden = view !== 'summary';
  $('#view-moves').hidden = view !== 'moves';
}
const openMoves = () => { if (state.view !== 'moves') setView('moves'); };
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (b) setView(b.dataset.view);
});

/** Show or hide the better move (`best`) or the move played (`played`) on the board, in the position before it. */
function toggle(which) {
  if (!onMain()) return;
  const m = classOf(state.cursor);
  if (!m || !HAS_BETTER.has(m.class)) return;
  if (which === 'best') state.bestShown = !state.bestShown;
  else state.playedShown = !state.playedShown;
  drawBoard({ animate: true });
  drawCommentary();
}

/** Play the engine's line from node `from` as a side line and stand on its first move. */
function showFollowUp(from, pv) {
  pause();
  const ids = addLine(tree, from, pv || []);
  if (!ids.length) return;
  saveTree();
  for (const id of ids) wantMarks(id);
  goNode(ids[0], { view: 'moves', animate: !state.bestShown });
  refreshMoves();
  revealBoard();
}

/** Try game move `ply` again: the board goes to the position before it, for a better move. */
function startRetry(ply) {
  pause();
  goNode(`m${ply - 1}`, { view: 'moves', animate: false });
  state.retry = { ply, from: `m${ply - 1}`, tries: new Map() };
  drawBoard({ animate: false });
  drawMoves();
  revealBoard();
  $('#board').focus({ preventScroll: true });
}

/** Give a verdict to every try that waits for one, as the evaluations come in. */
function settleRetry() {
  const r = state.retry;
  if (!r) return;
  for (const [id, verdict] of r.tries) {
    if (verdict || !node(id)) continue;
    r.tries.set(id, retryVerdict({ uci: node(id).uci, gameUci: moves[r.ply - 1], before: state.positions[r.ply - 1], grade: sideGrade(id) }));
  }
}

// ---- the summary

const WAIT_CARD = `<div class="tp is-wait" aria-hidden="true"><span class="tp-ghost"></span><span class="tp-body"><span class="tp-bar"></span><span class="tp-bar"></span></span></div>`;

function countsHtml() {
  const order = orientation === 'white' ? ['white', 'black'] : ['black', 'white'];
  const rows = CLASSES.map((c) => `<tr><td><span class="sm-cls">${badge(c.id, { label: false })}<span>${c.label}</span></span></td>${order.map((s) => {
    const n = state.review?.counts[s][c.id] ?? 0;
    return `<td class="${n ? `is-${c.id}` : 'is-zero'}"><b>${n}</b></td>`;
  }).join('')}</tr>`).join('');
  return `<thead><tr><th scope="col"><span class="sr-only">Move class</span></th>${order.map((s) => `<th scope="col"><span class="sm-who"><span class="rv-disc rv-disc--${s}" aria-hidden="true"></span><span class="sr-only">${s === 'white' ? 'White' : 'Black'}</span></span></th>`).join('')}</tr></thead><tbody>${rows}</tbody>`;
}

/** The turning points: the cards are kept while the game is graded, only the ones that changed are drawn again. */
function drawTurning(host) {
  const turning = state.review?.turning ?? [];
  const cards = !filled() ? [WAIT_CARD, WAIT_CARD, WAIT_CARD]
    : turning.length ? turning.map((m) => tpHtml(m))
      : [`<p class="rv-text">No moment ${state.done ? 'decided this game' : 'stands out so far'}: both sides stayed close to the engine's choices.</p>`];
  while (host.children.length > cards.length) host.lastElementChild.remove();
  cards.forEach((html, i) => {
    const slot = host.children[i] ?? host.appendChild(Object.assign(document.createElement('div'), { className: 'tp-slot' }));
    const held = slot.contains(document.activeElement);
    if (setHtml(slot, html) && held) slot.querySelector('.tp')?.focus({ preventScroll: true });
  });
}

const explainCache = new Map();
/** The checked sentences for a move: {played, better, reply}. */
function explain(ply) {
  if (!explainCache.has(ply)) explainCache.set(ply, explainMove(state.review.moves[ply - 1], state.positions));
  return explainCache.get(ply);
}

function tpHtml(m) {
  // a quick look says how the chances moved, and no more: the reason and the better move wait for the grade
  const sure = !!classOf(m.ply);
  const bad = SHOW_BEST.has(m.class) || m.class === 'miss';
  const reason = sure ? reasonFor(m, explain(m.ply)) : '';
  const mover = m.color === 'white' ? 'White' : 'Black';
  const mine = (w) => (m.color === 'white' ? w : 100 - w);
  const chance = bad ? `${mover}'s winning chances go from ${pct(mine(state.review.whiteWin[m.ply - 1]))} to ${pct(mine(m.winAfter))}.` : sure ? '' : 'First look. The engine is still going deeper.';
  return `<button type="button" class="tp is-${m.class}${sure ? '' : ' is-provisional'}" data-ply="${m.ply}" aria-label="Go to ${esc(moveLabel(m.ply))}, ${className(m.class).toLowerCase()}${sure ? '' : ' (quick look)'}">
    ${miniBoard(m.fenAfter, { orientation, marks: [m.uci.slice(0, 2), m.uci.slice(2, 4)], badge: { square: m.uci.slice(2, 4), html: badge(m.class, { label: false }) } })}
    <span class="tp-body"><span class="tp-title">${badge(m.class, { label: false })}<span class="tp-move">${esc(moveLabel(m.ply))}</span><span class="tp-class">${className(m.class)}</span>${sure && bad && m.bestSan ? `<span class="tp-best">Best <b>${esc(m.bestSan)}</b></span>` : ''}</span>
      <span class="tp-line">${esc(reason || chance)}</span></span></button>`;
}

function drawSummary() {
  const host = $('#view-summary');
  if (!host.childElementCount) {
    host.innerHTML = `<div id="sm-problem" class="rv-wait" role="alert" hidden></div>
    <div id="sm-body" class="sm-body">${opening ? `<p class="sm-open"><b>${esc(opening.name)}</b> <span class="sm-eco">${esc(opening.eco)}</span></p>` : ''}
    <div class="rv-actions"><button type="button" class="btn btn--primary" data-act="start">Start review</button><button type="button" class="btn btn--ghost" data-act="watch">${icon('play')}Watch</button></div>
    <table class="sm-table" id="sm-table"></table>
    <div class="tp-wrap"><h3 class="rv-h3">Turning points</h3><div class="tp-list" id="tp-list"></div></div></div>`;
  }
  $('#sm-problem').hidden = !state.problem;
  if (state.problem) setHtml($('#sm-problem'), `<h2 class="rv-h2">${state.stopped ? 'The review stopped' : 'The analysis engine is not here'}</h2><p class="rv-text">${esc(state.problem)}</p>`);
  $('#sm-body').hidden = !!state.problem && !filled(); // the numbers of the quick look stay, marked as provisional
  $('#sm-table').classList.toggle('is-provisional', !state.done);
  setHtml($('#sm-table'), countsHtml());
  drawTurning($('#tp-list'));
  drawStatus();
}

let lastPhase = '';
/** Beside the tabs: how far the review is. The place is kept, so nothing moves when it ends. */
function drawStatus() {
  const s = reviewStatus({ done: state.done, problem: !!state.problem, kept: state.kept, quickSeen: state.quick.seen, quickDone: state.quick.done, filled: filled(), progress: state.progress });
  $('#status').hidden = !s;
  if (!s) {
    $('#status-said').textContent = lastPhase === 'grading' && state.done ? 'Every move is checked. The review is finished.' : '';
    lastPhase = '';
    return;
  }
  $('#status-text').textContent = s.text;
  $('#status').title = s.title;
  const bar = $('#status-bar');
  bar.setAttribute('aria-valuenow', String(Math.round(s.share * 100)));
  bar.setAttribute('aria-valuetext', s.text);
  bar.firstElementChild.style.transform = `scaleX(${s.share.toFixed(3)})`;
  if (s.phase !== lastPhase) { lastPhase = s.phase; $('#status-said').textContent = s.said; } // said once a phase, not once a move
}

$('#view-summary').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'start') { pause(); go(1, { view: 'moves', animate: false }); revealBoard(); return; }
  if (act === 'watch') { pause(); go(0, { animate: false }); play(); return; }
  const tp = e.target.closest('.tp');
  if (tp) {
    pause();
    const ply = Number(tp.dataset.ply);
    go(ply, { view: 'moves', showBest: SHOW_BEST.has(classOf(ply)?.class), animate: false });
    revealBoard();
  }
});

// ---- the moves

const MAIN_TONE = { brilliant: 'a brilliant move', great: 'a great move', best: 'the best move', excellent: 'an excellent move', good: 'a good move', book: 'a book move', inaccuracy: 'an inaccuracy', mistake: 'a mistake', miss: 'a miss', blunder: 'a blunder' };
/** Under a mark that a deeper search may still change. */
const FIRST_LOOK = '<p class="cm-state">First look. The engine is still going deeper.</p>';

/** The commentary for a game move. */
function mainCommentaryHtml() {
  const k = state.cursor;
  if (!k) {
    const open = opening;
    return `<div class="cm-head"><span class="cm-title"><b>Start position</b><span>${open ? esc(open.name) : `${N} moves to step through`}. Move a piece to try a line of your own.</span></span></div>`;
  }
  const m = classOf(k);
  const mover = m ? (m.color === 'white' ? 'White' : 'Black') : '';
  if (!m) {
    const q = markOf(k);
    // the first look is said like a grade; the reasons come with the grade
    if (q) return `<div class="cm-head is-${q.class}" title="${QUICK_TIP}">${badge(q.class)}<span class="cm-title"><b>${esc(moveLabel(k))}</b><span>is <span class="is-tone">${MAIN_TONE[q.class]}</span></span></span></div>${state.problem ? '' : FIRST_LOOK}`;
    return `<div class="cm-head"><span class="cm-mark is-wait" aria-hidden="true"></span><span class="cm-title"><b>${esc(moveLabel(k))}</b><span>${state.problem ? 'Not marked: the engine is not here.' : 'Taking a first look.'}</span></span></div>`;
  }
  const ex = explain(k);
  const lines = [];
  const mine = (w) => (m.color === 'white' ? w : 100 - w);
  const chance = `${mover}'s winning chances go from ${pct(mine(state.review.whiteWin[k - 1]))} to ${pct(mine(m.winAfter))}.`;
  const tone = MAIN_TONE[m.class];
  if (m.class === 'book') lines.push(`<p>${m.opening ? `<b>${esc(m.opening.name)}</b>, ${esc(m.opening.eco)}.` : 'A move from the opening table.'}</p>`);
  if (m.class === 'brilliant') lines.push(`<p>${esc(sacrificeSentence(m.sacrifice, m.sacrificeWhat))}</p>`);
  if (m.class === 'great') lines.push(`<p>Every other move is worse: the next best one loses ${Math.round((m.gap ?? 0) * 100)} points of winning chances.</p>`);
  if (['brilliant', 'great', 'best'].includes(m.class) && ex.better) lines.push(`<p>${esc(ex.better)}</p>`);
  if (m.class === 'miss') lines.push('<p>The last move left a winning chance, and this move lets it go.</p>');
  if (SHOW_BEST.has(m.class) || m.class === 'miss') {
    if (ex.played) lines.push(`<p>${esc(ex.played)}</p>`);
    else if (!ex.better && ex.reply) lines.push(`<p>${esc(ex.reply)}</p>`);
    lines.push(`<p>${esc(chance)}</p>`);
  }
  if (HAS_BETTER.has(m.class) && m.bestSan) lines.push(`<p>Best was <b>${esc(m.bestSan)}</b>.${ex.better ? ` ${esc(ex.better.replace(`${m.bestSan} `, '').replace(/^./, (c) => c.toUpperCase()))}` : ''}</p>`);
  const canShow = HAS_BETTER.has(m.class) && m.best;
  const canRetry = RETRY.has(m.class);
  const stateText = state.bestShown || state.playedShown ? `Showing the position before ${moveLabel(k)}.` : '';
  const buttons = [];
  if (canRetry) buttons.push('<button type="button" class="btn btn--primary" data-act="retry">Retry</button>');
  if (canShow) {
    buttons.push(`<button type="button" class="btn" data-show="best" aria-pressed="${state.bestShown}">Show best <kbd>B</kbd></button>`);
    buttons.push('<button type="button" class="btn btn--ghost" data-act="follow">Follow-up</button>');
    buttons.push(`<button type="button" class="btn btn--ghost" data-show="played" aria-pressed="${state.playedShown}">Move played</button>`);
  }
  return `<div class="cm-head is-${m.class}">${badge(m.class)}<span class="cm-title"><b>${esc(moveLabel(k))}</b><span>is <span class="is-tone">${tone}</span></span></span></div>
    <div class="cm-lines">${lines.join('')}</div>
    ${buttons.length ? `<div class="cm-show">${buttons.join('')}</div>` : ''}${stateText ? `<p class="cm-state" role="status">${esc(stateText)}</p>` : ''}`;
}

const TONE = { best: 'the best move', excellent: 'an excellent move', good: 'a good move', inaccuracy: 'an inaccuracy', mistake: 'a mistake', blunder: 'a blunder' };
const TICK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10.5 3.5 3.5 7.5-8"/></svg>';
const CROSS = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/></svg>';

/** The panel while a game move is being retried and nothing has been tried yet. */
function retryAskHtml() {
  const r = state.retry;
  const m = classOf(r.ply);
  const mover = r.ply % 2 ? 'White' : 'Black';
  return `<div class="cm-head is-retry"><span class="cm-mark is-ask" aria-hidden="true">?</span><span class="cm-title"><b>Find a better move</b><span>for ${mover}, instead of <span>${esc(moveLabel(r.ply).replace('. ', '.'))}</span>${m ? `, ${className(m.class).toLowerCase()}` : ''}</span></span></div>
    <div class="cm-lines"><p>Move a piece on the board. Every try stays in the move list as a side line.</p></div>
    <div class="cm-show"><button type="button" class="btn" data-act="retry-best">Show best</button><button type="button" class="btn btn--ghost" data-act="retry-stop">Stop</button></div>`;
}

/** The commentary for a side-line move: its mark, the reason, and the way back. */
function sideCommentaryHtml() {
  const id = state.at;
  const n = cur();
  const parent = node(n.parent);
  const mark = sideMark(id);
  const verdict = state.retry?.tries.get(id);
  const tried = state.retry && state.retry.tries.has(id);
  const label = esc(nodeLabel(id));
  let head;
  if (tried && verdict === 'found') head = `<div class="cm-head is-found"><span class="cm-mark is-found">${TICK}</span><span class="cm-title"><b>${label}</b><span>Found it${mark ? `: <span class="is-tone">${TONE[mark.class]}</span>` : ''}.</span></span></div>`;
  else if (tried && verdict === 'wrong') head = `<div class="cm-head is-wrong"><span class="cm-mark is-wrong">${CROSS}</span><span class="cm-title"><b>${label}</b><span>${n.main ? 'This is the move that was played.' : `Not better${mark ? `: <span class="is-tone is-${mark.class}">${TONE[mark.class]}</span>` : ''}.`}</span></span></div>`;
  else if (mark) head = `<div class="cm-head is-${mark.class}">${badge(mark.class)}<span class="cm-title"><b>${label}</b><span>is <span class="is-tone">${TONE[mark.class]}</span></span></span></div>`;
  else {
    const why = sideEvals.failed || gradeFailed ? 'The engine is not here, so this move is not marked.' : 'Taking a first look.';
    head = `<div class="cm-head"><span class="cm-mark is-wait" aria-hidden="true"></span><span class="cm-title"><b>${label}</b><span>${why}</span></span></div>`;
  }
  const lines = [];
  if (mark) {
    // a bad move: what it allows, then the better move; a good one: the better move, then what that does
    const reason = explainSide({ fen: parent.fen, uci: n.uci, before: evalOf(n.parent), after: evalOf(id), mark });
    const best = mark.bestSan && mark.class !== 'best' ? `<p>Best was <b>${esc(mark.bestSan)}</b>.</p>` : '';
    const bad = ['inaccuracy', 'mistake', 'blunder'].includes(mark.class);
    if (best && !bad) lines.push(best);
    const lost = Math.round(mark.loss * 100);
    const plain = mark.class === 'best' ? 'The engine\'s first choice in this position.' : lost ? `It gives up ${lost} ${lost === 1 ? 'point' : 'points'} of winning chances.` : '';
    if (reason || plain) lines.push(`<p>${esc(reason || plain)}</p>`);
    if (best && bad) lines.push(best);
  }
  const buttons = [];
  if (tried && verdict === 'wrong') buttons.push('<button type="button" class="btn btn--primary" data-act="retry-again">Try again</button>');
  if (mark?.bestSan && mark.class !== 'best') buttons.push('<button type="button" class="btn" data-act="follow">Follow-up</button>');
  buttons.push(`<button type="button" class="btn btn--ghost" data-act="back-game">Back to game <kbd>Esc</kbd></button>`);
  return `${head}${lines.length ? `<div class="cm-lines">${lines.join('')}</div>` : ''}${mark?.provisional ? FIRST_LOOK : ''}<div class="cm-show">${buttons.join('')}</div>`;
}

function commentaryHtml() {
  if (state.retry && state.at === state.retry.from) return retryAskHtml();
  if (!onMain() || state.retry?.tries.has(state.at)) return sideCommentaryHtml();
  return mainCommentaryHtml();
}

// ---- the engine lines

let linesPointed = null; // which move of the lines the pointer rests on
let linesHeld = false; // a press on the lines: they stand still until its click has landed
function drawLines() {
  const el = $('#el');
  if (!el || linesHeld) return;
  const n = cur();
  const lines = shownLines();
  const head = el.querySelector('.el-depth');
  const list = el.querySelector('.el-list');
  const failed = !n.main && state.liveFailed && !lines;
  el.hidden = state.retry && state.at === state.retry.from; // no help while the move is being looked for
  const d = deepAt(n);
  if (d && !d.over) head.textContent = `Depth ${d.depth}${d.final || exploring !== fenKey(n.fen) ? '' : ', deepening'}`;
  else if (lines?.length) head.textContent = `Depth ${(n.main ? state.positions[n.ply] : sideEvals.get(n.fen))?.depth ?? GRADE_DEPTH}`;
  else if (failed || d || (n.main && state.problem)) head.textContent = '';
  else head.textContent = 'Searching';
  if (failed) { setHtml(list, '<li class="el-row is-note">The engine could not be used just now. The pieces can still be moved.</li>'); return; }
  if (!lines) {
    setHtml(list, state.problem && n.main ? '' : Array.from({ length: MULTIPV }, () => '<li class="el-row is-wait"><span class="el-ev">…</span><span class="el-moves"></span></li>').join(''));
    return;
  }
  if (!lines.length) { setHtml(list, `<li class="el-row is-note">${evalOf(state.at)?.terminal === 'checkmate' ? 'Checkmate.' : 'The game is over here.'}</li>`); return; }
  const a = document.activeElement;
  const focused = a && list.contains(a) ? a.dataset.row : null;
  const html = lines.map((l, i) => {
    const nums = numberLine(n.fen, l.steps);
    const ahead = barView(l.score, orientation).ahead;
    return `<li class="el-row"><span class="el-ev on-${ahead}">${esc(l.text)}</span><span class="el-moves">${nums.map((m, j) => `<button type="button" class="el-mv" data-row="${i}-${j}" aria-label="Play the line up to ${esc(m.label)}">${esc(m.label)}</button>`).join('')}</span></li>`;
  }).join('');
  if (setHtml(list, html)) {
    linesPointed?.redrawn();
    if (focused) list.querySelector(`[data-row="${focused}"]`)?.focus({ preventScroll: true });
  }
}

/** Play engine line `i` up to its move `j` from the position on the board, as a side line. */
function playLine(i, j) {
  const l = shownLines()?.[i];
  if (!l) return;
  linesPointed.played();
  pause();
  const ids = addLine(tree, state.at, l.ucis.slice(0, j + 1));
  if (!ids.length) return;
  saveTree();
  for (const id of ids) wantMarks(id);
  goNode(ids[ids.length - 1], { animate: ids.length === 1 });
  refreshMoves();
}

// ---- the move list

function mainCell(id) {
  if (!id) return '<span class="ml-empty"></span>';
  const ply = node(id).ply;
  const m = markOf(ply);
  // a book move is the opening table's; a quick look says so, until its grade replaces it
  const tip = m ? `${className(m.class)}${m.provisional ? ` · ${QUICK_TIP}` : m.depth && m.class !== 'book' ? ` · depth ${m.depth}` : ''}` : '';
  return `<button type="button" class="ml-m${m?.provisional ? ' is-provisional' : ''}" data-id="${id}" data-ply="${ply}"${id === state.at ? ' aria-current="true"' : ''} aria-label="${esc(moveLabel(ply))}${m ? `, ${className(m.class).toLowerCase()}${m.provisional ? ' (quick look)' : ''}` : ''}"${tip ? ` data-tip="${esc(tip)}"` : ''}><span class="ml-san">${esc(steps[ply].san)}</span>${m && listBadge(m.class) ? badge(m.class, { label: false }) : ''}</button>`;
}

function sideHtml(line) {
  const items = line.items.map((it) => {
    if (it.kind === 'line') return sideHtml(it.line);
    const mark = sideMark(it.id);
    const verdict = state.retry?.tries.get(it.id);
    const sign = verdict === 'found' ? `<span class="ml-tick is-found">${TICK}</span>` : verdict === 'wrong' ? `<span class="ml-tick is-wrong">${CROSS}</span>` : mark && listBadge(mark.class) ? badge(mark.class, { label: false }) : '';
    const tip = mark ? `${CLASS_BY_ID[mark.class].label} · ${mark.provisional ? 'first look, ' : ''}${depthLabel(mark)}` : '';
    return `<button type="button" class="ml-v" data-id="${it.id}"${it.id === state.at ? ' aria-current="true"' : ''} aria-label="${esc(nodeLabel(it.id))}${mark ? `, ${CLASS_BY_ID[mark.class].label.toLowerCase()}` : ''}, side line"${tip ? ` data-tip="${esc(tip)}"` : ''}>${esc(it.text)}${sign}</button>`;
  });
  const del = `<button type="button" class="ml-x" data-del="${line.start}" aria-label="Delete the side line from ${esc(nodeLabel(line.start))}" title="Delete this line"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8"/></svg></button>`;
  // the closing parenthesis is kept with the last move (and a sub-line's x), so a wrap never leaves it alone
  const sub = line.depth > 1;
  const paren = `<span class="ml-paren${sub ? '' : ' is-top'}" aria-hidden="true">)</span>`;
  const lastIsMove = line.items.at(-1)?.kind !== 'line';
  const end = `${sub ? del : ''}${paren}`;
  const tail = lastIsMove ? `<span class="ml-tail">${items.pop() ?? ''}${end}</span>` : end;
  const html = `${items.join('')}${tail}`;
  if (sub) return `<span class="ml-sub" data-line="${line.start}"><span class="ml-paren" aria-hidden="true">(</span>${html}</span>`;
  return `<div class="ml-var" data-line="${line.start}" role="group" aria-label="Side line from ${esc(nodeLabel(line.start))}"><span class="ml-vmoves">${html}</span>${del}</div>`;
}

function listHtml() {
  return layoutList(tree).map((r) => `<span class="ml-n">${r.n}.</span>${mainCell(r.white)}${mainCell(r.black)}${r.lines.map(sideHtml).join('')}`).join('');
}

function drawCommentary() {
  setHtml($('#cm'), commentaryHtml());
}

let moveSkeleton = false;
function drawMoves({ follow = true } = {}) {
  const host = $('#view-moves');
  if (!moveSkeleton) {
    host.innerHTML = `<div class="el" id="el" aria-label="Engine lines"><div class="el-head"><span class="rv-h3">Engine</span><span class="el-depth t-mono"></span></div><ul class="el-list" role="list"></ul></div>
      <div class="cm" id="cm" aria-live="polite"></div>
      <div class="ml" id="ml" role="group" aria-label="Moves"></div>
      <div class="cm-keys"><button type="button" class="rv-tool rv-keys-btn" aria-expanded="false" aria-controls="keys" aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts">${icon('keyboard')}</button>
        <dl class="rv-keys" id="keys" hidden><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Step</dd><dt><kbd>Space</kbd></dt><dd>Play, pause</dd><dt><kbd>B</kbd></dt><dd>Better move</dd><dt><kbd>Esc</kbd></dt><dd>Back to the game</dd><dt><kbd>[</kbd> <kbd>]</kbd></dt><dd>Other games</dd></dl></div>`;
    moveSkeleton = true;
    setHtml($('#ml'), listHtml());
    $('#ml').addEventListener('click', (e) => {
      const del = e.target.closest('.ml-x');
      if (del) { deleteLine(del.dataset.del); return; }
      const b = e.target.closest('.ml-m, .ml-v');
      if (!b) return;
      pause();
      const id = b.dataset.id;
      const n = node(id);
      goNode(id, { showBest: n.main && SHOW_BEST.has(classOf(n.ply)?.class), leaveRetry: true });
      revealBoard();
    });
    host.addEventListener('click', (e) => {
      const keys = e.target.closest('.rv-keys-btn');
      if (keys) { const dl = $('#keys'); dl.hidden = !dl.hidden; keys.setAttribute('aria-expanded', String(!dl.hidden)); return; }
      const show = e.target.closest('[data-show]');
      if (show) { toggle(show.dataset.show); return; }
      const mv = e.target.closest('.el-mv');
      if (mv) { const [i, j] = mv.dataset.row.split('-').map(Number); playLine(i, j); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'retry') startRetry(state.cursor);
      else if (act === 'follow') {
        if (onMain()) showFollowUp(`m${state.cursor - 1}`, state.positions[state.cursor - 1].pv);
        else showFollowUp(cur().parent, evalOf(cur().parent)?.pv);
      } else if (act === 'back-game') backToGame();
      else if (act === 'retry-again') { const from = state.retry?.from; if (from) { goNode(from, { animate: true }); } }
      else if (act === 'retry-stop') { state.retry = null; drawBoard({ animate: false }); drawMoves(); }
      else if (act === 'retry-best') {
        const r = state.retry;
        state.retry = null;
        showFollowUp(r.from, state.positions[r.ply - 1].pv);
      }
    });
    $('#el').addEventListener('pointerdown', () => { linesHeld = true; });
    for (const type of ['pointerup', 'pointercancel']) {
      document.addEventListener(type, () => { if (linesHeld) setTimeout(() => { linesHeld = false; drawLines(); }); }); // after the click
    }
    linesPointed = watchLineMoves($('#el'), 'el-mv', { show: hoverLine, clear: () => { preview.hide(); drawArrows(); } });
  }
  drawLines();
  drawCommentary();
  const list = $('#ml');
  for (const b of list.querySelectorAll('[aria-current]')) b.removeAttribute('aria-current');
  const at = list.querySelector(`[data-id="${state.at}"]`);
  if (at) {
    at.setAttribute('aria-current', 'true');
    if (follow) keepInView(at, list);
  } else if (follow) list.scrollTop = 0;
}

/** Scroll `box` (and the panel around it, where the panel scrolls) so `el` is in view, without moving the page. */
function keepInView(el, box) {
  for (const b of [box, box.closest('.rv-view')]) {
    if (!b || b.scrollHeight <= b.clientHeight) continue;
    const r = el.getBoundingClientRect();
    const o = b.getBoundingClientRect();
    if (r.top < o.top) b.scrollTop -= o.top - r.top + 8;
    else if (r.bottom > o.bottom) b.scrollTop += r.bottom - o.bottom + 8;
  }
}

/** A move of an engine line: the next one as an arrow on the board, a later one as a small board of where it leads. */
function hoverLine(i, j, mv) {
  const s = shownLines()?.[i]?.steps[j];
  if (!s) return;
  if (j === 0) marks.set([arrowOf(s.uci, 'amber')]);
  else preview.show(mv, { fen: s.fen, uci: s.uci, orientation });
}
const preview = createLinePreview();

function deleteLine(start) {
  if (!node(start)) return;
  const onIt = lineStart(tree, state.at) && (() => { for (let a = state.at; a; a = node(a).parent) if (a === start) return true; return false; })();
  const parent = node(start).parent;
  removeLine(tree, start);
  if (state.retry) for (const id of [...state.retry.tries.keys()]) if (!node(id)) state.retry.tries.delete(id);
  saveTree();
  if (onIt) goNode(parent, { animate: false });
  refreshMoves();
  $('#ml').focus?.({ preventScroll: true });
}

/** `follow`: keep the move on the board in view (not while marks come in: the list stays where it was scrolled to). */
function refreshMoves({ follow = true } = {}) {
  if (moveSkeleton) {
    const list = $('#ml');
    const top = list.scrollTop;
    if (setHtml(list, listHtml())) list.scrollTop = top;
  }
  drawMoves({ follow });
}

// ---------------------------------------------------------------- the engine

/** Classify the game as far as it is known: its grades, and the quick look where there is none yet. */
function reclassify() {
  const positions = state.positions.map((p, k) => p ?? state.quick.positions[k]);
  const grades = state.grades.map((g, k) => g ?? state.quick.grades[k]);
  let m = 0;
  while (m < N && positions[m + 1] && (grades[m] || positions[m]?.terminal)) m += 1;
  state.review = m || (!N && positions[0]) ? classifyGame({ moves: moves.slice(0, m), positions: positions.slice(0, m + 1), grades: grades.slice(0, m) }) : null;
  state.final = finalMoves(state.positions, state.grades).map((f, i) => f && i < m);
  state.mixed = positions;
  explainCache.clear();
}

let positionsQueued = false;
/** A position (and the grade of the move from it) came in: mark it in the list, at most once a frame. */
function onPosition(k, position, grade, { provisional = false } = {}) {
  if (provisional) {
    // a quick look: marks and numbers only, never an engine line or a search the side lines are graded by
    state.quick.positions[k] = position;
    if (k < N) state.quick.grades[k] = grade;
    state.quick.seen += 1;
  } else {
    state.positions[k] = position;
    if (k < N) state.grades[k] = grade;
    sideEvals.seed(steps[k].fen, position);
    grader.offer(steps[k].fen, position);
  }
  if (positionsQueued) return;
  positionsQueued = true;
  requestAnimationFrame(() => {
    positionsQueued = false;
    if (state.done) return;
    reclassify();
    drawMatch();
    drawGraph();
    drawSummary();
    refreshMoves({ follow: false });
    drawBoard({ animate: false, keep: true });
  });
}

function finish(engineName) {
  state.done = true;
  state.engineName = engineName;
  reclassify();
  drawMatch();
  for (const n of tree.nodes.values()) if (!n.main) wantMarks(n.id);
  $('#engine-info').hidden = false;
  $('#engine-note').textContent = `Reviewed with ${engineName}: depth ${GRADE_DEPTH} a position, up to ${MAX_DEPTH} where a move is close to the line between two marks, best ${MULTIPV} lines, never time, so the same game gives the same review. Each move is compared with the best one inside one search; side lines are marked the same way. Kept in this browser.`;
  drawStrips();
  drawGraph();
  drawSummary();
  refreshMoves({ follow: false });
  drawBoard({ animate: false, keep: true });
}

async function start() {
  drawMatch();
  drawStrips();
  drawSummary();
  let engines = [];
  const run = () => reviewGame({
    gameId: game.id, moves, engines, onPosition,
    onQuickDone: () => { state.quick.done = true; drawSummary(); },
    onProgress: (done, total) => { state.progress = { done, total }; },
  });
  try {
    // a review kept from an earlier visit needs no engine
    const kept = readCache(game.id, moves);
    if (kept?.done) { state.kept = true; const r = await run(); finish(r.engine); return; }
    const n = engineCount(navigator.hardwareConcurrency, { touch: matchMedia('(pointer: coarse)').matches });
    // an engine that does not start (no memory left, say) only makes the review slower, as long as one does
    const started = await Promise.allSettled(Array.from({ length: n }, () => startStockfish()));
    engines = started.filter((x) => x.status === 'fulfilled').map((x) => x.value);
    if (!engines.length) throw started[0].reason;
  } catch (error) {
    state.problem = error?.message || 'Stockfish could not start.';
    drawGraph();
    drawSummary();
    drawMoves();
    return;
  }
  try {
    const r = await run();
    finish(r.engine || engines[0].engine);
  } catch (error) {
    state.problem = error?.message || String(error);
    state.stopped = true;
    drawSummary();
  } finally {
    for (const e of engines) e.terminate?.();
  }
}

// ---------------------------------------------------------------- go

drawBoard({ animate: false });
drawMoves();
drawGraph();
setView('summary');
const first = Number(query.get('ply'));
if (Number.isInteger(first) && first > 0) go(first, { view: 'moves', animate: false });
await start();
if (Number.isInteger(first) && first > 0 && onMain() && state.cursor === Math.min(N, first)) go(first, { view: 'moves', animate: false, showBest: SHOW_BEST.has(classOf(first)?.class) && query.get('best') === '1' });
