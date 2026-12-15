// The gap report page (#201 stage 1, story CB-9).
//
// Reads a report (today the sample in sample.js; later the real import and
// analysis) and lays it out:
//   1. where you stand: your band now and the next one;
//   2. the three gap types that separate you from the next band most, ranked
//      by the distance between your rate and that band's rate, each with one
//      sentence, one two-dot scale, the games it showed up in, and its
//      positions on demand;
//   3. the other gap types, briefly;
//   4. how it was measured.
//
// Query parameters (for review and screenshots): open=1|2|3|all|none.

import { PRODUCT_NAME, STORAGE_PREFIX, SITES } from '../app/config.js';
import { GAPS, UNITS, EARLY_GAMES } from './copy.js';
import { buildGallery } from './gallery.js';
import { SAMPLE } from './sample.js';

const $ = (s) => document.querySelector(s);
const root = document.documentElement;
const params = new URLSearchParams(location.search);
const SVG_NS = 'http://www.w3.org/2000/svg';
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

// ------------------------------------------------------------------ the numbers

/** Rate per 100 measured games, rounded to a whole number for display. */
const per100 = (n, of) => (of ? Math.round((n / of) * 100) : 0);

/**
 * Every gap type with the player's rate, the current and next band's rates,
 * and the distance to the next band. Sorted: largest distance first.
 */
export function rankGaps(report) {
  const { band, nextBand } = report.player;
  const rows = Object.keys(GAPS).filter((t) => report.gaps[t]).map((type) => {
    const g = report.gaps[type];
    const you = per100(g.games, g.measured);
    const next = report.norms[nextBand][type];
    const now = report.norms[band][type];
    return { type, ...g, you, next, now, distance: you - next, positions: report.positions.filter((p) => p.gap.label === type) };
  });
  return rows.sort((a, b) => b.distance - a.distance || Object.keys(GAPS).indexOf(a.type) - Object.keys(GAPS).indexOf(b.type));
}

/** The top of the scale shared by every gap: the largest rate, rounded up to tens, at least 50. */
function scaleMax(rows) {
  const most = Math.max(...rows.flatMap((r) => [r.you, r.next]));
  return Math.max(50, Math.ceil(most / 10) * 10);
}

// ------------------------------------------------------------------ pieces

function bandBlock(player) {
  const band = $('#band');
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
  band.append(end(player.band, `now · rating ${player.rating}`), line, end(player.nextBand, 'aiming at', true));
}

/** The one visual: the next band and you, two dots on one scale. */
function scale(row, max, nextBand) {
  const unit = UNITS[GAPS[row.type].unit];
  const wrap = el('div', 'scale');
  wrap.setAttribute('aria-hidden', 'true'); // the sentence above says the same in words
  const pct = (v) => `${(Math.min(v, max) / max) * 100}%`;
  const edge = (v) => (v / max < 0.08 ? 'start' : v / max > 0.92 ? 'end' : null);

  const label = (cls, name, v) => {
    const l = el('span', `scale-label ${cls}`);
    l.append(el('span', '', name), el('b', '', String(v)));
    l.style.left = pct(v);
    const e = edge(v);
    if (e) l.dataset.edge = e;
    return l;
  };
  const theirs = label('scale-label--band', `At ${nextBand}`, row.next);
  const yours = label('scale-label--you', 'You', row.you);
  // Close together, the labels turn away from each other: each starts or ends at its dot.
  if (Math.abs(row.you - row.next) / max < 0.25) {
    const youRight = row.you >= row.next;
    yours.dataset.edge = youRight ? 'start' : 'end';
    theirs.dataset.edge = youRight ? 'end' : 'start';
  }
  wrap.append(theirs, yours);

  const track = el('div', 'scale-track');
  const span = el('span', 'scale-span');
  const lo = Math.min(row.you, row.next), hi = Math.max(row.you, row.next);
  span.style.left = pct(lo);
  span.style.right = `calc(100% - ${pct(hi)})`;
  const dot = (cls, v) => { const d = el('span', `scale-dot ${cls}`); d.style.left = pct(v); return d; };
  track.append(span, dot('scale-dot--band', row.next), dot('scale-dot--you', row.you));
  wrap.appendChild(track);

  const axis = el('div', 'scale-axis');
  axis.append(el('span', '', '0'), el('span', '', `${max} ${unit.axis}`));
  wrap.appendChild(axis);
  return wrap;
}

/** "Players at 1600 leave a piece to be taken ... in 24 of 100 games. You do in 41." */
function compareSentence(row, nextBand) {
  const g = GAPS[row.type];
  const unit = UNITS[g.unit];
  const p = el('p', 'gap-compare');
  p.append(`Players at ${nextBand} ${g.they} in `, el('b', 't-num', String(row.next)), ` ${unit.theirs}. You do in `,
    el('b', 't-num', String(row.you)), '.');
  return p;
}

let galleryCount = 0;

