// The controller: holds the game as the server last described it, plus what
// the player has done that the server has not confirmed yet (an optimistic
// move, a pre-move), and draws the result.
//
// A move the player makes is drawn in the same frame, from the description
// the server sent with the position (resulting FEN, rook squares, captured
// square, check). The server's answer then either confirms it (nothing moves)
// or corrects it (the board returns to the true position). The opponent's
// reply arrives on the event stream and is drawn the moment it lands.

import { BoardView, createDrawingsSvg } from './board.js';
import { attachInput } from './input.js';
import * as net from './net.js';
import { install } from './pieces.js';
import * as sound from './sound.js';
import { settings, set, onChange } from './settings.js';
import * as perf from './perf.js';
import * as ui from './ui.js';
import { EvalBar } from './evalbar.js';
import { Clocks } from './clocks.js';
import { MARKS, bestArrow, drawReview } from './review.js';
import { START_FEN, castling, colorOf, kingSquare, placement, sqIndex, sqName, turnOf } from './fen.js';

const GAME_KEY = 'chessbot.web2.game';
const $ = (id) => document.getElementById(id);

const S = {
  reviewing: false, // the engine's review of a finished game is on screen
  stepTimer: 0, // a pending second step of a two-move reply
  config: null,
  game: null, // state.game from the server
  version: -1,
  pending: null, // { uci, ply, entry }: a move drawn but not yet confirmed
  queue: [], // the pre-moves in order: { from, to, uci }; the server holds the truth, this is what is drawn
  queuePly: -1, // the ply the queue belongs to
  busy: 0, // queue commands sent and not yet answered (while > 0 the local queue is kept)
  selected: -1,
  viewPly: null, // null: the live position; otherwise the ply being reviewed
  cursor: -1,
  dragFrom: -1,
  arrows: [],
  circles: [],
  noticeSeq: 0,
  heardPly: 0, // moves up to here have had their sound
  endHeard: false,
  bannerClosed: false,
  stream: null,
  link: 'idle',
  legalFrom: new Map(), // from square -> Map(to square -> [legal move entries])
  note: '', // a message for the player (a refused move, a cancelled pre-move)
  closePromo: null,
  flashSquares: [],
  gone: false,
};

const boardEl = $('board');
boardEl.appendChild(createDrawingsSvg());
const board = new BoardView(boardEl);
const evalbar = new EvalBar($('evalbar'));
const clocks = new Clocks({ top: $('clock-top'), bottom: $('clock-bottom') }, () => sound.play('lowtime'));
const barOn = () => !!(settings.evalBar && S.config && S.config.analysis);

// ------------------------------------------------------------------ derived state

const g = () => S.game;
const human = () => (S.game ? S.game.human : settings.color === 'black' ? 'black' : 'white');
const over = () => !!(S.game && S.game.status.over);
const liveFen = () => (S.pending ? S.pending.entry.fen : S.game ? S.game.fen : START_FEN);
const livePly = () => (S.game ? S.game.ply + (S.pending ? 1 : 0) : 0);
const myTurn = () => !!(S.game && S.game.your_turn && !S.pending && !over());
const premoveTime = () => !!(S.game && !over() && !S.gone && (S.game.thinking || S.pending));

function historyFen(ply) {
  return ply === 0 ? START_FEN : S.game.history[ply - 1].fen;
}

/**
 * The pieces as they will stand once the queued pre-moves are played, and the squares where a
 * queued pre-move takes a piece. Only pieces are moved (and a castling rook): the page never
 * decides whether a pre-move is legal; the server does that when its turn comes.
 */
let plannedKey = '';
let plannedValue = null;
function planned() {
  const fen = liveFen();
  const key = `${fen}|${S.queue.map((q) => q.uci).join(',')}`;
  if (key === plannedKey) return plannedValue;
  const map = new Map(placement(fen));
  const caps = new Set();
  for (const q of S.queue) {
    const piece = map.get(q.from);
    if (!piece || colorOf(piece) !== human()) continue; // the server drops it when its turn comes
    map.delete(q.from);
    if ((piece === 'K' || piece === 'k') && Math.abs(q.to - q.from) === 2) {
      const rank = q.from & 56;
      const kingside = q.to > q.from;
      const rook = map.get(rank + (kingside ? 7 : 0));
      if (rook) {
        map.delete(rank + (kingside ? 7 : 0));
        map.set(rank + (kingside ? 5 : 3), rook);
      }
    }
    const target = map.get(q.to);
    if (target && colorOf(target) !== human()) caps.add(q.to);
    const promo = q.uci[4];
    map.set(q.to, promo ? (human() === 'white' ? promo.toUpperCase() : promo) : piece);
  }
  plannedKey = key;
  plannedValue = { map, caps };
  return plannedValue;
}

/** The pieces the player sees and can pick up: the planned position while pre-moves are queued. */
const shownPlacement = () => (S.queue.length ? planned().map : placement(liveFen()));

function targets(sq) {
  if (S.viewPly !== null || sq < 0) return new Set();
  if (myTurn()) return new Set(S.legalFrom.get(sq)?.keys() || []);
  if (!premoveTime()) return new Set();
  const shown = shownPlacement();
  const p = shown.get(sq);
  if (!p || colorOf(p) !== human()) return new Set();
  if (S.queue.length >= (S.config.premove_max || 10)) return new Set();
  const out = new Set(S.config.premove_geometry[p][sq]); // a fixed table: movement patterns on an empty board
  for (const to of [...out]) {
    const there = shown.get(to);
    if (there && colorOf(there) === human()) out.delete(to); // never onto your own piece
  }
  if (p === 'K' || p === 'k') {
    const rights = castling(liveFen());
    const home = human() === 'white' ? 4 : 60;
    if (sq === home) {
      if (!rights.includes(human() === 'white' ? 'K' : 'k')) out.delete(home + 2);
      if (!rights.includes(human() === 'white' ? 'Q' : 'q')) out.delete(home - 2);
    }
  }
  return out;
}

