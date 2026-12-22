// Play it out (#215, story CB-22): continue from a position against Stockfish (#300),
// then say from its scores whether the advantage was kept. The rules of chess come from
// chess.js through the board; the choices of the bot come from Stockfish at the level the
// player picked, a node limit per move (never a clock). `?engine=chessbot` plays our own
// engine instead. Pure decisions live in logic.js and levels.js.

import { Board } from '../board/board.js';
import {
  parseParams, GOALS, SCORE_NODES, scoreOf, toMine, formatScore, endNote, describeEnd,
  resultScore, parseUci, toUci, gameOver, playerMoves, pairMoves, sideToMoveOf,
} from './logic.js';
import { loadEngine, FETCH_COMMAND, BUILD_COMMAND } from './engine.js';
import { LEVELS, resolveLevel, levelOptions, levelLabel, levelById } from './levels.js';
import { createMarks } from '../board/arrows.js';
import { createCoach } from '../coach/panel.js';
import { createCoachEngine } from '../coach/engine.js';
import { readResults } from '../plan/stored.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const params = parseParams(location.search, () => readResults());
const mySide = params.side;
const botSide = mySide === 'white' ? 'black' : 'white';
const startTurn = sideToMoveOf(params.fen);
const startNumber = Number.parseInt(params.fen.split(' ')[5], 10) || 1;
const stockfish = params.engine !== 'chessbot';
const LEVEL_KEY = 'gf-play-level';
const stored = (() => { try { return localStorage.getItem(LEVEL_KEY); } catch { return null; } })();
const SIDE_NAME = { white: 'White', black: 'Black' };
const reduceMotion = () =>
  root.dataset.motion === 'reduce' ||
  (root.dataset.motion !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);

// ------------------------------------------------------------------ state

const game = {
  engine: null,
  state: 'loading', // loading | player | bot | over | unavailable | fault
  uci: [], // every move from the start position, in order
  over: null, // see logic.gameOver, or {kind: 'resigned'}
  tookBack: false,
  limit: params.moves, // the player's moves before the note is offered; Infinity once waved off
  token: 0, // bumped to forget a search that is still running
  before: params.before, // the player's score at the start, centipawns
  beforeFromLink: params.before != null,
  beforePending: null,
  level: resolveLevel({ level: params.level, rating: params.rating, stored }),
};

/** Positions the bot searches for one move: the link's, else the level's (ours: the rating's). */
const botNodes = () => (params.nodesFromLink || !stockfish ? params.nodes : game.level.nodes);
const botOptions = () => (stockfish ? levelOptions(game.level) : undefined);
const engineName = () => (stockfish ? 'Stockfish' : 'this engine');

const board = new Board($('#board'), {
  fen: params.fen,
  orientation: mySide,
  movableColor: 'none',
  onMove: (move) => {
    const uci = toUci(move);
    const fenBefore = game.playerFen;
    const mine = move.color === (mySide === 'white' ? 'w' : 'b');
    game.uci.push(uci);
    coach.reset();
    if (mine && fenBefore) coach.comment({ fen: fenBefore, uci });
    afterMove();
  },
});
const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });

// ------------------------------------------------------------ the coach (#332)

// The coach's searches are at full strength (no level options), whatever the opponent's level is.
let coachEngine = null;
const coach = createCoach($('#coach'), {
  engine: () => coachEngine,
  context: () => (game.state === 'player' && !game.over ? { fen: board.fen(), showEval: true } : null),
  setMarks: (list) => marks.set(list),
  onPlay: (steps) => {
    // Only the first move of the line is yours to play; the engine answers it at the chosen level.
    const s = steps[0];
    if (!s || game.state !== 'player' || board.fen() !== game.playerFen) return;
    board.move(s.from, s.to, s.uci[4]);
  },
  takeBack: () => takeBack({ coach: true }),
  canTakeBack: () => canTakeBack({ coach: true }),
});
coach.setEnabled(false);
$('#board').setAttribute('aria-label', `Chess board, you are ${SIDE_NAME[mySide]}`);

// ------------------------------------------------------------ goal card

