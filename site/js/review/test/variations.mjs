// The side lines of game review in a real browser (#333): play your own moves from any position, sub-variations,
// the engine lines, deleting a line, back to the game, a retry with its tick and cross, and the engine's
// follow-up as a side line. Takes screenshots, light and dark, at 390, 1280 and 1920 px, into site/review-shots/.
// Needs Stockfish (sh scripts/fetch_stockfish.sh).
//
//   NODE_PATH="$(npm root -g)" node site/js/review/test/variations.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'review-shots');
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
};
await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
let warm = null; // the review of the sample game, so each context starts from the kept analysis

for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    if (process.env.ONLY && process.env.ONLY !== device) continue;
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    if (warm) await ctx.addInitScript((kept) => { for (const [k, v] of kept) localStorage.setItem(k, v); }, warm);
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(OUT, `variations-${name}-${theme}-${device}.png`), fullPage: device === 'phone' });
    };
    const square = async (s) => {
      await page.evaluate(() => { const b = document.querySelector('#board').getBoundingClientRect(); if (b.top < 0 || b.bottom > innerHeight) document.querySelector('#board').scrollIntoView({ block: 'center' }); });
      const r = await page.locator('#board').boundingBox();
      const black = (await page.getAttribute('#board', 'aria-label')).includes('black at the bottom');
      let f = s.charCodeAt(0) - 97;
      let k = Number(s[1]) - 1;
      if (black) { f = 7 - f; k = 7 - k; }
      return { x: r.x + ((f + 0.5) * r.width) / 8, y: r.y + ((7 - k + 0.5) * r.height) / 8 };
    };
    const play = async (uci) => {
      const a = await square(uci.slice(0, 2));
      const b = await square(uci.slice(2, 4));
      await page.mouse.click(a.x, a.y);
      await page.mouse.click(b.x, b.y);
      await page.waitForTimeout(150);
    };
    const current = () => page.locator('#ml [aria-current="true"]').innerText();
    const marked = () => page.waitForSelector('#cm .cm-head .cls', { timeout: 60000 });

    // the board fills the space: as tall as the window allows beside the panel, the full width on a phone
    await page.goto(`${server.url}review.html?game=sample-1&ply=12&theme=${theme}`);
    await page.waitForSelector('#cm .cm-lines', { timeout: 180000 });
    const size = await page.evaluate(() => { const b = document.querySelector('#board').getBoundingClientRect(); return { w: b.width, bottom: b.bottom, vw: innerWidth, vh: innerHeight }; });
    if (device === 'phone') assert.ok(size.w >= size.vw - 48, `the board takes the phone's width (${size.w} of ${size.vw})`);
    else assert.ok(size.w >= Math.min(size.vh - 240, 1024) - 8 && size.bottom <= size.vh, `the board fills the height (${JSON.stringify(size)})`);
    if (!warm) warm = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('gapfinder.review.v2')));

    // 1. a move on the board starts a side line under the move it replaces (here 7.Bd2), marked and explained
    await play('h2h3');
    assert.equal(await page.locator('.ml-var').count(), 1, 'a side line appears in the move list');
    assert.equal(await current(), '7.h3');
    assert.match(await page.locator('#cm').innerText(), /Back to game/);
    await marked();
    assert.match(await page.locator('#cm .cm-title').innerText(), /is (the|an?) /);
    await page.waitForFunction(() => document.querySelectorAll('#el .el-mv').length > 0, null, { timeout: 60000 });
    assert.notEqual(await page.locator('#bar-num').innerText(), '', 'the bar has a number');
    await page.waitForFunction(() => document.querySelectorAll('.cb-mark--green').length === 1, null, { timeout: 60000 });

    // 2. the line goes on; a move from its middle starts a sub-variation, written inline
    await play('g4h5');
    assert.equal(await current(), 'Bh5');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await current(), '7.h3', 'the arrows walk the side line');
    await play('g4f3');
    assert.equal(await page.locator('.ml-sub').count(), 1, 'a sub-variation');
    assert.equal(await current(), '7...Bxf3');
    await marked();
    await page.waitForFunction(() => document.querySelectorAll('#el .el-mv').length > 2, null, { timeout: 60000 });
    await shot('1-side-line');

    // 3. an engine line plays on as a side line
    const before = await page.locator('.ml-sub .ml-v').count();
    await page.click('#el .el-row:first-child .el-mv:nth-child(2)');
    assert.equal(await page.locator('.ml-sub .ml-v').count(), before + 2, 'the engine line is played into the sub-variation');

    // 4. a sub-variation is deleted with its x; Esc goes back to the game at the branch
    await page.click('.ml-sub .ml-x');
    assert.equal(await page.locator('.ml-sub').count(), 0);
    await page.click('.ml-var .ml-v >> nth=1');
    assert.equal(await current(), 'Bh5');
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute('#ml [aria-current="true"]', 'data-ply'), '12', 'back to the game where the line grew from');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getAttribute('#ml [aria-current="true"]', 'data-ply'), '13', 'the arrows keep to the game on the main line');

    // 5. retry a blunder: the game move again is a cross, the best move a tick, and the tries stay as lines
    const blunder = await page.evaluate(() => [...document.querySelectorAll('#ml .ml-m')].find((b) => /blunder|mistake/.test(b.getAttribute('aria-label')))?.dataset.ply);
    await page.click(`#ml [data-ply="${blunder}"]`);
    await page.waitForTimeout(400); // the side line's arrow fades out
    assert.equal(await page.locator('.cb-mark--green').count(), 1, 'a mistake shows the better move');
    const best = (await page.getAttribute('.cb-mark--green', 'data-key')).split(':').pop();
    await page.click('[data-act=retry]');
    assert.match(await page.locator('#cm').innerText(), /Find a better move/);
    await page.waitForTimeout(400); // the arrow fades out
    assert.equal(await page.locator('.cb-mark').count(), 0, 'no arrow while the move is looked for');
    await shot('2-retry');
    // try the move that was played: the cross
    const gameMove = await page.evaluate(async (p) => {
      const { loadGames } = await import('./js/review/games.js');
      const g = loadGames().games.find((x) => x.id === 'sample-1');
      return g.moves[Number(p) - 1];
    }, blunder);
    await play(gameMove);
    await page.waitForSelector('#cm .cm-mark.is-wrong');
    assert.match(await page.locator('#cm').innerText(), /move that was played/);
    await page.click('[data-act=retry-again]');
    await page.waitForSelector('#cm .cm-mark.is-ask');
    await play(best);
    await page.waitForSelector('#cm .cm-mark.is-found', { timeout: 60000 });
    assert.equal(await page.locator('#ml .ml-tick.is-found').count(), 1, 'the try stays in the list with its tick');
    await page.waitForFunction(() => document.querySelectorAll('#el .el-mv').length > 0, null, { timeout: 60000 });
    await shot('3-found');

    // 6. the engine's follow-up of a mistake as a side line, stepped through with the arrows
    await page.click(`#ml [data-ply="${blunder}"]`);
    const lines = await page.locator('.ml-var').count();
    await page.click('[data-act=follow]');
    assert.equal(await page.locator('#ml [aria-current="true"]').getAttribute('class'), 'ml-v t-mono');
    assert.ok(await page.locator('.ml-var').count() >= lines, 'the follow-up is a side line');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await marked();
    await page.waitForFunction(() => document.querySelectorAll('#el .el-mv').length > 0, null, { timeout: 60000 });
    await shot('4-follow-up');

    // 7. the lines are kept for the game
    await page.reload();
    await page.waitForSelector('#ml .ml-var', { timeout: 60000 });
    assert.ok(await page.locator('.ml-var').count() >= 2, 'side lines come back after a reload');

    assert.deepEqual(problems, [], `no page errors (${theme}, ${device})`);
    await ctx.close();
    console.log(`ok ${theme} ${device}`);
  }
}
await browser.close();
server.close();