function pickable(sq) {
  if (S.viewPly !== null || sq < 0 || !(myTurn() || premoveTime())) return false;
  const p = shownPlacement().get(sq);
  return !!p && colorOf(p) === human();
}

/** King-move distance of a move, in squares. */
function moveDistance(uci) {
  const a = sqIndex(uci.slice(0, 2));
  const b = sqIndex(uci.slice(2, 4));
  return Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 3) - (b >> 3)));
}

function moveHints(uci, san) {
  const from = sqIndex(uci.slice(0, 2));
  const to = sqIndex(uci.slice(2, 4));
  const hints = [[from, to]];
  if (san && san.startsWith('O-O')) {
    const rank = from & 56;
    hints.push(san.startsWith('O-O-O') ? [rank, rank + 3] : [rank + 7, rank + 5]);
  }
  return hints;
}

// ------------------------------------------------------------------ drawing

function render(opts = {}) {
  if (S.stepTimer) { // a two-step reply still showing its first step: go straight to the end
    clearTimeout(S.stepTimer);
    S.stepTimer = 0;
  }
  const live = S.viewPly === null;
  const fen = live ? (S.queue.length ? planned().map : liveFen()) : historyFen(S.viewPly);
  const ms = board.setPosition(fen, {
    animate: opts.animate !== false, snap: opts.snap || null, hints: opts.hints || null, kind: opts.kind || 'view',
  });
  perf.watchFrames(ms);
  renderMarks();
  renderPanels();
}

