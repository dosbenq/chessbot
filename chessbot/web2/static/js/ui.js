// Everything around the board: players, move list, status, result banner,
// promotion picker, settings dialog and the speed panel. Each part is redrawn
// only when what it shows has changed.

import { captured, placement } from './fen.js';
import { SETS, install, pieceClass } from './pieces.js';
import { PACKS, play, unlock } from './sound.js';
import { settings, set } from './settings.js';
import { summary } from './perf.js';

export const THEMES = {
  walnut: 'Walnut',
  ocean: 'Ocean',
  moss: 'Moss',
  slate: 'Slate',
  dusk: 'Dusk',
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ------------------------------------------------------------------ players

let playersKey = '';

export function drawPlayers({ orientation, human, opponent, bot, thinking, fen }) {
  const { lost, balance } = captured(placement(fen));
  const level = bot && bot.level ? `Level ${bot.level} · ${bot.strength}` : '';
  const key = [orientation, human, opponent, level, thinking, fen.split(' ')[0]].join('|');
  if (key === playersKey) return;
  playersKey = key;
  const top = $('player-top');
  const bottom = $('player-bottom');
  const humanAtBottom = orientation === human;
  const [youEl, botEl] = humanAtBottom ? [bottom, top] : [top, bottom];
  youEl.querySelector('.name').textContent = 'You';
  youEl.querySelector('.avatar').className = 'avatar you';
  botEl.querySelector('.name').textContent = opponent || 'Opponent';
  for (const el of [youEl, botEl]) el.querySelector('.lvl')?.remove();
  if (level) botEl.querySelector('.name').insertAdjacentHTML('afterend', `<span class="lvl">${esc(level)}</span>`);
  botEl.querySelector('.who').title = bot && bot.details ? `${bot.description} ${bot.details}` : '';
  youEl.querySelector('.who').title = '';
  botEl.querySelector('.avatar').className = 'avatar bot';
  youEl.classList.remove('is-thinking');
  botEl.classList.toggle('is-thinking', !!thinking);
  if (!youEl.querySelector('.thinking')) youEl.querySelector('.who').insertAdjacentHTML('beforeend', '<span class="thinking" aria-hidden="true"><i></i><i></i><i></i></span>');
  if (!botEl.querySelector('.thinking')) botEl.querySelector('.who').insertAdjacentHTML('beforeend', '<span class="thinking" aria-hidden="true"><i></i><i></i><i></i></span>');
  // Each side shows the pieces it has taken: white took black's lost pieces.
  const show = (el, color) => {
    const taken = color === 'white' ? lost.black : lost.white;
    const lead = color === 'white' ? balance : -balance;
    el.querySelector('.captures').innerHTML = taken.map((p) => `<i class="pc ${pieceClass(p)}"></i>`).join('')
      + (lead > 0 ? `<b>+${lead}</b>` : '');
  };
  const humanColor = human;
  show(youEl, humanColor);
  show(botEl, humanColor === 'white' ? 'black' : 'white');
}

// ------------------------------------------------------------------ move list

let shown = null; // the moves now in the list, as "san" or "san?" (pending)
let shownCurrent = -1;

function moveButton(m, ply) {
  const mark = m.mark ? `<span class="mark lbl-${m.label}" title="${m.label}">${m.mark}</span>` : '';
  return `<button type="button" class="mv${m.pending ? ' pending' : ''}" data-ply="${ply}">${esc(m.san)}${mark}</button>`;
}

/**
 * ``moves`` is [{san, pending}], ``current`` the ply on the board. A move added
 * at the end is appended; the list is rebuilt only when earlier moves changed
 * (a take back, a new game), so a long game costs no more per move than a short one.
 */
export function drawMoves(moves, current, onPick) {
  const box = $('moves');
  if (!box.dataset.bound) {
    box.dataset.bound = '1';
    box.addEventListener('click', (e) => {
      const ply = e.target.closest('button.mv')?.dataset.ply;
      if (ply) onPick(Number(ply));
    });
  }
  const keys = moves.map((m) => m.san + (m.pending ? '~' : '') + (m.mark ? `|${m.mark}` : ''));
  const strip = (k) => k.replace(/~$/, '');
  const prefix = shown !== null && shown.length <= keys.length && shown.every((k, i) => strip(k) === strip(keys[i]));
  if (!prefix) {
    let html = '';
    for (let i = 0; i < moves.length; i += 2) {
      html += `<div class="move-row" role="listitem"><span class="num">${i / 2 + 1}.</span>`;
      for (const j of [i, i + 1]) if (j < moves.length) html += moveButton(moves[j], j + 1);
      html += '</div>';
    }
    box.innerHTML = html || '<div class="empty">No moves yet.</div>';
  } else if (keys.length > shown.length) {
    box.querySelector('.empty')?.remove();
    for (let j = shown.length; j < moves.length; j++) {
      if (j % 2 === 0) {
        box.insertAdjacentHTML('beforeend', `<div class="move-row" role="listitem"><span class="num">${j / 2 + 1}.</span>${moveButton(moves[j], j + 1)}</div>`);
      } else {
        box.lastElementChild.insertAdjacentHTML('beforeend', moveButton(moves[j], j + 1));
      }
    }
  }
  if (prefix) { // a move confirmed by the server loses its "pending" look
    for (let j = Math.max(0, shown.length - 2); j < shown.length; j++) {
      if (shown[j] !== keys[j]) box.querySelector(`.mv[data-ply="${j + 1}"]`)?.classList.toggle('pending', !!moves[j].pending);
    }
  }
  const changed = !prefix || keys.length !== shown.length;
  shown = keys;
  if (!changed && current === shownCurrent) return;
  shownCurrent = current;
  box.querySelector('.mv.current')?.classList.remove('current');
  const active = box.querySelector(`.mv[data-ply="${current}"]`);
  if (active) {
    active.classList.add('current');
    const r = active.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - b.height / 2;
  } else if (current === moves.length) {
    box.scrollTop = box.scrollHeight;
  }
}

// ------------------------------------------------------------------ status and banner

export function drawStatus(line, detail, tone = '') {
  const el = $('status');
  el.dataset.tone = tone;
  if ($('status-line').textContent !== line) $('status-line').textContent = line;
  if ($('status-detail').textContent !== detail) $('status-detail').textContent = detail;
}

export function showBanner(status, human) {
  const banner = $('banner');
  if (!status) {
    banner.hidden = true;
    return;
  }
  const outcome = status.winner === 'human' ? 'win' : status.winner === 'bot' ? 'loss' : status.result === '1/2-1/2' ? 'draw' : 'none';
  banner.dataset.outcome = outcome;
  $('banner-result').textContent = status.result === '*' ? '' : status.result.replace('1/2', '½').replace('1/2', '½');
  $('banner-title').textContent = status.title;
  $('banner-text').textContent = status.text;
  $('banner-rematch').textContent = `Rematch as ${human === 'white' ? 'black' : 'white'}`;
  banner.hidden = false;
}

// ------------------------------------------------------------------ promotion picker

export function openPromotion({ square, color, orientation, onPick, onCancel }) {
  const box = $('promo');
  const file = square & 7;
  const col = orientation === 'white' ? file : 7 - file;
  const fromTop = (color === 'white') === (orientation === 'white');
  box.style.left = `${col * 12.5}%`;
  box.classList.toggle('from-bottom', !fromTop);
  const pieces = ['q', 'n', 'r', 'b'];
  const names = { q: 'Queen', n: 'Knight', r: 'Rook', b: 'Bishop' };
  box.innerHTML = pieces.map((p) => {
    const code = color === 'white' ? p.toUpperCase() : p;
    return `<button type="button" data-p="${p}" aria-label="${names[p]}" title="${names[p]}"><i class="pc ${pieceClass(code)}"></i></button>`;
  }).join('') + '<button type="button" class="promo-cancel" data-p="" aria-label="Cancel">&#x2715;&#xFE0E;</button>';
  box.hidden = false;
  const done = (p) => {
    box.hidden = true;
    box.innerHTML = '';
    document.removeEventListener('keydown', onKey, true);
    if (p) onPick(p);
    else onCancel();
  };
  const onKey = (e) => {
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(''); }
    else if (pieces.includes(key)) { e.preventDefault(); e.stopPropagation(); done(key); }
  };
  document.addEventListener('keydown', onKey, true);
  box.onclick = (e) => {
    const btn = e.target.closest('button');
    if (btn) done(btn.dataset.p);
  };
  box.querySelector('button').focus({ preventScroll: true });
  return () => { if (!box.hidden) done(''); };
}

