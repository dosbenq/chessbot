// The game list of the review page (#307, #319, #408): a card per game (../gamelist/cards.js) with both accuracies once
// the game is reviewed and the mistakes the import found before that, and "Find my brilliant moves", which looks
// through the games one after another for the player's brilliant and great moves (stars.js).

import { startStockfish } from '../engine/stockfish.js';
import { currentSettings } from '../settings/settings.js';
import { createGameList, esc } from '../gamelist/cards.js';
import { engineCount, readCache } from './analyse.js';
import { classifyGame, CLASS_BY_ID } from './classify.js';
import { finalFen, listRow, mistakeWords, reviewHref, sideOf } from './games.js';
import { pendingGames, foundMoves, sortFound, runFinder } from './finder.js';
import { findStars, readStars, writeStars } from './stars.js';
import { miniBoard } from './miniboard.js';
import { badge } from './symbols.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** ``mistakes``: what the import found in each game (mistakesByGame), or null for the sample games. */
export function mountList(host, { games, search = '', mistakes = null }) {
  const byId = new Map(games.map((g) => [g.id, g]));
  const kept = new Map(); // game id -> classifyGame result, for games whose evaluations are kept (null when not)
  const looked = new Map(); // game id -> {moves}: the marked moves of a game that was looked through, not reviewed (null when not)
  const state = { found: [], checked: 0, scanned: false, run: null, problem: '', last: null };

  /** The review of a game from its kept evaluations, or null. Cheap after the first time. */
  function keptReview(g) {
    if (kept.has(g.id)) return kept.get(g.id);
    let review = null;
    const cached = readCache(g.id, g.moves);
    if (cached?.done) { try { review = classifyGame({ moves: g.moves, positions: cached.positions, grades: cached.grades }); } catch { review = null; } }
    kept.set(g.id, review);
    return review;
  }

  /** The marked moves of a game that has been reviewed or looked through, or null. */
  function keptStars(g) {
    const review = keptReview(g);
    if (review) return review;
    if (!looked.has(g.id)) looked.set(g.id, readStars(g));
    return looked.get(g.id);
  }

  // ------------------------------------------------------------ the cards

  function infoHtml(g) {
    const acc = listRow(g, keptReview(g)?.accuracy).accuracy;
    if (acc) {
      const one = (label, v) => `<span class="rv-acc">${label} <b>${v === null ? '-' : v.toFixed(1)}</b></span>`;
      return `<span class="rv-acc-pair" title="Accuracy">${one('Accuracy: you', acc.you)}, ${one('opponent', acc.opp)}</span>`;
    }
    const m = mistakes?.get(g.id);
    return m ? esc(mistakeWords(m)) : '';
  }

  function cardOf(g) {
    const r = listRow(g);
    return {
      key: g.id, cls: 'rv-game', href: reviewHref(g.id, search),
      opponent: r.opponent, rating: r.rating, date: r.date, color: g.player, plies: g.moves.length, outcome: r.tone,
      action: 'Review',
      info: () => infoHtml(g),
      thumb: () => {
        const last = g.moves[g.moves.length - 1];
        const marks = last ? [last.slice(0, 2), last.slice(2, 4)] : [];
        return miniBoard(finalFen(g.moves), { orientation: sideOf(g), set: currentSettings().pieces, marks });
      },
    };
  }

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
  const many = (n) => `${n} ${n === 1 ? 'game' : 'games'}`;

  function headHtml() {
    const total = games.length;
    const todo = pendingGames(games, (g) => keptStars(g)).length;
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
    else if (todo && todo < total) line = `${total - todo} of ${many(total)} checked so far.`;
    else if (todo) line = `${many(total)} to look through, newest first. Moves show here as they are found.`;
    else line = `All ${many(total)} checked.`;
    const resumed = state.last && (state.last.stopped || state.last.failed.length);
    const button = todo
      ? `<div class="bf-actions"><button type="button" class="btn btn--primary" data-act="find"${state.scanned ? '' : ' disabled'}>${resumed ? 'Carry on' : 'Find my brilliant moves'}</button></div>`
      : '';
    return `<div class="bf-head"><p class="bf-line">${esc(line)}</p>${unsaved}</div>${button}`;
  }

  function resultsHtml() {
    if (!(state.scanned || state.found.length)) return '';
    if (!state.found.length) {
      return state.checked ? `<p class="rv-text bf-none">None of yours in the ${many(state.checked)} checked${state.checked < games.length ? ' so far' : ''}.</p>` : '';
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
    introEl.textContent = 'Moves of yours that were the only good one, or a sacrifice that works.';
    barEl.innerHTML = headHtml();
  }
  /** The cards, redrawn only when what they show has changed. */
  function drawResults() {
    const key = `${state.scanned}|${state2.showAll}|${state.checked}|${state.found.map((f) => `${f.gameId}:${f.ply}`).join(',')}`;
    if (key === shownKey) return;
    shownKey = key;
    resultsEl.innerHTML = resultsHtml();
  }
  const drawFinder = () => { drawHead(); drawResults(); };

  /** Collect the found moves and the number of games checked, without holding the page up. */
  async function scan() {
    let found = [];
    let checked = 0;
    for (let i = 0; i < games.length; i += 1) {
      const stars = keptStars(games[i]);
      if (stars) { checked += 1; found = found.concat(foundMoves(games[i], stars)); }
      if (i % 8 === 7) await tick();
    }
    state.found = sortFound(found, games);
    state.checked = checked;
    state.scanned = true;
    drawFinder();
  }

  let controller = null;
  async function find() {
    if (state.run) return;
    state.problem = '';
    state.last = null;
    const queue = pendingGames(games, (g) => keptStars(g));
    controller = new AbortController();
    state.run = { index: 1, total: Math.max(queue.length, 1), within: 0, opponent: '' };
    drawHead();
    let engines = [];
    if (queue.length) {
      try {
        const n = engineCount(navigator.hardwareConcurrency, { touch: matchMedia('(pointer: coarse)').matches });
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
          const stars = await findStars({
            moves: g.moves, side: sideOf(g), engines, signal: sig,
            onProgress: (part) => { if (state.run) { state.run.within = part; drawProgress(); } },
          });
          // Kept in memory too, so the page shows it even when the browser has no room for it.
          looked.set(g.id, stars);
          if (!writeStars(g, stars)) state2.unsaved.add(g.id);
          return stars;
        },
        onGame: (g, result, found) => {
          // Add this game's moves to the list; no need to read every game again.
          state.found = sortFound(state.found.concat(found), games);
          state.checked += 1;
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

  finderEl.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'find') find();
    if (act === 'stop') { controller?.abort(); }
    if (act === 'all') { state2.showAll = true; drawResults(); }
  });

  // ------------------------------------------------------------ the page

  host.innerHTML = `<div class="rv-pick"><h2 class="rv-h2">Pick a game to review</h2>
    <p class="rv-text">Every move is marked from brilliant to blunder, with an accuracy for both sides. Newest game first.</p></div>
    <div class="rv-games"></div>`;
  host.prepend(finderEl);
  createGameList(host.querySelector('.rv-games'), { cards: games.map(cardOf) });
  drawFinder();
  scan();
}