function renderMarks() {
  const live = S.viewPly === null;
  const marks = [];
  let last = null;
  let check = -1;
  if (live) {
    if (S.pending) {
      last = [S.pending.entry.from, S.pending.entry.to].map(sqIndex);
      if (S.pending.entry.check) check = kingSquare(placement(S.pending.entry.fen), turnOf(S.pending.entry.fen));
    } else if (S.game) {
      if (S.game.last) last = S.game.last.map(sqIndex);
      if (S.game.check) check = sqIndex(S.game.check);
    }
  } else if (S.viewPly > 0) {
    const m = S.game.history[S.viewPly - 1];
    last = [sqIndex(m.uci.slice(0, 2)), sqIndex(m.uci.slice(2, 4))];
    if (/[+#]$/.test(m.san)) check = kingSquare(placement(m.fen), turnOf(m.fen));
  }
  if (last) for (const sq of last) marks.push([sq, 'last']);
  if (check >= 0) marks.push([check, 'check']);
  for (const sq of S.flashSquares) marks.push([sq, 'flash']);
  if (live && S.queue.length) {
    // Every queued pre-move tints its two squares; a destination carries its place in the queue.
    const order = new Map();
    S.queue.forEach((q, i) => {
      if (!order.has(q.from)) order.set(q.from, []);
      if (!order.has(q.to)) order.set(q.to, []);
      order.get(q.to).push(i + 1);
    });
    for (const [sq, numbers] of order) marks.push([sq, 'pre', numbers.join(',')]);
    for (const sq of planned().caps) marks.push([sq, 'pre-cap']);
  }
  if (live && S.selected >= 0) {
    marks.push([S.selected, 'sel']);
    if (settings.hints) {
      const occupied = shownPlacement();
      const kind = myTurn() ? '' : ' pre-hint';
      for (const sq of targets(S.selected)) marks.push([sq, (occupied.has(sq) ? 'cap' : 'dot') + kind]);
    }
  }
  if (S.cursor >= 0) marks.push([S.cursor, 'cursor']);
  board.setMarks(marks);
  // The engine's preferred move is drawn only while reviewing a finished game.
  const engine = S.reviewing && S.game && S.game.review ? bestArrow(S.game.review, shownPly()) : null;
  board.setDrawings(S.arrows, S.circles, engine ? engine.map(sqIndex) : null);
}

function renderPanels() {
  const game = S.game;
  const fen = S.viewPly === null ? liveFen() : historyFen(S.viewPly);
  ui.drawPlayers({
    orientation: board.orientation,
    human: human(),
    opponent: game ? game.opponent : selectedPresetLabel(),
    bot: game ? game.bot : selectedBot(),
    thinking: !!game && !over() && (game.thinking || !!S.pending),
    fen,
  });
  const review = S.reviewing && game ? game.review : null;
  const moves = game ? game.history.map((m, i) => {
    const label = review && review.moves[i] ? review.moves[i].label : null;
    return { san: m.san, label, mark: label ? MARKS[label] || '' : '' };
  }) : [];
  if (S.pending) moves.push({ san: S.pending.entry.san, pending: true });
  ui.drawMoves(moves, S.viewPly === null ? moves.length : S.viewPly, (ply) => view(ply));

  // Status: always the full text, never only in a tooltip.
  let line = 'Choose an opponent and press Play.';
  let detail = S.note;
  let tone = '';
  if (S.gone) {
    line = 'This game is no longer on the server.';
    detail = 'The server may have restarted. Start a new game.';
    tone = 'warn';
  } else if (game && S.viewPly !== null) {
    line = S.viewPly === 0 ? 'Viewing the starting position.' : `Viewing move ${Math.ceil(S.viewPly / 2)}${S.viewPly % 2 ? '' : '…'} ${game.history[S.viewPly - 1].san}.`;
    // The result stays readable while reviewing a finished game.
    detail = over() ? `${game.status.title}. ${game.status.text}` : 'Press End or click the board to return to the game.';
  } else if (game && over()) {
    line = game.status.title;
    detail = game.status.text;
    tone = game.status.winner === 'human' ? 'good' : game.status.winner === 'bot' ? 'bad' : 'warn';
  } else if (game && myTurn()) {
    line = game.check ? 'Your move: you are in check.' : 'Your move.';
  } else if (game && premoveTime()) {
    line = `${game.opponent} is thinking…`;
    detail = S.queue.length
      ? `${S.queue.length === 1 ? '1 pre-move is' : `${S.queue.length} pre-moves are`} queued: ${S.queue.map((q) => `${sqName(q.from)}–${sqName(q.to)}${q.uci[4] ? `=${q.uci[4].toUpperCase()}` : ''}`).join(', ')}. `
        + 'Right-click or Esc clears them all, Backspace removes the last.'
      : S.note || 'You can pre-move now.';
    tone = S.queue.length ? 'pre' : '';
  }
  ui.drawStatus(line, detail, tone);
  clocks.update(game ? game.clock : null, {
    orientation: board.orientation, human: human(), pending: !!S.pending, over: over() || S.gone, gameId: game ? game.id : null,
  });

  const live = game && !over() && !S.gone;
  $('takeback').disabled = !(game && game.can_takeback && !S.pending && !S.gone);
  $('resign').disabled = !live;
  $('pm-bar').hidden = !S.queue.length;
  if (!live) resetResign();
  const total = moves.length;
  const at = S.viewPly === null ? total : S.viewPly;
  $('nav-first').disabled = $('nav-prev').disabled = at === 0;
  $('nav-next').disabled = $('nav-last').disabled = at >= total;
  $('typed-move').disabled = !live;
  drawEval();

  drawReview(review, shownPly(), (ply) => view(ply));
  if (game && over() && !S.bannerClosed && !S.reviewing && S.viewPly === null) ui.showBanner(game.status, human());
  else ui.showBanner(null);
  $('start').textContent = startArmed ? 'Abandon this game and start?' : live ? 'New game' : 'Play';
  $('start').classList.toggle('danger', startArmed);
}

/** The bar shows the value for the position on screen: live, or the one being reviewed. */
let lastEvalKey = '';
function drawEval() {
  const showBar = barOn() || (S.reviewing && !!(S.game && S.game.review));
  document.body.classList.toggle('with-evalbar', showBar);
  $('evalbar').hidden = !showBar;
  if (S.reviewing && S.game && S.game.review) { // forced on in review, with the review's own values
    evalbar.show(S.game.review.positions[shownPly()] || null, board.orientation, S.game.review.engine);
    return;
  }
  if (!barOn()) {
    syncAnalysis(); // off: the server stops analysing this game
    return;
  }
  let value = null;
  if (S.game && S.viewPly === null && !S.pending) value = S.game.eval;
  else if (S.game && S.viewPly !== null && S.game.eval_view && S.game.eval_view.ply === S.viewPly) value = S.game.eval_view.eval;
  if (!S.game) value = { share: 0.5, label: '0.0', ms: null };
  evalbar.show(value, board.orientation, S.config.analysis);
  const key = value && S.game ? `${S.game.id}|${S.viewPly}|${value.label}|${value.ms}` : '';
  if (key && key !== lastEvalKey && value.ms != null) perf.evaluationTook(value.ms);
  lastEvalKey = key || lastEvalKey;
  syncAnalysis();
}

/** Tell the server whether to analyse, and which position is on screen (sent only when it changes). */
let analysisSent = '';
function syncAnalysis() {
  if (!S.game || S.gone || !S.config || !S.config.analysis) return;
  const on = barOn();
  const ply = on && S.viewPly !== null && S.viewPly <= S.game.history.length ? S.viewPly : null;
  const key = `${S.game.id}|${on}|${ply}`;
  if (key === analysisSent) return;
  analysisSent = key;
  const serverPly = S.game.eval_view ? S.game.eval_view.ply : null;
  if (S.game.analysis === on && (!on || serverPly === ply)) return; // the server already has it
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/analysis`, { on, ply }).then((res) => {
    if (res.ok) receive(res.data);
  });
}

/** The ply on screen: the one being reviewed or viewed, or the latest. */
function shownPly() {
  if (S.viewPly !== null) return S.viewPly;
  return S.game ? S.game.history.length : 0;
}

async function startReview() {
  if (!S.game || !over() || !S.config || !S.config.review) return;
  const id = S.game.id;
  const res = await net.command(`/api/games/${encodeURIComponent(id)}/review`, {});
  if (!S.game || S.game.id !== id) return;
  if (!res.ok) {
    S.note = res.data?.error?.message || 'The review could not start.';
    renderPanels();
    return;
  }
  S.reviewing = true;
  S.bannerClosed = true;
  receive(res.data, { force: true });
  view(S.game.history.length ? 1 : 0); // from the first move
  announce('Reviewing the game. Use the arrow keys to step through it, Escape to leave.');
}

function exitReview() {
  S.reviewing = false;
  S.bannerClosed = false;
  view(null);
}

function announce(text) {
  $('announce').textContent = text;
}

// ------------------------------------------------------------------ the server's view

function receive(state, { force = false, receivedAt = null } = {}) {
  if (!state || !state.game) return;
  const game = state.game;
  if (S.game && game.id !== S.game.id) return; // a late answer about another game
  if (!force && state.version <= S.version) return;
  const before = S.game;
  const hadPending = !!S.pending;
  S.game = game;
  S.version = state.version;
  S.gone = false;

  // The optimistic move: confirmed (or overtaken) once the server's history reaches it.
  if (S.pending) {
    const h = game.history;
    if (h.length > S.pending.ply) {
      if (h[S.pending.ply].uci !== S.pending.uci) S.note = 'The server did not accept that move; the board shows the true position.';
      S.pending = null;
    } else if (h.length < S.pending.ply || !game.your_turn) {
      S.pending = null; // taken back or ended elsewhere
    }
  }

  S.legalFrom = new Map();
  for (const entry of game.legal) {
    const from = sqIndex(entry.from);
    const to = sqIndex(entry.to);
    if (!S.legalFrom.has(from)) S.legalFrom.set(from, new Map());
    const byTo = S.legalFrom.get(from);
    if (!byTo.has(to)) byTo.set(to, []);
    byTo.get(to).push(entry);
  }

  if (game.history.length > S.heardPly && !S.pending) S.note = ''; // new moves replace an old message

  // Pre-move outcome, reported once per notice.
  const hadQueue = S.queue.length > 0;
  const notice = game.notice;
  if (notice && notice.seq > S.noticeSeq) {
    S.noticeSeq = notice.seq;
    if (notice.kind === 'premove_cancelled') {
      const name = `${notice.uci.slice(0, 2)}–${notice.uci.slice(2, 4)}`;
      const more = (notice.dropped || 1) - 1;
      S.note = `Pre-move ${name} was dropped: it was not legal after the reply.`
        + (more > 0 ? ` The ${more === 1 ? 'pre-move' : `${more} pre-moves`} queued after it ${more === 1 ? 'was' : 'were'} dropped too.` : '');
      flash([sqIndex(notice.uci.slice(0, 2)), sqIndex(notice.uci.slice(2, 4))]);
      sound.play('cancel');
      announce(`Pre-move ${name} dropped.`);
    }
  }
  const queueChanged = syncQueue();

  // Sounds and animation hints for moves that are new to this page.
  const h = game.history;
  if (S.heardPly > h.length + (S.pending ? 1 : 0)) S.heardPly = h.length;
  const firstFresh = S.heardPly;
  const fresh = h.slice(S.heardPly);
  // Two new moves at once (the reply and your pre-move) are shown one after the
  // other: each glides for STEP_MS, so both are seen, in order, within ~200 ms.
  const stepped = fresh.length === 2 && S.viewPly === null && !S.pending && !hadQueue;
  if (fresh.length && fresh.length <= 3) {
    // Each sound plays as its piece lands (the glide times are in BoardView.glideMs).
    let at = 0;
    fresh.forEach((m) => {
      at += stepped ? board.glideMs('step', 1) : board.glideMs('opponent', moveDistance(m.uci));
      sound.play(sound.forSan(m.san), board.speed ? at / 1000 : 0);
    });
  }
  S.heardPly = Math.max(S.heardPly, h.length);
  const hints = [];
  for (const m of fresh) hints.push(...moveHints(m.uci, m.san));
  if (fresh.length) {
    announce(`${fresh.map((m) => m.san).join(', ')}.`);
    const humanFirst = human() === 'white' ? 0 : 1; // plies the human plays have this parity
    const replied = fresh.some((m, i) => (firstFresh + i) % 2 !== humanFirst);
    if (receivedAt != null && before && replied && fresh.length <= 3) {
      perf.replyDrawn({ thinkMs: game.think_ms, madeAt: state.made_at, receivedAt });
    }
  }

  if (game.status.over && !S.endHeard) {
    S.endHeard = true;
    S.bannerClosed = false;
    const w = game.status.winner;
    sound.play(w === 'human' ? 'win' : w === 'bot' ? 'loss' : 'draw', fresh.length ? 0.25 : 0);
    announce(`${game.status.title}. ${game.status.text}`);
  } else if (!game.status.over) {
    S.endHeard = false;
  }
  if (S.viewPly !== null && S.viewPly > h.length) S.viewPly = null;
  if (S.selected >= 0 && !pickable(S.selected)) S.selected = -1;
  if (stepped) {
    const [a, b] = fresh;
    const first = board.setPosition(a.fen, { hints: moveHints(a.uci, a.san), kind: 'step' });
    perf.watchFrames(first + board.glideMs('step', 1));
    renderMarks();
    renderPanels();
    S.stepTimer = setTimeout(() => {
      S.stepTimer = 0;
      board.setPosition(liveFen(), { hints: moveHints(b.uci, b.san), kind: 'step' });
    }, first);
  } else if (hadPending && !S.pending && !fresh.length && !queueChanged && !S.note && S.viewPly === null) {
    // The server only confirms what is already drawn: the board and its marks are left alone.
    renderPanels();
  } else {
    render({ hints, kind: fresh.length ? 'opponent' : 'view' });
  }
}

/**
 * Make the drawn queue match the server's. While a queue command of ours is still on its way the
 * local queue stands (it already includes what we just did); when the position has moved on, or
 * nothing is on its way, the server's queue is the truth.
 */
function syncQueue() {
  const ply = livePly();
  const game = S.game;
  let next = S.queue;
  if (!game || over() || S.gone || !(game.thinking || S.pending)) {
    next = [];
    S.busy = 0;
  } else if (S.busy === 0 || S.queuePly !== ply) {
    next = (game.premoves || []).map(queueEntry);
    if (S.queuePly !== ply) S.busy = 0;
  }
  S.queuePly = ply;
  const key = (list) => list.map((q) => q.uci).join(',');
  const changed = key(next) !== key(S.queue);
  S.queue = next;
  return changed;
}

const queueEntry = (uci) => ({ from: sqIndex(uci.slice(0, 2)), to: sqIndex(uci.slice(2, 4)), uci });

function flash(squares) {
  S.flashSquares = squares;
  setTimeout(() => { S.flashSquares = []; renderMarks(); }, 700);
}

function commandDone(res, gameId, kind) {
  if (!S.game || S.game.id !== gameId) return;
  if (kind === 'premove') S.busy = Math.max(0, S.busy - 1);
  if (res.ok) {
    receive(res.data);
    if (kind === 'premove' && S.busy === 0 && syncQueue()) render({ animate: false });
    return;
  }
  if (res.status === 404) {
    gameGone();
    return;
  }
  const message = res.data?.error?.message || 'The server could not be reached.';
  if (kind === 'move') S.pending = null;
  S.note = message;
  sound.play('illegal');
  if (res.data?.state) receive(res.data.state, { force: true });
  if (kind === 'premove') syncQueue();
  render({ animate: false });
}

function gameGone() {
  S.gone = true;
  S.pending = null;
  S.queue = [];
  if (S.stream) S.stream.stop();
  S.stream = null;
  setLink('gone');
  render();
}

function setLink(state) {
  S.link = state;
  const el = $('link');
  el.dataset.state = state;
  const words = { live: 'live', reconnecting: 'reconnecting', gone: 'game not found', idle: 'not connected' }[state] || state;
  el.setAttribute('aria-label', `Connection: ${words}`);
  el.title = `Connection: ${words}`;
  if (state === 'gone' && !S.gone) gameGone();
}

// ------------------------------------------------------------------ the player's actions

function select(sq) {
  S.selected = sq;
  if (sq >= 0) announce(board.describe(sq, liveFen()) + ' selected.');
  renderMarks();
}

function attempt(from, to, dragged, t0) {
  S.note = '';
  if (myTurn()) {
    const entries = S.legalFrom.get(from)?.get(to);
    if (!entries) return refuse(from);
    if (entries.length > 1) {
      if (settings.autoQueen) commit(entries.find((e) => e.promotion === 'q'), dragged, t0);
      else askPromotion(from, to, entries);
      return;
    }
    commit(entries[0], dragged, t0);
  } else if (premoveTime() && targets(from).has(to)) {
    setPremove(from, to, dragged);
  } else {
    refuse(from);
  }
}

function refuse(from) {
  board.cancelDrag(from);
  S.selected = -1;
  render();
}

function commit(entry, dragged, t0, how = null) {
  const ply = S.game.ply;
  S.pending = { uci: entry.uci, ply, entry };
  S.selected = -1;
  S.dragFrom = -1;
  S.viewPly = null;
  const to = sqIndex(entry.to);
  // A dropped piece is already under the pointer: it snaps, it does not glide.
  render({ snap: dragged ? new Set([to]) : null, hints: moveHints(entry.uci, entry.san), kind: 'player' });
  if (t0 != null) perf.moveDrawn(how || (dragged ? 'drag' : 'click'), t0);
  // The sound marks the landing: at once for a dropped piece, at the end of the glide otherwise.
  const landing = dragged || !board.speed ? 0 : board.glideMs('player', moveDistance(entry.uci));
  sound.play(sound.forSan(entry.san), landing / 1000);
  S.heardPly = ply + 1;
  announce(`You played ${entry.san}.`);
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/move`, { uci: entry.uci, ply, reply_delay_ms: settings.replyDelay }).then((res) => commandDone(res, id, 'move'));
}

function askPromotion(from, to, entries) {
  const show = placement(entries[0].fen);
  show.set(to, human() === 'white' ? 'P' : 'p');
  board.setPosition(show, { snap: new Set([to]), hints: [[from, to]] });
  S.selected = -1;
  renderMarks();
  S.closePromo = ui.openPromotion({
    square: to,
    color: human(),
    orientation: board.orientation,
    onPick: (p) => {
      S.closePromo = null;
      const entry = entries.find((e) => e.promotion === p);
      if (entry && myTurn()) commit(entry, true, null);
      else render();
      boardEl.focus({ preventScroll: true });
    },
    onCancel: () => {
      S.closePromo = null;
      render();
    },
  });
}

function setPremove(from, to, dragged) {
  if (S.queue.length >= (S.config.premove_max || 10)) {
    S.note = 'The queue is full: at most 10 pre-moves.';
    sound.play('illegal');
    refuse(from);
    return;
  }
  const p = shownPlacement().get(from);
  const lastRank = human() === 'white' ? to >= 56 : to < 8;
  const promo = (p === 'P' || p === 'p') && lastRank ? settings.premovePromotion : '';
  const uci = sqName(from) + sqName(to) + promo;
  const ply = livePly();
  const qlen = S.queue.length;
  S.queue = [...S.queue, queueEntry(uci)];
  S.queuePly = ply;
  S.busy++;
  S.selected = -1;
  S.dragFrom = -1;
  render({ snap: dragged ? new Set([to]) : null, hints: [[from, to]], kind: 'player' });
  sound.play('tick');
  announce(`Pre-move ${S.queue.length}: ${sqName(from)} to ${sqName(to)}.`);
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/premove`, { uci, ply, qlen, reply_delay_ms: settings.replyDelay })
    .then((res) => commandDone(res, id, 'premove'));
}

/** Drop the whole queue (Esc, right-click, a take back). */
function clearQueue(quiet = false) {
  if (!S.queue.length) return false;
  S.queue = [];
  S.busy++;
  if (!quiet) sound.play('cancel');
  announce('Pre-moves cancelled.');
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/premove`, { uci: null, ply: livePly(), clear: 'all' })
    .then((res) => commandDone(res, id, 'premove'));
  render({ animate: false });
  return true;
}

