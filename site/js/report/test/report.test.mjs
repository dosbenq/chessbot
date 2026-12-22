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
import { twoReports } from './since-fixture.mjs';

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

test('renders without console errors: at most three gaps, ranked on the player\'s own numbers', { skip }, async () => {
  const { ctx, page, problems } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  const gaps = await page.$$eval('.gap', (els) => els.map((e) => e.dataset.type));
  assert.deepEqual(gaps, ['hung_piece', 'missed_tactic', 'bad_trade']);
  // The sample player is rated 1462: band 1400, aiming at 1600.
  assert.equal(await page.getAttribute('#band', 'aria-label'), '1400 now, aiming at 1600.');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the top says what holds you back and what to do; each gap has one example, the rest are collapsed', { skip }, async () => {
  const { ctx, page } = await open();
  assert.equal(await page.textContent('#report-title'), 'Pieces left to be taken, yours or theirs, cost you the most.');
  assert.equal(await page.textContent('#report-lead'), 'Before each move, look at every capture: first theirs, then yours.');
  assert.equal(await page.locator('.gap').count(), 3);
  for (const gap of await page.locator('.gap').all()) {
    assert.equal(await gap.locator('.example .pos').count(), 1);
    assert.equal(await gap.locator('.example .pos').first().isVisible(), true);
    assert.equal(await gap.locator('.practise').count(), 1);
    assert.equal(await gap.locator('.practise').textContent(), 'Practise this');
    const toggle = gap.locator('.toggle');
    if (await gap.getAttribute('data-type') === 'hung_piece') { assert.equal(await toggle.count(), 0, 'the sample has one example of it'); continue; }
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await toggle.locator('.toggle-text').textContent(), 'Show 2 more');
    assert.equal(await gap.locator('.gallery').isVisible(), false);
  }
  await ctx.close();
});

test('"Show more" opens the other examples and "Show fewer" closes them', { skip }, async () => {
  const { ctx, page } = await open();
  const gap = page.locator('.gap').nth(1);
  await gap.locator('.toggle').click();
  await page.waitForSelector('.gap .gallery .pos .cb-board');
  assert.equal(await gap.locator('.gallery .pos').count(), 2);
  assert.equal(await gap.locator('.toggle-text').textContent(), 'Show fewer');
  await gap.locator('.toggle').click();
  assert.equal(await gap.locator('.gallery').isVisible(), false);
  await ctx.close();
});

test('no made-up comparisons: no band figures anywhere, no promise', { skip }, async () => {
  for (const stored of [null, fixture()]) {
    const { ctx, page } = await open('?open=all', {}, stored);
    const text = await page.textContent('body');
    assert.doesNotMatch(text, /players (at|rated)|at 1[0-9]00|you do in|norms?\b/i);
    assert.equal(await page.locator('.scale, .gap-compare').count(), 0);
    assert.doesNotMatch(text, /you will (reach|get to|hit)|guarantee/i);
    assert.doesNotMatch(text, /\bgame \d+\b/i, 'no wording that needs the player to remember a game');
    await ctx.close();
  }
});

test('a gap measured on fewer than 30 games is marked as an early signal', { skip }, async () => {
  // The player was winning in only 25 of the 64 games: wins let slip is the early one.
  const { ctx, page } = await open('', {}, fixture());
  const early = await page.$$eval('.gap', (els) => els.map((e) => !!e.querySelector('.gap-why .tag--warning')));
  assert.deepEqual(early, [false, false, true]);
  await ctx.close();
});

test('each position shows the move played; the better move, its arrow and the reason wait for "Show the answer"', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  const items = await page.$$eval('.pos', (els) => els.map((e) => ({
    red: e.querySelectorAll('.cb-marks-layer .cb-mark--red').length,
    green: e.querySelectorAll('.cb-marks-layer .cb-mark--green').length,
    open: !e.querySelector('.pos-answer').hidden,
    why: e.querySelector('.pos-why').textContent.length,
    inert: e.querySelector('.cb-board').inert,
    label: e.querySelector('.pos-board').getAttribute('aria-label'),
  })));
  assert.ok(items.length >= 7);
  for (const it of items) {
    assert.equal(it.red, 1);
    assert.equal(it.green, 0, 'the answer is not given away beside "Find the move"');
    assert.equal(it.open, false);
    assert.ok(it.why > 40);
    assert.equal(it.inert, true);
    assert.match(it.label, /Red arrow: /);
    assert.doesNotMatch(it.label, /better/);
  }
  const first = page.locator('.pos').first();
  await first.locator('.pos-show').click();
  assert.equal(await first.locator('.cb-marks-layer .cb-mark--green').count(), 1);
  assert.match(await first.locator('.pos-answer').innerText(), /Better was/);
  assert.match(await first.locator('.pos-board').getAttribute('aria-label'), /Red arrow: .* Green arrow: /);
  assert.equal(await first.locator('.pos-show').isVisible(), false);
  await ctx.close();
});

