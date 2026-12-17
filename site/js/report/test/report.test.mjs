// Browser checks for the gap report (#201 stage 1), with Playwright and Chromium.
// Playwright is not a dependency of this repository; point Node at an install:
//
//   NODE_PATH="$(npm root -g)" node --test site/js/report/test/report.test.mjs
//
// The test serves the site folder over http with the shell's server.mjs.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { fixture, KEY } from './fixture.mjs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  chromium = null;
}

const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;

before(async () => {
  if (skip) return;
  server = await serve();
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

/** Open the report; collect console errors, warnings and page errors. */
async function open(query = '', context = {}, stored = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...context });
  if (stored !== null) await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch (e) {} }, [KEY, typeof stored === 'string' ? stored : JSON.stringify(stored)]);
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}report.html${query}`);
  await page.waitForSelector('.gap');
  return { ctx, page, problems };
}

test('renders without console errors, three gaps ranked by distance', { skip }, async () => {
  const { ctx, page, problems } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  const gaps = await page.$$eval('.gap', (els) => els.map((e) => e.dataset.type));
  assert.deepEqual(gaps, ['hung_piece', 'missed_tactic', 'threw_away_win']);
  const band = await page.getAttribute('#band', 'aria-label');
  assert.equal(band, '1450 now, aiming at 1600.');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('wording rules: "players at 1600 do X; you do Y", no promise, early signal, sample line', { skip }, async () => {
  const { ctx, page } = await open();
  const compare = await page.$$eval('.gap-compare', (els) => els.map((e) => e.textContent));
  for (const c of compare) assert.match(c, /^Players at 1600 .* in \d+ of 100 .*\. You do in \d+\.$/);
  const text = await page.textContent('body');
  assert.doesNotMatch(text, /you will (reach|get to|hit)|guarantee/i);
  // threw_away_win is measured on 21 games in the sample: fewer than 30.
  const early = await page.$$eval('.gap', (els) => els.map((e) => !!e.querySelector('.early')));
  assert.deepEqual(early, [false, false, true]);
  assert.match(await page.textContent('#sample-note'), /^Sample report/);
  await ctx.close();
});

test('each position: board, both arrows, the move played, the better move, the reason', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  const items = await page.$$eval('.pos', (els) => els.map((e) => ({
    red: e.querySelectorAll('.cb-marks-layer .cb-mark--red').length,
    green: e.querySelectorAll('.cb-marks-layer .cb-mark--green').length,
    moves: e.querySelectorAll('.pos-move').length,
    why: e.querySelector('.pos-why').textContent.length,
    inert: e.querySelector('.cb-board').inert,
    label: e.querySelector('.pos-board').getAttribute('aria-label'),
  })));
  assert.ok(items.length >= 8);
  for (const it of items) {
    assert.equal(it.red, 1);
    assert.equal(it.green, 1);
    assert.equal(it.moves, 2);
    assert.ok(it.why > 40);
    assert.equal(it.inert, true);
    assert.match(it.label, /Red arrow: .* Green arrow: /);
  }
  await ctx.close();
});

test('keyboard: Tab reaches the toggle, Enter opens and closes the positions', { skip }, async () => {
  const { ctx, page } = await open('?open=none');
  const toggle = page.locator('.gap').nth(1).locator('.toggle');
  // Tab through the page until the second gap's toggle has focus.
  let found = false;
  for (let i = 0; i < 30 && !found; i++) {
    await page.keyboard.press('Tab');
    found = await toggle.evaluate((b) => b === document.activeElement);
  }
  assert.ok(found, 'the toggle is reachable with Tab');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const id = await toggle.getAttribute('aria-controls');
  assert.equal(await page.locator(`#${id}`).isVisible(), true);
  // The boards are pictures, not tab stops: the next Tab goes to "Practise", then to the first position's link.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'practise');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'pos-find');
  await toggle.focus();
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator(`#${id}`).isVisible(), false);
  await ctx.close();
});

test('the first Tab offers a skip link to the gaps', { skip }, async () => {
  const { ctx, page } = await open();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to the gaps');
  await ctx.close();
});

