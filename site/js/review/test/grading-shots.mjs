// The grading of #347 in a real browser with real Stockfish (site/engine-sf, sh scripts/fetch_stockfish.sh): the
// review fills in move by move at depth 18+, every mark says its depth, and the engine's own suggestion, played on
// the board, is marked best (a tie: excellent or better). Screenshots into site/grading-shots/, for review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/review/test/grading-shots.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'grading-shots');
const GAME = process.env.GAME || 'sample-4';
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
const timings = [];
let kept; // the first context's storage: the review it made is kept, so the others open it at once

for (const theme of ['light', 'dark']) {
  for (const [device, viewport] of Object.entries(SIZES)) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, isMobile: device === 'phone', hasTouch: device === 'phone', storageState: kept });
    await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const log = (what) => console.error(`${theme} ${device}: ${what}`);
    const shot = async (name) => {
      log(name);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(OUT, `grading-${name}-${theme}-${device}.png`), fullPage: device === 'phone' });
    };
    const first = theme === 'light' && device === 'desktop';
    const t0 = Date.now();
    await page.goto(`${server.url}review.html?game=${GAME}&theme=${theme}`);
    if (first) {
      // move by move: the first marks show while the rest is still searched, and the board answers meanwhile
      await page.waitForSelector('#ml .ml-m[data-tip]', { state: 'attached', timeout: 120000 });
      const tFirst = Date.now() - t0;
      const pending = await page.locator('.rv-progress').count();
      // the quick look: a mark on every game move within seconds, each saying it is a quick look until graded
      await page.waitForFunction(() => [...document.querySelectorAll('#ml .ml-m')].every((b) => b.dataset.tip), null, { timeout: 120000 });
      const tAll = Date.now() - t0;
      const quickTips = await page.$$eval('#ml .ml-m.is-provisional', (bs) => bs.map((b) => b.dataset.tip));
      assert.ok(quickTips.length > 0 && quickTips.every((t) => / · quick look, depth 12$/.test(t)), `quick-look tooltips: ${quickTips.join(', ')}`);
      await page.click('#tabs [data-view=moves]');
      // where each move sits inside the list (the cards above it grow as the commentary comes in; that is not the list)
      const boxes = () => page.$$eval('#ml .ml-m', (bs) => {
        const o = document.querySelector('#ml').getBoundingClientRect();
        return bs.map((b) => { const r = b.getBoundingClientRect(); return [r.left - o.left, r.top - o.top, r.width, r.height].map(Math.round).join(','); });
      });
      const before = await boxes();
      await page.keyboard.press('ArrowRight');
      await shot('1-filling-in');
      await page.waitForSelector('.sm-table:not(.is-provisional)', { state: 'attached', timeout: 600000 });
      const tDone = Date.now() - t0;
      assert.deepEqual(await boxes(), before, 'grades replace the quick look in place: no move of the list moves');
      assert.equal(await page.locator('#ml .ml-m.is-provisional').count(), 0, 'no quick look is left once the review is done');
      await page.click('#tabs [data-view=summary]');
      timings.push({ game: GAME, firstMarkMs: tFirst, allMarksMs: tAll, quickMarks: quickTips.length, doneMs: tDone, progressShown: pending > 0 });
    } else {
      const t = Date.now();
      await page.waitForSelector('.sm-table:not(.is-provisional)', { timeout: 600000 });
      timings.push({ game: GAME, reopenMs: Date.now() - t });
    }
    await shot('2-summary');

    // every graded game move says its depth in its tooltip
    const tips = await page.$$eval('#ml .ml-m[data-tip]', (bs) => bs.map((b) => b.dataset.tip));
    assert.ok(tips.length > 0 && tips.every((t) => /· depth (1[89]|2[0-2])$/.test(t) || t === 'Book'), `depth in every tooltip: ${tips.join(', ')}`);

    // the engine's lines on a game position are the grading search; play its first line's move
    await page.click('#tabs [data-view=moves]');
    // the position before a game move that was not the engine's choice, so its first line is a side line
    const ply = await page.$$eval('#ml .ml-m', (bs) => Number(bs.find((b) => /, (good|excellent|inaccuracy|mistake|blunder)$/.test(b.getAttribute('aria-label')))?.dataset.ply));
    await page.click('#t-start');
    for (let k = 1; k < ply; k += 1) await page.keyboard.press('ArrowRight');
    await page.waitForSelector('#el .el-mv');
    assert.match(await page.locator('#el .el-depth').innerText(), /^Depth (1[89]|2[0-2])$/);
    await page.locator('#el .el-row').first().locator('.el-mv').first().click();
    await page.waitForFunction(() => !document.querySelector('#cm .cm-mark.is-wait'), null, { timeout: 180000 });
    const topMark = await page.locator('#cm .cm-head').getAttribute('class');
    assert.match(topMark, /is-best/, 'the engine\'s first line, played, is the best move');
    if (first) await shot('3-top-line-played');

    // on the side line, wait for its own lines (depth 18), and play the green arrow's move: best again
    await page.waitForSelector('#el .el-mv', { timeout: 120000 });
    await page.waitForFunction(() => /^Depth/.test(document.querySelector('#el .el-depth')?.textContent || ''), null, { timeout: 120000 });
    const arrow = await page.evaluate(() => {
      const first = document.querySelector('#el .el-row .el-mv');
      return first?.getAttribute('aria-label');
    });
    await page.locator('#el .el-row').first().locator('.el-mv').first().click();
    await page.waitForFunction(() => !document.querySelector('#cm .cm-mark.is-wait'), null, { timeout: 180000 });
    const sideMark = await page.locator('#cm .cm-head').getAttribute('class');
    assert.match(sideMark, /is-best/, `the suggestion on a side line (${arrow}) is marked best`);
    const sideTip = await page.locator('#ml .ml-v[aria-current]').getAttribute('data-tip');
    assert.match(sideTip, /^Best · depth (1[89]|2[0-2])$/);
    await shot('4-side-line-best');

    assert.deepEqual(problems, [], 'no errors on the page');
    if (first) kept = await ctx.storageState();
    await ctx.close();
  }
}
await browser.close();
server.close();
console.log(JSON.stringify(timings));
