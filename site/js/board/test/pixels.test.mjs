// Whole device pixels for the board (#349).
//
//   node --test site/js/board/test/pixels.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pixelNudge } from '../geometry.js';

test('a corner on a fraction of a device pixel is nudged to the nearest whole one', () => {
  assert.equal(pixelNudge(88.15625, 1), -0.1563);
  assert.equal(pixelNudge(75.796875, 2), 0.2031);
  // 75.667 at 3 device pixels per CSS pixel is 227 device pixels: nothing to do.
  assert.equal(pixelNudge(227 / 3, 3), 0);
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    for (const pos of [0, 10.1, 10.5, 33.333, 88.15625]) {
      const n = pixelNudge(pos, dpr);
      assert.ok(Math.abs(n) <= 0.5 / dpr + 1e-4, 'never more than half a device pixel');
      const d = (pos + n) * dpr;
      assert.ok(Math.abs(d - Math.round(d)) < 1e-3, `${pos} at ${dpr}`);
    }
  }
});

test('the board keeps itself on whole pixels and its pictures a whole number of pixels wide', () => {
  const js = readFileSync(new URL('../board.js', import.meta.url), 'utf8');
  assert.match(js, /this\._unsnap = keepOnPixels\(el\)/);
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  assert.match(css, /--cb-inset: round\(nearest, calc\(var\(--cb-sq\) \* \(1 - var\(--cb-piece\)\) \/ 2\), 1px\)/);
});

test('the Studio set ships 1x and 2x pictures for every piece', () => {
  const css = readFileSync(new URL('../../../css/board.css', import.meta.url), 'utf8');
  for (const c of ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP']) {
    assert.ok(css.includes(`.cb-piece-img.${c} { background-image: image-set(url("../assets/pieces/studio/${c}-512.webp") 1x, url("../assets/pieces/studio/${c}-1024.webp") 2x); }`), c);
  }
});
