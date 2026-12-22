// The gap report page (#201 stage 1, story CB-9; reshaped by #287).
//
// Reads the player's stored results (results.js; the sample in sample.js when
// there are none) and lays it out:
//   1. what holds you back most, and what to do about it, in two sentences;
//      under it your band now and the next one, worked out from your rating
//      (none when there is no rating);
//   2. at most three gaps, ranked on your own rates and costs, each with how
//      often it happened, ONE example position, a "Practise this" button and
//      the other examples on demand;
//   3. when the costly moves were played, with the repair of the opening (#366);
//   4. what changed since the last report, when there is one (#357);
//   5. every flagged move by type, with the share that has no clear cause (#366);
//   6. the other gap types, briefly;
//   7. how it was measured.
//
// There are no figures for other players: no band data exists yet.
//
// Query parameters (for review and screenshots): open=1|2|3|all|none opens
// the "more examples" of those gaps (default none).

import { PRODUCT_NAME, STORAGE_PREFIX, SITES } from '../app/config.js';
import { GAPS, UNITS, EARLY_GAMES } from './copy.js';
import { rankByImpact, bandFor, nowLabel, gamesSpan } from './data.js';
import { buildGallery } from './gallery.js';
import { loadResultsSoon, practiseHref, findMoveHref } from './results.js';
import { groupMistakes, groupPhases, actionsFor, repairFor, repairHref, TYPES } from './mistakes.js';
import { UNNAMED } from './names.js';
import { sinceLast } from './since.js';
import { turnedWorse, lostWin } from './words.js';
import { miniBoard } from '../review/miniboard.js';
import { mountNav } from '../nav/nav.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const params = new URLSearchParams(location.search);
const TOP = 3;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const store = {
  get(k) { try { return localStorage.getItem(STORAGE_PREFIX + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(STORAGE_PREFIX + k, v); } catch { /* private mode */ } },
};

const CHEVRON = '<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
const ARROW = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9.5M8.5 4l4 4-4 4"/></svg>';

// ------------------------------------------------------------------ pieces

function bandBlock(player) {
  const band = $('#band');
  if (player.band === null) {
    band.hidden = true;
    $('#band-none').hidden = false;
    return;
  }
  band.setAttribute('aria-label', `${player.band} now, aiming at ${player.nextBand}.`);
  const end = (num, cap, next) => {
    const e = el('div', `band-end${next ? ' band-end--next' : ''}`);
    e.append(el('span', 'band-num', String(num)), el('span', 'band-cap', cap));
    return e;
  };
  const line = el('span', 'band-line');
  line.setAttribute('aria-hidden', 'true');
  // A hairline from a small dot to an accent head: from where you are to where you are going.
  const head = el('span', 'bl-arrow');
  head.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2l4 4-4 4"/></svg>';
  line.append(el('span', 'bl-dot'), head);
  band.append(end(player.band, nowLabel(player)), line, end(player.nextBand, 'aiming at', true));
}

let galleryCount = 0;

/** A small "?" that opens the explanation the page leaves out (css/app.css, `.help`). */
function helpToggle(label, paragraphs) {
  const d = el('details', 'help');
  const sum = el('summary', '', '?');
  sum.setAttribute('aria-label', label);
  sum.title = label;
  const body = el('div', 'help-body');
  for (const t of paragraphs) body.appendChild(el('p', '', t));
  d.append(sum, body);
  return d;
}

/** "Showed up in 9 of your 24 games, 11 moves in all." The sample has fewer example moves than games, so it leaves them out. */
const countOf = (row) => `${UNITS[GAPS[row.type].unit].yours(row.games, row.measured)}${
  row.positions.length >= row.games ? `, ${plural(row.positions.length, 'move')} in all` : ''}.`;

/**
 * The second figure of a gap, in words a player can check: how many of its moves turned a level or better position
 * into a worse one (for wins let slip: gave up a winning one). When none did, just how many moves there are.
 */
function harm(row) {
  const wins = GAPS[row.type].unit === 'wins';
  const n = row.positions.length;
  const hit = row.positions.filter((p) => (wins ? lostWin : turnedWorse)(p.record)).length;
  // The sample keeps only some example moves of each gap.
  const some = n < row.games ? 'example ' : '';
  const moves = n === 1 ? `${some}move` : `${some}moves`;
  if (!hit) return [String(n), `costly ${moves}`];
  return [`${hit} of ${n}`, wins ? `${moves} gave up a winning position` : `${moves} turned level or better into worse`];
}

/** Examples of one gap on this page, at most; the plan and the puzzles have them all. */
const EXAMPLES = 12;

function gapItem(row, rank) {
  const g = GAPS[row.type];
  const unit = UNITS[g.unit];
  const li = el('li', 'gap');
  li.dataset.type = row.type;

  const rankEl = el('span', 'gap-rank', String(rank).padStart(2, '0'));
  rankEl.setAttribute('aria-hidden', 'true');
  li.appendChild(rankEl);

  const body = el('article', 'gap-body');
  const headId = `gap-${row.type}`;
  body.setAttribute('aria-labelledby', headId);
  const text = el('div', 'gap-text');
  text.appendChild(el('span', 't-overline gap-kicker', `Gap ${rank} · ${g.short}`));
  // The page's headline already names the first gap: its own title is kept for screen readers only.
  const h = el('h3', `gap-name${rank === 1 ? ' sr-only' : ''}`, g.name);
  h.id = headId;
  text.appendChild(h);

  // How often, and how costly: the player's own numbers, as two figures.
  const stats = el('dl', 'gap-stats');
  const stat = (num, label) => {
    const d = el('div', 'gap-stat');
    d.append(el('dt', 'stat-label', label), el('dd', 'stat-num', num));
    return d;
  };
  const [harmNum, harmLabel] = harm(row);
  stats.append(stat(`${row.you}%`, unit.tile), stat(harmNum, harmLabel));
  stats.setAttribute('aria-label', `${unit.yours(row.games, row.measured)}, about ${row.you} in every 100. ${harmNum} ${harmLabel}.`);
  text.appendChild(stats);

  // Why it matters and, on few games, how firm the figure is: behind the "?".
  const early = row.measured < EARLY_GAMES;
  const why = el('div', 'gap-why has-help');
  why.appendChild(early ? el('span', 'tag tag--warning', 'Early signal') : el('span', 'gap-why-label', 'Why it matters'));
  why.appendChild(helpToggle(early ? 'About this figure' : 'Why it matters', [
    countOf(row),
    g.means,
    `On average, each of these moves cost you ${Math.round(row.cost * 100)}% of your chance to score.`,
    ...(early ? [`Measured on ${row.measured} games, fewer than ${EARLY_GAMES}, so this figure may still move as more games come in.`] : []),
  ]));
  text.appendChild(why);
  body.appendChild(text);

  // The clearest example: the position where this gap cost the most, always in view.
  const [clearest, ...others] = row.positions.slice(0, EXAMPLES);
  if (clearest) {
    const example = el('section', 'example');
    example.setAttribute('aria-label', `The clearest example: ${g.short.toLowerCase()}`);
    const list = el('ol', 'gallery-list gallery-list--one');
    list.setAttribute('role', 'list');
    example.appendChild(list);
    body.appendChild(example);
    // The board measures its real size, so it is drawn once the page holds it (see render).
    li._drawExample = () => {
      buildGallery(list, [clearest], findMove, { total: row.positions.length, scroller: false });
      // Marks fade in when they are drawn; on first load nothing animates.
      for (const a of example.getAnimations({ subtree: true })) a.finish();
    };
  }

  // Actions: practise this gap (the plan's series for it); the other examples on demand.
  const actions = el('div', 'gap-actions');
  const practise = el('a', `btn practise${rank === 1 ? ' btn--primary' : ''}`);
  practise.href = practiseHref(row.type);
  practise.innerHTML = `<span class="practise-label">Practise this</span>${ARROW}`;
  practise.setAttribute('aria-label', `Practise this: ${g.short.toLowerCase()}`);
  actions.appendChild(practise);

  const n = others.length;
  let toggle = null;
  if (n) {
    const galleryId = `gallery-${++galleryCount}`;
    toggle = el('button', 'btn btn--ghost toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', galleryId);
    toggle.innerHTML = `<span class="toggle-text"></span>${CHEVRON}`;
    toggle.querySelector('.toggle-text').textContent = `Show ${n} more`;
    actions.appendChild(toggle);

    const gallery = el('section', 'gallery');
    gallery.id = galleryId;
    gallery.hidden = true;
    gallery.setAttribute('aria-label', `More examples: ${g.short.toLowerCase()}`);
    const list = el('ol', 'gallery-list');
    list.setAttribute('role', 'list');
    gallery.appendChild(list);

    let built = false;
    const setOpen = (open, { animate = true } = {}) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.querySelector('.toggle-text').textContent = open ? 'Show fewer' : `Show ${n} more`;
      gallery.hidden = !open;
      if (!open) return;
      if (!built) {
        built = true;
        buildGallery(list, others, findMove, { first: 1, total: row.positions.length });
        // Marks fade in when they are drawn; on first load nothing animates.
        if (!animate) for (const a of gallery.getAnimations({ subtree: true })) a.finish();
      }
      if (animate) {
        gallery.classList.remove('is-entering');
        void gallery.offsetWidth; // restart the fade if it is opened again quickly
        gallery.classList.add('is-entering');
      }
    };
    toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
    gallery.addEventListener('animationend', () => gallery.classList.remove('is-entering'));
    li._setOpen = setOpen;
    body.append(actions, gallery);
  } else {
    body.appendChild(actions);
  }

  li.appendChild(body);
  return li;
}