// ------------------------------------------------------------------ settings dialog

function radios(container, options, key) {
  container.innerHTML = options.map(([value, label, extra = '']) =>
    `<button type="button" role="radio" data-value="${value}" aria-checked="false"${extra}>${label}</button>`).join('');
  bindRadios(container, key);
}

function bindRadios(container, key) {
  const sync = () => {
    for (const btn of container.querySelectorAll('[role=radio]')) btn.setAttribute('aria-checked', String(btn.dataset.value === settings[key]));
  };
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('[role=radio]');
    if (!btn) return;
    set(key, btn.dataset.value);
    unlock();
    if (key === 'sound') play('move');
    sync();
  });
  container.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const items = [...container.querySelectorAll('[role=radio]')];
    const i = items.findIndex((b) => b.dataset.value === settings[key]);
    const next = items[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? items.length - 1 : 1)) % items.length];
    next.click();
    next.focus();
  });
  sync();
  return sync;
}

/** A small board of ``cols`` columns holding ``pieces`` (FEN letters, '' for an empty square). */
function miniBoard(pieces, cols, extra = '') {
  return `<span class="mini" style="--cols:${cols}"${extra}>`
    + pieces.map((p) => (p ? `<i class="pc ${pieceClass(p)}"></i>` : '<i class="pc empty"></i>')).join('') + '</span>';
}