function drawGoalCard() {
  $('#goal-side').textContent = `You're ${SIDE_NAME[mySide]}.`;
  $('#goal-text').textContent = GOALS[params.goal].card;
  const chips = [];
  if (!stockfish) chips.push(['Bot', `${params.nodes.toLocaleString('en-US')} positions a move`, 'bot']);
  if (game.before != null) chips.push(['Engine score then', formatScore(game.before), 'start']);
  chips.push(['Note after', `${params.moves} moves`, 'limit']);
  const ul = $('#chips');
  ul.replaceChildren();
  for (const [label, value, key] of chips) {
    const li = document.createElement('li');
    li.className = 'chip';
    li.dataset.chip = key;
    const l = document.createElement('span');
    l.textContent = label;
    const v = document.createElement('b');
    v.className = 't-mono';
    v.textContent = value;
    li.append(l, v);
    ul.append(li);
  }
  const lines = [];
  if (params.sample) lines.push('Sample position.');
  lines.push(...params.notes);
  const note = $('#goal-note');
  note.textContent = lines.join(' ');
  note.title = params.sample ? 'Open this page from your plan to practise a position of your own.' : '';
  note.hidden = !lines.length;
  drawLevel();
}

// ------------------------------------------------------------ the opponent's level

function drawLevel() {
  $('#level-box').hidden = !stockfish;
  if (!stockfish) return;
  const select = $('#level');
  if (!select.options.length) {
    for (const l of LEVELS) select.add(new Option(levelLabel(l), l.id));
  }
  select.value = game.level.id;
  $('#level-note').textContent = `Up to ${botNodes().toLocaleString('en-US')} positions a move · approximate`;
  $('#level-note').title = 'Levels are approximate, not ratings.';
}

$('#level').addEventListener('change', (e) => {
  const next = levelById(e.target.value);
  if (!next) return;
  game.level = next;
  try { localStorage.setItem(LEVEL_KEY, next.id); } catch { /* private mode */ }
  drawLevel();
  $('#announcer').textContent = `Opponent: ${levelLabel(next)}. It plays this level from its next move.`;
});

// ------------------------------------------------------------ status

function paintStatus() {
  const c = board.chess;
  let status;
  let note = '';
  if (game.state === 'unavailable') {
    status = 'The engine is not available';
  } else if (game.state === 'fault') {
    status = 'The engine made an illegal move';
    note = 'It loses the game. Restart to play again.';
  } else if (game.state === 'loading') {
    status = 'Loading the engine';
  } else if (game.over) {
    status = game.over.kind === 'checkmate' ? 'Checkmate' : game.over.kind === 'resigned' ? 'Game over' : 'Game drawn';
    note = describeEnd(game.over, mySide);
    if (game.over.kind === 'resigned') note = '';
  } else if (game.state === 'bot') {
    status = 'Bot is thinking';
  } else {
    status = 'Your move';
    note = c.inCheck() ? `You are ${SIDE_NAME[mySide]}. Check.` : `You are ${SIDE_NAME[mySide]}.`;
  }
  $('#status').textContent = status;
  $('#status-note').textContent = note;
  $('#turn-dot').classList.toggle('is-black', c.turn() === 'b');
  $('#turn-dot').classList.toggle('is-idle', !!game.over || game.state === 'unavailable' || game.state === 'loading');
  paintButtons();
  paintMoves();
}

/** The take-back button allows one; the coach's "Take back and try again" after a mistake is always allowed. */
function canTakeBack({ coach: fromCoach = false } = {}) {
  if (fromCoach) {
    if (game.state === 'loading' || game.state === 'unavailable' || game.state === 'fault') return false;
    if (game.over && game.over.kind === 'resigned') return false;
    return playerMoves(game.uci.length, startTurn, mySide) >= 1;
  }
  if (game.tookBack || game.state === 'bot' || game.state === 'loading' || game.state === 'unavailable' || game.state === 'fault') return false;
  if (game.over && game.over.kind === 'resigned') return false;
  return playerMoves(game.uci.length, startTurn, mySide) >= 1;
}