/** Where a link to the replay page goes: as it is, or, on the sample report, somewhere it opens (samplelinks.js). */
let replayLink = (href) => href;
const findMove = (p) => replayLink(findMoveHref(p), p);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function alsoItem(row) {
  const li = el('li', 'also-item');
  li.appendChild(el('span', 'also-name', GAPS[row.type].short));
  li.appendChild(el('p', 'also-text', row.games ? countOf(row) : 'Not seen in these games.'));
  return li;
}

function method(report, player) {
  const { games, engine } = report;
  const box = $('#method-body');
  const site = SITES[player.site]?.label || player.site;
  const ps = [
    `${gamesSpan(games, site)} were read in this browser. `
      + `Every one of your moves was scored by this site's own engine at a fixed ${engine.nodes.toLocaleString('en')} nodes, `
      + 'so the same games always give the same report.',
    `A move counts when it lowers your expected score by at least ${engine.threshold.toFixed(2)}, about a pawn in a level position. `
      + 'It is then given one cause, and only when the board and the engine line prove it; the rest are counted as moves with no clear cause. '
      + 'A gap shows up in a game when at least one move in it has a cause of that kind.',
    'The gaps are ranked on your own games only: how often each one showed up, times how much of your chance to score each one cost, on average. '
      + `The first is the one that took the most from you. A figure from fewer than ${EARLY_GAMES} of your games is marked as an early signal.`,
  ];
  if (player.band !== null) {
    ps.push(`Your band is your latest rating rounded down to the hundred, and the next band is two hundred above it. `
      + 'There are no figures for other players here: they will come when we have real data for them.');
  }
  for (const t of ps) box.appendChild(el('p', '', t));
}

