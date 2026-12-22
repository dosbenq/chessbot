// Where a piece in the hand is drawn and where it lands (#376), in Chromium with Playwright:
//
//   NODE_PATH="$(npm root -g)" node --test site/js/board/test/drag.test.mjs
//
// A board of its own is put on a page of the site, so the size and the place on the page are chosen here.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;

before(async () => {
  if (skip) return;
  server = await serve();
  browser = await chromium.launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

// A queen in the middle of an open board: every kind of square is in reach.
const FEN = '7k/8/8/8/3Q4/8/8/K7 w - - 0 1';

async function open({ size = 560, orientation = 'white', fen = FEN, touch = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, hasTouch: touch });
  const page = await ctx.newPage();
  await page.goto(`${server.url}board.html`);
  await page.evaluate(async ([size, orientation, fen]) => {
    const { Board } = await import(new URL('js/board/board.js', location.href).href);
    document.body.innerHTML = `<div style="height:2000px;padding:23.5px 0 0 31.25px"><div style="width:${size}px"><div id="t"></div></div></div>`;
    window.board = new Board(document.getElementById('t'), { fen, orientation });
  }, [size, orientation, fen]);
  return { ctx, page };
}

const boxOf = (page) => page.evaluate(() => { const r = document.getElementById('t').getBoundingClientRect(); return { x: r.x, y: r.y, S: r.width / 8 }; });
const centre = (b, sq, orientation = 'white') => {
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
  return [b.x + ((orientation === 'white' ? f : 7 - f) + 0.5) * b.S, b.y + ((orientation === 'white' ? 7 - r : r) + 0.5) * b.S];
};
/** The centre of the piece in the hand and of its shadow's box, as drawn. */
const inHand = (page) => page.evaluate(() => {
  const mid = (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  return { piece: mid(document.querySelector('.is-dragging')), shadow: mid(document.querySelector('.cb-shadow')) };
});
const near = (got, want, what) => assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 1, `${what}: drawn at ${got}, pointer at ${want}`);
const where = (page) => page.evaluate(() => window.board.chess.board().flat().find((p) => p?.type === 'q').square);

for (const orientation of ['white', 'black']) {
  for (const size of [320, 563, 648]) {
    test(`mouse, ${orientation} at the bottom, ${size} px: the piece stays under the pointer and lands where it is let go`, { skip }, async () => {
      const { ctx, page } = await open({ size, orientation });
      const b = await boxOf(page);
      for (const to of ['d8', 'h4', 'a7', 'g1', 'd1']) {
        await page.evaluate((fen) => window.board.setPosition(fen, { animate: false }), FEN);
        const [hx, hy] = centre(b, 'd4', orientation);
        // Taken by the edge of its square, let go near the edge of the target: only the pointer decides.
        await page.mouse.move(hx + b.S * 0.4, hy - b.S * 0.4);
        await page.mouse.down();
        near((await inHand(page)).piece, [hx + b.S * 0.4, hy - b.S * 0.4], 'on the press');
        const [tx, ty] = centre(b, to, orientation);
        const end = [tx - b.S * 0.42, ty + b.S * 0.42];
        await page.mouse.move(...end, { steps: 4 });
        const hand = await inHand(page);
        near(hand.piece, end, to);
        near(hand.shadow, end, `the shadow, ${to}`);
        await page.mouse.up();
        assert.equal(await where(page), to);
      }
      await ctx.close();
    });
  }
}

test('a finger: the piece is the touch lift above it, and lands on the square under the piece', { skip }, async () => {
  const { ctx, page } = await open({ size: 360, touch: true });
  const b = await boxOf(page);
  const lift = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--touch-lift')));
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
  await touch('touchStart', centre(b, 'd4'));
  for (const sq of ['h4', 'g1', 'd1']) {
    const [x, y] = centre(b, sq);
    await touch('touchMove', [x, y + lift * b.S]);
    await page.waitForFunction(() => document.querySelector('.is-dragging'));
    near((await inHand(page)).piece, [x, y], sq);
  }
  await touch('touchEnd');
  await page.waitForFunction(() => !window.board.drag);
  assert.equal(await where(page), 'd1');
  await ctx.close();
});

test('the piece in the hand is drawn larger, more so under a finger', { skip }, async () => {
  for (const [touch, by] of [[false, 1.1], [true, 1.5]]) {
    const { ctx, page } = await open({ touch });
    const b = await boxOf(page);
    const w = await page.evaluate(([touch, x, y]) => {
      const el = document.getElementById('t');
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 9, pointerType: touch ? 'touch' : 'mouse', button: 0, buttons: 1, clientX: x, clientY: y, bubbles: true }));
      return document.querySelector('.is-dragging').getBoundingClientRect().width;
    }, [touch, ...centre(b, 'd4')]);
    assert.ok(Math.abs(w / b.S - by) < 0.01, `${w / b.S}`);
    await ctx.close();
  }
});