test('390 px: nothing overflows the page sideways', { skip }, async () => {
  const { ctx, page, problems } = await open('?open=all', {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await page.waitForSelector('.pos .cb-board');
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 390, `page is ${width} px wide`);
  // The positions scroll sideways inside their own strip instead.
  const strip = await page.$eval('.gallery-list', (l) => ({ scroll: l.scrollWidth, client: l.clientWidth }));
  assert.ok(strip.scroll > strip.client);
  // ...and that strip can be reached and scrolled from the keyboard.
  const focus = await page.$eval('.gallery-list', (l) => ({ tab: l.tabIndex, label: l.getAttribute('aria-label') }));
  assert.equal(focus.tab, 0);
  assert.ok(focus.label);
  await page.focus('.gallery-list');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.gallery-list').scrollLeft > 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('wide screen: the positions list is not a tab stop', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  assert.equal(await page.$eval('.gallery-list', (l) => l.hasAttribute('tabindex')), false);
  await ctx.close();
});

test('reduced motion: opening the positions lands at once', { skip }, async () => {
  const { ctx, page } = await open('?open=none', { reducedMotion: 'reduce' });
  await page.locator('.gap').first().locator('.toggle').click();
  const dur = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-panel').trim());
  assert.equal(dur, '0ms');
  const running = await page.evaluate(() => document.querySelector('.gallery').getAnimations()
    .filter((a) => a.playState === 'running' && a.effect.getTiming().duration > 0).length);
  assert.equal(running, 0);
  await ctx.close();
});

test('nothing animates on first load, even with a gallery open', { skip }, async () => {
  const { ctx, page } = await open('?open=1');
  await page.waitForSelector('.pos .cb-board');
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  assert.equal(running, 0);
  await ctx.close();
});

test('shared header: Report is current, the logo is normal size', { skip }, async () => {
  const { ctx, page } = await open();
  assert.equal(await page.getAttribute('#site-nav a[aria-current="page"]', 'href'), 'report.html');
  // Four section links; the Practice pages sit in a closed menu and are not counted.
  assert.deepEqual(await page.getByRole('navigation', { name: 'Sections' }).getByRole('link').allTextContents(), ['Start', 'Report', 'Your plan', 'Analysis board']);
  const box = await page.locator('.brand-mark').boundingBox();
  assert.ok(box.width <= 32 && box.height <= 32, `logo is ${box.width}x${box.height}`);
  await ctx.close();
});

test('sample fallback: note, a link to analyse your games, links lead somewhere', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  assert.match(await page.textContent('#sample-note'), /^Sample report/);
  assert.equal(await page.getAttribute('#start-link a', 'href'), 'index.html');
  assert.equal(await page.locator('#start-link').isVisible(), true);
  assert.equal(await page.locator('.soon').count(), 0);
  const practise = await page.$$eval('.practise', (as) => as.map((a) => a.getAttribute('href')));
  assert.deepEqual(practise, ['plan.html#hung_piece', 'plan.html#missed_tactic', 'plan.html#threw_away_win']);
  assert.equal(await page.locator('button.practise').count(), 0);
  await ctx.close();
});

test('corrupt stored results fall back to the sample, no errors', { skip }, async () => {
  for (const bad of ['{nope', JSON.stringify({ version: 1, report: {} })]) {
    const { ctx, page, problems } = await open('', {}, bad);
    assert.match(await page.textContent('#sample-note'), /^Sample report/);
    assert.equal(await page.locator('.who').first().textContent(), 'sample_player');
    assert.deepEqual(problems, []);
    await ctx.close();
  }
});

test('real results: the player\'s own report, norms labelled, links per gap and position', { skip }, async () => {
  const { ctx, page, problems } = await open('?open=all', {}, fixture());
  await page.waitForSelector('.pos .cb-board');
  assert.equal(await page.locator('.who').first().textContent(), 'knight_errant');
  assert.match(await page.textContent('.kicker'), /Lichess · knight_errant · 64 games/);
  assert.match(await page.textContent('#sample-note'), /sample figures/);
  assert.doesNotMatch(await page.textContent('#sample-note'), /^Sample report/);
  assert.equal(await page.locator('#start-link').isVisible(), false);
  assert.match(await page.textContent('.gap-meta'), /27 of your 64 games/);
  const first = await page.locator('.pos-find').first();
  const href = await first.getAttribute('href');
  assert.match(href, /^replay\.html\?gap=[a-z_]+&game=\d+&ply=\d+$/);
  assert.equal(await page.locator('.pos-find').count(), await page.locator('.pos').count());
  assert.deepEqual(problems, []);
  // The link leads to a page that loads (the replay's own console is its own test's business).
  const res = await page.goto(new URL(href, page.url()).href);
  assert.equal(res.status(), 200);
  await ctx.close();
});

test('no rating and no dates: the band line says "now", the method has no empty date clause', { skip }, async () => {
  const stored = fixture();
  stored.report.player.rating = null;
  stored.report.games.from = '';
  stored.report.games.to = '';
  const { ctx, page, problems } = await open('', {}, stored);
  const text = await page.textContent('body');
  assert.doesNotMatch(text, /rating null|null|from\s+to\s*,/);
  assert.match(await page.textContent('#band'), /now/);
  assert.doesNotMatch(await page.textContent('#band'), /rating/);
  assert.match(await page.textContent('#method-body'), /Your last 64 games on Lichess were read/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the Practise link opens the plan at that gap', { skip }, async () => {
  const { ctx, page } = await open('', {}, fixture());
  await page.locator('.practise').first().click();
  await page.waitForURL(/plan\.html#hung_piece$/);
  await ctx.close();
});