function paintButtons() {
  const ready = game.engine && game.state !== 'loading' && game.state !== 'unavailable';
  const tb = $('#takeback');
  tb.disabled = !canTakeBack();
  tb.title = game.tookBack ? 'You have used your take-back' : 'Take back your last move';
  $('#resign').disabled = !ready || !!game.over || game.state === 'bot' || game.state === 'fault';
  $('#restart').disabled = game.state === 'loading' || game.state === 'unavailable';
  if ($('#resign').disabled) closeConfirm();
}

function paintMoves() {
  const box = $('#moves');
  const sans = board.chess.history();
  box.replaceChildren();
  if (!sans.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Your moves and the bot\u2019s replies appear here.';
    box.append(p);
    return;
  }
  const rows = pairMoves(sans, startTurn, startNumber);
  const last = sans.length - 1;
  let ply = 0;
  const cell = (san, current) => {
    const s = document.createElement('span');
    if (san) s.textContent = san;
    if (current) { s.className = 'is-current'; s.setAttribute('aria-current', 'true'); }
    return s;
  };
  for (const row of rows) {
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `${row.n}.`;
    let w = null;
    let b = null;
    if (row.white) { w = cell(row.white, ply === last); ply++; } else { w = cell('\u2026', false); w.className = 'dim'; }
    if (row.black) { b = cell(row.black, ply === last); ply++; } else b = cell('', false);
    box.append(n, w, b);
  }
  box.scrollTop = box.scrollHeight;
}

// ------------------------------------------------------------ the game

function setMovable() {
  const mine = game.state === 'player' && !game.over;
  board.setMovableColor(mine ? mySide : 'none');
  game.playerFen = mine ? board.fen() : null;
  coach.setEnabled(mine && !!coachEngine);
  // The word after the next move needs this position's search: start it while the player thinks.
  if (mine && coachEngine && coach.comments) coachEngine.view(game.playerFen).catch(() => {});
}

function afterMove() {
  if (game.state === 'fault') return;
  const over = gameOver(board.chess);
  if (over) { finish(over); return; }
  if (board.chess.turn() === (botSide === 'white' ? 'w' : 'b')) { botTurn(); return; }
  game.state = 'player';
  setMovable();
  paintStatus();
  if (playerMoves(game.uci.length, startTurn, mySide) >= game.limit) showNote(null);
}

async function botTurn() {
  game.state = 'bot';
  setMovable();
  paintStatus();
  const token = ++game.token;
  const asked = performance.now();
  let result;
  try {
    result = await game.engine.analyse({ fen: params.fen, moves: game.uci.slice(), nodes: botNodes(), options: botOptions() });
  } catch (e) {
    if (token !== game.token) return;
    engineFailed(e);
    return;
  }
  if (token !== game.token) return; // restarted or taken back meanwhile
  // A very fast level waits a moment before its move shows. Display only: never sent to the engine.
  const wait = (stockfish && game.level.pause ? game.level.pause : 0) - (performance.now() - asked);
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (token !== game.token) return;
  }
  const mv = parseUci(result.bestmove);
  // Every move must pass the library's legality check. An illegal one is a loss, and is said.
  if (!mv || !board.move(mv.from, mv.to, mv.promotion)) {
    game.state = 'fault';
    setMovable();
    paintStatus();
    $('#announcer').textContent = `The engine answered ${result.bestmove}, which is not a legal move.`;
  }
}

async function evalForMe() {
  const r = await game.engine.analyse({ fen: params.fen, moves: game.uci.slice(), nodes: SCORE_NODES });
  return toMine(scoreOf(r), board.chess.turn() === 'w' ? 'white' : 'black', mySide);
}

async function ensureBefore() {
  if (game.before != null) return game.before;
  game.beforePending ||= game.engine
    .analyse({ fen: params.fen, nodes: SCORE_NODES })
    .then((r) => {
      game.before = toMine(scoreOf(r), startTurn, mySide);
      drawGoalCard();
      return game.before;
    });
  return game.beforePending;
}

async function finish(over) {
  game.over = over;
  game.state = 'over';
  setMovable();
  paintStatus();
  await showNote(over);
}

