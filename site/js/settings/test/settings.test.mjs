// The default look (#317): Cburnett pieces on the Green board, and saved choices still win.
// settings.js reads <html> attributes, so a tiny stand-in for the document is put in place first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const attrs = new Map();
const store = new Map();
const rootEl = {
  getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
  setAttribute: (k, v) => attrs.set(k, String(v)),
  removeAttribute: (k) => attrs.delete(k),
  hasAttribute: (k) => attrs.has(k),
};
globalThis.document = { documentElement: rootEl, querySelectorAll: () => [], createElement: () => ({}), head: { append() {} }, dispatchEvent() {} };
globalThis.matchMedia = () => ({ matches: false });
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };

const { currentSettings, applySavedSettings, PIECE_SETS, BOARDS, DEFAULTS } = await import('../settings.js');
const reset = () => { attrs.clear(); store.clear(); };
const here = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('a fresh browser is Cburnett on Green', () => {
  reset();
  applySavedSettings();
  assert.deepEqual({ pieces: currentSettings().pieces, board: currentSettings().board }, { pieces: 'cburnett', board: 'green' });
  assert.equal(rootEl.hasAttribute('data-pieces'), false, 'no attribute is forced on the page');
});

test('the lists put the defaults first', () => {
  assert.equal(PIECE_SETS[0].id, 'cburnett');
  assert.ok(!PIECE_SETS.some((s) => s.id === 'studio'), 'the Studio set was dropped (#349)');
  assert.equal(BOARDS[0].id, 'green');
  assert.deepEqual(DEFAULTS, { pieces: 'cburnett', board: 'green' });
  assert.deepEqual(BOARDS.map((b) => b.id), ['green', 'stone', 'tide']);
  assert.ok(PIECE_SETS.some((s) => s.id === 'chessnut'), 'Chessnut stays a choice');
});

test('saved choices still win, including an old saved chessnut', () => {
  reset();
  store.set('gf-pieces', 'chessnut');
  store.set('gf-board', 'tide');
  applySavedSettings();
  assert.deepEqual({ pieces: currentSettings().pieces, board: currentSettings().board }, { pieces: 'chessnut', board: 'tide' });
  reset();
  store.set('gf-board', 'stone');
  applySavedSettings();
  assert.equal(currentSettings().board, 'stone');
});

test('an unknown saved value falls back to the default', () => {
  reset();
  store.set('gf-pieces', 'nope');
  store.set('gf-board', 'nope');
  applySavedSettings();
  assert.deepEqual({ pieces: currentSettings().pieces, board: currentSettings().board }, { pieces: 'cburnett', board: 'green' });
});

test('a browser that saved the dropped Studio set (#349) gets Cburnett', () => {
  reset();
  store.set('gf-pieces', 'studio');
  applySavedSettings();
  assert.equal(rootEl.hasAttribute('data-pieces'), false, 'studio is not put on the page');
  assert.equal(currentSettings().pieces, 'cburnett');
  attrs.set('data-pieces', 'studio');
  assert.equal(currentSettings().pieces, 'cburnett', 'even if a page already carries it');
});

test('board.css draws Cburnett unless another set is chosen, and defines Green', () => {
  const css = here('../../../css/board.css');
  const plain = css.split('\n').filter((l) => /^\.cb-piece-img\.[wb][KQRBNP] /.test(l));
  assert.equal(plain.length, 12);
  assert.ok(plain.every((l) => l.includes('/pieces/cburnett/')), 'every unattributed rule is Cburnett');
  assert.ok(!css.includes('studio'), 'no Studio rules are left');
  assert.equal(css.split('\n').filter((l) => l.startsWith(':root[data-pieces="chessnut"]')).length, 12);
  assert.match(css, /:root:not\(\[data-board\]\),\s*\[data-board="green"\]\s*\{[^}]*--board-light: #eeeed2;[^}]*--board-dark: #769656;/);
});

test('board.js falls back to the same set', () => {
  const js = here('../../board/board.js');
  assert.match(js, /const SETS = \['cburnett', 'chessnut'/);
  assert.ok(!js.includes('studio'), 'a saved studio is not applied');
  assert.match(js, /getAttribute\('data-pieces'\) \|\| SETS\[0\]/);
  assert.ok(!js.includes("|| 'chessnut'"));
});

test('Stone and Tide boards get the stock last-move tint and arrow green back, and coordinates take the other square\'s colour', () => {
  const css = here('../../../css/board.css');
  assert.match(css, /\[data-board="stone"\],\s*\[data-board="tide"\]\s*\{[^}]*--hl-last-move: rgb\(255 217 90 \/ 0\.5\);[^}]*--mark-green: #147a3a;/);
  assert.ok(css.includes('--board-coord-on-dark: color-mix(in oklab, var(--cb-light), white 12%)'));
  assert.ok(css.includes('--board-coord-on-light: color-mix(in oklab, var(--cb-dark), black 18%)'));
});

test('sound is on until it is turned off, and the choice is kept (#372)', () => {
  reset();
  assert.equal(currentSettings().sound, 'on');
  store.set('gf-sound', 'off');
  applySavedSettings();
  assert.equal(currentSettings().sound, 'off');
});
