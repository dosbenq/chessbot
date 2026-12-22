// The middlegame page (#242, story CB-31): the board, the themes and the lost games.
// What is counted and said comes from data.js and ../report/causes.js; this file draws it.

import { Board } from '../board/board.js';
import { createMarks } from '../board/arrows.js';
import { Position, moveFromUci, moveUci } from '../gaps/board.js';
import { Line } from '../gaps/facts.js';
import { readResultsSoon, sourceNote } from '../plan/stored.js';
import { buildMiddlegame } from './data.js';
import { GROUPS, NO_CAUSE, OLD_THEMES, PHASES } from '../report/names.js';
import { SAMPLE_NOTE, GAMES_SUB, BIGGEST } from './copy.js';
import { changeWords, chanceNote, plainReason } from '../report/words.js';

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const change = (r) => changeWords(r.expected_before, r.expected_after);

const stored = await readResultsSoon();
const results = stored.state === 'real' ? stored.results : null;
const data = buildMiddlegame(results);
const sample = data.sample;

$('#who').textContent = results ? results.report.player.username : 'sample games';
$('#source-note').textContent = sourceNote(stored, { what: 'these moves', sampleNote: SAMPLE_NOTE });

const lostN = data.lost.length;
$('#lead').textContent = lostN
  ? `${plural(lostN, 'game', 'games')} lost${sample ? ' in the sample' : ''}. Here is why.`
  : 'No game lost. These still cost you points.';
$('#lead-more').textContent = lostN
  ? 'Each cause below is a habit that showed up in your moves, ranked by the lost games it ended, with your own worst examples to look at and practise.'
  : 'None of your analysed games was lost, so there is no decisive mistake to rank. The causes below still show where your moves cost the most.';

/** A small "?" that opens what the card leaves out (css/app.css, `.help`). */
const help = (label, html) => `<details class="help"><summary aria-label="${esc(label)}" title="${esc(label)}">?</summary><div class="help-body">${html}</div></details>`;

// Lucide chevron-left and chevron-right (ISC licence).
const chevron = (d) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

// ---------------------------------------------------------------- boards

/** The three positions of an example: before the move, after it, after the reply's first move. */
function stages(example) {
  const { record } = example;
  const before = Position.fromFen(record.fen);
  const move = moveFromUci(record.move);
  const after = before.pushed(move);
  const out = [
    { key: 'before', label: 'Before', fen: before.fen(), last: null, marks: [], caption: `${record.color === 'white' ? 'White' : 'Black'} to move, move ${record.move_number}.` },
    { key: 'move', label: 'Your move', fen: after.fen(), last: move, marks: [{ from: record.move.slice(0, 2), to: record.move.slice(2, 4), color: 'red' }], caption: `You played ${record.san}.` },
  ];
  const first = (record.reply_line || [])[0];
  if (first && after.isLegal(moveFromUci(first))) {
    const reply = after.pushed(moveFromUci(first));
    out.push({ key: 'reply', label: 'Reply', fen: reply.fen(), last: moveFromUci(first), marks: [{ from: first.slice(0, 2), to: first.slice(2, 4), color: 'violet' }], caption: `The reply: ${Line.fromUcis(after, record.reply_line).numbered()}.` });
  }
  return out;
}

function exampleHtml(theme, ex) {
  return `<p class="mg-reason" data-reason>${esc(plainReason(ex.gap.reason, ex.record))}</p>
  <div class="mg-meta t-caption has-help"><span>Move ${ex.record.move_number}${ex.gap.phase ? `, ${PHASES[ex.gap.phase].short.toLowerCase()}` : ''}</span> <span class="tag tag--danger">${esc(change(ex.record))}</span>${ex.decisive ? ' <span class="tag">Decisive</span>' : ''}${help('The numbers for this move', `<p>${esc(`${ex.label}, ${ex.record.san}. ${chanceNote(ex.record.expected_before, ex.record.expected_after)}`)}</p>`)}</div>
  <div class="mg-actions">
    <a class="btn btn--primary" href="${esc(ex.replay)}" data-replay>Find the better move</a>
    <a class="btn" href="${esc(ex.play)}" data-play>Play it out</a>
  </div>`;
}

function themeHtml(t, i) {
  const info = GROUPS[t.id];
  const max = Math.max(1, lostN);
  const stat = (n, label) => `<div class="mg-stat"><dt class="stat-label">${label}</dt><dd class="stat-num">${n}</dd></div>`;
  const cost = `${t.lostGames ? `${t.lostGames} of ${plural(lostN, 'lost game', 'lost games')} ended on this` : 'No lost game ended on this'}; seen in ${plural(t.moves, 'move', 'moves')} of ${plural(t.games, 'game', 'games')}.`;
  return `<li class="mg-theme card" id="theme-${t.id}" tabindex="-1" aria-labelledby="h-${t.id}">
    <div class="mg-board-col">
      <div class="mg-board" data-board aria-label="Chess board for the example"></div>
      <div class="seg mg-seg" role="group" aria-label="Show the position">
        <button type="button" data-stage="0" aria-pressed="true">Before</button>
        <button type="button" data-stage="1" aria-pressed="false">Your move</button>
        <button type="button" data-stage="2" aria-pressed="false">Reply</button>
      </div>
    </div>
    <div class="mg-text">
      <p class="t-overline mg-rank">Cause <span class="t-num">${i + 1}</span></p>
      <div class="has-help mg-h3row"><h3 class="mg-h3" id="h-${t.id}">${esc(info.short)}</h3>${help(`What ${info.short.toLowerCase()} means`, `<p><b>${esc(info.name)}.</b> ${esc(info.means)}</p>`)}</div>
      <dl class="mg-stats" aria-label="${esc(cost)}">${stat(t.lostGames, lostN ? 'lost games ended here' : 'lost games')}${stat(t.games, 'games')}${stat(t.moves, 'moves')}</dl>
      <div class="mg-bar" aria-hidden="true"><span style="width:${Math.round((t.lostGames / max) * 100)}%"></span></div>
      <p class="mg-habit"><b>One habit:</b> ${esc(info.fix)}</p>
      <div class="mg-example" aria-live="polite">${exampleHtml(t, t.examples[0])}</div>
      ${t.examples.length > 1 ? `<div class="mg-pager" role="group" aria-label="Examples of ${esc(info.short.toLowerCase())}">
        <button type="button" class="btn btn--icon" data-prev aria-label="Previous example" title="Previous example">${chevron('m15 18-6-6 6-6')}</button>
        <span class="t-caption t-num" data-count aria-label="Example 1 of ${t.examples.length}">1 / ${t.examples.length}</span>
        <button type="button" class="btn btn--icon" data-next aria-label="Next example" title="Next example">${chevron('m9 18 6-6-6-6')}</button>
      </div>` : ''}
    </div>
  </li>`;
}

