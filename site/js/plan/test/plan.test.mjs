// Browser checks for the plan page (#216), with Playwright and Chromium.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/plan/test/plan.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from './fixture.mjs';
import { RESULTS_KEY } from '../stored.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

const URL_ = (q = '') => `${server.url}plan.html${q ? `?${q}` : ''}`;

// Stand-ins for the course summaries, which are built separately. A module not
// listed answers 404, as it does on a site where the course is not built yet.
const stubModule = (stage, n) => `export function courseSummary() { return { stage: '${stage}', title: 'Your ${stage}', headline: 'Stub headline for ${stage}', steps: [${Array.from({ length: n }, (_, i) => `{ id: 's${i + 1}', title: '${stage} step ${i + 1}', why: 'Stub reason.', href: '${stage}.html#s${i + 1}', minutes: 10, priority: ${i + 1} }`).join(', ')}] }; }`;
async function stubs(ctx, which = {}) {
  await ctx.route(/\/js\/(openings|middlegame|endgames)\/summary\.js$/, (route) => {
    const stage = /js\/(\w+)\/summary/.exec(route.request().url())[1];
    return which[stage]
      ? route.fulfill({ contentType: 'text/javascript', body: stubModule(stage, which[stage]) })
      : route.fulfill({ status: 404, body: 'not found' });
  });
}
const withNoise = (page, errors) => page.on('pageerror', (e) => errors.push(e.message));

test('five stages; with no course modules the three course stages say coming soon, never an error', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('.stage').count(), 5);
  assert.deepEqual(await page.locator('.stage-title').allInnerTexts(), ['Fix the leaks', 'Openings', 'Middlegame', 'Endgames', 'Check your progress']);
  assert.equal(await page.locator('.stage.is-soon').count(), 3);
  assert.match(await page.locator('#stage-endgames .stage-sub').innerText(), /Coming soon/);
  assert.match(await page.locator('#today-title').innerText(), /Stage 1: Fix the leaks/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('with stub summaries the stages list their steps; ticking moves today on, keeps focus, survives a reload', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 3, middlegame: 2, endgames: 2 });
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('.stage.is-soon').count(), 0);
  assert.equal(await page.locator('#stage-gaps .sess').count(), 12);
  assert.equal(await page.locator('#stage-openings .sess').count(), 3);
  assert.match(await page.locator('#stage-openings .stage-sub').innerText(), /Stub headline for openings/);
  assert.match(await page.locator('#stage-openings .sess-open').first().getAttribute('href'), /^openings\.html#s1$/);
  // Today: "Start today's session" opens the first step; the session lists its steps.
  assert.match(await page.locator('.today-actions a').innerText(), /Start today's session/);
  assert.match(await page.locator('.today-actions a').getAttribute('href'), /^replay\.html\?gap=hung_piece&game=\d+&ply=\d+$/);
  const firstSession = await page.locator('#today-body .sess').count();
  assert.ok(firstSession >= 2);
  await page.locator('.today-actions button').click();
  assert.equal(await page.locator('#progress-done').innerText(), String(firstSession));
  assert.equal(await page.locator('#stage-gaps .stage-count').innerText(), `${firstSession} of 12`);
  assert.equal(await page.evaluate(() => document.activeElement.className.includes('btn--primary') || document.activeElement.dataset.fid === 'today-all'), true, 'focus stays in the card');
  await page.reload();
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#progress-done').innerText(), String(firstSession));
  // Tick one row with the keyboard: focus stays on that checkbox.
  const box = page.locator('#stage-openings .tick input').first();
  await box.focus();
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.fid), 'openings:s3'.replace('s3', 's1'));
  assert.equal(await page.locator('#stage-openings .sess.is-done').count(), 1);
  assert.equal(await page.locator('#progress-done').innerText(), String(firstSession + 1));
  await page.locator('#reset').click();
  await page.locator('#reset').click();
  assert.equal(await page.locator('#progress-done').innerText(), '0');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a finished stage collapses and shows a full ring; the pace changes the weeks and is kept', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 1 });
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.stage');
  await page.locator('#stage-openings .tick').first().click();
  assert.equal(await page.locator('#stage-openings').getAttribute('class').then((c) => c.includes('is-complete')), true);
  assert.equal(await page.locator('#stage-openings details').evaluate((d) => d.open), false);
  assert.equal(await page.locator('#stage-openings .ring.is-done').count(), 1);
  await page.locator('#stage-openings summary').click();
  assert.equal(await page.locator('#stage-openings details').evaluate((d) => d.open), true);

  await page.locator('#view-weeks').click();
  assert.equal(await page.locator('#week-view').isVisible(), true);
  const weeksAt5 = await page.locator('.week').count();
  const perWeek = await page.locator('.week').first().locator('.wk').count();
  assert.equal(perWeek, 5);
  await page.locator('#pace-week').selectOption('3');
  await page.locator('#pace-min').selectOption('15');
  assert.ok(await page.locator('.week').count() > weeksAt5);
  assert.equal(await page.locator('.week').first().locator('.wk').count(), 3);
  assert.equal(await page.locator('.wk.is-today').count(), 1);
  await page.reload();
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#pace-week').inputValue(), '3');
  assert.equal(await page.locator('#pace-min').inputValue(), '15');
  await ctx.close();
});