test('the page scrolls during a drag: the piece stays under the pointer and lands where it is seen', { skip }, async () => {
  const { ctx, page } = await open();
  await page.mouse.move(...centre(await boxOf(page), 'd4'));
  await page.mouse.down();
  const at = centre(await boxOf(page), 'd2');
  await page.mouse.move(...at, { steps: 3 });
  await page.evaluate(() => window.scrollBy(0, 70)); // one square of the 560 px board
  await page.waitForFunction(() => window.scrollY === 70);
  await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  near((await inHand(page)).piece, at, 'after the scroll');
  await page.mouse.up();
  assert.equal(await where(page), 'd1');
  await ctx.close();
});

test('let go on a square it cannot reach: it goes home and nothing is moved', { skip }, async () => {
  const { ctx, page } = await open();
  const b = await boxOf(page);
  await page.mouse.move(...centre(b, 'd4'));
  await page.mouse.down();
  await page.mouse.move(...centre(b, 'e6'), { steps: 3 });
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector('.is-returning'));
  assert.equal(await where(page), 'd4');
  const p = await page.evaluate(() => { const r = window.board.pieces.get('d4').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width]; });
  near(p, centre(b, 'd4'), 'home');
  assert.ok(Math.abs(p[2] - b.S) < 0.5, 'at its own size again');
  await ctx.close();
});

test('let go outside the board, on any side: no move', { skip }, async () => {
  const { ctx, page } = await open({ size: 400 });
  const b = await boxOf(page);
  const [x, y] = centre(b, 'd4');
  for (const at of [[x, b.y - 8], [x, b.y + 8 * b.S + 8], [b.x - 8, y], [b.x + 8 * b.S + 8, y]]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(...at, { steps: 3 });
    await page.mouse.up();
    assert.equal(await where(page), 'd4', `let go at ${at}`);
    await page.waitForFunction(() => !document.querySelector('.is-returning'));
  }
  await ctx.close();
});

test('a right press during a drag puts the piece back, whichever button is let go first', { skip }, async () => {
  for (const order of [['left', 'right'], ['right', 'left']]) {
    const { ctx, page } = await open();
    const b = await boxOf(page);
    await page.mouse.move(...centre(b, 'd4'));
    await page.mouse.down();
    await page.mouse.move(...centre(b, 'd7'), { steps: 3 });
    await page.mouse.down({ button: 'right' });
    assert.equal(await page.evaluate(() => window.board.drag), null, 'nothing in the hand');
    for (const button of order) await page.mouse.up({ button });
    await page.mouse.move(...centre(b, 'h4'), { steps: 3 });
    await page.mouse.click(...centre(b, 'h4'));
    assert.equal(await where(page), 'd4');
    await ctx.close();
  }
});

test('the board is turned during a drag: no ghost stays behind', { skip }, async () => {
  const { ctx, page } = await open();
  const b = await boxOf(page);
  await page.mouse.move(...centre(b, 'd4'));
  await page.mouse.down();
  await page.mouse.move(...centre(b, 'd7'), { steps: 3 });
  await page.evaluate(() => window.board.flip());
  await page.mouse.up();
  assert.equal(await page.locator('.cb-ghost').isVisible(), false);
  assert.equal(await where(page), 'd4');
  await ctx.close();
});

test('a scroll alone, with the mouse still, is a drag too', { skip }, async () => {
  const { ctx, page } = await open();
  await page.mouse.move(...centre(await boxOf(page), 'd4'));
  await page.mouse.down();
  await page.evaluate(() => window.scrollBy(0, 140));
  await page.waitForFunction(() => window.scrollY === 140 && document.querySelector('.cb-hl--target:not([hidden])'));
  await page.mouse.up();
  assert.equal(await where(page), 'd2');
  await ctx.close();
});
