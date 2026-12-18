// Browser checks for the puzzle page (#214), with Playwright and Chromium.
// Playwright is not a dependency of this repository; point Node at an install:
//
//   NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/puzzles.test.mjs
//
// The site is served by the shell's server.mjs, or read from SITE_URL if set
// (for example SITE_URL=http://127.0.0.1:8851/ with python -m http.server -d site 8851).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const KEY = 'gapfinder.results.v1';
const withRating = (rating) => { const r = storedResults(); r.report.player.rating = rating; return r; };

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  chromium = null;
}

const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser, base;

before(async () => {
  if (skip) return;
  if (process.env.SITE_URL) base = process.env.SITE_URL;
  else { server = await serve(); base = server.url; }
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

async function open(path, { results, ...opts } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
  if (results) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(results)]);
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  // The sample on purpose: the built files are not committed, and a missing file is a 404 in the console.
  await page.goto(`${base}puzzles.html?${path}${path.includes('data=') ? '' : '&data=sample'}`);
  await page.waitForSelector('#stage:not([hidden]), #empty:not([hidden])');
  return { ctx, page, problems };
}

/** Click a square of the board (white at the bottom unless ``black``). */
async function click(page, sq, black = false) {
  const box = await page.locator('#board').boundingBox();
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
  const col = black ? 7 - f : f, row = black ? r : 7 - r;
  await page.mouse.click(box.x + ((col + 0.5) * box.width) / 8, box.y + ((row + 0.5) * box.height) / 8);
}

const status = (page) => page.locator('#status-head').textContent();

test('a wrong move slides back gently, then the right one solves and starts a streak', { skip }, async () => {
  const { ctx, page, problems } = await open('gap=king_safety&source=lichess&band=850&theme=light&motion=reduce');
  await page.evaluate(() => localStorage.clear());
  assert.match(await status(page), /Find the best move for Black/);
  await click(page, 'a7', true); await click(page, 'a6', true);
  await page.waitForFunction(() => /Not that one/.test(document.querySelector('#status-head').textContent));
  // The wrong move stays until the evaluation bar has said how it stands (2.5 s at most without an engine), then slides back.
  await page.waitForTimeout(3000);
  await click(page, 'd8', true); await click(page, 'h4', true);
  await page.waitForFunction(() => /Solved/.test(document.querySelector('#status-head').textContent));
  assert.equal(await page.locator('#streak-num').textContent(), '0', 'a mistake means no streak');
  assert.equal(await page.locator('#turn-text').textContent(), 'Solved', 'the line under the board no longer says whose move it is');
  assert.equal(await page.locator('#btn-next').isVisible(), true);
  await page.click('#btn-next');
  await page.waitForFunction(() => /1 of|2 of/.test(document.querySelector('.pz-count').textContent));
  assert.match(await page.locator('.pz-count').textContent(), /^2 of 9/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a clean solve adds to the streak and it is kept', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=lichess&band=850&motion=reduce');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  await click(page, 'd8', true); await click(page, 'h4', true);
  await page.waitForFunction(() => /Solved/.test(document.querySelector('#status-head').textContent));
  assert.equal(await page.locator('#streak-num').textContent(), '1');
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#streak-num').textContent(), '1');
  await ctx.close();
});

test('opponent replies by itself in a longer line', { skip }, async () => {
  // The Legal trap puzzle: Black's capture is set up, then Bxf7+ Ke7 Nd5#.
  const { ctx, page } = await open('gap=king_safety&source=lichess&band=1250&motion=reduce');
  assert.match(await page.locator('#status-sub').textContent(), /Black has just played Bxd1|has just played/);
  await click(page, 'c4'); await click(page, 'f7');
  await page.waitForFunction(() => /Good\. Keep going/.test(document.querySelector('#status-head').textContent));
  await click(page, 'c3'); await click(page, 'd5');
  await page.waitForFunction(() => /Solved/.test(document.querySelector('#status-head').textContent));
  await ctx.close();
});

test('hint, then show the move, which spoils the streak', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess&band=800&motion=reduce');
  await page.click('#btn-hint');
  assert.match(await status(page), /Look at this piece/);
  assert.equal(await page.locator('#board .cb-mark--ring, #board .cb-marks-rings > *').count() > 0, true);
  await page.click('#btn-hint');
  assert.match(await status(page), /on the board/);
  await page.click('#btn-show');
  await page.waitForFunction(() => /That was the move/.test(document.querySelector('#status-head').textContent));
  assert.equal(await page.locator('#streak-num').textContent(), '0');
  await ctx.close();
});

