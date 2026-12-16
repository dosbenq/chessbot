// Browser checks and review screenshots for the "How it was built" page
// (#201 stage 2). Serves site/ over http, opens built.html in Chromium, and
// fails on any console error, unfilled fact, link that does not point at this
// repository, horizontal overflow at 390 px, or broken keyboard path through the
// timeline. Then writes full-page screenshots, light and dark, desktop and phone,
// into site/built-shots/ (review only).
//
//   NODE_PATH="$(npm root -g)" node site/js/built/test/check.mjs [--no-shots]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'built-shots');
const shots = !process.argv.includes('--no-shots');

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const REPO = 'https://github.com/dosbenq/chessbot/';

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

async function open(device, theme, extra = {}) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, ...extra });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  await page.goto(`${server.url}built.html?theme=${theme}`);
  await page.waitForSelector('#tl-plot svg .tl-dot');
  await page.evaluate(() => document.fonts.ready);
  return { ctx, page, problems };
}

for (const theme of ['light', 'dark']) {
  for (const device of Object.keys(DEVICES)) {
    const { ctx, page, problems } = await open(device, theme);
    await check(`${device} ${theme}: facts filled, links point at the repository`, async () => {
      const r = await page.evaluate(() => ({
        empty: [...document.querySelectorAll('[data-fact]')].filter((e) => !e.textContent.trim()).length,
        bad: [...document.querySelectorAll('main a[href]')].map((a) => new URL(a.getAttribute('href'), location.href).href)
          .filter((h) => !h.startsWith('https://github.com/dosbenq/chessbot/') && !/\/$|index\.html$/.test(new URL(h).pathname)),
        noHref: [...document.querySelectorAll('main a:not([href])')].length,
        dots: document.querySelectorAll('.tl-dot').length,
        rows: document.querySelectorAll('.v-row').length,
        list: document.querySelectorAll('#tl-list li').length,
      }));
      assert.equal(r.empty, 0, 'empty facts');
      assert.deepEqual(r.bad, [], 'links outside the repository');
      assert.equal(r.noHref, 0, 'links without href');
      assert.equal(r.dots, r.list, 'every dot is in the list');
      assert.ok(r.dots > 0 && r.rows > 0);
    });
    await check(`${device} ${theme}: no horizontal overflow`, async () => {
      const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(w[0] <= w[1], `scrollWidth ${w[0]} > ${w[1]}`);
    });
    if (shots) {
      await mkdir(OUT, { recursive: true });
      await page.screenshot({ path: join(OUT, `${device}-${theme}.png`), fullPage: true });
    }
    await check(`${device} ${theme}: no console errors`, async () => assert.deepEqual(problems, []));
    await ctx.close();
  }
}

// Keyboard: Tab reaches the chart once; arrows move along and between lanes; the
// tip follows; Tab leaves the chart in one step.
{
  const { ctx, page, problems } = await open('desktop', 'light');
  await check('keyboard: timeline is one tab stop with arrow navigation', async () => {
    await page.focus('.tl-table summary');
    await page.keyboard.press('Shift+Tab');
    let f = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
    assert.match(f, /^Pull request \d+/);
    const first = f;
    await page.keyboard.press('ArrowRight');
    f = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
    assert.notEqual(f, first);
    assert.equal(await page.isVisible('#tl-tip'), true, 'tip visible');
    const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.tl-dot.is-current circle.ring')).stroke);
    assert.notEqual(ring, 'none', 'focus ring drawn');
    await page.keyboard.press('ArrowDown');
    const g = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
    assert.notEqual(g, f, 'down moves lanes');
    await page.keyboard.press('Tab');
    const out = await page.evaluate(() => document.activeElement.closest('.tl-svg') === null);
    assert.ok(out, 'one Tab leaves the chart');
    if (shots) {
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('End');
      await page.locator('#timeline').screenshot({ path: join(OUT, 'timeline-keyboard-light.png') });
    }
  });
  await check('pointer: hovering near a dot shows its tip', async () => {
    await page.locator('#timeline').scrollIntoViewIfNeeded();
    await page.mouse.move(5, 5);
    const p = await page.evaluate(() => {
      const c = document.querySelectorAll('.tl-dot circle.d')[10].getBoundingClientRect();
      return { x: c.x + c.width / 2 + 9, y: c.y + c.height / 2 + 6 };
    });
    await page.mouse.move(p.x, p.y);
    assert.equal(await page.isVisible('#tl-tip'), true);
    if (shots) {
      await page.locator('#timeline').screenshot({ path: join(OUT, 'timeline-hover-light.png') });
    }
  });
  await check('keyboard: no console errors', async () => assert.deepEqual(problems, []));
  await ctx.close();
}

// Reduced motion: page works and nothing animates longer than the reduced tokens.
{
  const { ctx, page, problems } = await open('phone', 'dark', { reducedMotion: 'reduce' });
  await check('reduced motion at 390 px: renders, no running animations, no errors', async () => {
    const r = await page.evaluate(() => ({
      anims: document.getAnimations().filter((a) => a.playState === 'running').length,
      w: [document.documentElement.scrollWidth, innerWidth],
    }));
    assert.equal(r.anims, 0);
    assert.ok(r.w[0] <= r.w[1]);
    assert.deepEqual(problems, []);
  });
  await ctx.close();
}

await browser.close();
server.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
