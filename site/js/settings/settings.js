// The settings panel (#231, story CB-24): piece style, board colours, theme and motion.
// One small dialog, opened from the header's Settings button (js/nav/nav.js).
//
//   import { openSettings, applySavedSettings } from '../settings/settings.js';
//
// Choices live in localStorage under gf-pieces, gf-board, gf-theme and gf-motion (the
// same keys the pages' inline <head> script already reads) and are written to <html> as
// data-pieces, data-board, data-theme and data-motion. With no theme saved the attribute
// is absent and the system decides. Nothing here is sent anywhere.
//
// The panel is a native modal <dialog>: the browser traps focus inside it, closes it on
// Escape and puts focus back on the button that opened it.

export const PIECE_SETS = [
  { id: 'cburnett', name: 'Cburnett', licence: 'GPL 2+', credit: 'Colin M.L. Burnett' },
  // Our own set (#349), optional; Cburnett stays the default, rendered in 3D and shipped as pictures; its .svg
  // files are flat drawings of the same shapes, for thumbnails.
  { id: 'studio', name: 'Studio', licence: 'MIT', credit: 'the chessbot contributors', raster: true },
  { id: 'chessnut', name: 'Chessnut', licence: 'Apache 2.0', credit: 'Alexis Luengas' },
  { id: 'merida', name: 'Merida', licence: 'GPL 2+', credit: 'Armando Hernandez Marroquin' },
  { id: 'fantasy', name: 'Fantasy', licence: 'MIT', credit: 'Maurizio Monge' },
  { id: 'spatial', name: 'Spatial', licence: 'MIT', credit: 'Maurizio Monge' },
];
export const BOARDS = [{ id: 'green', name: 'Green' }, { id: 'stone', name: 'Stone' }, { id: 'tide', name: 'Tide' }];
// What a visitor sees until they choose (the first entry of each list above).
export const DEFAULTS = { pieces: PIECE_SETS[0].id, board: BOARDS[0].id };
const THEMES = [{ id: 'system', name: 'System' }, { id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }];
const MOTIONS = [{ id: 'full', name: 'Full' }, { id: 'reduce', name: 'Reduced' }];

const PIECE_ROOT = new URL('../../assets/pieces/', import.meta.url);
// Importable without a DOM (the unit tests import SECTIONS from nav.js in Node).
const root = globalThis.document?.documentElement;

// The panel brings its own styles, so a page that did not link css/settings.css still gets them.
(function ensureStyles() {
  if (!globalThis.document) return;
  const href = new URL('../../css/settings.css', import.meta.url).href;
  const has = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href);
  if (has) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
})();

const read = (k) => { try { return localStorage.getItem(`gf-${k}`); } catch { return null; } };
const write = (k, v) => { try { if (v == null) localStorage.removeItem(`gf-${k}`); else localStorage.setItem(`gf-${k}`, v); } catch { /* private mode */ } };

/** The values the page is showing now (what the panel's controls select). */
export function currentSettings() {
  const sys = (q) => matchMedia(q).matches;
  const pick = (list, v, fallback) => (list.some((o) => o.id === v) ? v : fallback);
  return {
    pieces: pick(PIECE_SETS, root.getAttribute('data-pieces'), DEFAULTS.pieces),
    board: pick(BOARDS, root.getAttribute('data-board'), DEFAULTS.board),
    theme: pick(THEMES, root.getAttribute('data-theme'), 'system'),
    motion: pick(MOTIONS, root.getAttribute('data-motion'), sys('(prefers-reduced-motion: reduce)') ? 'reduce' : 'full'),
  };
}

/** Put the saved choices on <html>. Safe to call on every page, any number of times. */
export function applySavedSettings() {
  const lists = { pieces: PIECE_SETS, board: BOARDS, theme: THEMES, motion: MOTIONS };
  for (const [key, list] of Object.entries(lists)) {
    if (root.hasAttribute(`data-${key}`)) continue;
    const v = read(key);
    if (v && v !== 'system' && list.some((o) => o.id === v)) root.setAttribute(`data-${key}`, v);
  }
}

/** Change one setting: show it, save it, and tell whoever listens. */
export function setSetting(key, value) {
  if (key === 'theme' && value === 'system') {
    root.removeAttribute('data-theme');
    write('theme', null);
  } else {
    root.setAttribute(`data-${key}`, value);
    write(key, value);
  }
  document.dispatchEvent(new CustomEvent('gf:settings', { detail: { key, value } }));
}

// ------------------------------------------------------------------ the panel

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