/** Remove only the newest pre-move (Backspace, the button). */
function undoLastPremove() {
  if (!S.queue.length) return false;
  const qlen = S.queue.length;
  S.queue = S.queue.slice(0, -1);
  S.busy++;
  sound.play('tick');
  announce('Last pre-move removed.');
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/premove`, { uci: null, ply: livePly(), clear: 'last', qlen })
    .then((res) => commandDone(res, id, 'premove'));
  render({ animate: false });
  return true;
}

function cancel() {
  if (S.closePromo) {
    S.closePromo();
    return true;
  }
  if (clearQueue()) return true;
  if (S.selected >= 0) {
    select(-1);
    return true;
  }
  return false;
}

function view(ply) {
  if (!S.game) return;
  const total = S.game.history.length + (S.pending ? 1 : 0);
  const target = ply === null ? total : Math.max(0, Math.min(total, ply));
  S.viewPly = target >= total ? null : target;
  S.selected = -1;
  if (S.viewPly !== null && S.closePromo) S.closePromo();
  render();
}

function flip() {
  board.setOrientation(board.orientation === 'white' ? 'black' : 'white');
  render({ animate: false });
}

let resignTimer = 0;
function resetResign() {
  clearTimeout(resignTimer);
  $('resign').textContent = 'Resign';
  $('resign').dataset.armed = '';
}

function resign() {
  if (!S.game || over()) return;
  if ($('resign').dataset.armed !== '1') {
    $('resign').dataset.armed = '1';
    $('resign').textContent = 'Confirm resign';
    resignTimer = setTimeout(resetResign, 3500);
    return;
  }
  resetResign();
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/resign`, {}).then((res) => commandDone(res, id, 'resign'));
}

