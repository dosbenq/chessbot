// The small interface rules of the review page (#339). node --test site/js/review/test/ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldReveal, listBadge, LIST_BADGES, resultMark, icon, ICONS, NARROW_PX } from '../ui.js';
import { CLASSES } from '../classify.js';

const phone = { width: 390, height: 844 };
const desk = { width: 1440, height: 900 };

test('the page never scrolls to the board on a wide screen, wherever the board is', () => {
  for (const [top, bottom] of [[-900, -10], [1000, 1400], [-50, 600], [100, 980]]) {
    assert.equal(shouldReveal({ top, bottom, ...desk }), false, `${top}..${bottom}`);
  }
  assert.equal(shouldReveal({ top: -900, bottom: -10, width: NARROW_PX + 1, height: 900 }), false);
});

test('on a phone it scrolls only when none of the board is on the screen', () => {
  assert.equal(shouldReveal({ top: -500, bottom: -1, ...phone }), true, 'above the window');
  assert.equal(shouldReveal({ top: 844, bottom: 1200, ...phone }), true, 'below the window');
  assert.equal(shouldReveal({ top: -300, bottom: 40, ...phone }), false, 'a strip of it shows');
  assert.equal(shouldReveal({ top: 600, bottom: 980, ...phone }), false, 'its top shows');
  assert.equal(shouldReveal({ top: 150, bottom: 540, ...phone }), false, 'all of it shows');
});

test('a move made on the board never scrolls the page', () => {
  assert.equal(shouldReveal({ top: -500, bottom: -1, ...phone, fromBoard: true }), false);
});

test('only notable moves get a badge in the move list', () => {
  assert.deepEqual([...LIST_BADGES].sort(), ['blunder', 'brilliant', 'great', 'inaccuracy', 'miss', 'mistake']);
  for (const id of ['book', 'best', 'excellent', 'good']) assert.equal(listBadge(id), false, id);
  for (const c of CLASSES) assert.equal(typeof listBadge(c.id), 'boolean');
});

test('the result is written with proper dashes, nothing when unknown', () => {
  assert.equal(resultMark('1-0'), '1–0');
  assert.equal(resultMark('0-1'), '0–1');
  assert.equal(resultMark('1/2-1/2'), '½–½');
  assert.equal(resultMark(null), '');
  assert.equal(resultMark('unknown'), '');
});

test('icons are hidden from screen readers and drawn in the text colour', () => {
  for (const name of ICONS) {
    const svg = icon(name);
    assert.match(svg, /aria-hidden="true"/);
    assert.match(svg, /stroke="currentColor"/);
    assert.match(svg, /<path|<rect|<circle/, name);
  }
  assert.ok(['first', 'prev', 'play', 'pause', 'next', 'last', 'flip', 'settings'].every((n) => ICONS.includes(n)));
});
