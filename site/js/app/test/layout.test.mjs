// The board-page sizing rules of #331 (docs/site/design.md, "Board pages"), checked in a real
// browser: on a laptop the board is as tall as the window allows and fits in it; on a phone it
// runs nearly edge to edge; nothing scrolls sideways.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/layout.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from './server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// name -> {path, ready, open?, bar: an evaluation bar sits beside the board, fits: the whole
// board is in the first screen on a laptop, min: the smallest board side on a 1440 x 900 laptop}
const PAGES = {
  analysis: { path: 'analysis.html', ready: '.cb-board', bar: true, fits: true, min: 680 },
  board: { path: 'board.html', ready: '.cb-board', fits: true, min: 720 },
  openings: { path: 'openings.html', ready: '.op-name-h', fits: true, min: 560, results: true },
  lesson: { path: 'lessons.html', ready: '.ls-card [data-open]', open: '.ls-card [data-open]', fits: true, min: 600 },
  endgames: { path: 'endgames.html', ready: '.cb-board', fits: true, min: 560 },
  report: { path: 'report.html?open=none', ready: '.gap .pos .cb-board', min: 480 },
  home: { path: 'index.html', ready: '.picture .cb-board', fits: true, min: 600 },
};

let server;
let browser;
let results;
before(async () => {
  server = await serve();
  browser = await chromium.launch();
  const { storedResults } = await import('../../plan/test/fixture.mjs');
  results = JSON.stringify(storedResults());
});
after(async () => { await browser?.close(); server?.close(); });

async function measure(name, viewport, mobile = false) {
  const pg = PAGES[name];
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  await ctx.route(/chess\.com|lichess\.org/, (route) => route.abort());
  if (pg.results) await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch {} }, results);
  const page = await ctx.newPage();
  const sep = pg.path.includes('?') ? '&' : '?';
  await page.goto(`${server.url}${pg.path}${sep}motion=reduce`);
  await page.waitForSelector(pg.ready, { timeout: 20000 });
  if (pg.open) { await page.click(pg.open); await page.waitForSelector('.cb-board:visible', { timeout: 20000 }); }
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => {
    const boards = [...document.querySelectorAll('.cb-board')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
    const r = boards.sort((a, b) => b.width - a.width)[0];
    return {
      side: r.width, height: r.height, left: r.left, right: r.right, bottom: r.bottom,
      vw: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await ctx.close();
  return m;
}

for (const name of Object.keys(PAGES)) {
  test(`${name}: on a 1440 x 900 laptop the board is large, square, whole squares and fits`, async () => {
    const m = await measure(name, { width: 1440, height: 900 });
    assert.ok(m.side >= PAGES[name].min, `board ${m.side} px, expected at least ${PAGES[name].min}`);
    assert.equal(m.side, m.height);
    assert.equal(m.side % 8, 0, `board ${m.side} px is not a whole number of 8 px squares`);
    if (PAGES[name].fits) assert.ok(m.bottom <= 900, `board ends at ${m.bottom}, below the window`);
    assert.ok(m.overflow <= 0, `the page scrolls sideways by ${m.overflow} px`);
  });

  test(`${name}: on a 390 px phone the board runs nearly edge to edge`, async () => {
    const m = await measure(name, { width: 390, height: 844 }, true);
    const margin = PAGES[name].bar ? 56 : 24; // an eval bar beside the board takes its own strip
    assert.ok(m.side >= m.vw - margin, `board ${m.side} px on a ${m.vw} px screen`);
    assert.ok(m.left >= 0 && m.right <= m.vw, 'the board is cut off at a side');
    assert.ok(m.overflow <= 0, `the page scrolls sideways by ${m.overflow} px`);
  });
}

test('wide screens: on 2560 x 1440 the analysis board passes 1100 px and the page has no wide empty margins', async () => {
  const m = await measure('analysis', { width: 2560, height: 1440 });
  assert.ok(m.side >= 1100, `board ${m.side} px`);
  assert.ok(m.left <= 400, `the board starts ${m.left} px from the left edge`);
});