let noteSeq = 0;
async function showNote(over) {
  const seq = ++noteSeq;
  const plies = game.uci.length;
  let before;
  let after;
  try {
    before = await ensureBefore();
    after = resultScore(over, mySide);
    if (after == null) after = await evalForMe();
  } catch (e) {
    if (seq === noteSeq) engineFailed(e);
    return;
  }
  if (seq !== noteSeq) return; // restarted or taken back while the engine was working
  const note = endNote({ goal: params.goal, before, after, over, mySide, plies });
  $('#note-title').textContent = note.headline;
  $('#note-body').textContent = [over && over.kind === 'resigned' ? '' : note.ended, note.body].filter(Boolean).join(' ');
  $('#score-before').textContent = formatScore(before);
  $('#score-after').textContent = formatScore(after);
  const delta = $('#score-delta');
  delta.className = 'tag';
  if (note.verdict === 'gained') { delta.classList.add('tag--success'); delta.textContent = `${formatScore(note.delta)} for you`; }
  else if (note.verdict === 'lost') { delta.classList.add('tag--danger'); delta.textContent = `${formatScore(note.delta)} for you`; }
  else delta.textContent = 'no real change';
  $('#scores').setAttribute('aria-label',
    `Score for you at the start ${formatScore(before)}, now ${formatScore(after)}.`);
  const settled = over && (over.kind === 'checkmate' || resultScore(over, mySide) != null);
  $('#note-over').textContent = over ? 'How it went' : `After ${playerMoves(plies, startTurn, mySide)} of your moves`;
  $('#note-caption').textContent = settled
    ? `The game is decided, so the score is the result. The start score ${game.beforeFromLink ? 'came with the link' : 'was worked out here'}.`
    : `Scores are ${engineName()}\u2019s, in pawns, from your side, each from a search of ${SCORE_NODES.toLocaleString('en-US')} positions. The start score ${game.beforeFromLink ? 'came with the link' : 'was worked out here'}.`;
  $('#note-more').hidden = !!over;
  $('#note-again').textContent = over ? 'Play it again' : 'Start over';
  const first = $('#note').hidden;
  reveal($('#note'));
  $('#announcer').textContent = `${note.headline} ${$('#note-body').textContent}`;
  if (over) $('#note-title').focus({ preventScroll: true });
  if (shouldScrollToNote({ over, first })) $('#note').scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
}

// The page never scrolls by itself while the game goes on: the board stays where the player
// put it. Only the end of the game brings the note into view, and on a phone the note's first
// appearance does when none of it is on the screen (it sits under the board there).
function shouldScrollToNote({ over, first }) {
  if (over) return true;
  if (!first || !matchMedia(NARROW_SCREEN).matches) return false;
  const r = $('#note').getBoundingClientRect();
  return r.top >= innerHeight || r.bottom <= 0;
}

const NARROW_SCREEN = '(max-width: 900px)';

function reveal(el) {
  const wasHidden = el.hidden;
  el.hidden = false;
  if (wasHidden) {
    el.classList.remove('is-in');
    void el.offsetWidth; // let the start state paint, so the entrance can run
  }
  el.classList.add('is-in');
}

function hideNote() {
  noteSeq++;
  const el = $('#note');
  el.classList.remove('is-in');
  el.hidden = true;
}

function engineFailed(e) {
  game.state = 'unavailable';
  setMovable();
  showEngineCard('failed', e && e.message);
  paintStatus();
}

// ------------------------------------------------------------ actions

function takeBack({ coach: fromCoach = false } = {}) {
  if (!canTakeBack({ coach: fromCoach })) return;
  noteSeq++; // forget a note still being worked out
  game.token++; // and a bot move still being searched
  const myColor = mySide === 'white' ? 'w' : 'b';
  let m;
  do {
    m = board.undo();
    if (!m) break;
    game.uci.pop();
  } while (m.color !== myColor);
  if (!fromCoach) game.tookBack = true;
  game.over = null;
  game.state = 'player';
  hideNote();
  setMovable();
  paintStatus();
  coach.reset();
  coach.clearComment();
  $('#announcer').textContent = 'Took back your last move. It is your move.';
}