function takeback() {
  if (!S.game || !S.game.can_takeback || S.pending) return;
  S.queue = []; // the server drops the queue with the take back
  S.busy = 0;
  S.viewPly = null;
  const id = S.game.id;
  net.command(`/api/games/${encodeURIComponent(id)}/takeback`, {}).then((res) => {
    if (res.ok) {
      S.heardPly = res.data.game.history.length;
      S.note = '';
    }
    commandDone(res, id, 'takeback');
  });
}

// ------------------------------------------------------------------ games

let startArmed = false;
let startTimer = 0;

function selectedBot() {
  return S.config ? S.config.presets.find((p) => p.id === $('preset').value) || null : null;
}

function selectedPresetLabel() {
  const bot = selectedBot();
  return bot ? bot.name || bot.label : 'Opponent';
}

/** How an opponent is listed: "Level 7 · Atlas · Expert", or its label for an opponent given with --player. */
function botTitle(p) {
  return p.level ? `Level ${p.level} · ${p.name} · ${p.strength}` : p.label;
}

function drawBotAbout() {
  const bot = selectedBot();
  $('bot-about').hidden = !bot || !bot.description;
  if (!bot || !bot.description) return;
  $('bot-description').textContent = bot.description;
  $('bot-config').textContent = bot.details;
  $('bot-details').title = bot.details;
}

