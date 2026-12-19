// The page must not scroll by itself while the user moves pieces or steps through the game (#339).
// Runs in a real browser; skipped when Playwright is not installed. The engine is not needed: the board works
// while the review runs (or when Stockfish is missing), and the redraws it causes are part of what is tested.
//   NODE_PATH="$(npm root -g)" node --test site/js/review/test/scroll.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* no browser here */ }
const skip = chromium ? false : 'playwright is not installed';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

// Ten plies, played on the board from the start position (the first one is the game's own move, then a side line).
const LINE = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5', 'c2c3', 'd7d6'];

const SIZES = [
  { name: 'desktop 1440x900', viewport: { width: 1440, height: 900 } },
  { name: 'phone 390x844', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];

for (const size of SIZES) {
  test(`${size.name}: moving on the board and stepping through moves never scrolls the page`, { skip, timeout: 120000 }, async () => {
    const ctx = await browser.newContext({ viewport: size.viewport, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${server.url}review.html?game=sample-1`);
    await page.waitForSelector('.cb-board');
    await page.waitForTimeout(300);

    // the board in view, with the page scrolled a little so a jump either way would show
    const start = await page.evaluate(() => {
      const b = document.querySelector('#board').getBoundingClientRect();
      const room = document.documentElement.scrollHeight - innerHeight;
      scrollTo(0, Math.max(0, Math.min(room, b.top + scrollY - 16, 40)));
      const r = document.querySelector('#board').getBoundingClientRect();
      return { y: scrollY, top: r.top, bottom: r.bottom, h: innerHeight };
    });
    assert.ok(start.top >= 0 && start.bottom <= start.h + 1, `the board is in view to begin with: ${JSON.stringify(start)}`);

    const at = (sq) => page.evaluate((s) => {
      const el = document.querySelector('#board');
      const r = el.getBoundingClientRect();
      const white = /white at the bottom/.test(el.getAttribute('aria-label'));
      const f = s.charCodeAt(0) - 97;
      const k = Number(s[1]) - 1;
      const col = white ? f : 7 - f;
      const row = white ? 7 - k : k;
      return { x: r.left + (col + 0.5) * (r.width / 8), y: r.top + (row + 0.5) * (r.height / 8) };
    }, sq);
    const press = async (p) => {
      if (size.hasTouch) await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
    };
    const seen = [];
    const where = () => page.evaluate(() => ({ y: scrollY, top: Math.round(document.querySelector('#board').getBoundingClientRect().top) }));

    // 1. ten moves made on the board, click by click (taps on the phone)
    for (const uci of LINE) {
      await press(await at(uci.slice(0, 2)));
      await press(await at(uci.slice(2, 4)));
      await page.waitForTimeout(250);
      seen.push(await where());
    }
    assert.equal((await page.locator('#ml .ml-v').count()) >= 1, true, 'the moves were played (a side line exists)');

    // 2. ten steps with the arrow keys and the buttons under the board
    for (let i = 0; i < 5; i += 1) { await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(120); seen.push(await where()); }
    for (let i = 0; i < 5; i += 1) {
      const b = await page.locator('#t-back').boundingBox();
      await press({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
      await page.waitForTimeout(120);
      seen.push(await where());
    }

    // 3. picks in the move list while the board is in view (clicked in place: no automatic scrolling by the test)
    for (const i of [3, 8, 14, 20]) {
      await page.evaluate((n) => document.querySelectorAll('#ml .ml-m')[n]?.click(), i);
      await page.waitForTimeout(250);
      seen.push(await where());
    }

    for (const s of seen) {
      assert.equal(s.y, start.y, `scrollY stayed ${start.y}: ${JSON.stringify(seen)}`);
      assert.equal(s.top, Math.round(start.top), `the board stayed put: ${JSON.stringify(seen)}`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('phone: a pick in the panel brings the board back only when none of it is on the screen', { skip, timeout: 120000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${server.url}review.html?game=sample-1&ply=6`);
  await page.waitForSelector('#ml .ml-m');
  await page.evaluate(() => { document.body.style.paddingBottom = '1500px'; }); // room to scroll the board away while the review runs
  const scrollToBoard = (offset) => page.evaluate((o) => {
    const b = document.querySelector('#board').getBoundingClientRect();
    scrollTo(0, b.top + scrollY + o);
  }, offset);
  const board = () => page.evaluate(() => { const r = document.querySelector('#board').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, y: scrollY }; });

  // part of the board shows: a pick leaves the page where it is
  await scrollToBoard(200);
  const before = await board();
  await page.evaluate(() => document.querySelectorAll('#ml .ml-m')[2].click());
  await page.waitForTimeout(200);
  assert.equal((await board()).y, before.y, 'a board partly in view is not scrolled to');

  // none of it shows: the pick brings it back
  await page.evaluate(() => scrollTo(0, document.querySelector('#board').getBoundingClientRect().bottom + scrollY + 40));
  assert.ok((await board()).bottom <= 0, 'the board is off the screen');
  await page.evaluate(() => document.querySelectorAll('#ml .ml-m')[4].click());
  await page.waitForTimeout(200);
  const after = await board();
  assert.ok(after.top >= -1 && after.top < 844, `the board came back: ${JSON.stringify(after)}`);
  await ctx.close();
});
