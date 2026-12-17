// Browser checks for the plan page (#216), with Playwright and Chromium.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/plan/test/plan.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

const URL_ = (q = '') => `${server.url}plan.html?start=2026-12-17${q}`;

test('today is the first session; ticking moves it on and survives a reload', { skip }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL_());
  await page.waitForSelector('.sess');
  assert.equal(await page.locator('.sess').count(), 12);
  assert.match(await page.locator('#today-title').innerText(), /Find the move/);
  const href = await page.locator('.today-actions a').getAttribute('href');
  assert.match(href, /^replay\.html\?gap=hung_piece&game=\d+&ply=\d+$/);
  await page.locator('.today-actions button').click();
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.match(await page.locator('#today-title').innerText(), /Find another move/);
  assert.equal(await page.evaluate(() => document.activeElement.className.includes('btn--primary')), true, 'focus stays in the card');
  await page.reload();
  await page.waitForSelector('.sess');
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.equal(await page.locator('.sess.is-done').count(), 1);
  await page.locator('#reset').click();
  assert.equal(await page.locator('#progress-done').innerText(), '1', 'first press only arms');
  await page.locator('#reset').click();
  assert.equal(await page.locator('#progress-done').innerText(), '0');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the page works when localStorage is blocked, and says ticks are not kept', { skip }, async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL_());
  await page.waitForSelector('.sess');
  await page.locator('.sess .tick').first().click();
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.match(await page.locator('#keep-note').innerText(), /cannot be kept/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