test('keyboard: Tab reaches Practise, then the toggle; Enter opens and closes the other examples', { skip }, async () => {
  const { ctx, page } = await open();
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
  // The boards are pictures, not tab stops: the next Tab goes to the first extra position's link.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pos-find')), true);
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
  const strip = await page.$eval('.gallery .gallery-list', (l) => ({ scroll: l.scrollWidth, client: l.clientWidth }));
  assert.ok(strip.scroll > strip.client);
  // ...and that strip can be reached and scrolled from the keyboard.
  const focus = await page.$eval('.gallery .gallery-list', (l) => ({ tab: l.tabIndex, label: l.getAttribute('aria-label') }));
  assert.equal(focus.tab, 0);
  assert.ok(focus.label);
  await page.focus('.gallery .gallery-list');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.gallery .gallery-list').scrollLeft > 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('wide screen: the positions list is not a tab stop', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  await page.waitForSelector('.pos .cb-board');
  assert.equal(await page.$eval('.gallery .gallery-list', (l) => l.hasAttribute('tabindex')), false);
  assert.equal(await page.$eval('.example .gallery-list', (l) => l.hasAttribute('tabindex')), false);
  await ctx.close();
});

test('reduced motion: opening the positions lands at once', { skip }, async () => {
  const { ctx, page } = await open('', { reducedMotion: 'reduce' });
  await page.locator('.gap').nth(1).locator('.toggle').click();
  const dur = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-panel').trim());
  assert.equal(dur, '0ms');
  const running = await page.evaluate(() => document.querySelector('.gallery').getAnimations()
    .filter((a) => a.playState === 'running' && a.effect.getTiming().duration > 0).length);
  assert.equal(running, 0);
  await ctx.close();
});

test('nothing animates on first load, even with the other examples open', { skip }, async () => {
  const { ctx, page } = await open('?open=all');
  await page.waitForSelector('.gallery .pos .cb-board');
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  assert.equal(running, 0);
  await ctx.close();
});

