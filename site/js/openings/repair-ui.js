// Opening repair on the openings page (#324): the positions where the player's openings go wrong, a drill for each
// (walk the line from the start, then find the better move), a free board with the engine afterwards, and
// "Walk me through it" with the coach. The finding is in repair.js, the engine in repair-engine.js,
// the queue in repetition.js; this file is the DOM and the board.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { spellLine, parseUci } from '../replay/session.js';
import { findRepairs, spotFor, walkOf, sameMove, prepareSteps, pathText, MIN_FAMILY_GAMES, MIN_REPEATS } from './repair.js';
import { analyseSpot, povText, judgeMove, plainReason } from './repair-engine.js';
import { chanceOf, standing, bothWords, compareMoves, capital } from '../report/words.js';
import { WordBar } from './wordbar.js';
import { createExplore } from './explore.js';
import { createPrepare, speech } from './prepare.js';
import { NODES } from './lines.js';
import { addressOf } from './views.js';
import { dayNumber, load, save, review, queue, isDue, dueCount, whenText, itemOf } from './repetition.js';

const START = new Chess().fen();
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const COLOR = { white: 'White', black: 'Black' };
const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
const CROSS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/**
 * @param {object} ctx
 * @param {object} ctx.rep           buildRepertoire()'s result
 * @param {Array}  ctx.savedGaps     the stored report's positions, for the saved reasons
 * @param {boolean} ctx.sample       the games are made-up samples
 * @param {() => Promise<object|null>} ctx.getEngine
 * @param {() => boolean} ctx.reduced
 * @param {Storage|null} ctx.storage
 * @param {(id: string|null) => void} ctx.onAddress   told when the repair on show changes (the page updates the address)
 * @param {(id: string) => void} ctx.onRepertoire  "See this opening": the page shows it in the other view
 */