test('the page works when localStorage is blocked, and says ticks are not kept', { skip }, async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); });
  await stubs(ctx);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.sess');
  await page.locator('#stage-gaps .sess .tick').first().click();
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.match(await page.locator('#keep-note').innerText(), /cannot be kept/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

const lost = (idx) => { const r = storedResults(); for (const i of idx) r.games[i].headers.Result = '0-1'; return JSON.stringify(r); };

test('own games: the stage with most lost games comes first among stages 2 to 4, stage 1 stays first', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2, middlegame: 2, endgames: 2 });
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [RESULTS_KEY, lost([1, 2, 0])]);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.stage');
  assert.deepEqual(await page.locator('.stage-title').allInnerTexts(), ['Fix the leaks', 'Middlegame', 'Endgames', 'Openings', 'Check your progress']);
  assert.match(await page.locator('#stage-middlegame .stage-why').innerText(), /^2 of your 3 lost games turned in the middlegame\./);
  assert.match(await page.locator('#phase-note').innerText(), /biggest single drop/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('newer results re-plan with a note, and finished steps stay finished', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2 });
  // The path was last built on 2 games saved earlier; the stored results now hold 4.
  const seen = JSON.stringify({ v: 2, pace: { perWeek: 5, minutes: 25 }, done: ['gaps:hung_piece-1', 'openings:s1'], snapshot: { savedAt: '2026-12-10T00:00:00Z', games: 2 }, note: null });
  await ctx.addInitScript(([a, b, k, v]) => { if (!localStorage.getItem(a)) { localStorage.setItem(a, b); localStorage.setItem(k, v); } }, [RESULTS_KEY, lost([]), 'gf-path-chesscom-hana_chess', seen]);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#replan-note').isVisible(), true);
  assert.match(await page.locator('#replan-text').innerText(), /^Your path was updated with 2 more games\./);
  assert.equal(await page.locator('#progress-done').innerText(), '2');
  assert.equal(await page.locator('#stage-list .sess.is-done').count(), 2);
  await page.reload();
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#replan-note').isVisible(), true, 'the note stays until it is dismissed');
  await page.locator('#replan-ok').click();
  await page.reload();
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#replan-note').isVisible(), false);
  assert.equal(await page.locator('#progress-done').innerText(), '2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('plan.html#<gap> opens a collapsed stage 1 and scrolls to that series', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx);
  const ids = ['hung_piece', 'missed_tactic', 'threw_away_win'].flatMap((g) => [1, 2, 3, 4].map((n) => `gaps:${g}-${n}`));
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['gf-path-chesscom-sample_player', JSON.stringify({ v: 2, pace: { perWeek: 5, minutes: 25 }, done: ids, snapshot: null, note: null })]);
  const page = await ctx.newPage();
  await page.goto(URL_().replace('plan.html', 'plan.html#missed_tactic'));
  await page.waitForSelector('.stage');
  assert.equal(await page.locator('#stage-gaps details').evaluate((d) => d.open), true);
  await page.waitForFunction(() => document.querySelector('#missed_tactic.is-target'));
  await ctx.close();
});
