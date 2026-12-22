// Browser checks for the "For you" tab of the puzzle page, with Playwright and Chromium.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/foryou-page.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const KEY = 'gapfinder.results.v1';
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

async function open(query, { results, local = {}, viewport = { width: 1280, height: 800 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  const items = { ...local, ...(results ? { [KEY]: JSON.stringify(results) } : {}) };
  await ctx.addInitScript((kv) => { for (const [k, v] of Object.entries(kv)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); }, items);
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}puzzles.html?${query}&motion=reduce`);
  await page.waitForSelector('#you:not([hidden]), #stage:not([hidden]), #themes:not([hidden]), #empty:not([hidden])');
  return { ctx, page, problems };
}

/** Play the puzzle's own moves until it is over; ``miss`` shows the first move instead. */
async function solve(page, miss = false) {
  await page.waitForFunction(() => !puzzles.S.busy);
  if (miss) await page.click('#btn-show');
  while (await page.locator('#btn-next').isHidden()) {
    await page.waitForFunction(() => !puzzles.S.busy || !document.querySelector('#btn-next').hidden);
    if (await page.locator('#btn-next').isVisible()) break;
    const uci = await page.evaluate(() => puzzles.S.run.solution());
    await page.evaluate((u) => {
      // As a player's move: through the board's own user-move path.
      const m = puzzles.S.board.move(u.slice(0, 2), u.slice(2, 4), u[4]);
      puzzles.S.board.onMove(m, { source: 'user' });
    }, uci);
  }
}

test('stored games: the page opens on the themes behind the mistakes, with the reason and own positions', { skip }, async () => {
  const { ctx, page, problems } = await open('', { results: storedResults() });
  assert.equal(await page.locator('#pz-title').textContent(), 'Picked for you');
  const rows = await page.locator('.pz-area').count();
  assert.ok(rows >= 2 && rows <= 5);
  for (const why of await page.locator('.pz-area-why').allTextContents()) assert.match(why, /^In your games: .+ (once|twice|\d+ times)\.$/);
  const fork = await page.locator('.pz-area', { hasText: 'Fork' }).first().locator('.pz-area-why').textContent();
  assert.equal(fork, 'In your games: missed forks once, walked into forks once.');
  assert.equal(await page.locator('#btn-start').textContent(), 'Start 10 puzzles');
  assert.equal(await page.locator('#you-analyse').isVisible(), false);
  assert.equal(await page.locator('#tabs [data-tab=you]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a set: the idea is hidden until the puzzle is over, results are kept, and the end says what to work on', { skip }, async () => {
  const { ctx, page, problems } = await open('tab=you', { results: storedResults() });
  await page.click('#btn-start');
  await page.waitForSelector('#stage:not([hidden])');
  const area = () => page.evaluate(() => puzzles.S.puzzle.area.theme);
  assert.match(await page.locator('#tags').textContent(), /^Picked for youRated \d+$/);
  assert.equal(await page.locator('#why').isVisible(), false);
  const first = await area();
  for (let i = 0; i < 10; i += 1) {
    await solve(page, i === 0);
    assert.equal(await page.locator('#why').isVisible(), true);
    await page.click('#btn-next');
  }
  assert.equal(await page.locator('#empty-head').textContent(), '9 of 10 solved first try.');
  assert.match(await page.locator('#empty-sub').textContent(), /^To work on: /);
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('gf-puzzle-log')));
  assert.equal(log.length, 10);
  assert.equal(log[0][2], 0);
  assert.ok(log[0][3].includes(first));
  await page.click('#empty-actions .btn--primary');
  await page.waitForSelector('#stage:not([hidden])');
  const again = await page.evaluate((ids) => puzzles.S.queue.filter((p) => ids.includes(p.id)).length, log.map((e) => e[0]));
  assert.equal(again, 0, 'the next set is new');
  await page.goBack();
  await page.waitForSelector('#you:not([hidden])');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('nothing known: a warm-up, a way to analyse games, and the level to choose', { skip }, async () => {
  const { ctx, page, problems } = await open('');
  assert.equal(await page.locator('#pz-title').textContent(), 'Find your weak spots');
  assert.equal(await page.locator('#you-analyse').isVisible(), true);
  assert.equal(await page.locator('#areas').isVisible(), false);
  await page.click('#level-seg button[data-rating="2000"]');
  await page.waitForFunction(() => puzzles.S.you.set.every((x) => x.puzzle.rating >= 1700));
  await page.click('#btn-start');
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(await page.locator('#tags').textContent(), /^Warm-up/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('misses on one theme alone are enough to pick it, and a row opens that theme', { skip }, async () => {
  const log = [...Array(6)].flatMap((_, i) => [[`a${i}`, 1450, 0, ['skewer']], [`b${i}`, 1450, 1, ['fork']]]);
  const { ctx, page } = await open('tab=you', { local: { 'gf-puzzle-log': JSON.stringify(log) } });
  assert.deepEqual(await page.locator('.pz-area .pz-theme-name').allTextContents(), ['Skewer']);
  assert.match(await page.locator('.pz-area-why').textContent(), /0 of 6 puzzles solved first try\./);
  await page.click('.pz-area');
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(page.url(), /theme=skewer/);
  await ctx.close();
});

test('a phone: no sideways scroll on the overview or in a set', { skip }, async () => {
  const { ctx, page } = await open('', { results: storedResults(), viewport: { width: 390, height: 844 } });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(await wide() <= 0);
  await page.click('#btn-start');
  await page.waitForSelector('#stage:not([hidden])');
  assert.ok(await wide() <= 0);
  await ctx.close();
});

test('an opening row opens that opening, and the address and the back button keep it', { skip }, async () => {
  const { ctx, page, problems } = await open('', { results: storedResults() });
  await page.click('.pz-area:has-text("Opening tactics")');
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#pz-title').textContent(), 'Opening tactics: Four Knights Game');
  assert.match(page.url(), /family=four-knights-game&theme=opening/);
  assert.ok(await page.evaluate(() => puzzles.S.queue.length) < 200);
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  assert.equal(await page.locator('#pz-title').textContent(), 'Opening tactics: Four Knights Game');
  await page.click('#tabs [data-tab=you]');
  await page.waitForSelector('#you:not([hidden])');
  assert.doesNotMatch(page.url(), /family/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('analysed games with nothing typed: a warm-up that does not claim to know nothing', { skip }, async () => {
  const results = storedResults();
  results.report.positions = [];
  for (const g of results.games) g.records = [];
  const { ctx, page } = await open('', { results });
  assert.equal(await page.locator('#pz-title').textContent(), 'No weak spot stands out');
  assert.doesNotMatch(await page.locator('#pz-lead-more').textContent(), /Analyse your games/);
  await ctx.close();
});

test('the level line says what Easier in Themes has done to it', { skip }, async () => {
  const { ctx, page } = await open('', { results: storedResults(), local: { 'gf-theme-nudge': '-800' } });
  assert.match(await page.locator('#level-known').textContent(), /^Puzzles are picked near 662, .+, set 800 easier in Themes\.$/);
  await ctx.close();
});

test('slow files: the old puzzle still works while the set loads, and a late gap never replaces it', { skip }, async () => {
  const { ctx, page, problems } = await open('gap=missed_tactic&source=lichess', { results: storedResults() });
  // Long enough to solve the puzzle meanwhile, with its pause for the tick after each right move.
  await page.route('**/data/puzzles/{theme,opening}-*.json', async (r) => { await new Promise((ok) => setTimeout(ok, 4000)); await r.continue(); });
  await page.click('#tabs [data-tab=you]');
  await solve(page);
  assert.equal(await page.locator('#btn-next').isVisible(), true);
  await page.waitForSelector('#you:not([hidden])');
  await page.click('#btn-start');
  await page.waitForSelector('#stage:not([hidden])');
  await page.click('#tabs [data-tab=gaps]');
  await page.waitForFunction(() => puzzles.S.tab === 'gaps' && !puzzles.S.puzzle.area);
  assert.equal(await page.evaluate(() => puzzles.S.source), 'own', 'the gaps tab goes back to the player\'s own positions');
  await page.route('**/data/puzzles/puzzles-*.json', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  await page.click('#pick-gap [data-gap=king_safety]');
  await page.click('#tabs [data-tab=you]');
  await page.waitForSelector('#you:not([hidden])');
  await page.waitForTimeout(2000);
  assert.equal(await page.locator('#you').isVisible(), true);
  assert.deepEqual(problems, []);
  await ctx.close();
});
