// Screenshots of the review page after the polish of #339, for review only: the summary, the moves with the graph's
// tooltip, and the moves on a phone, light and dark, 1440 and 390 px wide, at twice the pixels. Also prints the
// words above the fold (letters only, the board's coordinates left out) and the board's top on the phone.
//
//   sh scripts/fetch_stockfish.sh && NODE_PATH="$(npm root -g)" node site/js/review/test/polish-shots.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'review-shots');
const DEVICES = {
  1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();

/** Words with a letter in them, on the first screen, outside the site header and the board. */
const wordsAboveFold = (page) => page.evaluate(() => {
  const words = [];
  const walk = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    const el = n.parentElement;
    if (!n.textContent.trim() || el.closest('#board') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue; // screen-reader only
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width && r.top < innerHeight && r.bottom > 0) words.push(...n.textContent.split(/\s+/).filter((w) => /[A-Za-z]/.test(w)));
  }
  return words.length;
});

for (const theme of ['light', 'dark']) {
  for (const [width, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name, full = false) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(OUT, `polish-${name}-${theme}-${width}.png`), fullPage: full });
    };
    await page.goto(`${server.url}review.html?game=sample-1&theme=${theme}`);
    await page.waitForSelector('.sm-table:not(.is-provisional)', { timeout: 180000 });
    const words = await wordsAboveFold(page);
    const boardTop = await page.evaluate(() => Math.round(document.querySelector('#board').getBoundingClientRect().top));
    console.log(theme, width, 'words above the fold', words, 'board top', boardTop);
    if (width === '1440') assert.ok(words <= 90, `at most 90 words above the fold at 1440 (${words})`);
    else assert.ok(boardTop <= 160, `board top at most 160 px on the phone (${boardTop})`);
    await shot('1-summary');

    await page.click('[data-act=start]');
    for (let i = 0; i < 14; i += 1) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    const rows = await page.evaluate(() => [...document.querySelectorAll('#ml .ml-m')].map((b) => b.getBoundingClientRect().height));
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    const rowH = coarse ? 44 : 28; // a finger gets 44 px rows, a mouse the quieter 28
    assert.ok(rows.every((h) => Math.abs(h - rowH) < 1), `move rows ${rowH} px (${Math.min(...rows)}-${Math.max(...rows)})`);
    if (width === '1440') {
      const gap = await page.evaluate(() => {
        const [w, b] = [...document.querySelectorAll('#ml .ml-m')];
        return b.getBoundingClientRect().left - w.getBoundingClientRect().right;
      });
      assert.ok(gap <= 8, `black's move sits right after white's on a wide screen (${gap} px)`);
    } else {
      // the names are whole (wrapped, not cut), and a tap on the card shows the players and the opening in full
      const cut = await page.evaluate(() => [...document.querySelectorAll('.rv-pl-name')].some((n) => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1));
      assert.ok(!cut, 'player names are not cut on the phone');
      await page.tap('#match');
      assert.match(await page.locator('#match-full').innerText(), / v .*\(.*\)/);
      await page.tap('#info');
      assert.ok(await page.locator('#source-note').isHidden());
      // the engine's provenance waits behind "About the engine" at the end of the page
      assert.ok(await page.locator('#engine-note').isHidden(), 'engine note is folded away on the phone');
      await page.tap('#engine-info');
      assert.ok(await page.locator('#engine-note').isVisible());
      await page.tap('#engine-info');
    }
    const plain = await page.evaluate(() => [...document.querySelectorAll('#ml .ml-m')].filter((b) => /book|best|excellent|good/.test(b.getAttribute('aria-label')) && b.querySelector('.cls')).length);
    assert.equal(plain, 0, 'book, best, excellent and good moves carry no badge in the list');
    for (const id of ['t-start', 't-back', 't-play', 't-fwd', 't-end', 't-flip', 't-settings']) {
      const b = page.locator(`#${id}`);
      assert.ok((await b.getAttribute('aria-label')) && (await b.getAttribute('data-tip')), `${id} has a label and a tooltip`);
    }
    if (width === '1440') {
      const g = await page.locator('#graph').boundingBox();
      await page.mouse.move(g.x + g.width * 0.45, g.y + g.height / 2);
      await page.waitForSelector('#graph-tip:not([hidden])');
      await page.hover('#t-flip');
      await page.waitForTimeout(500);
      await page.mouse.move(g.x + g.width * 0.45, g.y + g.height / 2);
      await page.waitForTimeout(150);
    }
    await shot('2-moves', width === '390');
    assert.deepEqual(problems, [], 'no page errors');
    await ctx.close();
  }
}
await browser.close();
server.close();
console.log('review polish shots ok');
