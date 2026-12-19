// The game list of the review page (#307, #319): a row per game with a small picture of the final position, both
// accuracies once the game is reviewed, and "Find my brilliant moves", which reviews the games that have not been
// reviewed yet, one after another, and gathers the player's brilliant and great moves.

import { startStockfish } from '../engine/stockfish.js';
import { currentSettings } from '../settings/settings.js';
import { reviewGame, readCache } from './analyse.js';
import { classifyGame, CLASS_BY_ID } from './classify.js';
import { finalFen, listRow, reviewHref, sideOf } from './games.js';
import { pendingGames, foundMoves, sortFound, runFinder } from './finder.js';
import { miniBoard } from './miniboard.js';
import { badge } from './symbols.js';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const tick = () => new Promise((r) => setTimeout(r, 0));

export function mountList(host, { games, search = '' }) {
  const byId = new Map(games.map((g) => [g.id, g]));
  const kept = new Map(); // game id -> classifyGame result, for games whose evaluations are kept (null when not)
  const state = { found: [], reviewed: 0, scanned: false, run: null, problem: '', last: null };

  /** The review of a game from its kept evaluations, or null. Cheap after the first time. */
  function keptReview(g) {
    if (kept.has(g.id)) return kept.get(g.id);
    let review = null;
    const cached = readCache(g.id, g.moves);
    if (cached) { try { review = classifyGame({ moves: g.moves, positions: cached.positions }); } catch { review = null; } }
    kept.set(g.id, review);
    return review;
  }

  // ------------------------------------------------------------ the rows

  function rowHtml(g) {
    const r = listRow(g);
    return `<li class="rv-item" data-id="${esc(g.id)}"><a class="rv-game" href="${esc(reviewHref(g.id, search))}">
      <span class="rv-thumb" aria-hidden="true"></span>
      <span class="rv-game-main"><span class="rv-game-opp">${esc(r.opponent)}</span>${r.rating ? `<span class="t-mono rv-game-rating">${r.rating}</span>` : ''}</span>
      <span class="rv-game-date t-subtle">${esc(r.date)}</span>
      <span class="rv-game-result" data-tone="${r.tone}">${esc(r.outcome)}</span>
      <span class="rv-game-acc t-mono"></span>
    </a></li>`;
  }

  function accHtml(acc) {
    if (!acc) return '<span class="t-subtle rv-acc-none">Not reviewed</span>';
    const one = (label, v) => `<span class="rv-acc"><span class="rv-acc-who">${label}</span> <b>${v === null ? '-' : v.toFixed(1)}</b></span>`;
    return `<span class="rv-acc-pair" aria-label="Accuracy, you ${acc.you.toFixed(1)}${acc.opp === null ? '' : `, opponent ${acc.opp.toFixed(1)}`}">${one('You', acc.you)}${one('Opp', acc.opp)}</span>`;
  }

  /** Fill in what a row needs a picture and a review for; called when the row comes near the screen. */
  function fillRow(li) {
    const g = byId.get(li.dataset.id);
    if (!g) return;
    const thumb = li.querySelector('.rv-thumb');
    if (!thumb.firstChild) {
      const last = g.moves[g.moves.length - 1];
      const marks = last ? [last.slice(0, 2), last.slice(2, 4)] : [];
      thumb.innerHTML = miniBoard(finalFen(g.moves), { orientation: sideOf(g), set: currentSettings().pieces, marks });
    }
    const review = keptReview(g);
    li.querySelector('.rv-game-acc').innerHTML = accHtml(listRow(g, review?.accuracy).accuracy);
    li.dataset.filled = '1';
  }

  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { fillRow(e.target); io.unobserve(e.target); }
    }, { rootMargin: '600px 0px' })
    : null;

  // ------------------------------------------------------------ the finder

  function cardHtml(f) {
    const g = byId.get(f.gameId);
    const r = listRow(g);
    return `<li><a class="bf-card" href="${esc(reviewHref(f.gameId, search, f.ply))}" aria-label="${esc(`${f.label}, ${CLASS_BY_ID[f.class].label.toLowerCase()}, against ${r.opponent}`)}">
      <span class="bf-thumb">${miniBoard(f.fenBefore, { orientation: f.side, set: currentSettings().pieces, arrow: { from: f.uci.slice(0, 2), to: f.uci.slice(2, 4) } })}</span>
      <span class="bf-body"><span class="bf-move">${badge(f.class, { label: false })}<b class="t-mono">${esc(f.label)}</b></span>
        <span class="bf-class is-${f.class}">${CLASS_BY_ID[f.class].label}</span>
        <span class="bf-where t-subtle">v ${esc(r.opponent)}${r.date ? `, ${esc(r.date)}` : ''}</span></span></a></li>`;
  }

  const SHOWN = 12; // cards drawn before "Show all": each card is a 64-square board
  const state2 = { showAll: false, unsaved: new Set() };

  function headHtml() {
    const total = games.length;
    const todo = pendingGames(games, (g) => keptReview(g)).length;
    const run = state.run;
    const unsaved = state2.unsaved.size
      ? `<p class="bf-warn" role="status">Browser storage is full: ${state2.unsaved.size} ${state2.unsaved.size === 1 ? 'game was' : 'games were'} checked but cannot be kept for next time. They show here until you leave the page.</p>` : '';
    if (run) {
      const { index, total: n, within } = run;
      const part = Math.min(1, (index - 1 + within) / n);
      return `<div class="bf-head" role="status"><p class="bf-line"><b>Checking game ${index} of ${n}</b><span class="t-subtle"> · ${esc(run.opponent)}</span></p>
        <div class="rv-progress" role="progressbar" aria-label="Games checked" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${index - 1}"><span style="transform:scaleX(${part.toFixed(3)})"></span></div>
        <p class="bf-hint t-subtle">Each game is kept as soon as it is done, so you can stop and carry on later.</p>${unsaved}</div>
        <div class="bf-actions"><button type="button" class="btn" data-act="stop">Stop</button></div>`;
    }
    let line;
    if (state.problem) line = state.problem;
    else if (state.last?.stopped) line = `Stopped. ${todo} ${todo === 1 ? 'game is' : 'games are'} still to check; the ones done are kept.`;
    else if (todo) line = `${total - todo} of ${total} games are reviewed. The other ${todo} are checked one by one, in the background.`;
    else line = `All ${total} games are reviewed.`;
    const resumed = state.last && (state.last.stopped || state.last.failed.length);
    const button = todo
      ? `<div class="bf-actions"><button type="button" class="btn btn--primary" data-act="find"${state.scanned ? '' : ' disabled'}>${resumed ? 'Carry on finding' : 'Find my brilliant moves'}</button></div>`
      : '';
    return `<div class="bf-head"><p class="bf-line">${esc(line)}</p>${unsaved}</div>${button}`;
  }

  function resultsHtml() {
    if (!(state.scanned || state.found.length)) return '';
    if (!state.found.length) {
      return `<p class="rv-text bf-none">${state.reviewed ? `No brilliant or great moves of yours in the ${state.reviewed} reviewed ${state.reviewed === 1 ? 'game' : 'games'}.` : 'Nothing yet: no game has been reviewed.'}</p>`;
    }
    const list = state2.showAll ? state.found : state.found.slice(0, SHOWN);
    const more = state.found.length > list.length
      ? `<button type="button" class="btn bf-more" data-act="all">Show all ${state.found.length}</button>` : '';
    return `<ul class="bf-cards" role="list">${list.map(cardHtml).join('')}</ul>${more}`;
  }

  const finderEl = document.createElement('section');
  finderEl.className = 'bf';
  finderEl.setAttribute('aria-label', 'Brilliant and great moves');
  finderEl.innerHTML = `<h2 class="rv-h2">Brilliant and great moves</h2><p class="rv-text bf-intro"></p><div class="bf-bar"></div><div class="bf-results"></div>`;
  const introEl = finderEl.querySelector('.bf-intro');
  const barEl = finderEl.querySelector('.bf-bar');
  const resultsEl = finderEl.querySelector('.bf-results');
  let shownKey = null;
  /** Only the line, the bar and the button: cheap enough to run on every step of a run. */
  function drawHead() {
    introEl.textContent = `Moves of yours that were the only good one, or a sacrifice that works. Only reviewed games count${state.reviewed ? ` (${state.reviewed} of ${games.length} so far)` : ''}.`;
    barEl.innerHTML = headHtml();
  }
  /** The cards, redrawn only when what they show has changed. */
  function drawResults() {
    const key = `${state.scanned}|${state2.showAll}|${state.reviewed}|${state.found.map((f) => `${f.gameId}:${f.ply}`).join(',')}`;
    if (key === shownKey) return;
    shownKey = key;
    resultsEl.innerHTML = resultsHtml();
  }
  const drawFinder = () => { drawHead(); drawResults(); };

  /** Collect the found moves and the reviewed count from every kept game, without holding the page up. */
  async function scan() {
    let found = [];
    let reviewed = 0;
    for (let i = 0; i < games.length; i += 1) {
      const review = keptReview(games[i]);
      if (review) { reviewed += 1; found = found.concat(foundMoves(games[i], review)); }
      if (i % 8 === 7) await tick();
    }
    state.found = sortFound(found, games);
    state.reviewed = reviewed;
    state.scanned = true;
    drawFinder();
  }

  let controller = null;
  async function find() {
    if (state.run) return;
    state.problem = '';
    state.last = null;
    const queue = pendingGames(games, (g) => keptReview(g));
    controller = new AbortController();
    state.run = { index: 1, total: Math.max(queue.length, 1), within: 0, opponent: '' };
    drawHead();
    let engines = [];
    if (queue.length) {
      try {
        const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
        engines = await Promise.all(Array.from({ length: n }, () => startStockfish()));
      } catch (error) {
        state.run = null;
        state.problem = error?.message || 'Stockfish could not start.';
        drawHead();
        return;
      }
    }
    const { signal } = controller;
    try {
      state.last = await runFinder({
        queue, signal,
        onProgress: ({ index, total, game }) => { state.run = { index, total, within: 0, opponent: listRow(game).opponent }; drawHead(); },
        review: async (g, sig) => {
          const r = await reviewGame({
            gameId: g.id, moves: g.moves, engines, signal: sig,
            onProgress: (done, total) => { if (state.run) { state.run.within = done / total; drawProgress(); } },
          });
          // Keep the finished review in memory, so the page shows it even when the browser has no room for it.
          const result = classifyGame({ moves: g.moves, positions: r.positions });
          kept.set(g.id, result);
          if (!r.stored) state2.unsaved.add(g.id);
          return result;
        },
        onGame: (g, result, found) => {
          // Add this game's moves to the list; no need to read every game again.
          state.found = sortFound(state.found.concat(found), games);
          state.reviewed += 1;
          refreshRow(g.id);
          if (!state2.showAll) drawResults();
        },
      });
    } finally {
      for (const e of engines) e.terminate?.();
      state.run = null;
      controller = null;
    }
    if (state.last.failed.length) state.problem = `${state.last.failed.length} ${state.last.failed.length === 1 ? 'game' : 'games'} could not be checked.`;
    drawFinder();
  }

  /** The bar moves with the search inside a game, without redrawing the panel. */
  function drawProgress() {
    const span = finderEl.querySelector('.rv-progress span');
    if (!span || !state.run) return;
    const part = Math.min(1, (state.run.index - 1 + state.run.within) / state.run.total);
    span.style.transform = `scaleX(${part.toFixed(3)})`;
  }

  function refreshRow(id) {
    const li = host.querySelector(`.rv-item[data-id="${CSS.escape(id)}"]`);
    if (li?.dataset.filled) fillRow(li);
  }

  finderEl.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'find') find();
    if (act === 'stop') { controller?.abort(); }
    if (act === 'all') { state2.showAll = true; drawResults(); }
  });

  // ------------------------------------------------------------ the page

  host.innerHTML = `<h2 class="rv-h2">Pick a game to review</h2>
    <p class="rv-text">Each move is marked from brilliant to blunder, with an accuracy for both sides. Newest game first.</p>
    <div class="rv-finder-slot"></div>
    <ul class="rv-games" role="list">${games.map(rowHtml).join('')}</ul>`;
  host.querySelector('.rv-finder-slot').replaceWith(finderEl);
  drawFinder();
  for (const li of host.querySelectorAll('.rv-item')) { if (io) io.observe(li); else fillRow(li); }
  scan();
}
