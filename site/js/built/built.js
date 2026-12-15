// "How it was built" page (#201 stage 2, story CB-13).
//
// Fills every number on the page from data.js, links it to its source, and draws
// the two visuals: the timeline of merged pull requests and the Elo verdicts.
// No network requests; everything is in data.js.

import { PRODUCT_NAME, STORAGE_PREFIX } from '../app/config.js';
import {
  COUNTS, COUNT_LINKS, LANES, MODELS, MERGED, MILESTONES,
  VERDICTS, ENGINE, LADDER, pr, issue, file,
} from './data.js';
import { drawTimeline } from './timeline.js';
import { drawVerdicts, formatElo } from './verdicts.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = document.documentElement;

// ------------------------------------------------------------ facts in text

const num = (n) => n.toLocaleString('en-GB');

function spanText(ms) {
  const hours = Math.round(ms / 3600000);
  const days = Math.floor(hours / 24);
  const rest = hours - days * 24;
  return `${days} days and ${rest} hours`;
}

const first = Date.parse(MERGED[0].at);
const last = Date.parse(MERGED[MERGED.length - 1].at);

const FACTS = {
  COUNTS,
  COUNT_LINKS,
  MODELS,
  VERDICTS: VERDICTS.map((v) => ({ ...v, eloText: formatElo(v) })),
  TIME: { span: spanText(last - first) },
  ENGINE: {
    port: { ...ENGINE.port, games: num(ENGINE.port.games) },
    net: {
      ...ENGINE.net,
      paramsText: num(ENGINE.net.params),
      positionsText: `${(ENGINE.net.positions / 1e6).toFixed(1)} million`,
    },
    wasm: { ...ENGINE.wasm, sameText: `${ENGINE.wasm.same[0]} of ${ENGINE.wasm.same[1]}` },
  },
  LADDER,
  AGENTS: file('AGENTS.md'),
};

function lookup(path) {
  const [head, ...rest] = path.split('.');
  if (head === 'PR') return pr(Number(rest[0]));
  if (head === 'ISSUE') return issue(Number(rest[0]));
  let v = FACTS[head];
  for (const k of rest) v = v == null ? undefined : v[k];
  if (v === undefined) throw new Error(`built: no fact "${path}"`);
  return v;
}

// Links get their address here, after first paint; that must not start their
// hover transition, because nothing animates on page load.
root.classList.add('b-settling');
requestAnimationFrame(() => requestAnimationFrame(() => root.classList.toggle('b-settling', false)));

for (const el of $$('[data-fact]')) {
  const v = lookup(el.dataset.fact);
  el.textContent = typeof v === 'number' ? num(v) : String(v);
}
for (const el of $$('[data-href]')) el.href = lookup(el.dataset.href);

for (const el of $$('[data-product-name]')) el.textContent = PRODUCT_NAME;
$('[data-product-name-label]').setAttribute('aria-label', `${PRODUCT_NAME}, home`);

// ----------------------------------------------------------------- visuals

drawTimeline({
  plot: $('#tl-plot'),
  tip: $('#tl-tip'),
  list: $('#tl-list'),
  lanes: LANES,
  counts: COUNTS.laneCounts,
  merged: MERGED,
  milestones: MILESTONES,
  pr,
});

drawVerdicts({ scale: $('#v-scale'), list: $('#v-list'), verdicts: VERDICTS, pr });

// The play page's nine levels, as a staircase of order (not rating).
const ladder = $('#ladder');
LADDER.levels.forEach((name, i) => {
  const li = document.createElement('li');
  li.className = 'step-b';
  li.style.setProperty('--i', String(i));
  li.innerHTML = `<span class="step-block" aria-hidden="true">${i + 1}</span><span class="step-name"></span>`;
  li.lastChild.textContent = name;
  li.setAttribute('aria-label', `Level ${i + 1}, ${name}`);
  ladder.append(li);
});

// ------------------------------------------------------------------- theme

const store = {
  set(k, v) { try { localStorage.setItem(STORAGE_PREFIX + k, v); } catch { /* private mode */ } },
};
const themeButton = $('#theme-toggle');
const currentTheme = () =>
  root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const labelTheme = () =>
  themeButton.setAttribute('aria-label', currentTheme() === 'dark' ? 'Use light theme' : 'Use dark theme');
themeButton.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  store.set('theme', next);
  labelTheme();
  $('#announcer').textContent = next === 'dark' ? 'Dark theme' : 'Light theme';
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', labelTheme);
labelTheme();

