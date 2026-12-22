// #340: the page never scrolls by itself when a move is made. On a 1440 x 900 laptop, make
// moves on each practice page and check that the window did not move. Moves are found the
// way a player finds them: press a piece, then press one of the legal-move hints it shows.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/scroll.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from './server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// name -> {path, moves: how many moves to try, keys: keys pressed as moves (stepping through a
// game), clicks: buttons pressed as moves (the move chips of a line), open: buttons pressed first}
const PAGES = {
  // `moves=2` brings the play page's note up after the second move, which used to pull the page down.
  play: { path: 'play.html?moves=2', moves: 4 },
  replay: { path: 'replay.html', moves: 2, keys: ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight'] },
  puzzles: { path: 'puzzles.html?gap=hung_piece', moves: 2 },
  openings: { path: 'openings.html', moves: 0, clicks: '.op-chip', results: true },
  'openings repair': { path: 'openings.html', open: ['[data-view="repair"]', '[data-r="drill"]'], moves: 3, results: true },
  endgames: { path: 'endgames.html', moves: 3 },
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

/** Press a movable piece, then its first legal-move hint. Returns false when no piece moves. */
async function playAMove(page) {
  const pieces = await page.evaluate(() => {
    const boards = [...document.querySelectorAll('.cb-board')].filter((b) => b.getBoundingClientRect().width > 0);
    const board = boards.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    if (!board) return [];
    return [...board.querySelectorAll('.cb-piece:not(.cb-ghost)')].map((p) => {
      const r = p.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }).filter(([x, y]) => y > 0 && y < innerHeight && x > 0);
  });
  for (const [x, y] of pieces) {
    await page.mouse.click(x, y);
    const hint = await page.evaluate(() => {
      const h = [...document.querySelectorAll('.cb-hint')].map((c) => c.getBoundingClientRect()).find((r) => r.width > 0);
      return h ? [h.left + h.width / 2, h.top + h.height / 2] : null;
    });
    if (!hint) continue;
    await page.mouse.click(hint[0], hint[1]);
    return true;
  }
  return false;
}

for (const [name, pg] of Object.entries(PAGES)) {
  test(`${name}: making moves on a 1440 x 900 laptop never scrolls the page`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route(/chess\.com|lichess\.org/, (route) => route.abort());
    if (pg.results) await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch {} }, results);
    const page = await ctx.newPage();
    const sep = pg.path.includes('?') ? '&' : '?';
    await page.goto(`${server.url}${pg.path}${sep}motion=reduce`);
    for (const sel of pg.open || []) { await page.click(sel); await page.waitForTimeout(300); }
    await page.waitForFunction(() => [...document.querySelectorAll('.cb-board .cb-piece:not(.cb-ghost)')]
      .some((p) => p.getBoundingClientRect().width > 0), null, { timeout: 20000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      window.__scrolls = [];
      addEventListener('scroll', () => window.__scrolls.push(Math.round(scrollY)));
    });
    let made = 0;
    for (let i = 0; i < pg.moves; i++) {
      if (await playAMove(page)) made += 1;
      await page.waitForTimeout(1800); // the bot's reply, the coach's word, the note
    }
    for (const key of pg.keys || []) { await page.keyboard.press(key); await page.waitForTimeout(400); }
    if (pg.clicks) {
      const n = Math.min(6, await page.locator(pg.clicks).count());
      for (let i = 0; i < n; i++) { await page.locator(pg.clicks).nth(i).click(); await page.waitForTimeout(400); made += 1; }
    }
    const scrolls = await page.evaluate(() => window.__scrolls);
    await ctx.close();
    assert.ok(made > 0 || pg.keys, 'no move could be made on the board');
    assert.deepEqual(scrolls, [], `the page scrolled by itself to ${scrolls.join(', ')} px`);
  });
}