// What each picker tile shows: a piece-set tile shows its pieces on the
// current board colours, a board tile shows the current pieces on its colours,
// so every tile is a live preview of what choosing it gives.
const SET_SAMPLE = ['k', 'q', 'n', 'P', 'B', 'R'];
const THEME_SAMPLE = ['r', '', 'k', '', 'N', 'P'];
const LIVE_SAMPLE = ['r', 'n', 'b', 'q', 'k', 'p', 'P', 'N', 'B', 'Q', 'K', 'R'];

export function setupStyles(classicAvailable) {
  const dialog = $('styles');
  const open = () => { if (!dialog.open) dialog.showModal(); };
  $('open-styles').addEventListener('click', open);
  $('settings-styles').addEventListener('click', () => { $('settings').close(); open(); });

  $('style-live').innerHTML = miniBoard(LIVE_SAMPLE, 6);

  const themes = $('set-theme');
  themes.innerHTML = Object.entries(THEMES).map(([id, label]) =>
    `<button type="button" role="radio" data-value="${id}" class="swatch theme-${id}" aria-label="${label} board" aria-checked="false">`
    + `${miniBoard(THEME_SAMPLE, 3)}<span>${label}</span></button>`).join('');
  bindRadios(themes, 'theme');

  const sets = $('set-pieces');
  const available = Object.entries(SETS).filter(([, s]) => !s.needsServer || classicAvailable);
  for (const [id] of available) install(id);
  sets.innerHTML = available.map(([id, s]) =>
    `<button type="button" role="radio" data-value="${id}" class="piece-set preview-${id}" aria-label="${s.label} pieces" aria-checked="false">`
    + `${miniBoard(SET_SAMPLE, 3)}<span>${s.label}</span></button>`).join('');
  bindRadios(sets, 'pieces');
}

