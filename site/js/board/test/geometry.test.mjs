// Arrow geometry shared by the board's marks layer and the thumbnails (#338).
//
//   node --test site/js/board/test/geometry.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { arrowGeometry, toScreen } from '../geometry.js';
import { arrowSvg, miniBoard } from '../../review/miniboard.js';

// The token values in css/tokens.css (fractions of a square).
const T = { width: 0.17, headLength: 0.42, headWidth: 0.5, inset: 0.08, corner: 0.03 };
const c = (sq, o = 'white') => { const p = toScreen(sq, o); return { x: p.x + 0.5, y: p.y + 0.5 }; };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('a straight arrow: tail on the start centre, head base on the target square\'s near edge', () => {
  const g = arrowGeometry(c('e2'), c('e4'), T);
  assert.equal(g.body.length, 2);
  assert.deepEqual(g.body[0], c('e2'));
  close(g.body[1].x, 4.5);
  close(g.body[1].y, 4.5 + 0.5); // e4's centre is y 4.5; the base is half a square nearer
  // The head is shrunk by the corner radius so the round stroke lands on the true outline.
  close(g.head[0].y, 4.5 + T.inset + T.corner);
  close(Math.abs(g.head[1].x - g.head[2].x), T.headWidth - 2 * T.corner);
});

test('a knight arrow bends once, at the square two steps along the long leg', () => {
  const g = arrowGeometry(c('g1'), c('f3'), T);
  assert.equal(g.body.length, 3);
  assert.deepEqual(g.body[1], c('g3'));
  close(g.body[2].y, c('f3').y);
  const h = arrowGeometry(c('b1'), c('d2'), T);
  assert.deepEqual(h.body[1], c('d1'));
});

test('thumbnail arrows use the same shape, from the side the board is seen from', () => {
  assert.match(arrowSvg({ from: 'a1', to: 'a8' }, 'white'), /<line x1="0.50" y1="7.50" x2="0.50" y2="1.20"\/>/);
  assert.match(arrowSvg({ from: 'a1', to: 'a8' }, 'black'), /<line x1="7.50" y1="0.50" x2="7.50" y2="6.80"\/>/);
  assert.equal((arrowSvg({ from: 'g1', to: 'f3' }).match(/<line /g) || []).length, 2, 'a knight arrow bends');
});

test('a thumbnail is one SVG: 64 squares (32 dark), the last move washed, white pieces contoured', () => {
  const html = miniBoard('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', { marks: ['e2', 'e4'], set: 'cburnett' });
  assert.equal((html.match(/<rect class="mb-sq /g) || []).length, 64);
  assert.equal((html.match(/<rect class="mb-sq is-dark" /g) || []).length, 32);
  assert.match(html, /<rect class="mb-sq is-dark" x="0" y="7"/, 'a1 is dark');
  assert.match(html, /<rect class="mb-last" x="4" y="6" width="1" height="1"\/><rect class="mb-last" x="4" y="4"/);
  assert.equal((html.match(/<image /g) || []).length, 32);
  const id = /filter id="([^"]+)"/.exec(html)[1];
  const contoured = html.split(`filter="url(#${id})">`)[1].split('</g>')[0];
  assert.equal((contoured.match(/\/w[KQRBNP]\.svg/g) || []).length, 16);
  assert.ok(!/\/b[KQRBNP]\.svg/.test(contoured), 'black pieces are not contoured');
  const again = miniBoard('8/8/8/8/8/8/8/8 w - - 0 1', { set: 'cburnett' });
  assert.notEqual(/filter id="([^"]+)"/.exec(again)[1], id, 'every thumbnail has its own filter id');
});

test('a badge sits on its square, from either side', () => {
  const w = miniBoard('8/8/8/8/8/8/8/8 w - - 0 1', { badge: { square: 'h8', html: 'x' }, set: 'cburnett' });
  assert.match(w, /left:87.5%;top:0%/);
  const b = miniBoard('8/8/8/8/8/8/8/8 w - - 0 1', { orientation: 'black', badge: { square: 'h8', html: 'x' }, set: 'cburnett' });
  assert.match(b, /left:0%;top:87.5%/);
});