test('own mistakes: the engine move solves, and the reason is shown', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=own&n=1&motion=reduce');
  assert.match(await status(page), /Find the better move/);
  assert.match(await page.locator('.pz-tags').textContent(), /From your games/);
  await page.click('#btn-show');
  await page.waitForFunction(() => !document.querySelector('#why').hidden);
  assert.match(await page.locator('#why').textContent(), /In your game you played/);
  await ctx.close();
});

test('a gap with none of your own positions says so and offers the Lichess puzzles', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=own');
  assert.match(await page.locator('#empty-head').textContent(), /No king safety/i);
  await page.click('#empty-actions button');
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(await page.locator('.pz-tags').textContent(), /Lichess puzzle/);
  await ctx.close();
});

test('the page works with the keyboard and has no horizontal scroll on a phone', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess', {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(wide, false);
  await page.keyboard.press('Tab'); // skip link
  assert.equal(await page.evaluate(() => document.activeElement.className.includes('skip')), true);
  await ctx.close();
});

test('the band comes from the stored rating, and an easier choice is saved', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=lichess&motion=reduce', { results: withRating(1000) });
  assert.equal(await page.locator('#band-range').textContent(), '1000 to 1300');
  assert.match(await page.locator('#band-note').textContent(), /from your rating in the games/);
  await page.click('#band-harder');
  await page.waitForFunction(() => document.querySelector('#band-range').textContent === '1100 to 1400');
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#band-range').textContent(), '1100 to 1400', 'the choice is kept');
  await page.click('#band-easier'); await page.click('#band-easier');
  await page.waitForFunction(() => document.querySelector('#band-range').textContent === '900 to 1200');
  assert.match(await page.locator('#band-note').textContent(), /100 easier/);
  await ctx.close();
});

test('a clean solve moves the target up the band', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=lichess&band=850&motion=reduce');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(await page.locator('#band-note').textContent(), /Now around 850/);
  await click(page, 'd8', true); await click(page, 'h4', true);
  await page.waitForFunction(() => /Solved/.test(document.querySelector('#status-head').textContent));
  assert.match(await page.locator('#band-note').textContent(), /Now around 900/);
  await ctx.close();
});

test('a 2000 player: own positions lead with the harder ones, labelled; the small sample has no Lichess puzzle that high', { skip }, async () => {
  const { ctx, page } = await open('gap=missed_tactic&source=own&motion=reduce', { results: withRating(2000) });
  assert.equal(await page.locator('#band-range').textContent(), '2000 to 2300');
  assert.match(await page.locator('.pz-tags').textContent(), /Harder/);
  await page.click('#pick-source [data-source=lichess]');
  await page.waitForSelector('#empty:not([hidden])');
  assert.match(await page.locator('#empty-sub').textContent(), /nothing near 2000/);
  await ctx.close();
});

test('a 1000 player: own positions lead with the quick checks', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=own&motion=reduce', { results: withRating(1000) });
  assert.match(await page.locator('.pz-tags').textContent(), /Quick check/);
  await ctx.close();
});

test('no stored rating: every gap has Lichess puzzles from the sample, and the counts match what is shown', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess&motion=reduce');
  assert.equal(await page.locator('#stage').isVisible(), true);
  for (const gap of ['hung_piece', 'missed_tactic', 'threw_away_win', 'time_trouble', 'opening_trouble', 'king_safety']) {
    await page.click(`#pick-gap [data-gap=${gap}]`);
    await page.waitForFunction((g) => document.querySelector(`#pick-gap [data-gap=${g}]`).getAttribute('aria-pressed') === 'true', gap);
    assert.equal(await page.locator('#empty').isVisible(), false, `${gap} has puzzles`);
  }
  await ctx.close();
});

test('the gap counts agree with the empty state for a 2000 player', { skip }, async () => {
  const { ctx, page } = await open('gap=missed_tactic&source=lichess&motion=reduce', { results: withRating(2000) });
  await page.waitForSelector('#empty:not([hidden])');
  assert.equal(await page.locator('#pick-gap [data-gap=missed_tactic] .pz-gap-n').textContent(), '0');
  assert.equal(await page.locator('#pick-gap [data-gap=missed_tactic]').evaluate((e) => e.classList.contains('is-none')), true);
  await ctx.close();
});

test('the level control is shown for Lichess puzzles and hidden for your own games', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=own&motion=reduce', { results: withRating(1500) });
  assert.equal(await page.locator('#band').isVisible(), false);
  await page.click('#pick-source [data-source=lichess]');
  await page.waitForFunction(() => !document.querySelector('#band').hidden);
  assert.equal(await page.locator('#band-easier').isVisible(), true);
  await ctx.close();
});
