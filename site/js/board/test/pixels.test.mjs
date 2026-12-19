// Crisp pieces (#349): whole-pixel pictures, a lifted piece drawn at its size, Cburnett by
// default and the optional Studio set's files.
//
//   node --test site/js/board/test/pixels.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('piece pictures are a whole number of pixels wide and start on a pixel', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  assert.match(css, /--cb-inset: round\(nearest, calc\(var\(--cb-sq\) \* \(1 - var\(--cb-piece\)\) \/ 2\), 1px\)/);
  assert.match(css, /background-size: calc\(100% - 2 \* var\(--cb-inset\)\) calc\(100% - 2 \* var\(--cb-inset\)\);/);
});

test('a lifted piece is not a will-change layer, so it is drawn at its lifted size, not stretched', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  const rule = /\.cb-piece\.is-dragging \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /scale: var\(--cb-lift-scale\)/);
  assert.ok(!rule.includes('will-change'), rule);
});

test('Cburnett is drawn from its SVG files by default', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  for (const c of ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP']) {
    assert.ok(css.includes(`\n.cb-piece-img.${c} { background-image: url("../assets/pieces/cburnett/${c}.svg"); }`), c);
  }
});

test('the Studio set ships 1x and 2x pictures for every piece', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  for (const c of ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP']) {
    assert.ok(css.includes(`:root[data-pieces="studio"] .cb-piece-img.${c} { background-image: image-set(url("../assets/pieces/studio/${c}-512.webp") 1x, url("../assets/pieces/studio/${c}-1024.webp") 2x); }`), c);
  }
});