export function mountRepair(ctx) {
  const $ = (s) => document.querySelector(s);
  const { rep, getEngine, reduced, storage } = ctx;
  const spots = findRepairs(rep);
  for (const s of spots) {
    const hit = ctx.savedGaps.find((p) => p.record.fen === s.fen && p.record.move === s.played);
    s.saved.reason = hit && hit.gap ? plainReason(hit.gap.reason, hit.record) : null;
  }
  const familyOf = (spot) => rep[spot.color].families.find((f) => f.id === spot.id);
  const today = () => dayNumber();
  let memory = load(storage);

  const root = $('#repair-view');
  const panel = $('#rp-panel');
  panel.innerHTML = '<div id="rp-main" class="rp-main"></div><div id="rp-free" class="rp-section" hidden></div><div id="rp-prep" class="rp-section" hidden></div>';
  const main = $('#rp-main');
  const bar = new WordBar($('#rp-bar'));
  let board = null;
  let marks = null;
  let explore = null;
  let prepare = null;
  let spot = null;
  let mode = 'list'; // list | overview | drill | free | prepare
  let D = null; // the drill
  let ana = new Map(); // spot id -> promise of the engine's view
  let timers = [];
  let epoch = 0;

  // ------------------------------------------------------------ the board, made when first needed

  function ensureBoard() {
    if (board) return;
    board = new Board($('#rp-board'), { orientation: 'white', movableColor: 'none', stepKeys: () => mode === 'free' || mode === 'prepare', onMove: (m, info) => onBoardMove(m, info) });
    marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
    explore = createExplore({ board, marks, bar, host: $('#rp-free'), getEngine, reduced });
    prepare = createPrepare({
      board, marks, host: $('#rp-prep'), reduced,
      onAct: (act, step) => {
        if (act === 'drill') startDrill();
        else if (act === 'done') overview();
        else if (act === 'explore') startFree({ fen: step.explore });
      },
    });
  }

  const later = (fn, ms) => { const t = setTimeout(fn, reduced() ? Math.min(ms, 0) : ms); timers.push(t); return t; };
  const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };

  /** Leave whatever mode is on: nothing carries over to the next. */
  function reset() {
    epoch += 1;
    clearTimers();
    D = null;
    if (explore) explore.stop();
    if (prepare) prepare.stop();
    if (board) { board.setMovableColor('none'); marks.clear({ fade: false }); }
    removeBadge();
  }

  // ------------------------------------------------------------ the engine's view of a position

  const savedView = (s) => ({
    state: 'saved', best: s.best, line: s.saved.bestLine.length ? s.saved.bestLine : [s.best], reason: s.saved.reason, weak: false, same: false,
    accept: [s.best], bestText: s.saved.bestPawns === null ? null : povText(s.saved.bestPawns * 100, null),
    playedText: s.saved.playedPawns === null ? null : povText(s.saved.playedPawns * 100, null),
    bestPawns: s.saved.bestPawns, playedPawns: s.saved.playedPawns,
  });

  function view(s) {
    if (!ana.has(s.id)) {
      ana.set(s.id, (async () => {
        let engine = null;
        try { engine = await getEngine(); } catch { engine = null; }
        if (!engine) return savedView(s);
        try {
          const r = await analyseSpot(engine, s, { nodes: NODES });
          if (!r) return savedView(s);
          const pawns = (x) => (x.mate !== null && x.mate !== undefined ? null : x.cp / 100);
          return { ...r, state: 'ready', bestText: povText(r.bestScore.cp, r.bestScore.mate), playedText: povText(r.playedScore.cp, r.playedScore.mate), bestPawns: pawns(r.bestScore), playedPawns: pawns(r.playedScore) };
        } catch {
          return { ...savedView(s), state: 'failed' };
        }
      })());
    }
    return ana.get(s.id);
  }

  // ------------------------------------------------------------ the list

  const href = (id) => location.pathname + addressOf(location.search, { view: 'repair', id });

  function renderList() {
    const keys = spots.map((s) => s.key);
    const due = dueCount(keys, memory, today());
    const lead = $('#rp-lead');
    const badge = $('#repair-count');
    if (!spots.length) {
      lead.textContent = 'No opening goes wrong twice at the same move yet.';
      badge.hidden = true;
      $('#rp-list').innerHTML = '';
      return;
    }
    lead.textContent = `${plural(spots.length, 'opening')} where your games leave a good line early. ${ctx.sample ? 'These come from sample games. ' : ''}${due ? `${plural(due, 'position')} to drill today.` : 'Nothing is due today; you can drill any of them.'}`;
    badge.hidden = !due;
    badge.textContent = String(due);
    $('#rp-list').innerHTML = `<ul class="op-list">${spots.map((s, i) => {
      const item = memory.items[s.key];
      const tags = (isDue(memory, s.key, today()) ? `<span class="tag tag--accent">${item ? 'Due today' : 'New'}</span>` : '') + (i === 0 ? '<span class="tag tag--danger">Costs you most</span>' : '');
      const meta = [`move ${s.moveNumber}: ${s.playedSan} instead of ${s.bestSan}`, `${s.repeated ? `${s.count} of ${plural(s.games, 'game')}` : `seen in 1 of ${plural(s.games, 'game')}`}`, s.score === null ? null : `scored ${pct(s.score)}`].filter(Boolean).join(' \u00b7 ');
      return `<li><a class="op-row" href="${href(s.id)}" data-id="${esc(s.id)}" aria-current="${spot === s}">
        <span class="op-name">${esc(s.openingName)}</span><span class="op-eco t-mono">${esc(s.eco)}</span>
        <span class="op-tags">${tags}</span><span class="op-meta t-mono">${esc(meta)}</span></a></li>`;
    }).join('')}</ul>`;
  }

  // ------------------------------------------------------------ the board helpers

  function removeBadge() { document.querySelectorAll('.rp-badge').forEach((b) => b.remove()); }

  /** A tick or cross in the corner of the square a move went to, like the puzzle page's verdict. */
  function badge(square, ok) {
    removeBadge();
    const f = square.charCodeAt(0) - 97;
    const r = Number(square[1]) - 1;
    const flipped = board.orientation === 'black';
    const x = flipped ? 7 - f : f;
    const y = flipped ? r : 7 - r;
    const b = document.createElement('span');
    b.className = `rp-badge ${ok ? 'is-ok' : 'is-bad'}`;
    b.style.left = `${(x + 1) * 12.5}%`;
    b.style.top = `${y * 12.5}%`;
    b.innerHTML = ok ? TICK : CROSS;
    board.el.append(b);
  }

  const caption = (t) => { $('#rp-caption').textContent = t; };
  const say = (t, kind = '') => { const el = $('#rp-status'); if (el) { el.textContent = t; el.className = `op-status${kind === 'bad' ? ' is-bad' : kind === 'good' ? ' is-good' : ''}`; } };

  function showSpot({ arrows = true, animate = false } = {}) {
    board.setOrientation(spot.color);
    const p = spot.path.length ? parseUci(spot.path[spot.path.length - 1]) : null;
    board.setPosition(spot.fen, { animate: animate && !reduced(), lastMove: p ? [p.from, p.to] : null });
    marks.clear({ fade: false });
    if (arrows) {
      const a = [parseUci(spot.played)];
      marks.set([{ from: a[0].from, to: a[0].to, color: 'red' }, ...(spot.best !== spot.played ? [{ from: parseUci(spot.best).from, to: parseUci(spot.best).to, color: 'green' }] : [])]);
    }
  }

  // ------------------------------------------------------------ the two moves in words

  /** The usual move and the better one: what each leaves you with, in words, and the numbers for the "?". */
  function verdictOf(a) {
    const chance = (text, pawns) => (/^mate(d)? /.test(text || '') ? (text.startsWith('mated') ? 0 : 1) : pawns === null || pawns === undefined ? null : chanceOf({ cp: pawns * 100 }));
    const played = chance(a.playedText, a.playedPawns);
    const best = chance(a.bestText, a.bestPawns);
    const word = (e, text) => (e === null ? '\u2014' : /^mate/.test(text || '') ? capital(text) : capital(standing(e)));
    const shared = played !== null && best !== null && standing(played) === standing(best) ? standing(best) : null;
    return { played: word(played, a.playedText), best: word(best, a.bestText), shared, chances: played === null || best === null ? null : { played, best } };
  }

  const numbersHelp = (a, betterSan) => `<details class="help"><summary aria-label="The engine's numbers" title="The engine's numbers">?</summary><div class="help-body"><p>In pawns, from ${COLOR[spot.color]}'s side (yours): ${esc(betterSan)} ${esc(a.bestText || '\u2014')}, ${esc(spot.playedSan)} ${esc(a.playedText || '\u2014')}.</p><p>${a.state === 'ready' ? `Searched in your browser at ${NODES.toLocaleString('en-US')} nodes.` : 'From the analysis saved with your games. The engine is not available here.'}</p></div></details>`;

  // ------------------------------------------------------------ overview

  function figures(s) {
    return `<dl class="op-figures">
      <div class="op-figure"><dt>Games</dt><dd class="t-mono">${s.games}</dd><small>${s.scored ? `${s.wins} won, ${s.draws} drawn, ${s.losses} lost` : 'no results'}</small></div>
      <div class="op-figure"><dt>Score</dt><dd class="t-mono">${s.score === null ? '\u2014' : pct(s.score)}</dd><small>${s.scored ? `${plural(s.scored, 'game')} with a result` : 'unfinished games'}</small></div>
      <div class="op-figure"><dt>Went wrong here</dt><dd class="t-mono">${s.count}</dd><small>${s.repeated ? `of ${plural(s.games, 'game')}, at move ${s.moveNumber}` : `seen once, at move ${s.moveNumber}`}</small></div></dl>`;
  }

  function compareHtml(a) {
    const s = spot;
    if (!a) return '<p class="op-status op-working" role="status">The engine is looking at this position.</p>';
    const betterSan = a.best ? (spellLine(s.fen, [a.best])[0]?.san || s.bestSan) : s.bestSan;
    const v = verdictOf(a);
    const rows = a.same
      ? `<p class="op-text">The engine agrees with <span class="t-mono">${esc(s.playedSan)}</span> on a second look, so treat the earlier flag with care.</p>`
      : `<p class="op-text rp-verdict">You usually play <span class="t-mono">${esc(s.playedSan)}</span> here; better is <span class="t-mono">${esc(betterSan)}</span>.</p>
        <dl class="rp-evals">
          <div><dt><span class="t-mono">${esc(s.playedSan)}</span> <small>you play</small></dt><dd class="is-bad">${esc(v.played)}</dd></div>
          <div><dt><span class="t-mono">${esc(betterSan)}</span> <small>engine's choice</small></dt><dd class="is-good">${esc(v.best)}</dd></div></dl>
        <div class="has-help"><p class="op-status t-caption">Where each move leaves you.</p>${numbersHelp(a, betterSan)}</div>
        ${!a.weak && v.shared ? `<p class="op-text">${esc(bothWords(v.shared, betterSan))}</p>` : ''}
        ${a.state === 'ready' ? '' : '<p class="op-status t-caption">From the analysis saved with your games. The engine is not available here.</p>'}`;
    const weak = !a.same && a.weak ? `<p class="op-text op-reason">The search here finds little or no difference between <span class="t-mono">${esc(s.playedSan)}</span> and <span class="t-mono">${esc(betterSan)}</span>, so treat the earlier flag with care.</p>` : '';
    return `${rows}${weak}${a.reason ? `<p class="op-text op-reason">${esc(a.reason)}</p>` : ''}`;
  }

  async function overview() {
    ensureBoard();
    reset();
    mode = 'overview';
    const mine = epoch;
    showSpot();
    bar.setVisible(false);
    $('#rp-free').hidden = true;
    $('#rp-prep').hidden = true;
    const item = memory.items[spot.key];
    const dueText = item ? (isDue(memory, spot.key, today()) ? 'Due today.' : `Next drill ${whenText(memory, spot.key, today())}.`) : 'Not drilled yet.';
    const draw = (a) => {
      main.innerHTML = `<div><p class="t-overline op-over">${COLOR[spot.color]} \u00b7 <span class="t-mono">${esc(spot.eco)}</span></p>
        <h2 class="op-name-h">${esc(spot.openingName)}</h2></div>
        ${figures(spot)}
        <section class="op-sec"><h3 class="op-h3">At move ${spot.moveNumber}</h3>
          <p class="op-text">Your usual moves lead here: <span class="t-mono">${esc(pathText(spot))}</span>. ${esc(dueText)}</p>
          <div id="rp-compare">${compareHtml(a)}</div></section>
        <div class="op-actions">
          <button type="button" class="btn btn--primary" data-r="drill">Drill this position</button>
          <button type="button" class="btn" data-r="prepare">Walk me through it</button>
          <button type="button" class="btn" data-r="free">Explore with the engine</button></div>
        <p class="op-text"><a class="rp-link" href="openings.html#${esc(spot.id)}" data-r="repertoire">See your games in this opening</a></p>`;
    };
    draw(null);
    caption(`Move ${spot.moveNumber}: you usually play ${spot.playedSan} (red); better is ${spot.bestSan} (green).`);
    const a = await view(spot);
    if (mine !== epoch) return;
    draw(a);
    if (a.best && a.best !== spot.best) {
      const p = parseUci(spot.played);
      const b = parseUci(a.best);
      marks.set([{ from: p.from, to: p.to, color: 'red' }, { from: b.from, to: b.to, color: 'green' }]);
      caption(`Move ${spot.moveNumber}: you usually play ${spot.playedSan} (red); better is ${spellLine(spot.fen, [a.best])[0]?.san || a.best} (green).`);
    }
  }

  // ------------------------------------------------------------ the drill

  function drillHtml() {
    const total = D.walk.filter((s) => s.mine).length;
    const stage = D.fix ? 'fix' : 'walk';
    const found = D.walk.slice(0, D.i).filter((s) => s.mine).length;
    return `<div class="rp-drill">
      <p class="t-overline op-over">${COLOR[spot.color]} \u00b7 ${esc(spot.openingName)}</p>
      <h2 class="op-name-h">${stage === 'fix' ? 'Find the better move' : 'Play your line'}</h2>
      <p class="op-text" id="rp-text">${stage === 'fix' ? 'This is where your games leave a good line. Move a piece on the board.' : `Play your usual moves: move ${Math.min(found + 1, total)} of ${total}. The other side answers as it usually does in your games.`}</p>
      <p class="op-status" id="rp-status" role="status"></p>
      <div class="op-actions">
        <button type="button" class="btn" data-r="hint">Hint</button>
        ${stage === 'fix' ? '<button type="button" class="btn" data-r="show">Show me</button>' : '<button type="button" class="btn" data-r="skip">Skip to the position</button>'}
        <button type="button" class="btn btn--ghost" data-r="stop">Stop</button></div>
      <p class="op-keys t-caption">Keys: <kbd>Esc</kbd> stops the drill.</p></div>`;
  }

  async function startDrill() {
    ensureBoard();
    reset();
    mode = 'drill';
    $('#rp-free').hidden = true;
    $('#rp-prep').hidden = true;
    bar.setVisible(false);
    D = { walk: walkOf(spot), i: 0, fix: false, mistakes: 0, shown: false, hints: 0, busy: false, token: epoch };
    board.setOrientation(spot.color);
    board.setPosition(START, { animate: false });
    main.innerHTML = drillHtml();
    caption('Drill: play your line, then find the better move.');
    view(spot); // start the engine's look now, so the answer is ready when it is needed
    advance();
    main.querySelector('[data-r=hint]')?.focus({ preventScroll: true });
  }

  function advance() {
    if (!D) return;
    if (D.i >= D.walk.length) return askFix();
    const step = D.walk[D.i];
    if (step.mine) {
      board.setMovableColor(spot.color);
      D.busy = false;
      return;
    }
    board.setMovableColor('none');
    D.busy = true;
    const mine = D;
    later(() => {
      if (D !== mine) return;
      board.move(step.from, step.to, step.uci.length > 4 ? step.uci[4] : undefined);
      D.i += 1;
      advance();
    }, 420);
  }

  function askFix() {
    D.fix = true;
    D.hints = 0;
    D.busy = false;
    main.innerHTML = drillHtml();
    marks.clear({ fade: false });
    board.setMovableColor(spot.color);
    caption(`Move ${spot.moveNumber}: find the better move.`);
    main.querySelector('[data-r=hint]')?.focus({ preventScroll: true });
  }

  async function onDrillMove(m) {
    if (!D || D.busy) return;
    const uci = m.from + m.to + (m.promotion || '');
    D.busy = true;
    board.setMovableColor('none');
    marks.clear({ fade: false });
    const mine = D;
    if (!D.fix) {
      const want = D.walk[D.i];
      if (sameMove(uci, want.uci)) {
        D.i += 1;
        D.hints = 0;
        removeBadge();
        say('');
        advance();
        return;
      }
      badge(m.to, false);
      say('This drill follows the line you usually play, so that move does not fit here. Try your usual move, or ask for a hint.', 'bad');
      later(() => { if (D !== mine) return; board.undo(); removeBadge(); board.setMovableColor(spot.color); D.busy = false; }, 650);
      return;
    }
    const a = await view(spot);
    if (D !== mine) return;
    let judged = { ok: a.accept.some((u) => sameMove(u, uci)), also: false };
    if (judged.ok) judged.also = !sameMove(uci, a.best || spot.best);
    else {
      let engine = null;
      try { engine = await getEngine(); } catch { engine = null; }
      try { judged = await judgeMove(engine, spot, a, uci); } catch { judged = { ok: false, also: false }; }
      if (D !== mine) return;
    }
    if (judged.ok) {
      badge(m.to, true);
      finishDrill({ move: m, answer: uci, also: judged.also });
      return;
    }
    D.mistakes += 1;
    badge(m.to, false);
    say(uci === spot.played ? 'That is the move you usually play here. Look for another.' : D.mistakes === 1 ? 'Not that one. Take another look.' : 'Still not it. A hint is one tap away.', 'bad');
    later(() => { if (D !== mine) return; board.undo(); removeBadge(); board.setMovableColor(spot.color); D.busy = false; }, 650);
  }

  async function onHint() {
    if (!D || D.busy) return;
    if (!D.fix) {
      const want = D.walk[D.i];
      const piece = NAMES[new Chess(board.fen()).get(want.from)?.type] || 'piece';
      D.hints = Math.min(2, D.hints + 1);
      if (D.hints === 1) { marks.set([{ square: want.from, color: 'amber' }]); say(`Look at your ${piece} on ${want.from}.`); }
      else { marks.set([{ from: want.from, to: want.to, color: 'amber' }]); say(`Move it to ${want.to}.`); }
      return;
    }
    const a = await view(spot);
    if (!D) return;
    const want = parseUci(a.accept[0] || spot.best);
    const piece = NAMES[new Chess(spot.fen).get(want.from)?.type] || 'piece';
    D.hints = Math.min(2, D.hints + 1);
    D.usedHint = true;
    if (D.hints === 1) { marks.set([{ square: want.from, color: 'amber' }]); say(`Look at your ${piece} on ${want.from}.`); }
    else { marks.set([{ from: want.from, to: want.to, color: 'amber' }]); say(`Move it to ${want.to}.`); }
  }

  function skipWalk() {
    if (!D || D.fix) return;
    clearTimers();
    board.setPosition(spot.fen, { animate: false, lastMove: null });
    D.i = D.walk.length;
    D.busy = false;
    askFix();
  }

  async function showMe() {
    if (!D || !D.fix || D.busy) return;
    D.busy = true;
    D.shown = true;
    const a = await view(spot);
    if (!D) return;
    const want = parseUci(a.accept[0] || spot.best);
    marks.clear({ fade: false });
    const m = board.move(want.from, want.to, want.promotion);
    finishDrill({ move: m, answer: m.from + m.to + (m.promotion || ''), shown: true });
  }

  /** The found move against the usual one, in one sentence; nothing when they are the same move. */
  function resultLine(a, bestSan) {
    const v = verdictOf(a);
    if (!v.chances) return '';
    return compareMoves({ ...v.chances, same: a.same, weak: a.weak }, bestSan)
      ?? `With ${bestSan}: ${v.best.toLowerCase()}. With ${spot.playedSan}: ${v.played.toLowerCase()}.`;
  }

  /** The better move is on the board (found, or shown): record it, say why, and open the free board. */
  async function finishDrill({ move, answer, shown = false, also = false }) {
    const mine = D;
    const hinted = Boolean(D.usedHint);
    const D0miss = D.mistakes;
    const first = !shown && D.mistakes === 0 && !hinted;
    memory = review(memory, spot.key, first, today());
    save(storage, memory);
    renderList();
    const lastMove = spot.path.length ? (() => { const p = parseUci(spot.path[spot.path.length - 1]); return [p.from, p.to]; })() : null;
    D = null;
    mode = 'free';
    board.setMovableColor('none');
    const a = await view(spot);
    if (mine.token !== epoch) return;
    const san = move.san;
    const bestSan = a.best ? (spellLine(spot.fen, [a.best])[0]?.san || spot.bestSan) : spot.bestSan;
    const next = queue(spots.map((s) => s.key), memory, today(), { after: spot.key }).map((k) => spots.find((s) => s.key === k))[0];
    const others = spots.length > 1 && next && next !== spot;
    main.innerHTML = `<div class="rp-result ${shown ? 'is-shown' : first ? 'is-right' : 'is-late'}">
      <p class="t-overline op-over">${COLOR[spot.color]} \u00b7 ${esc(spot.openingName)}</p>
      <h2 class="op-name-h rp-verdict-h">${shown ? `The move is ${esc(san)}` : first ? `Yes: ${esc(san)}` : `Found it: ${esc(san)}`}</h2>
      <p class="op-text">${shown ? 'Shown, so it comes back later today.' : first ? `First time right. Next drill ${esc(whenText(memory, spot.key, today()))}.` : `${hinted && D0miss === 0 ? 'Found with a hint' : 'Found after a miss'}, so it comes back later today.`}</p>
      ${also && !shown ? `<p class="op-text">Also good: the engine slightly prefers <span class="t-mono">${esc(bestSan)}</span>.</p>` : ''}
      ${a.reason ? `<p class="op-text op-reason">${esc(a.reason)}</p>` : ''}
      ${a.bestText && resultLine(a, bestSan) ? `<div class="has-help"><p class="op-text">${esc(resultLine(a, bestSan))}</p>${numbersHelp(a, bestSan)}</div>` : ''}
      <div class="op-actions">
        ${others ? `<button type="button" class="btn btn--primary" data-r="next" data-id="${esc(next.id)}">Next position</button>` : '<button type="button" class="btn btn--primary" data-r="drill">Drill it again</button>'}
        ${others ? '<button type="button" class="btn" data-r="drill">Drill it again</button>' : ''}
        <button type="button" class="btn" data-r="prepare">Walk me through it</button>
        <button type="button" class="btn btn--ghost" data-r="overview">Back to the overview</button></div></div>`;
    const afterFen = board.fen();
    explore.start(spot.fen, { then: { uci: answer, san, fen: afterFen }, lastMove });
    marks.clear({ fade: false });
    caption(`Free board: move the pieces for either side. The bar and the lines follow.`);
    main.querySelector('[data-r=next], [data-r=drill]')?.focus({ preventScroll: true });
  }

  function stopDrill() {
    overview();
    main.querySelector('[data-r=drill]')?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ the free board and prepare

  function startFree({ fen }) {
    ensureBoard();
    reset();
    mode = 'free';
    board.setOrientation(spot.color);
    board.setPosition(fen, { animate: false });
    main.innerHTML = `<div><p class="t-overline op-over">${COLOR[spot.color]} \u00b7 ${esc(spot.openingName)}</p>
      <h2 class="op-name-h">Explore with the engine</h2></div>
      <div class="op-actions"><button type="button" class="btn btn--primary" data-r="drill">Drill this position</button>
        <button type="button" class="btn" data-r="prepare">Walk me through it</button>
        <button type="button" class="btn btn--ghost" data-r="overview">Back to the overview</button></div>`;
    explore.start(fen, {});
    caption('Free board: move the pieces for either side. The bar and the lines follow.');
  }

  async function startPrepare() {
    ensureBoard();
    reset();
    mode = 'prepare';
    const mine = epoch;
    bar.setVisible(false);
    $('#rp-free').hidden = true;
    board.setOrientation(spot.color);
    main.innerHTML = `<div><p class="t-overline op-over">${COLOR[spot.color]} \u00b7 ${esc(spot.openingName)}</p>
      <h2 class="op-name-h">The repaired line</h2></div>
      <p class="op-status op-working" role="status">The engine is looking at the position.</p>`;
    const a = await view(spot);
    if (mine !== epoch) return;
    const steps = prepareSteps(spot, familyOf(spot), a && a.state !== 'failed' ? { best: a.best, line: a.line, reason: a.reason, bestPawns: a.bestPawns, playedPawns: a.playedPawns } : null);
    main.innerHTML = `<div><p class="t-overline op-over">${COLOR[spot.color]} \u00b7 ${esc(spot.openingName)}</p>
      <h2 class="op-name-h">The repaired line</h2></div>`;
    caption('The repaired line, then where the other side may leave it.');
    prepare.start(steps);
  }

  // ------------------------------------------------------------ opening a repair

  /** The opening family an address names (its id, or the id of one of its variations), or null. */
  function familyNamed(id) {
    for (const color of ['white', 'black']) {
      const f = rep[color].families.find((x) => x.id === id || id.startsWith(`${x.id}--`));
      if (f) return { name: f.name, color, games: f.games };
    }
    return null;
  }

  function setNote(text) {
    let n = $('#rp-note');
    if (!n) {
      n = document.createElement('p');
      n.id = 'rp-note';
      n.className = 'op-status';
      n.setAttribute('role', 'status');
      $('#rp-lead').after(n);
    }
    n.textContent = text || '';
    n.hidden = !text;
  }

  function open(id, { focus = false } = {}) {
    // Only a bare ?repair opens the opening that costs most; an address that matches nothing says so and stays.
    const s = id ? spotFor(spots, id) : (spots[0] || null);
    root.hidden = false;
    spot = s;
    setNote('');
    renderList();
    if (!s && id) {
      const fam = familyNamed(id);
      ensureBoard();
      reset();
      mode = 'list';
      const why = fam
        ? `Not enough games yet to repair ${fam.name} as ${COLOR[fam.color]}: it needs ${MIN_FAMILY_GAMES} games in the opening, with ${MIN_REPEATS} of them going wrong at the same move.${fam.games < MIN_FAMILY_GAMES ? ` You have ${plural(fam.games, 'game')} in it.` : ''}`
        : 'There is no opening to repair at this address. Pick one from the list.';
      setNote(why);
      main.innerHTML = `<p class="op-text">${esc(why)}</p>`;
      board.setPosition(START, { animate: false });
      caption('');
      return null;
    }
    if (!s) {
      ensureBoard();
      reset();
      mode = 'list';
      main.innerHTML = `<p class="op-text">When an opening you have played ${MIN_FAMILY_GAMES} times goes wrong at the same move in ${MIN_REPEATS} games, it shows up here with a drill to fix it.</p>
        <div class="op-actions"><a class="btn btn--primary" href="${location.pathname + addressOf(location.search, { view: 'repertoire' })}" data-r="repertoire">Look through your openings</a></div>`;
      board.setPosition(START, { animate: false });
      caption('');
      return null;
    }
    ctx.onAddress(s.id);
    overview();
    if (focus) {
      const d = $('#rp-detail');
      if (matchMedia('(max-width: 1080px)').matches) d.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
      d.focus({ preventScroll: true });
    }
    return s;
  }

  function hide() {
    if (board) reset();
    root.hidden = true;
  }

  // ------------------------------------------------------------ events

  function onBoardMove(m, info) {
    if (mode === 'drill' && info && info.source === 'user') onDrillMove(m);
    else if (explore && explore.active) explore.moved(m);
  }

  root.addEventListener('click', (e) => {
    const row = e.target.closest('a.op-row[data-id]');
    if (row) {
      e.preventDefault();
      open(row.dataset.id, { focus: true });
      return;
    }
    const act = e.target.closest('[data-r]');
    if (!act) return;
    const r = act.dataset.r;
    if (r === 'repertoire') {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      ctx.onRepertoire(spot?.id ?? null);
      return;
    }
    if (!spot) return;
    if (r === 'drill') startDrill();
    else if (r === 'prepare') startPrepare();
    else if (r === 'free') startFree({ fen: spot.fen });
    else if (r === 'hint') onHint();
    else if (r === 'show') showMe();
    else if (r === 'skip') skipWalk();
    else if (r === 'stop' || r === 'overview') stopDrill();
    else if (r === 'next') { open(act.dataset.id); startDrill(); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mode === 'drill') stopDrill();
  });

  renderList();

  return {
    open, hide, spots, spotFor: (id) => spotFor(spots, id),
    get dueCount() { return dueCount(spots.map((s) => s.key), memory, today()); },
    itemOf: (s) => itemOf(memory, s.key, today()),
    get mode() { return mode; },
    get current() { return spot; },
  };
}

export { speech };