function mountTheme(li, t) {
  const el = li.querySelector('[data-board]');
  const side = () => (t.examples[idx].record.color === 'white' ? 'white' : 'black');
  let idx = 0;
  let stage = 0;
  let list = stages(t.examples[0]);
  const board = new Board(el, { fen: list[0].fen, orientation: side(), movableColor: 'none', stepKeys: true });
  const marks = createMarks(board, { clearOnPress: false, clearOnMove: false });
  const buttons = [...li.querySelectorAll('[data-stage]')];
  const show = (k, animate = true) => {
    stage = Math.min(k, list.length - 1);
    const s = list[stage];
    board.setPosition(s.fen, { animate, lastMove: s.last ? [moveUci(s.last).slice(0, 2), moveUci(s.last).slice(2, 4)] : null });
    marks.set(s.marks.map((m) => ({ ...m })));
    buttons.forEach((b, i) => { b.setAttribute('aria-pressed', String(i === stage)); b.hidden = i >= list.length; });
    el.setAttribute('aria-label', `${s.label}. ${s.caption} ${side() === 'white' ? 'White' : 'Black'} at the bottom.`);
  };
  buttons.forEach((b, i) => b.addEventListener('click', () => show(i)));
  // Several boards share the page, so the arrows act on the one that was clicked or focused.
  li.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to = { ArrowLeft: stage - 1, ArrowRight: stage + 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (to >= 0 && to < list.length) show(to);
  });
  const pick = (n) => {
    idx = (n + t.examples.length) % t.examples.length;
    list = stages(t.examples[idx]);
    board.setOrientation(side());
    li.querySelector('.mg-example').innerHTML = exampleHtml(t, t.examples[idx]);
    const count = li.querySelector('[data-count]');
    if (count) {
      count.textContent = `${idx + 1} / ${t.examples.length}`;
      count.setAttribute('aria-label', `Example ${idx + 1} of ${t.examples.length}`);
    }
    show(0, false);
  };
  li.querySelector('[data-prev]')?.addEventListener('click', () => pick(idx - 1));
  li.querySelector('[data-next]')?.addEventListener('click', () => pick(idx + 1));
  show(0, false);
}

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

const listEl = $('#theme-list');
if (data.themes.length) {
  listEl.innerHTML = data.themes.map(themeHtml).join('');
  [...listEl.children].forEach((li, i) => mountTheme(li, data.themes[i]));
  fitFirstScreen(listEl.firstElementChild, listEl.firstElementChild.querySelector('.mg-board-col'));
} else {
  listEl.innerHTML = `<li class="mg-empty card"><p>The board shows no clear cause for any of the analysed moves. All of them are on the report page.</p></li>`;
}

// ---------------------------------------------------------------- lost games

$('#games-sub').textContent = lostN ? GAMES_SUB : 'Nothing to list.';
$('#game-list').innerHTML = data.lost.map((g) => {
  const d = g.decisive;
  if (!d) return `<li class="mg-row"><span class="mg-row-game">${esc(g.label)}</span><span class="mg-row-main t-subtle">No moves were stored for this game.</span></li>`;
  const r = d.record;
  const tags = d.gap ? `<a class="tag tag--danger" href="#theme-${d.gap.label}">${esc(GROUPS[d.gap.label].short)}</a>` : `<span class="tag">${esc(NO_CAUSE.short)}</span>`;
  const href = `replay.html?game=${encodeURIComponent(g.id)}&ply=${r.ply}`;
  return `<li class="mg-row">
    <span class="mg-row-game">${esc(g.label)}${g.opponent ? ` <span class="t-caption">v ${esc(g.opponent)}</span>` : ''}</span>
    <div class="mg-row-main"><span class="t-mono">${r.move_number}${r.color === 'white' ? '.' : '...'} ${esc(r.san)}</span> <div class="has-help"><span class="t-caption">${esc(change(r).toLowerCase())}${d.clear ? '' : BIGGEST}</span>${help('The numbers for this move', `<p>${esc(chanceNote(r.expected_before, r.expected_after))}</p>`)}</div></div>
    <span class="mg-row-tags">${tags}</span>
    <a class="btn mg-row-go" href="${esc(href)}">Find the better move</a>
  </li>`;
}).join('');

// A link to a theme that lives on under another name (#366), such as one from an older plan.
const moved = OLD_THEMES[/^#theme-(\w+)$/.exec(location.hash)?.[1]];
if (moved) {
  history.replaceState(history.state, '', `#theme-${moved}`);
  document.getElementById(`theme-${moved}`)?.scrollIntoView();
}