/** One card of "Your mistakes by type": a thumbnail of the typical position, the numbers, the pattern, the actions. */
function typeCard(row) {
  const t = TYPES[row.type];
  const rec = row.typical.record;
  const li = el('li', 'type');
  li.dataset.type = row.type;
  const thumb = el('div', 'type-thumb');
  thumb.setAttribute('role', 'img');
  thumb.setAttribute('aria-label', `A typical position: ${rec.color === 'white' ? 'White' : 'Black'} to move; the red arrow is the move played, ${rec.san}.`);
  thumb.innerHTML = miniBoard(rec.fen, { orientation: rec.color, arrow: { from: rec.move.slice(0, 2), to: rec.move.slice(2, 4) } });
  const body = el('div', 'type-body');
  const h = el('h3', 'type-name', t.name);
  h.id = `type-${row.type}`;
  const meta = el('p', 'type-meta');
  meta.append(el('b', 't-num', String(row.count)), ` ${row.count === 1 ? 'position' : 'positions'}`);
  const hit = row.positions.filter((p) => turnedWorse(p.record)).length;
  if (hit) meta.append(' · ', el('span', 't-num', String(hit)), ' from level or better to worse');
  const actions = el('div', 'type-actions');
  for (const a of actionsFor(row)) {
    const link = el('a', `btn btn--ghost type-link`, a.label);
    link.href = a.id === 'positions' ? replayLink(a.href, row.typical) : a.href;
    link.setAttribute('aria-label', `${a.label}: ${t.name.toLowerCase()}`);
    actions.appendChild(link);
  }
  body.append(h, meta, el('p', 'type-explain', t.explain), actions);
  li.setAttribute('aria-labelledby', h.id);
  li.append(thumb, body);
  return li;
}

