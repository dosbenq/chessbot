// Browser checks and review screenshots for the live view (#211). Serves site/
// over http, opens live.html in Chromium, fails on console errors, horizontal
// overflow at 390 px or a bar that does not follow the score, then writes
// screenshots (light and dark, desktop and phone) into site/live-shots/.
//
//   NODE_PATH="$(npm root -g)" node site/js/live/test/shots.mjs [--no-shots]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'live-shots');
const shots = !process.argv.includes('--no-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
// events: game 1 = start + 22 moves + finish (24), game 2 = start + 16 + finish (18), game 3 = start + 3 + finish (5)
const STATES = { mid: 22, flipped: 24 + 1 + 14, mate: 24 + 18 + 4, done: 47 };

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

async function open(device, theme, query = '', extra = {}) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, ...extra });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  await page.goto(`${server.url}live.html?theme=${theme}&pause=1&${query}`);
  await page.waitForSelector('.lv-bar');
  await page.waitForTimeout(450);
  return { page, ctx, problems };
}
const barShare = (page) => page.evaluate(() => {
  const m = getComputedStyle(document.querySelector('.lv-bar-white')).transform;
  return m === 'none' ? 1 : new DOMMatrix(m).d;
});

await check('loads empty without errors, then fills as the script runs', async () => {
  const { page, ctx, problems } = await open('desktop', 'light', 'motion=reduce');
  assert.equal(await page.locator('.lv-card').count(), 0);
  assert.match(await page.locator('.lv-cards-empty, [data-ref=cardsEmpty]').first().innerText(), /None yet/);
  await page.evaluate(() => document.querySelector('#pause').click());
  await page.waitForTimeout(2800);
  assert.ok(await page.locator('.lv-graph .lv-line').count() > 0, 'the graph has a line');
  assert.deepEqual(problems, []);
  await ctx.close();
});

await check('the bar follows cp, both colours, flipped board, and mate', async () => {
  const { page, ctx, problems } = await open('desktop', 'light', `motion=reduce&upto=${STATES.mid}`);
  // game 1, White at the bottom, Black is better by about 2.5 pawns
  let share = await barShare(page);
  assert.ok(share > 0.1 && share < 0.3, `share ${share}`);
  assert.equal(await page.locator('.lv-bar').getAttribute('data-ahead'), 'black');
  await ctx.close();

  const f = await open('desktop', 'light', `motion=reduce&upto=${STATES.flipped}`);
  assert.ok(await f.page.locator('.lv-bar.is-flipped').count() === 1, 'bar is flipped with the board');
  assert.deepEqual(f.problems, []);
  await f.ctx.close();

  const m = await open('desktop', 'light', `motion=reduce&upto=${STATES.mate}`);
  assert.equal((await m.page.locator('.lv-bar-label').innerText()).trim(), 'M1');
  assert.equal(await barShare(m.page), 1);
  assert.deepEqual(m.problems, []);
  await m.ctx.close();
});

await check('stepping back stops following; Live returns', async () => {
  const { page, ctx } = await open('desktop', 'light', `motion=reduce&upto=${STATES.mid}`);
  const before = await page.locator('.lv-now-move').innerText();
  await page.locator('.lv-controls [aria-label="Previous move"]').click();
  assert.notEqual(await page.locator('.lv-now-move').innerText(), before);
  assert.equal(await page.locator('.lv-live').getAttribute('aria-pressed'), 'false');
  await page.locator('.lv-live').click();
  assert.equal(await page.locator('.lv-now-move').innerText(), before);
  await page.locator('.lv-card').first().click();
  assert.equal(await page.locator('.lv-card.is-current').count(), 1);
  await ctx.close();
});

await check('no horizontal overflow at 390 px', async () => {
  const { page, ctx } = await open('phone', 'dark', `motion=reduce&upto=${STATES.done}`);
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(w[0] <= w[1], `scrollWidth ${w[0]} > ${w[1]}`);
  await ctx.close();
});

if (shots) {
  await mkdir(OUT, { recursive: true });
  for (const device of Object.keys(DEVICES)) {
    for (const theme of ['light', 'dark']) {
      for (const [name, upto] of [['playing', STATES.mid], ['flipped', STATES.flipped], ['mate', STATES.mate], ['done', STATES.done]]) {
        if (device === 'phone' && name === 'flipped') continue;
        const { page, ctx } = await open(device, theme, `motion=reduce&upto=${upto}`);
        await page.screenshot({ path: join(OUT, `${name}-${device}-${theme}.png`), fullPage: true });
        await ctx.close();
      }
      const { page, ctx } = await open(device, theme, 'motion=reduce');
      await page.screenshot({ path: join(OUT, `empty-${device}-${theme}.png`), fullPage: true });
      await ctx.close();
    }
  }
}

await browser.close();
server.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log('all passed');
