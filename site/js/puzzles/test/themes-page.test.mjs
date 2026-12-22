// Browser checks for the Themes tab of the puzzle page (#323), with Playwright and Chromium.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/themes-page.test.mjs
//
// The site is served by the shell's server.mjs, or read from SITE_URL if set.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const KEY = 'gapfinder.results.v1';
const withRating = (rating) => { const r = storedResults(); r.report.player.rating = rating; return r; };
const index = JSON.parse(readFileSync(new URL('../../../data/puzzles/themes.json', import.meta.url)));

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser, base;

before(async () => {
  if (skip) return;
  if (process.env.SITE_URL) base = process.env.SITE_URL;
  else { server = await serve(); base = server.url; }
  browser = await chromium.launch();
});
after(async () => { if (browser) await browser.close(); if (server) server.close(); });

async function open(query, { results, shown = null, viewport = { width: 1280, height: 800 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  if (results) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(results)]);
  const page = await ctx.newPage();
  // ``shown``: another themes.json than the shipped one (an empty theme, a sample build).
  if (shown) await page.route('**/data/puzzles/themes.json', (r) => r.fulfill({ json: shown }));
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${base}puzzles.html?${query}&motion=reduce`);
  await page.waitForSelector('#you:not([hidden]), #stage:not([hidden]), #themes:not([hidden]), #empty:not([hidden])');
  return { ctx, page, problems };
}

test('the grid shows every theme with its count, and only themes with puzzles open', { skip }, async () => {
  const { ctx, page, problems } = await open('tab=themes');
  const withPuzzles = index.themes.filter((e) => e.count > 0).length;
  assert.equal(await page.locator('.pz-theme').count(), withPuzzles, 'themes with puzzles are cards');
  assert.equal(await page.locator('.pz-theme.is-none').count(), 0, 'the empty ones are folded into one line per group');
  const fork = index.themes.find((e) => e.id === 'fork').count;
  assert.match(await page.locator('a.pz-theme[href="?theme=fork"] .pz-theme-n').textContent(), new RegExp(`^${fork} puzzles`));
  assert.equal(await page.locator('a.pz-theme').count(), index.themes.filter((e) => e.count > 0).length);
  assert.equal(await page.locator('.pz-theme-none').count(), 0, 'the shipped set has every theme');
  assert.equal(await page.locator('a.pz-theme[href="?theme=fork"] .mb-sq').count(), 64, 'a thumbnail board');
  assert.equal(await page.locator('#tabs [data-tab=themes]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a card opens its puzzles, the address keeps the theme, and All themes comes back', { skip }, async () => {
  const { ctx, page, problems } = await open('tab=themes');
  await page.click('a.pz-theme[href="?theme=mateIn1"]');
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#pz-title').textContent(), 'Mate in 1');
  assert.match(page.url(), /theme=mateIn1/);
  assert.match(await page.locator('#tags').textContent(), /Mate in 1/);
  assert.equal(await page.locator('#blk-gap').isVisible(), false, 'the gap pickers are not shown on this tab');
  assert.equal(await page.locator('#band').isVisible(), true);
  await page.click('#pz-kicker a');
  await page.waitForSelector('#themes:not([hidden])');
  assert.match(page.url(), /tab=themes/);
  assert.doesNotMatch(page.url(), /theme=mateIn1/);
  await page.goBack();                                   // the browser's back button returns to the theme
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#pz-title').textContent(), 'Mate in 1');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('?theme= opens a theme directly, and light or dark still choose the colours', { skip }, async () => {
  const a = await open('theme=fork');
  assert.equal(await a.page.locator('#pz-title').textContent(), 'Fork');
  assert.equal(await a.page.evaluate(() => document.documentElement.getAttribute('data-theme')), null, 'not a colour theme');
  assert.deepEqual(a.problems, []);
  await a.ctx.close();
  const b = await open('theme=dark&tab=themes');
  assert.equal(await b.page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  assert.equal(await b.page.locator('#themes').isVisible(), true);
  await b.ctx.close();
  const c = await open('theme=notatheme');
  assert.equal(await c.page.locator('#tabs [data-tab=you]').getAttribute('aria-pressed'), 'true');
  await c.ctx.close();
});

test('with no rating the player picks a level; the puzzles start near it and the choice is kept', { skip }, async () => {
  const { ctx, page } = await open('tab=themes');
  assert.equal(await page.locator('#level').isVisible(), true);
  await page.click('#level-seg [data-rating="1700"]');
  assert.match(await page.locator('#level-note').textContent(), /around 1700/);
  await page.click('a.pz-theme[href="?theme=mateIn1"]');
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#band-range').textContent(), 'Around 1700');
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#band-range').textContent(), 'Around 1700');
  await ctx.close();
});

test('with a rating in the stored results there is no picker and the puzzles start there', { skip }, async () => {
  const { ctx, page } = await open('tab=themes', { results: withRating(1300) });
  assert.equal(await page.locator('#level').isVisible(), false);
  assert.match(await page.locator('#level-known').textContent(), /near 1300/);
  await page.click('a.pz-theme[href="?theme=mateIn1"]');
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#band-range').textContent(), 'Around 1300');
  await ctx.close();
});

test('a miss makes the next puzzles easier, and Easier / Harder move the level', { skip }, async () => {
  const { ctx, page } = await open('theme=mateIn1', { results: withRating(1300) });
  await page.evaluate(() => localStorage.removeItem('gf-theme-climb'));
  await page.click('#btn-show');                           // giving up a puzzle is a miss
  await page.waitForSelector('#btn-next:not([hidden])');
  assert.equal(await page.locator('#band-range').textContent(), 'Around 1250');
  await page.click('#btn-next');
  await page.waitForFunction(() => /^2 of/.test(document.querySelector('.pz-count').textContent));
  await page.click('#band-harder');
  await page.waitForFunction(() => document.querySelector('#band-range').textContent === 'Around 1400');
  await ctx.close();
});

test('the gap tab is untouched, and switching tabs works both ways', { skip }, async () => {
  const { ctx, page, problems } = await open('gap=king_safety&source=lichess&band=1250&data=sample');
  assert.equal(await page.locator('#blk-gap').isVisible(), true);
  await page.click('#tabs [data-tab=themes]');
  await page.waitForSelector('#themes:not([hidden])');
  assert.equal(await page.locator('#stage').isVisible(), false);
  await page.click('#tabs [data-tab=gaps]');
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(page.url(), /gap=king_safety/);
  assert.doesNotMatch(page.url(), /tab=themes/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('on a phone the grid is one column and nothing scrolls sideways', { skip }, async () => {
  const { ctx, page } = await open('tab=themes', { viewport: { width: 390, height: 844 } });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const xs = await page.locator('.pz-theme').evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().x))).size);
  assert.equal(xs, 1);
  await ctx.close();
});

test('?theme=mate and ?theme=endgame open the group as one mixed queue', { skip }, async () => {
  for (const [id, title, ids] of [['mate', 'Checkmates', ['mateIn1', 'mateIn2', 'mateIn3', 'backRankMate']],
    ['endgame', 'Endgames', ['pawnEndgame', 'rookEndgame', 'queenEndgame', 'queenRookEndgame', 'knightEndgame']]]) {
    const { ctx, page, problems } = await open(`theme=${id}`);
    assert.equal(await page.locator('#pz-title').textContent(), title);
    assert.match(page.url(), new RegExp(`theme=${id}`));
    assert.doesNotMatch(page.url(), /gap=/);
    assert.equal(await page.locator('#stage').isVisible(), true);
    const n = index.themes.filter((e) => ids.includes(e.id)).reduce((a, e) => a + e.count, 0);
    assert.ok(n > 0);
    assert.deepEqual(problems, []);
    await ctx.close();
  }
});

test('a theme the set has no puzzle for gets a plain page, not an error', { skip }, async () => {
  const shown = { ...index, themes: index.themes.map((e) => (e.id === 'pin' ? { ...e, count: 0, thumb: null } : e)) };
  const { ctx, page, problems } = await open('theme=pin', { shown });
  assert.equal(await page.locator('#empty').isVisible(), true);
  assert.match(await page.locator('#pz-title').textContent(), /^Pin$/);
  assert.match(await page.locator('#empty-head').textContent(), /puzzles in this set yet/);
  assert.equal(await page.locator('#pick').isVisible(), false, 'no level block');
  assert.doesNotMatch(await page.locator('#empty-sub').textContent(), /file is missing/);
  assert.ok(await page.locator('#empty-actions >> text=All themes').count());
  assert.deepEqual(problems, [], 'no 404 for a file that does not exist');
  await ctx.close();
});

test('a theme page does not claim Lichess while the data is a sample, and the credit is not repeated', { skip }, async () => {
  const { ctx, page } = await open('theme=mateIn1', { shown: { ...index, sample: true, sampleNote: 'Sample data: made up.' } });
  assert.doesNotMatch(await page.locator('#pz-lead').textContent(), /Lichess/);
  assert.match(await page.locator('#sample-note').textContent(), /Sample data/);
  assert.equal(await page.locator('#credit').textContent(), '');
  await ctx.close();
});
