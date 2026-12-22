// Browser checks for right and wrong on the board and the sounds (#372), with Playwright and Chromium:
//
//   NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/feedback.test.mjs
//
// What is heard is read from the 'gf:sound' event, which sound.js sends when a sound really starts.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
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

/** Open the sample's mate in one (Black: d8h4), or what ``query`` asks for. */
async function open({ query = 'gap=king_safety&source=lichess&band=850', motion = 'full', saved = {}, width = 1280 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  await ctx.addInitScript((s) => {
    for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    window.heard = [];
    document.addEventListener('gf:sound', (e) => window.heard.push(e.detail.name));
    // Every badge that is put on the board, with the kind and the square, so a short one is not missed.
    window.badges = [];
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.classList?.contains('fb-badge')) window.badges.push(`${n.classList.contains('is-right') ? 'right' : 'wrong'} ${n.dataset.square}${n.classList.contains('is-last') ? ' last' : ''}`);
    }).observe(document, { childList: true, subtree: true });
  }, saved);
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}puzzles.html?${query}&data=sample&theme=light&motion=${motion}`);
  await page.waitForSelector('#stage:not([hidden])');
  await ready(page);
  return { ctx, page, problems };
}

const ready = (page) => page.waitForFunction(() => window.puzzles && !window.puzzles.S.busy, null, { timeout: 15000 });
const solution = (page) => page.evaluate(() => window.puzzles.S.run.solution());
const shown = (page) => page.evaluate(() => window.puzzles.S.feedback.shown);
const count = (page, sel) => page.locator(sel).count();

async function click(page, sq) {
  const box = await page.locator('#board').boundingBox();
  const black = await page.evaluate(() => window.puzzles.S.board.orientation === 'black');
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
  await page.mouse.click(box.x + (((black ? 7 - f : f) + 0.5) * box.width) / 8, box.y + (((black ? r : 7 - r) + 0.5) * box.height) / 8);
}
async function play(page, uci) { await click(page, uci.slice(0, 2)); await click(page, uci.slice(2, 4)); }

test('a wrong move: red squares, a cross and the low sound, gone when the piece is back', { skip }, async () => {
  const { ctx, page, problems } = await open();
  await play(page, 'a7a6');
  assert.deepEqual(await shown(page), { square: 'a6', kind: 'wrong' });
  assert.equal(await count(page, '.fb-sq.is-wrong'), 2);
  await ready(page);
  await page.waitForFunction(() => !document.querySelector('.fb-badge, .fb-sq'));
  assert.equal(await shown(page), null);
  assert.deepEqual((await page.evaluate(() => window.heard)).sort(), ['move', 'wrong']);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the last right move: a tick with sparks and the solved sound; it goes with the next puzzle', { skip }, async () => {
  const { ctx, page, problems } = await open();
  await play(page, await solution(page));
  assert.deepEqual(await page.evaluate(() => window.badges), ['right h4 last']);
  assert.ok(await count(page, '.fb-spark') > 0);
  assert.equal(await page.locator('#streak').evaluate((e) => e.classList.contains('is-up')), true);
  assert.deepEqual((await page.evaluate(() => window.heard)).sort(), ['check', 'solved']);
  await page.click('#btn-next');
  assert.equal(await count(page, '.fb-badge, .fb-sq, .fb-glow'), 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

/** Go to a puzzle of the set in which the player has more than one move to find. */
async function openLong(opts) {
  const o = await open(opts);
  const found = await o.page.evaluate(() => {
    const { S } = window.puzzles;
    return S.queue.findIndex((p) => p.steps.filter((s) => s.who === 'me').length > 1);
  });
  return { ...o, found };
}

test('a right move in the middle of a line: a plain tick, gone when the opponent replies', { skip }, async () => {
  const { ctx, page, problems, found } = await openLong({ query: 'theme=fork&band=1500' });
  assert.ok(found >= 0, 'the sample has a fork puzzle with more than one move');
  for (let i = 0; i < found; i++) {
    while (await page.evaluate(() => !window.puzzles.S.run.done)) { await ready(page); await page.click('#btn-show'); await page.waitForTimeout(50); }
    await page.click('#btn-next');
    await ready(page);
  }
  await page.evaluate(() => { window.badges.length = 0; window.heard.length = 0; });
  const uci = await solution(page);
  await play(page, uci);
  assert.deepEqual(await page.evaluate(() => window.badges), [`right ${uci.slice(2, 4)}`]);
  assert.equal(await count(page, '.fb-spark, .fb-glow'), 0);
  await ready(page);
  assert.equal(await shown(page), null, 'the reply takes it away');
  assert.ok((await page.evaluate(() => window.heard)).includes('right'));
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a move the page shows is not marked as right', { skip }, async () => {
  const { ctx, page } = await open();
  await page.click('#btn-show');
  await page.waitForFunction(() => window.puzzles.S.free || window.puzzles.S.run.done);
  assert.deepEqual(await page.evaluate(() => window.badges), []);
  assert.equal((await page.evaluate(() => window.heard)).some((n) => n === 'right' || n === 'solved'), false);
  await ctx.close();
});

test('reduced motion: the marks are there and nothing on them moves', { skip }, async () => {
  const { ctx, page } = await open({ motion: 'reduce' });
  await play(page, await solution(page));
  const state = await page.evaluate(() => ({
    dot: getComputedStyle(document.querySelector('.fb-dot')).opacity,
    running: [...document.querySelectorAll('.fb-badge, .fb-badge *, .fb-sq, .fb-glow')].flatMap((e) => e.getAnimations()).length,
    sparks: [...document.querySelectorAll('.fb-spark, .fb-ring, .fb-glow')].filter((e) => getComputedStyle(e).display !== 'none').length,
  }));
  assert.deepEqual(state, { dot: '1', running: 0, sparks: 0 });
  await ctx.close();
});

test('the sound button and the setting are one choice, kept for the next visit', { skip }, async () => {
  const { ctx, page } = await open();
  const pressed = () => page.locator('#btn-sound').getAttribute('aria-pressed');
  assert.equal(await pressed(), 'true');
  await page.click('#btn-sound');
  assert.equal(await pressed(), 'false');
  await page.evaluate(() => { window.heard.length = 0; });
  await play(page, 'a7a6');
  await ready(page);
  assert.deepEqual(await page.evaluate(() => window.heard), [], 'off is off');
  await page.reload();
  await ready(page);
  assert.equal(await pressed(), 'false');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.st-group[data-key="sound"] label', { hasText: 'On' }).click();
  assert.equal(await pressed(), 'true');
  await page.waitForFunction(() => window.heard.includes('move')); // a knock says it is on
  await ctx.close();
});

test('the marks follow the board when it is turned', { skip }, async () => {
  const { ctx, page } = await open();
  await play(page, await solution(page));
  const left = () => page.locator('.fb-badge').evaluate((e) => [e.style.left, e.style.top]);
  assert.deepEqual(await left(), ['0%', '37.5%']);
  await page.evaluate(() => window.puzzles.S.board.flip());
  assert.deepEqual(await left(), ['87.5%', '50%']);
  await ctx.close();
});

test('sparks at the edge of a phone never make the page scroll sideways', { skip }, async () => {
  const { ctx, page } = await open({ width: 390 });
  await page.evaluate(() => window.puzzles.S.board.flip()); // d8h4 now ends in the right column
  await play(page, await solution(page));
  assert.deepEqual(await page.evaluate(() => window.badges), ['right h4 last']);
  let widest = 0;
  for (let i = 0; i < 12; i++) { widest = Math.max(widest, await page.evaluate(() => document.documentElement.scrollWidth)); await page.waitForTimeout(80); }
  assert.equal(widest, 390);
  await ctx.close();
});

test('a line played in one go is one knock', { skip }, async () => {
  const { ctx, page } = await open({ query: 'theme=fork&band=1500' });
  while (await page.evaluate(() => !window.puzzles.S.run.done)) { await ready(page); await page.click('#btn-show'); await page.waitForTimeout(50); }
  await page.waitForFunction(() => window.puzzles.S.free);
  await page.waitForTimeout(200);
  const heard = await page.evaluate(() => {
    window.heard.length = 0;
    const { board } = window.puzzles.S;
    for (let i = 0; i < 4; i++) { const m = board.chess.moves({ verbose: true })[0]; board.move(m.from, m.to, m.promotion); }
    return window.heard.length;
  });
  assert.equal(heard, 1);
  await ctx.close();
});

test('reduced motion: the cross stays as long as with motion', { skip }, async () => {
  const { ctx, page } = await open({ motion: 'reduce' });
  await page.evaluate(() => { window.puzzles.S.engineGone = true; }); // no wait for the bar: the pause alone
  await play(page, 'a7a6');
  await page.waitForTimeout(450);
  assert.deepEqual(await shown(page), { square: 'a6', kind: 'wrong' });
  await ready(page);
  assert.equal(await shown(page), null);
  await ctx.close();
});