function gapItem(row, rank, max, report) {
  const { nextBand } = report.player;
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
  const h = el('h3', 'gap-name', g.name);
  h.id = headId;
  text.appendChild(h);
  text.appendChild(compareSentence(row, nextBand));
  text.appendChild(scale(row, max, nextBand));
  text.appendChild(el('p', 'gap-means', g.means));

  const meta = el('p', 'gap-meta');
  meta.textContent = `${unit.yours(row.games, row.measured)}.`;
  text.appendChild(meta);

  if (row.measured < EARLY_GAMES) {
    const early = el('p', 'early');
    early.append(el('b', '', 'Early signal'),
      `Measured on ${row.measured} games, fewer than ${EARLY_GAMES}, so this figure may still move as more games come in.`);
    text.appendChild(early);
  }

  // Actions: open the positions; practise them (inert until drills exist).
  const actions = el('div', 'gap-actions');
  const n = row.positions.length;
  const galleryId = `gallery-${++galleryCount}`;
  let toggle = null;
  if (n) {
    toggle = el('button', 'btn toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', galleryId);
    toggle.innerHTML = `<span class="toggle-text">Show the positions</span><span class="toggle-count">${n}</span>${CHEVRON}`;
    actions.appendChild(toggle);
  }
  const practise = el('button', 'practise');
  practise.type = 'button';
  practise.setAttribute('aria-disabled', 'true');
  practise.innerHTML = `<span class="practise-label">Practise these positions</span>${ARROW}<span class="soon">Soon</span>`;
  practise.setAttribute('aria-label', 'Practise these positions. Coming soon.');
  actions.appendChild(practise);
  text.appendChild(actions);
  body.appendChild(text);

  if (n) {
    const gallery = el('section', 'gallery');
    gallery.id = galleryId;
    gallery.hidden = true;
    gallery.setAttribute('aria-label', `Positions from your games: ${g.short.toLowerCase()}`);
    const list = el('ol', 'gallery-list');
    list.setAttribute('role', 'list');
    gallery.appendChild(list);
    body.appendChild(gallery);

    let built = false;
    const setOpen = (open, { animate = true } = {}) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.querySelector('.toggle-text').textContent = open ? 'Hide the positions' : 'Show the positions';
      gallery.hidden = !open;
      if (!open) return;
      if (!built) {
        built = true;
        buildGallery(list, row.positions);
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
  }

  li.appendChild(body);
  return li;
}

function alsoItem(row, nextBand) {
  const g = GAPS[row.type];
  const unit = UNITS[g.unit];
  const li = el('li', 'also-item');
  li.appendChild(el('span', 'also-name', g.short));
  const level = row.distance <= 0;
  const tag = el('span', `tag ${level ? 'tag--success' : ''}`, level ? 'Level' : 'Close');
  li.appendChild(tag);
  li.appendChild(el('p', 'also-text', `Players at ${nextBand} ${g.they} in ${row.next} ${unit.theirs}; you do in ${row.you}.`));
  return li;
}

function method(report) {
  const { player, games, engine } = report;
  const box = $('#method-body');
  const site = SITES[player.site]?.label || player.site;
  const ps = [
    `Your last ${games.analysed} games on ${site}, from ${games.from} to ${games.to}, were read in this browser. `
      + `Every one of your moves was scored by this site's own engine at a fixed ${engine.nodes.toLocaleString('en')} nodes, `
      + 'so the same games always give the same report.',
    `A move counts when it lowers your expected score by at least ${engine.threshold.toFixed(2)}, about a pawn in a level position. `
      + 'It is then given one label, and only when the reason has been checked on the board; anything unclear is left out rather than guessed. '
      + 'A gap shows up in a game when at least one move in it carries that label.',
    `The figures for players at ${player.band} and ${player.nextBand} are how often players rated ${player.band} to ${player.nextBand - 1}, `
      + `and ${player.nextBand} to ${player.nextBand + (player.nextBand - player.band) - 1}, show each gap in 100 games. `
      + `A figure from fewer than ${EARLY_GAMES} of your games is marked as an early signal.`,
  ];
  for (const t of ps) box.appendChild(el('p', '', t));
}

// ------------------------------------------------------------------ page

function render(report) {
  const { player, games } = report;
  const site = SITES[player.site]?.label || player.site;
  for (const e of document.querySelectorAll('[data-out="site"]')) e.textContent = site;
  for (const e of document.querySelectorAll('[data-out="user"]')) e.textContent = player.username;
  for (const e of document.querySelectorAll('[data-out="games"]')) e.textContent = `${games.analysed} games`;

  const rows = rankGaps(report);
  const top = rows.slice(0, TOP);
  const rest = rows.slice(TOP);
  const words = ['', 'One gap', 'Two gaps', 'Three gaps'];
  const counted = ['', 'the one difference', 'the two differences', 'the three differences'];

  $('#report-title').textContent = `${words[top.length]} between you and ${player.nextBand}.`;
  $('#report-lead').textContent = `We checked every move of your last ${games.analysed} games and compared them with games of players rated ${player.nextBand}. `
    + `These are ${counted[top.length]} that stand out most, the largest first.`;
  bandBlock(player);
  if (report.sample) $('#sample-note').textContent = report.sampleNote;
  else $('#sample-note').hidden = true;

  const max = scaleMax(rows);
  const list = $('#gap-list');
  const items = top.map((row, i) => gapItem(row, i + 1, max, report));
  list.append(...items);

  const alsoList = $('#also-list');
  if (rest.length) {
    $('#also-lead').textContent = `The other things we look for. On these you are already level with, or close to, players at ${player.nextBand}.`;
    alsoList.append(...rest.map((r) => alsoItem(r, player.nextBand)));
  } else {
    $('#also-list').closest('section').hidden = true;
  }
  method(report);

  // Which galleries start open: the first, unless the URL says otherwise.
  const want = params.get('open') || '1';
  items.forEach((li, i) => {
    if (!li._setOpen) return;
    if (want === 'all' || want.split(',').includes(String(i + 1))) li._setOpen(true, { animate: false });
  });
}

// ------------------------------------------------------------------ chrome

for (const e of document.querySelectorAll('[data-product-name]')) e.textContent = PRODUCT_NAME;
$('.brand').setAttribute('aria-label', `${PRODUCT_NAME}, home`);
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

render(SAMPLE);