test('shared header: Report is current, the logo is normal size', { skip }, async () => {
  const { ctx, page } = await open();
  assert.equal(await page.getAttribute('#site-nav a[aria-current="page"]', 'href'), 'report.html');
  // Four section links; the Practice pages sit in a closed menu and are not counted.
  assert.deepEqual(await page.getByRole('navigation', { name: 'Sections' }).getByRole('link').allTextContents(), ['Start', 'Report', 'Your plan', 'Game review', 'Analysis board']);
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
  assert.deepEqual(practise, ['plan.html#hung_piece', 'plan.html#missed_tactic', 'plan.html#bad_trade']);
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

test('real results: the player\'s own report, band from the rating, links per gap and position', { skip }, async () => {
  const { ctx, page, problems } = await open('?open=all', {}, fixture());
  await page.waitForSelector('.pos .cb-board');
  assert.equal(await page.locator('.who').first().textContent(), 'knight_errant');
  assert.match(await page.textContent('.kicker'), /Lichess · knight_errant · 64 games/);
  assert.equal(await page.getAttribute('#band', 'aria-label'), '1700 now, aiming at 1900.');
  assert.equal(await page.locator('#sample-note').isVisible(), false);
  assert.equal(await page.locator('#start-link').isVisible(), false);
  assert.match(await page.locator('.gap[data-type="hung_piece"] .gap-stats').getAttribute('aria-label'), /^Showed up in 27 of your 64 games, about 42 in every 100\./);
  assert.equal(await page.locator('.gap[data-type="hung_piece"] .stat-num').first().textContent(), '42%');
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

test('no rating and no dates: no band is shown, the method has no empty date clause', { skip }, async () => {
  const stored = fixture();
  stored.report.player.rating = null;
  stored.report.player.band = null;
  stored.report.player.nextBand = null;
  stored.report.games.from = '';
  stored.report.games.to = '';
  const { ctx, page, problems } = await open('', {}, stored);
  const text = await page.textContent('body');
  assert.doesNotMatch(text, /rating null|null|from\s+to\s*,/);
  assert.equal(await page.locator('#band').isVisible(), false);
  assert.match(await page.textContent('#band-none'), /no rating/);
  assert.equal(await page.locator('#band-none').isVisible(), true);
  assert.match(await page.textContent('#method-body'), /Your last 64 games on Lichess were read/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('results saved by the old import (band 1450 to 1600) show the band of the rating', { skip }, async () => {
  const stored = fixture();
  stored.report.player.band = 1450;
  stored.report.player.nextBand = 1600;
  const { ctx, page } = await open('', {}, stored);
  assert.equal(await page.getAttribute('#band', 'aria-label'), '1700 now, aiming at 1900.');
  await ctx.close();
});

test('the Practise link opens the plan at that gap', { skip }, async () => {
  const { ctx, page } = await open('', {}, fixture());
  await page.locator('.practise').first().click();
  await page.waitForURL(/plan\.html#[a-z_]+$/);
  await ctx.close();
});

for (const width of [1024, 1280, 1440]) {
  test(`wide screen: the first example board is at least 320 px wide at ${width} px, and the header sits where it does on the plan page`, { skip }, async () => {
    const { ctx, page } = await open('', { viewport: { width, height: 900 } });
    await page.waitForSelector('.gap .pos .cb-board');
    const w = await page.$eval('.gap .pos .pos-board', (b) => b.getBoundingClientRect().width);
    assert.ok(w >= 320, `board is ${w} px wide`);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.equal(sw, width);
    // Same header geometry as a page that does not override it (the report adds no header rules).
    const logo = await page.$eval('.top-in', (e) => { const c = getComputedStyle(e); return [c.maxWidth, c.paddingLeft]; });
    const plan = await ctx.newPage();
    await plan.goto(page.url().replace('report.html', 'plan.html'));
    await plan.waitForSelector('.top-in');
    assert.deepEqual(await plan.$eval('.top-in', (e) => { const c = getComputedStyle(e); return [c.maxWidth, c.paddingLeft]; }), logo);
    await ctx.close();
  });
}

// ---- by type, by phase, and the share without a clear cause (#366)

test('every flagged move is counted by type and by phase, and the share without a clear cause is said in the open', { skip }, async () => {
  const { ctx, page, problems } = await open('', {}, fixture());
  await page.waitForSelector('#types:not([hidden])');
  assert.equal(await page.textContent('.types-unnamed'), '68 of 118 costly moves have a clear cause. For the other 50 the board shows none, so we do not guess.');
  assert.equal(await page.locator('.gap[data-type="other"]').count(), 0);
  const phases = await page.$$eval('#phases .also-item', (els) => els.map((e) => [e.dataset.phase, Number(/^\d+/.exec(e.querySelector('.also-text').textContent)[0]), e.querySelector('a').getAttribute('href').split('?')[0]]));
  assert.deepEqual(phases.map(([id, , href]) => [id, href]), [['opening', 'openings.html'], ['middlegame', 'middlegame.html'], ['ending', 'endgames.html']]);
  assert.equal(phases.reduce((n, [, count]) => n + count, 0), 118);
  assert.equal(await page.locator('#gaps + #phases').count(), 1, 'directly under the ranked gaps');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('only moves without a clear cause: no gap is made up, and the page says what it found', { skip }, async () => {
  const stored = fixture();
  for (const g of stored.games) g.records = g.records.filter((r) => !r.severity || r.ply === 20);
  const ctx = await browser.newContext();
  await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(stored)]);
  const page = await ctx.newPage();
  await page.goto(`${server.url}report.html`);
  await page.waitForSelector('#types:not([hidden])');
  assert.equal(await page.textContent('#report-title'), 'No clear gap in these games.');
  assert.match(await page.textContent('#report-lead'), /any of the 50 costly moves/);
  assert.equal(await page.locator('.gap').count(), 0);
  await ctx.close();
});

// ---- since the last report (#357)

async function openAfter(second, context = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...context });
  await ctx.addInitScript((items) => { for (const [k, v] of items) localStorage.setItem(k, v); }, second);
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}report.html`);
  await page.waitForSelector('.gap');
  return { ctx, page, problems };
}

test('the first report, the sample and a damaged history show no comparison', { skip }, async () => {
  const first = twoReports({ only: 1 });
  const damaged = twoReports().map(([k, v]) => [k, k === KEY ? v : v.slice(0, -9)]);
  for (const items of [first, [], damaged]) {
    const { ctx, page, problems } = await openAfter(items);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.since, .since-jump').count(), 0);
    assert.equal(await page.locator('.gap .pos .cb-board').first().isVisible(), true);
    assert.deepEqual(problems, []);
    await ctx.close();
  }
});

test('the second report shows the change per gap, with shared games counted once', { skip }, async () => {
  const { ctx, page, problems } = await openAfter(twoReports());
  await page.waitForSelector('.since');
  assert.match(await page.textContent('.since-lead'), /^40 new games, next to the 60 in your last report of 1 December\.$/);
  assert.match(await page.textContent('.since-note'), /^20 games are in both reports and are counted once, in the last report\./);
  const rows = await page.$$eval('.since tbody tr', (trs) => trs.map((r) => [r.dataset.type, r.dataset.verdict, ...[...r.querySelectorAll('.since-of')].map((x) => x.textContent)]));
  assert.deepEqual(rows.find((r) => r[0] === 'hung_piece'), ['hung_piece', 'less', '30 of 60', '4 of 40']);
  assert.equal(await page.textContent('.since tr[data-type="hung_piece"] .since-verdict'), 'Less often');
  assert.doesNotMatch(await page.textContent('.since'), /improv|better/i);
  await page.click('.since-jump');
  assert.equal(await page.evaluate(() => location.hash), '#since');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('few new games: one early-signal tag, no verdict per gap; nothing overflows at 390 px', { skip }, async () => {
  const { ctx, page } = await openAfter(twoReports({ fresh: 8 }), { viewport: { width: 390, height: 844 } });
  await page.waitForSelector('.since');
  assert.equal(await page.textContent('.since-tag'), 'Early signal');
  assert.equal(await page.locator('.since-verdict').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
  await ctx.close();
});