function openConfirm() {
  $('#confirm').hidden = false;
  $('#actions').hidden = true;
  $('#confirm-no').focus();
}
function closeConfirm() {
  if ($('#confirm').hidden) return;
  const hadFocus = $('#confirm').contains(document.activeElement);
  $('#confirm').hidden = true;
  $('#actions').hidden = false;
  if (hadFocus) $('#resign').focus();
}

function resign() {
  closeConfirm();
  if (game.over || game.state !== 'player') return;
  finish({ kind: 'resigned', winner: botSide });
}

/** A starting position that is already mate or stalemate: show the ending, lock the board. */
function startOver() {
  const over = gameOver(board.chess);
  if (!over) return false;
  if (game.before == null) game.before = resultScore(over, mySide);
  drawGoalCard();
  finish(over);
  return true;
}

function restart() {
  game.token++;
  game.uci = [];
  game.over = null;
  game.tookBack = false;
  game.limit = params.moves;
  hideNote();
  closeConfirm();
  board.setPosition(params.fen, { animate: !reduceMotion() });
  coach.reset();
  coach.clearComment();
  game.state = 'player';
  setMovable();
  if (startOver()) return;
  if (startTurn === botSide) botTurn(); else paintStatus();
  $('#announcer').textContent = 'New game.';
}

$('#takeback').addEventListener('click', () => takeBack());
$('#resign').addEventListener('click', openConfirm);
$('#confirm-yes').addEventListener('click', resign);
$('#confirm-no').addEventListener('click', closeConfirm);
$('#restart').addEventListener('click', restart);
$('#flip').addEventListener('click', () => board.flip());
$('#note-again').addEventListener('click', restart);
$('#note-more').addEventListener('click', () => {
  game.limit = Infinity;
  hideNote();
  $('#announcer').textContent = 'Playing on.';
  $('#board').focus({ preventScroll: true });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#confirm').hidden) closeConfirm();
});

// ------------------------------------------------------------ the engine card

function showEngineCard(kind, detail) {
  const [name, command, verb] = stockfish ? ['Stockfish', FETCH_COMMAND, 'Fetch'] : ['the engine', BUILD_COMMAND, 'Build'];
  $('#engine-command').textContent = command;
  $('#engine-text').textContent = kind === 'missing'
    ? `Playing on needs ${name}, which runs in your browser as WebAssembly. ${stockfish ? 'It has not been fetched here yet' : 'It has not been built here yet'}, so the bot cannot answer. ${verb} it with:`
    : `${name[0].toUpperCase()}${name.slice(1)}\u2019s files are here but did not start${detail ? ` (${detail})` : ''}. ${verb} them again with:`;
  $('#engine-card').hidden = false;
  $('#game-title').closest('.card').classList.add('is-quiet');
}

// ------------------------------------------------------------ theme

const store = (k, v) => { try { localStorage.setItem(`gf-${k}`, v); } catch { /* private mode */ } };
const themeButton = $('#theme-toggle');
const currentTheme = () =>
  root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const labelTheme = () =>
  themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  store('theme', next);
  labelTheme();
  $('#announcer').textContent = next === 'dark' ? 'Dark theme' : 'Light theme';
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', labelTheme);
labelTheme();

// ------------------------------------------------------------ start

if (!stockfish) {
  $('#foot-note').textContent = 'Scores are this engine\u2019s, in pawns from your side. They are not Lichess or FIDE ratings. The bot\u2019s strength is a number of positions searched per move.';
}
drawGoalCard();
paintStatus();

(async function start() {
  try {
    game.engine = await loadEngine(params.engine);
  } catch (e) {
    game.state = 'unavailable';
    showEngineCard(e.code === 'missing' ? 'missing' : 'failed', e.code === 'missing' ? '' : e.message);
    paintStatus();
    return;
  }
  coachEngine = createCoachEngine((req) => game.engine.analyse(req));
  // For the browser checks and the console.
  window.play = { board, game, params, coach };
  game.state = 'player';
  setMovable();
  paintStatus();
  if (startOver()) return;
  if (game.before == null) ensureBefore().catch(() => {});
  if (startTurn === botSide) botTurn();
})();