/** The time control chosen in the New game card: null for no clock, else {base_ms, inc_ms}. */
function chosenTime() {
  const value = $('time-control').value;
  if (!value || value === 'none') return null;
  if (value === 'custom') {
    const base = Math.round(Number(settings.customBase) * 60_000);
    const inc = Math.round(Number(settings.customInc) * 1000);
    return { base_ms: base, inc_ms: inc };
  }
  const c = (S.config?.time_controls || []).find((t) => t.id === value);
  return c ? { base_ms: c.base_ms, inc_ms: c.inc_ms } : null;
}

function setupTimeControls() {
  const select = $('time-control');
  select.innerHTML = '';
  select.add(new Option('No clock', 'none'));
  for (const c of S.config.time_controls || []) select.add(new Option(c.label, c.id));
  select.add(new Option('Custom…', 'custom'));
  select.value = [...select.options].some((o) => o.value === settings.timeControl) ? settings.timeControl : 'none';
  const base = $('custom-base');
  const inc = $('custom-inc');
  base.value = settings.customBase;
  inc.value = settings.customInc;
  const sync = () => { $('custom-time').hidden = select.value !== 'custom'; };
  select.addEventListener('change', () => { set('timeControl', select.value); sync(); });
  base.addEventListener('change', () => {
    const v = Math.min(180, Math.max(0.25, Number(base.value) || 5));
    base.value = v;
    set('customBase', v);
  });
  inc.addEventListener('change', () => {
    const v = Math.min(60, Math.max(0, Math.round(Number(inc.value) || 0)));
    inc.value = v;
    set('customInc', v);
  });
  sync();
}

async function startGame(color, preset, time = chosenTime()) {
  const live = S.game && !over() && !S.gone && S.game.history.length > 0;
  if (live && !startArmed) {
    startArmed = true;
    startTimer = setTimeout(() => { startArmed = false; renderPanels(); }, 3500);
    renderPanels();
    return;
  }
  startArmed = false;
  clearTimeout(startTimer);
  sound.unlock();
  const replaces = S.game ? S.game.id : null; // a live game is abandoned; a review in progress stops
  const res = await net.command('/api/games', { color, preset, replaces, analysis: barOn(), time, reply_delay_ms: settings.replyDelay });
  if (!res.ok) {
    S.note = res.data?.error?.message || 'Could not start a game.';
    renderPanels();
    return;
  }
  loadGame(res.data);
  sound.play('start');
}

