// Game review is in the header on every page, and the closed phone menu does not steal taps (#307, #305).
//   NODE_PATH="$(npm root -g)" node --test site/js/nav/test/nav-review.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SECTIONS } from '../nav.js';
import { serve } from '../../app/test/server.mjs';

test('the header lists Game review next to the Analysis board', () => {
  const ids = SECTIONS.map((s) => s.id);
  assert.equal(ids[ids.indexOf('analysis') - 1], 'review');
  assert.deepEqual(SECTIONS.find((s) => s.id === 'review'), { id: 'review', label: 'Game review', href: 'review.html' });
});

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* no browser here */ }
const skip = chromium ? false : 'playwright is not installed';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

for (const page of ['index.html', 'analysis.html', 'review.html', 'replay.html', 'plan.html']) {
  test(`${page}: Game review is in the header`, { skip }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    await p.goto(`${server.url}${page}`);
    const link = p.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Game review' });
    assert.equal(await link.getAttribute('href'), 'review.html');
    await ctx.close();
  });
}

test('review.html marks Game review as the current page', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  await p.goto(`${server.url}review.html`);
  assert.equal(await p.locator('.nav [aria-current="page"]').textContent(), 'Game review');
  await ctx.close();
});

test('phone: a tap on the board does not follow a hidden Practice link (#305)', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await p.goto(`${server.url}analysis.html`);
  await p.waitForSelector('.cb-board, [data-board], #board *');
  const start = p.url();
  // The state that stole taps: Practice opened inside the menu, then the menu closed again.
  await p.getByRole('button', { name: 'Menu' }).click();
  await p.getByRole('button', { name: 'Practice' }).click();
  assert.ok(await p.getByRole('link', { name: /^Openings/ }).isVisible(), 'opened, the Practice links work');
  await p.getByRole('button', { name: 'Menu' }).click();
  await p.waitForTimeout(400);
  // Closed menu: none of the links in it can be hit.
  const hit = await p.evaluate(() => [...document.querySelectorAll('.nav a, .nav button')].filter((el) => {
    const r = el.getBoundingClientRect();
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return t === el || el.contains(t);
  }).length);
  assert.equal(hit, 0, 'no closed-menu link is hit-testable');
  // Tap the board squares where the hidden links used to sit, just under the header.
  const board = (await p.locator('#board, .cb-board').first().boundingBox());
  for (const fy of [0.1, 0.3, 0.5]) await p.touchscreen.tap(board.x + board.width / 2, board.y + board.height * fy);
  await p.waitForTimeout(300);
  assert.equal(p.url(), start, 'the tap stayed on the page');
  await ctx.close();
});

for (const width of [720, 768, 859, 860, 1024]) {
  test(`the header never makes the page scroll sideways at ${width} px`, { skip }, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    const p = await ctx.newPage();
    for (const page of ['review.html', 'index.html']) {
      await p.goto(`${server.url}${page}`);
      await p.waitForSelector('.nav', { state: 'attached' });
      const w = await p.evaluate(() => document.documentElement.scrollWidth);
      assert.equal(w, width, `${page} at ${width} px`);
      // The theme and Settings buttons stay on screen.
      const right = await p.evaluate(() => Math.max(...[...document.querySelectorAll('.top button')].map((b) => b.getBoundingClientRect().right)));
      assert.ok(right <= width, `buttons end at ${right}`);
    }
    await ctx.close();
  });
}
