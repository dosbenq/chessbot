// Walks the review page through its states and takes screenshots, light and dark, desktop and phone, into
// site/review-shots/. For review only. It also checks the flow: no arrows by default, the better move on demand,
// the played move only on click, auto replay at about half a second a move, and an instant second open.
//
//   NODE_PATH="$(npm root -g)" node site/js/review/test/shots.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'review-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};
await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    // after a pick in the panel some of the board is on the screen: the page scrolls only when none of it is (#339)
    const boardInView = async (what) => {
      await page.waitForTimeout(900); // the page scrolls smoothly
      const r = await page.evaluate(() => { const b = document.querySelector('#board').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: innerHeight }; });
      assert.ok(r.bottom > 0 && r.top < r.h, `the board is in view after ${what} (${device}): ${JSON.stringify(r)}`);
    };
    const shot = async (name) => { await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, `review-${name}-${theme}-${device}.png`), fullPage: true }); };

    await page.goto(`${server.url}review.html?theme=${theme}`);
    await page.waitForSelector('.rv-games');
    await shot('0-list');

    await page.goto(`${server.url}review.html?game=sample-1&theme=${theme}`);
    await page.waitForSelector('.sm-table:not(.is-provisional)', { timeout: 180000 });
    await shot('1-summary');
    assert.equal(await page.locator('.cb-mark').count(), 0, 'no arrows by default');

    await page.click('[data-act=start]');
    assert.match(await page.locator('.cm-title').innerText(), /1\. /, 'Start review opens at move 1');
    assert.equal(await page.locator('#t-play.is-playing').count(), 0, 'and paused');
    await boardInView('Start review');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await shot('2-moves');

    // a blunder: the better move on demand, the played move only on click
    const blunder = await page.evaluate(() => [...document.querySelectorAll('#ml .ml-m')].find((b) => /blunder/.test(b.getAttribute('aria-label')))?.dataset.ply);
    await page.evaluate((p) => document.querySelector(`#ml [data-ply="${p}"]`).scrollIntoView({ block: 'nearest' }), blunder);
    await page.click(`#ml [data-ply="${blunder}"]`);
    assert.equal(await page.locator('.cb-mark--green').count(), 1, 'clicking a mistake shows the better move');
    assert.equal(await page.locator('.cb-mark--red').count(), 0, 'never the played move by itself');
    await shot('3-best');
    await page.click('[data-show=played]');
    assert.equal(await page.locator('.cb-mark--red').count(), 1);
    await shot('4-played');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.cb-mark').count(), 0, 'stepping on clears the arrows');

    // a turning point on the summary: the board comes into view with the arrow on it
    await page.click('#tabs [data-view=summary]');
    await page.evaluate(() => document.querySelector('.tp-list').scrollIntoView({ block: 'center' }));
    await page.click('.tp.is-mistake, .tp.is-blunder, .tp.is-miss');
    await boardInView('tapping a turning point');
    assert.equal(await page.locator('.cb-mark--green').count(), 1, 'the best-move arrow is drawn');

    // the graph jumps
    await page.click('#graph', { position: { x: 200, y: 20 } });
    assert.ok(Number(await page.getAttribute('#graph', 'aria-valuenow')) > 0);

    // auto replay, about half a second a move
    await page.click('#t-start');
    await page.click('#t-play');
    const t0 = Date.now();
    await page.waitForFunction(() => Number(document.querySelector('#graph').getAttribute('aria-valuenow')) >= 4);
    const per = (Date.now() - t0) / 4;
    assert.ok(per > 300 && per < 900, `auto replay pace ${per} ms`);
    await page.click('#t-play');
    assert.equal(await page.locator('#t-play.is-playing').count(), 0, 'pause');

    // second open: from the kept results, no engine
    const t1 = Date.now();
    await page.goto(`${server.url}review.html?game=sample-1&theme=${theme}`);
    await page.waitForSelector('.sm-table:not(.is-provisional)');
    console.log(theme, device, 'second open', Date.now() - t1, 'ms');
    assert.deepEqual(problems, [], 'no page errors');
    await ctx.close();
  }
}
await browser.close();
server.close();
console.log('review page flow ok');