// A 4 by 2 mini board in the colours now chosen: white pieces above, black below.
const PREVIEW = [['wK', 'wQ', 'wN', 'wP'], ['bK', 'bQ', 'bN', 'bP']];
function preview(set) {
  const b = el('span', 'st-mini');
  b.setAttribute('aria-hidden', 'true');
  PREVIEW.forEach((row, r) => row.forEach((code, c) => {
    const sq = el('span', (r + c) % 2 ? 'st-sq st-sq--dark' : 'st-sq');
    const img = new Image();
    img.alt = '';
    img.draggable = false;
    if (PIECE_SETS.find((o) => o.id === set)?.raster) {
      img.srcset = `${new URL(`${set}/${code}-512.webp`, PIECE_ROOT).href} 1x, ${new URL(`${set}/${code}-1024.webp`, PIECE_ROOT).href} 2x`;
    }
    img.src = new URL(`${set}/${code}.svg`, PIECE_ROOT).href;
    sq.append(img);
    b.append(sq);
  }));
  return b;
}

function swatch(board) {
  const b = el('span', 'st-swatch');
  b.setAttribute('aria-hidden', 'true');
  b.dataset.board = board;
  for (let i = 0; i < 8; i++) b.append(el('span', (i + (i >> 2)) % 2 ? 'st-sq st-sq--dark' : 'st-sq'));
  return b;
}

let dialog = null;
let uid = 0;

function group(legend, hint, key, options, kind) {
  const id = `st-${key}-${++uid}`;
  const fs = el('fieldset', `st-group st-group--${kind}`);
  fs.dataset.key = key;
  fs.append(el('legend', 'st-legend', legend));
  if (hint) fs.append(el('p', 'st-hint', hint));
  const list = el('div', `st-options st-options--${kind}`);
  for (const o of options) {
    const label = el('label', kind === 'seg' ? 'st-seg-opt' : 'st-card');
    const input = el('input', 'st-radio');
    input.type = 'radio';
    input.name = id;
    input.value = o.id;
    label.append(input);
    if (kind === 'pieces') label.append(preview(o.id));
    if (kind === 'board') label.append(swatch(o.id));
    const name = el('span', 'st-name', o.name);
    // The default is marked inside the name row (#349), so every card keeps one text row and
    // the names line up across the grid.
    if (o === options[0] && (kind === 'pieces' || kind === 'board')) name.append(el('span', 'st-default', 'Default'));
    label.append(name);
    if (kind === 'pieces') {
      const m = el('span', 'st-meta', o.licence);
      label.append(m);
      label.title = `${o.name} by ${o.credit}, ${o.licence}`;
    }
    list.append(label);
  }
  fs.append(list);
  fs.addEventListener('change', (e) => { if (e.target.matches('input')) setSetting(key, e.target.value); });
  return fs;
}

function build() {
  const d = el('dialog', 'st-dialog');
  d.setAttribute('aria-labelledby', 'st-title');

  const head = el('div', 'st-head');
  head.append(el('h2', 'st-title', 'Settings'));
  head.firstChild.id = 'st-title';
  const close = el('button', 'btn btn--ghost st-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close settings');
  close.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M5 5l10 10M15 5L5 15"/></svg>';
  close.addEventListener('click', () => d.close());
  head.append(close);

  const body = el('div', 'st-body');
  const pair = el('div', 'st-pair');
  pair.append(group('Theme', null, 'theme', THEMES, 'seg'), group('Motion', null, 'motion', MOTIONS, 'seg'));
  body.append(
    group('Piece style', null, 'pieces', PIECE_SETS, 'pieces'),
    group('Board colours', null, 'board', BOARDS, 'board'),
    pair,
  );

  const foot = el('p', 'st-foot', 'Saved in this browser only. Studio is ours; the other piece sets come from the Lichess open piece library. Each set\u2019s licence and credit are in its folder.');

  d.append(head, body, foot);

  // A press on the dim area outside the panel closes it.
  d.addEventListener('click', (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  });
  d.addEventListener('close', () => document.documentElement.classList.remove('st-open'));
  document.body.append(d);
  return d;
}

function sync() {
  const now = currentSettings();
  for (const fs of dialog.querySelectorAll('.st-group')) {
    for (const i of fs.querySelectorAll('input')) i.checked = i.value === now[fs.dataset.key];
  }
}

/** Open the panel. Focus returns to the button that opened it when it closes. */
export function openSettings() {
  if (!dialog) {
    dialog = build();
    document.addEventListener('gf:settings', () => { if (dialog.open) sync(); });
  }
  sync();
  if (!dialog.open) dialog.showModal();
}

if (root) applySavedSettings();