export function setupSettings(classicAvailable) {
  const dialog = $('settings');
  $('open-settings').addEventListener('click', () => dialog.showModal());
  setupStyles(classicAvailable);

  radios($('set-sound'), Object.entries(PACKS).map(([id, [label]]) => [id, label]), 'sound');
  bindRadios($('set-appearance'), 'appearance');

  const volume = $('set-volume');
  volume.value = settings.volume;
  volume.addEventListener('input', () => set('volume', Number(volume.value)));
  volume.addEventListener('change', () => { unlock(); play('move'); });

  const checks = { 'set-muted': 'muted', 'set-coords': 'coords', 'set-hints': 'hints', 'set-autoqueen': 'autoQueen', 'set-perf': 'showPerf', 'set-evalbar': 'evalBar' };
  for (const [id, key] of Object.entries(checks)) {
    const box = $(id);
    box.checked = settings[key];
    box.addEventListener('change', () => set(key, box.checked));
  }
  const selects = { 'set-animation': 'animation', 'set-premove-promo': 'premovePromotion', 'set-reply-delay': 'replyDelay' };
  for (const [id, key] of Object.entries(selects)) {
    const box = $(id);
    box.value = settings[key];
    box.addEventListener('change', () => set(key, typeof settings[key] === 'number' ? Number(box.value) : box.value));
  }
  return () => { // re-sync controls after a change from elsewhere (another tab, the mute key)
    $('set-muted').checked = settings.muted;
    volume.value = settings.volume;
    for (const [id, key] of Object.entries(checks)) $(id).checked = settings[key];
    for (const [id, key] of Object.entries(selects)) $(id).value = settings[key];
    for (const group of ['set-theme', 'set-pieces', 'set-sound', 'set-appearance']) {
      const key = { 'set-theme': 'theme', 'set-pieces': 'pieces', 'set-sound': 'sound', 'set-appearance': 'appearance' }[group];
      for (const btn of $(group).querySelectorAll('[role=radio]')) btn.setAttribute('aria-checked', String(btn.dataset.value === settings[key]));
    }
  };
}

// ------------------------------------------------------------------ speed panel

const fmt = (v) => (v == null ? '\u2013' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);

export function drawPerf() {
  const panel = $('perf');
  panel.hidden = !settings.showPerf;
  if (panel.hidden) return;
  const s = summary();
  const med = (st) => (st ? fmt(st.median) : '\u2013');
  const row = (label, st, note = '') => `<tr><th>${label}</th><td>${st ? `${fmt(st.median)} <small>median of ${st.n}, p90 ${fmt(st.p90)}, worst ${fmt(st.max)}${note}</small>` : '\u2013'}</td></tr>`;
  const kinds = ['drag', 'click', 'typed'].filter((k) => s[k]).map((k) => `${k} ${med(s[k])}`).join(', ');
  const last = (st) => (st ? `${st.last.toFixed(0)} ms` : '\u2013');
  const reply = s.thinking || s.drawing
    ? `<tr><th>Opponent's last reply</th><td>${last(s.thinking)} thinking + ${last(s.delivery)} delivery + ${last(s.drawing)} drawing</td></tr>`
    : '<tr><th>Opponent\'s last reply</th><td>\u2013</td></tr>';
  const dropped = s.dropped ? `${s.dropped.last} <small>in the last animation; ${s.dropped.max} at most in ${s.dropped.n}</small>` : '\u2013';
  $('perf-body').innerHTML = row('Your move to screen', s.move, kinds ? `<br>${kinds}` : '')
    + reply
    + row('Opponent thinking (server)', s.thinking)
    + row('Reply received to screen', s.drawing)
    + `<tr><th>Dropped frames</th><td>${dropped}</td></tr>`
    + row('Pick-up to screen', s.lift)
    + `<tr><th>Dropped frames while dragging</th><td>${s.dragDropped ? `${s.dragDropped.last} <small>in the last drag (${s.dragFrames.last} frames); ${s.dragDropped.max} at most in ${s.dragDropped.n}</small>` : '–'}</td></tr>`
    + row('Pointer-down to paint (browser)', s.evDown, '; only inputs of 16 ms or more are reported')
    + row('Pointer-up to paint (browser)', s.evUp)
    + row('Key press to paint (browser)', s.evKey)
    + `<tr><th>Long frames or tasks</th><td>${s.longFrames ? `${s.longFrames.n} <small>worst ${fmt(s.longFrames.max)}</small>` : '0 <small>none seen (or not supported)</small>'}</td></tr>`
    + `<tr><th>Last evaluation (bar)</th><td>${s.evaluation ? `${last(s.evaluation)} <small>on the server, in its own thread: not on the move path</small>` : '\u2013'}</td></tr>`;
}
