// Crisp pieces (#349): whole-pixel pictures and the Studio set's files.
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

test('the Studio set ships 1x and 2x pictures for every piece', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  for (const c of ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP']) {
    assert.ok(css.includes(`.cb-piece-img.${c} { background-image: image-set(url("../assets/pieces/studio/${c}-512.webp") 1x, url("../assets/pieces/studio/${c}-1024.webp") 2x); }`), c);
  }
});