/** What share of the flagged moves has a cause, said in the open: never a guess, and never a gap of its own. */
function unnamedLine({ moves, total }) {
  const named = total - moves;
  if (!moves) return `Every one of the ${plural(total, 'costly move')} has a clear cause.`;
  if (!named) return `The board does not show one clear cause for ${total === 1 ? 'the one costly move' : `any of the ${total} costly moves`}, so we name none.`;
  return `${named} of ${total} costly moves ${named === 1 ? 'has' : 'have'} a clear cause. For the other ${moves === 1 ? 'one' : moves} the board shows none, so we do not guess.`;
}

/** The three phases of the game as a short list, each with the page that trains it. */
function phasesSection(phases) {
  const section = el('section', 'also');
  section.id = 'phases';
  section.setAttribute('aria-labelledby', 'phases-title');
  const h = el('h2', 'r-h2', 'When they happened');
  h.id = 'phases-title';
  const list = el('ul', 'also-list');
  list.setAttribute('role', 'list');
  for (const { phase, name, count, games, action } of phases) {
    const li = el('li', 'also-item');
    li.dataset.phase = phase;
    const text = el('p', 'also-text', `${plural(count, 'costly move')}${count ? ` in ${plural(games, 'game')}` : ''}. `);
    const a = el('a', '', action.label);
    a.href = action.href;
    text.append(a);
    li.append(el('span', 'also-name', name), text);
    list.append(li);
  }
  section.append(h, el('p', 'phases-lead', 'Every costly move by part of the game, whatever its cause.'), list);
  return section;
}

/** When the moves were played, directly under the gaps. The link to the repair names its opening as soon as that is known. */
async function renderPhases(report, games) {
  if (!report.positions.length) return;
  const section = phasesSection(groupPhases(report.positions));
  $('#gaps').after(section);
  const repair = await repairFor(report.positions, games);
  if (repair) section.querySelector('[data-phase="opening"] a').href = repairHref(repair.id);
}

function renderTypes(report) {
  const section = $('#types');
  const rows = groupMistakes(report.positions);
  if (!rows.length) return;
  $('#types-lead').textContent = `All ${plural(report.positions.length, 'flagged move')}, sorted by what happened on the board. `
    + 'The type that cost the most of your chance to score, added up, comes first, and the moves with no clear cause last.';
  const line = el('p', 't-body types-unnamed', unnamedLine(report.unnamed));
  $('.types-go').before(line);
  $('#type-grid').replaceChildren(...rows.map((r) => typeCard(r)));
  section.hidden = false;
}

// ------------------------------------------------------------------ since the last report

/** "of 9 December", with the year when it is another one; ", from earlier the same day" when it is. */
function reportDate(iso, now) {
  const a = new Date(iso);
  const b = new Date(now);
  if (Number.isNaN(a.getTime())) return '';
  if (a.toDateString() === b.toDateString()) return ', from earlier the same day';
  return ` of ${a.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(a.getFullYear() === b.getFullYear() ? {} : { year: 'numeric' }) })}`;
}

const VERDICTS = { early: 'Early signal', less: 'Less often', more: 'More often', unclear: 'No clear change' };