function loadGame(state) {
  if (S.stream) S.stream.stop();
  if (S.closePromo) S.closePromo();
  const game = state.game;
  Object.assign(S, {
    game: null, version: -1, pending: null, queue: [], queuePly: -1, busy: 0, selected: -1, viewPly: null,
    arrows: [], circles: [], note: '', gone: false,
    noticeSeq: game.notice ? game.notice.seq : 0,
    heardPly: game.history.length,
    endHeard: game.status.over,
    bannerClosed: false,
    reviewing: false,
  });
  analysisSent = '';
  try {
    localStorage.setItem(GAME_KEY, game.id);
  } catch {
    /* ignore */
  }
  board.setOrientation(game.human);
  receive(state, { force: true });
  S.stream = net.follow(game.id, (st, at) => receive(st, { receivedAt: at }), setLink);
}

async function resumeSaved() {
  let id = null;
  try {
    id = localStorage.getItem(GAME_KEY);
  } catch {
    id = null;
  }
  if (!id) return false;
  const res = await net.getJson(`/api/games/${encodeURIComponent(id)}`);
  if (res.ok && res.data?.game) {
    loadGame(res.data);
    return true;
  }
  S.note = res.status === 404 ? 'Your last game is no longer on the server (it may have restarted).' : '';
  return false;
}

// ------------------------------------------------------------------ settings

function applySettings() {
  const root = document.documentElement;
  root.dataset.appearance = settings.appearance;
  if (settings.pieces === 'classic' && S.config && !S.config.classic_pieces) set('pieces', 'bold');
  install(settings.pieces);
  for (const cls of [...document.body.classList]) if (cls.startsWith('pieces-') || cls.startsWith('theme-')) document.body.classList.remove(cls);
  document.body.classList.add(`pieces-${settings.pieces}`, `theme-${settings.theme}`);
  boardEl.classList.toggle('no-coords', !settings.coords);
  const analysisAvailable = !!(S.config && S.config.analysis);
  const showBar = barOn() || S.reviewing; // forced on while reviewing
  document.body.classList.toggle('with-evalbar', showBar);
  $('evalbar').hidden = !showBar;
  $('eval-toggle').hidden = !analysisAvailable;
  $('eval-toggle').setAttribute('aria-pressed', String(settings.evalBar));
  $('set-evalbar').closest('label').hidden = !analysisAvailable;
  if (analysisAvailable) $('eval-toggle').title = `Evaluation bar: ${S.config.analysis}. Press E to show or hide it.`;
  board.setSpeed(settings.animation);
  const muteBtn = $('mute');
  muteBtn.setAttribute('aria-pressed', String(settings.muted));
  muteBtn.classList.toggle('muted', settings.muted);
  muteBtn.setAttribute('aria-label', settings.muted ? 'Turn sounds on' : 'Mute sounds');
  ui.drawPerf();
}

let syncSettings = () => {};
onChange((key) => {
  applySettings();
  syncSettings();
  renderMarks();
  if (key === 'evalBar') renderPanels(); // shows or hides the bar and tells the server
});

// ------------------------------------------------------------------ wiring

attachInput(board, {
  userGesture: () => sound.unlock(),
  stamp: () => S.version * 32 + S.queue.length * 2 + (S.pending ? 1 : 0),
  reviewing: () => S.viewPly !== null,
  toLive: () => view(null),
  promotionOpen: () => !!S.closePromo,
  selected: () => S.selected,
  select,
  pickable,
  targets,
  attempt,
  cancel,
  dragging: (sq) => { S.dragFrom = sq; },
  clearDrawings: () => {
    if (S.arrows.length || S.circles.length) {
      S.arrows = [];
      S.circles = [];
      renderMarks();
    }
  },
  toggleDrawing: (from, to) => {
    if (from === to) {
      const i = S.circles.indexOf(from);
      if (i >= 0) S.circles.splice(i, 1);
      else S.circles.push(from);
    } else {
      const i = S.arrows.findIndex(([a, b]) => a === from && b === to);
      if (i >= 0) S.arrows.splice(i, 1);
      else S.arrows.push([from, to]);
    }
    renderMarks();
  },
  defaultCursor: () => (human() === 'white' ? 12 : 52),
  setCursor: (sq) => {
    S.cursor = sq;
    if (sq >= 0) announce(board.describe(sq, S.viewPly === null ? liveFen() : historyFen(S.viewPly)));
    renderMarks();
  },
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const tag = e.target.tagName;
  if (e.key === 'Escape') {
    if (cancel()) e.preventDefault();
    else if (S.reviewing) {
      e.preventDefault();
      exitReview();
    }
    return;
  }
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || $('settings').open || $('styles').open) return;
  const at = S.viewPly === null ? (S.game ? S.game.history.length + (S.pending ? 1 : 0) : 0) : S.viewPly;
  const keys = {
    Backspace: () => undoLastPremove(),
    ArrowLeft: () => view(at - 1),
    ArrowRight: () => view(at + 1),
    ArrowUp: () => view(0),
    Home: () => view(0),
    ArrowDown: () => view(null),
    End: () => view(null),
    f: flip,
    F: flip,
    m: () => set('muted', !settings.muted),
    e: () => set('evalBar', !settings.evalBar),
    E: () => set('evalBar', !settings.evalBar),
    M: () => set('muted', !settings.muted),
  };
  const fn = keys[e.key];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

$('nav-first').addEventListener('click', () => view(0));
$('nav-prev').addEventListener('click', () => view((S.viewPly ?? S.game.history.length + (S.pending ? 1 : 0)) - 1));
$('nav-next').addEventListener('click', () => view((S.viewPly ?? Infinity) + 1));
$('nav-last').addEventListener('click', () => view(null));
$('flip').addEventListener('click', flip);
$('eval-toggle').addEventListener('click', () => set('evalBar', !settings.evalBar));
$('takeback').addEventListener('click', takeback);
$('pm-last').addEventListener('click', undoLastPremove);
$('pm-clear').addEventListener('click', () => clearQueue());
$('resign').addEventListener('click', resign);
$('mute').addEventListener('click', () => { sound.unlock(); set('muted', !settings.muted); });

const chosenColor = () => $('color').querySelector('[aria-checked=true]')?.dataset.color || 'white';
$('color').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-color]');
  if (!btn) return;
  for (const b of $('color').querySelectorAll('[data-color]')) b.setAttribute('aria-checked', String(b === btn));
  set('color', btn.dataset.color);
  if (!S.game) {
    board.setOrientation(btn.dataset.color === 'black' ? 'black' : 'white');
    render({ animate: false });
  }
});
$('color').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const items = [...$('color').querySelectorAll('[data-color]')];
  const i = items.findIndex((b) => b.getAttribute('aria-checked') === 'true');
  const next = items[(i + (e.key === 'ArrowLeft' ? 2 : 1)) % 3];
  next.click();
  next.focus();
});
$('preset').addEventListener('change', () => { set('preset', $('preset').value); drawBotAbout(); renderPanels(); });
$('start').addEventListener('click', () => startGame(chosenColor(), $('preset').value));
$('banner-new').addEventListener('click', () => {
  S.bannerClosed = true;
  startGame(chosenColor(), $('preset').value);
});
$('banner-rematch').addEventListener('click', () => {
  S.bannerClosed = true;
  const clock = S.game && S.game.clock;
  startGame(human() === 'white' ? 'black' : 'white', S.game ? S.game.preset : $('preset').value,
    clock ? { base_ms: clock.base_ms, inc_ms: clock.inc_ms } : chosenTime()); // a rematch keeps the time control
});
$('banner-close').addEventListener('click', startReview);
$('review-exit').addEventListener('click', exitReview);
$('review-rematch').addEventListener('click', () => $('banner-rematch').click());
$('review-new').addEventListener('click', () => $('banner-new').click());