function sinceTable(diff, order) {
  const table = el('table', 'since-table');
  table.setAttribute('aria-labelledby', 'since-title');
  const head = el('tr');
  for (const [text, cls] of [['Gap', 'sr-only'], ['Last report'], ['New games']]) {
    const th = el('th');
    th.scope = 'col';
    th.append(el('span', cls, text));
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  const allEarly = diff.gaps.every((g) => g.verdict === 'early');
  for (const g of [...diff.gaps].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))) {
    const tr = el('tr');
    tr.dataset.type = g.type;
    tr.dataset.verdict = g.verdict;
    const name = el('th');
    name.scope = 'row';
    name.append(el('span', 'since-gap', GAPS[g.type].short));
    if (GAPS[g.type].unit === 'wins') name.append(el('span', 'since-base', 'of the games you were winning'));
    // When every row is an early signal the section says so once, above the table.
    if (!allEarly) name.append(el('span', 'since-verdict', VERDICTS[g.verdict]));
    tr.append(name);
    for (const side of [g.then, g.now]) {
      const td = el('td');
      td.append(el('span', 'since-rate', `${side.rate}%`), el('span', 'since-of', `${side.games} of ${side.measured}`));
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(thead, body);
  return table;
}

/** The change since the player's last report: nothing at all when there is no earlier one. */
function renderSince(results, order) {
  const since = sinceLast(results);
  if (!since) return;
  const { current, last, same, diff } = since;
  const section = el('section', 'since');
  section.id = 'since';
  section.tabIndex = -1;
  section.setAttribute('aria-labelledby', 'since-title');

  const text = el('div', 'since-text');
  const title = el('div', 'has-help');
  const h = el('h2', 'r-h2', 'Since your last report');
  h.id = 'since-title';
  title.append(h);
  text.append(title);
  section.append(text);

  const when = reportDate(last.savedAt, current.savedAt);
  if (!diff.fresh) {
    text.append(el('p', 'since-lead', diff.older
      ? `None of these games is clearly newer than your last report${when}, so there is no change to show yet.`
      : `All of these games were already in your last report${when}, so there is no change to show yet.`));
  } else if (!same) {
    text.append(el('p', 'since-lead', `Your last report${when} sorted mistakes by other rules, so the two are not compared. Your next report will be compared with this one.`));
  } else {
    title.append(helpToggle('How the two reports are compared', [
      `The first figure is your last report, ${last.counted ? `the ${plural(last.counted, 'game')} of its ${last.games} that this browser still had` : `all ${plural(last.games, 'game')} of it`}. The second is only the ${plural(diff.fresh, 'game')} not in it, so no game counts on both sides. The rest of this page is about all the games of this report.`,
      `With fewer than ${EARLY_GAMES} games on either side a change is an early signal: it can easily be chance. From ${EARLY_GAMES} on, we call it a change only when the difference is larger than chance would usually make it.`,
      ...(last.nodes !== current.nodes ? ['The two reports were read with different engine settings, so part of a difference may come from that.'] : []),
    ]));
    const early = diff.gaps.length > 0 && diff.gaps.every((g) => g.verdict === 'early');
    if (early) text.append(el('span', 'tag tag--warning since-tag', VERDICTS.early));
    text.append(el('p', 'since-lead', `${plural(diff.fresh, 'new game')}, next to ${last.counted ? `${last.counted} of the ${last.games}` : `the ${last.games}`} in your last report${when}.${early ? ' Too few to call anything a change yet.' : ''}`));
    const notes = [];
    if (diff.shared) notes.push(`${last.partial ? 'At least ' : ''}${plural(diff.shared, 'game is', 'games are')} in both reports and ${diff.shared === 1 ? 'is' : 'are'} counted once, in the last report.`);
    if (diff.older) notes.push(`${plural(diff.older, 'game is', 'games are')} not clearly newer than your last report and ${diff.older === 1 ? 'is' : 'are'} left out.`);
    if (notes.length) text.append(el('p', 'since-note', notes.join(' ')));
    section.append(diff.gaps.length ? sinceTable(diff, order) : el('p', 'since-lead since-none', 'None of the gaps we look for showed up on either side.'));
  }

  // The stylesheet comes with the section: only a returning player needs either.
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = new URL('../../css/progress.css', import.meta.url).href;
  const show = () => {
    ($('#phases') ?? $('#gaps')).after(section);
    if (!diff.fresh || !same) return;
    const jump = el('a', 'since-jump', `${diff.fresh} new since your last report`);
    jump.href = '#since';
    $('.kicker').append(' · ', jump);
  };
  css.addEventListener('load', show);
  css.addEventListener('error', show); // plain, but still readable
  document.head.append(css);
}

// ------------------------------------------------------------------ page

// The first board fits the first screen (#331): the height left in the window under the top
// of the first board's column, as --first-fit on `host`. The column's top does not depend on
// the board's size, so this settles at once. CSS decides where it applies (not on phones).
function fitFirstScreen(host, anchor) {
  const MIN = 320; // below this a board is too small to read; it is better to scroll
  const MARGIN = 24; // var(--space-6) under the board
  const set = () => {
    const top = anchor.getBoundingClientRect().top + window.scrollY;
    host.style.setProperty('--first-fit', `${Math.max(MIN, Math.floor(window.innerHeight - top - MARGIN))}px`);
  };
  set();
  window.addEventListener('resize', set);
  document.fonts?.ready.then(set);
}


function render(report, real, stored = [], savedAt = null) {
  const { games } = report;
  // The band always follows the rating, whatever an older import stored.
  const player = { ...report.player, ...bandFor(report.player.rating) };
  const site = SITES[player.site]?.label || player.site;
  for (const e of document.querySelectorAll('[data-out="site"]')) e.textContent = site;
  for (const e of document.querySelectorAll('[data-out="user"]')) e.textContent = player.username;
  for (const e of document.querySelectorAll('[data-out="games"]')) e.textContent = `${games.analysed} games`;

  const rows = rankByImpact(report);
  const seen = rows.filter((r) => r.games > 0);
  const top = seen.slice(0, TOP);
  const rest = rows.filter((r) => !top.includes(r));

  // The answer, first: what holds you back most, and what to do about it.
  if (top.length) {
    $('#report-title').textContent = GAPS[top[0].type].headline;
    $('#report-lead').textContent = GAPS[top[0].type].fix;
    $('#gaps-title').textContent = top.length === 1 ? 'Your biggest gap' : `Your ${top.length} biggest gaps`;
  } else if (report.positions.length) {
    $('#report-title').textContent = 'No clear gap in these games.';
    $('#report-lead').textContent = unnamedLine(report.unnamed);
  } else {
    $('#report-title').textContent = 'No gap stood out in these games.';
    $('#report-lead').textContent = 'None of the moves we checked lost enough to be flagged. More games will give a fuller picture.';
  }
  bandBlock(player);
  if (!real) {
    $('#sample-note').textContent = report.sampleNote;
    $('#start-link').hidden = false;
  } else {
    $('#sample-note').hidden = true;
  }

  const list = $('#gap-list');
  const items = top.map((row, i) => gapItem(row, i + 1));
  list.append(...items);
  for (const li of items) li._drawExample?.();
  const firstExample = items[0]?.querySelector('.example');
  if (firstExample) fitFirstScreen(items[0], firstExample);
  $('#gaps').hidden = !top.length;

  renderPhases(report, stored);
  renderTypes(report);
  if (real) renderSince({ report, games: stored, savedAt }, rows.map((r) => r.type));

  const alsoList = $('#also-list');
  if (rest.length) {
    $('#also-lead').textContent = top.length
      ? 'The other things we look for. They cost you less than the gaps above.'
      : 'What we looked for in these games.';
    alsoList.append(...rest.map(alsoItem));
  } else {
    $('#also-list').closest('section').hidden = true;
  }
  method(report, player);

  // Which "more examples" start open: none, unless the URL says otherwise.
  const want = params.get('open') || 'none';
  items.forEach((li, i) => {
    if (!li._setOpen) return;
    if (want !== 'all' && !want.split(',').includes(String(i + 1))) return;
    li._setOpen(true, { animate: false });
    for (const a of li.getAnimations({ subtree: true })) a.finish(); // the chevron turns at once too
  });
}

// ------------------------------------------------------------------ chrome

mountNav($('#site-header'), { current: 'report', productName: PRODUCT_NAME });
document.title = `${document.title} · ${PRODUCT_NAME}`;

const themeButton = $('#theme-toggle');
function currentTheme() {
  return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function labelTheme() {
  themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
}
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  store.set('theme', next);
  labelTheme();
});
labelTheme();

const results = await loadResultsSoon();
if (results.real) root.dataset.results = 'real';
else replayLink = (await import('./samplelinks.js')).sampleHref;
render(results.report, results.real, results.games, results.savedAt);