$('typed').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('typed-move');
  const text = input.value.trim();
  if (!text || !S.game) return;
  sound.unlock();
  const clean = (s) => s.replace(/[+#!?]/g, '').replace(/0/g, 'O');
  if (myTurn()) {
    const all = S.game.legal;
    let entry = all.find((m) => m.uci === text.toLowerCase())
      || all.find((m) => clean(m.san) === clean(text));
    if (!entry) {
      const loose = all.filter((m) => clean(m.san).toLowerCase() === clean(text).toLowerCase());
      if (loose.length === 1) entry = loose[0];
    }
    if (entry && entry.promotion && !/[=qrbn]/i.test(text.slice(-1)) && text.length < 5 && !settings.autoQueen) {
      entry = all.find((m) => m.from === entry.from && m.to === entry.to && m.promotion === 'q');
    }
    if (entry) {
      input.value = '';
      commit(entry, false, e.timeStamp, 'typed');
      return;
    }
  } else if (premoveTime()) {
    const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(text.toLowerCase());
    if (m && targets(sqIndex(m[1])).has(sqIndex(m[2]))) {
      input.value = '';
      setPremove(sqIndex(m[1]), sqIndex(m[2]), false);
      return;
    }
  }
  S.note = `"${text}" is not a move you can make now.`;
  sound.play('illegal');
  renderPanels();
});

window.addEventListener('storage', async (e) => {
  if (e.key !== GAME_KEY || !e.newValue || (S.game && e.newValue === S.game.id)) return;
  const res = await net.getJson(`/api/games/${encodeURIComponent(e.newValue)}`);
  if (res.ok && res.data?.game) loadGame(res.data); // another tab started a game: follow it
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.stream) S.stream.poke();
});
window.addEventListener('online', () => S.stream && S.stream.poke());

let perfFrame = 0;
perf.onUpdate(() => {
  if (!settings.showPerf) return; // the panel is hidden: nothing to draw
  if (!perfFrame) perfFrame = requestAnimationFrame(() => { perfFrame = 0; ui.drawPerf(); });
});

// ------------------------------------------------------------------ start

async function init() {
  applySettings();
  board.setOrientation(settings.color === 'black' ? 'black' : 'white');
  render({ animate: false });
  const res = await net.getJson('/api/config');
  if (!res.ok || !res.data) {
    ui.drawStatus('The server cannot be reached.', 'Start it with: uv run python scripts/serve2.py', 'bad');
    setTimeout(init, 2000);
    return;
  }
  S.config = res.data;
  const presetSelect = $('preset');
  presetSelect.innerHTML = '';
  // Lowest level first; an opponent given with --player keeps its place.
  const listed = [...S.config.presets].sort((a, b) => (a.level || 0) - (b.level || 0));
  for (const p of listed) {
    const option = new Option(botTitle(p), p.id);
    if (p.details) option.title = p.details;
    presetSelect.add(option);
  }
  // A browser that stored an opponent from before the ladder gets the level it became.
  const stored = (S.config.aliases || {})[settings.preset] || settings.preset;
  presetSelect.value = S.config.presets.some((p) => p.id === stored) ? stored : S.config.default_preset;
  if (presetSelect.value !== settings.preset) set('preset', presetSelect.value);
  drawBotAbout();
  for (const b of $('color').querySelectorAll('[data-color]')) b.setAttribute('aria-checked', String(b.dataset.color === settings.color));
  syncSettings = ui.setupSettings(S.config.classic_pieces);
  setupTimeControls();
  $('start').disabled = false; // usable once the opponents are known
  $('banner-close').hidden = !S.config.review;
  applySettings();
  const resumed = await resumeSaved();
  if (!resumed) render({ animate: false });
}

init();
