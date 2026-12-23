// Browser checks for the evaluation bar and free play on the puzzle page (#318), with Playwright,
// Chromium and the fetched Stockfish (sh scripts/fetch_stockfish.sh; the tests are skipped without it).
//
//   NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/eval.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { Chess } from '../../../vendor/chess.js/chess.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const hasEngine = existsSync(join(SITE, 'engine-sf', 'stockfish.js')) && existsSync(join(SITE, 'engine-sf', 'stockfish.wasm'));
const skip = !chromium ? 'Playwright is not installed (set NODE_PATH to a folder that has it)' : !hasEngine ? 'Stockfish is not fetched (sh scripts/fetch_stockfish.sh)' : false;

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

async function open(path, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${base}puzzles.html?${path}&data=sample&motion=reduce`);
  await page.waitForSelector('#stage:not([hidden])');
  return { ctx, page, problems };
}

async function click(page, sq, black = false) {
  const box = await page.locator('#board').boundingBox();
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
  const col = black ? 7 - f : f, row = black ? r : 7 - r;
  await page.mouse.click(box.x + ((col + 0.5) * box.width) / 8, box.y + ((row + 0.5) * box.height) / 8);
}

const barOn = (page) => page.locator('#bar').getAttribute('data-on');
const label = (page) => page.locator('.pz-bar-label').textContent();
const fenOf = async (page) => decodeURIComponent((await page.locator('#link-analyse').getAttribute('href')).split('fen=')[1]);
const waitNumber = (page) => page.waitForFunction(() => document.querySelector('.pz-bar-label').textContent.trim() !== '' && !document.querySelector('#bar').classList.contains('is-idle'));

test('no bar before the first move; a wrong move brings it in with the number, then the move slides back', { skip }, async () => {
  const { ctx, page, problems } = await open('gap=king_safety&source=lichess&band=850');
  assert.equal(await barOn(page), 'false');
  assert.equal(await page.locator('#bar').isVisible(), false, 'nothing to see, nothing to spoil');
  assert.equal(await label(page), '');
  await click(page, 'a7', true); await click(page, 'a6', true);
  await page.waitForFunction(() => document.querySelector('#bar').dataset.on === 'true');
  await waitNumber(page);
  assert.match(await label(page), /^[+-]?(\d+(\.\d)?|M\d+)$/);
  assert.match(await page.locator('#status-sub').textContent(), /After that move the bar reads/);
  // Then the wrong move slides back. The bar must not search the puzzle position (that would give the
  // answer away): it keeps the number the sentence quotes, dimmed, until the next move.
  const quoted = (await page.locator('#status-sub').textContent()).match(/the bar reads ([+-]?[\dM.]+?)\. /)[1];
  await page.waitForFunction(() => document.querySelector('#bar').classList.contains('is-idle'), null, { timeout: 8000 });
  await page.waitForTimeout(800);
  assert.equal(await label(page), quoted, 'the bar and the sentence agree');
  assert.equal(await page.locator('#bar').evaluate((e) => e.classList.contains('is-idle')), true, 'dimmed: not a fresh reading');
  await click(page, 'd8', true); await click(page, 'h4', true);
  await page.waitForFunction(() => /Solved/.test(document.querySelector('#status-head').textContent));
  assert.equal(await page.locator('#streak-num').textContent(), '0', 'the streak rules are as before');
  await page.waitForFunction(() => document.querySelector('.pz-bar-label').textContent === '0-1' || document.querySelector('.pz-bar-label').textContent === '1-0');
  assert.deepEqual(problems.filter((p) => !/404/.test(p)), []);
  await ctx.close();
});

test('the bar hides again for the next puzzle', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess&band=800');
  await page.click('#btn-show');
  await page.waitForFunction(() => /That was the move/.test(document.querySelector('#status-head').textContent));
  assert.equal(await barOn(page), 'true');
  await page.click('#btn-next');
  await page.waitForFunction(() => /2 of/.test(document.querySelector('.pz-count').textContent));
  assert.equal(await barOn(page), 'false');
  await ctx.close();
});

test('after a puzzle both sides move freely, the bar follows, and Back, Forward and Back to the puzzle work', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess&band=800');
  assert.equal(await page.locator('#free').isVisible(), false);
  await page.click('#btn-show');
  await page.waitForFunction(() => /That was the move/.test(document.querySelector('#status-head').textContent));
  await page.waitForSelector('#free:not([hidden])');
  assert.equal(await page.locator('#btn-restore').isDisabled(), true, 'already at the puzzle');
  const line = await page.locator('#free-line .pz-mv').allTextContents(); // the puzzle's own moves are part of the line
  assert.ok(line.length >= 1);
  const end = await fenOf(page);
  const black = (await page.locator('#turn-chip').getAttribute('data-side')) === 'black';
  assert.equal(black, end.split(' ')[1] === 'w', 'the board is oriented to the solver, who has just moved');

  const played = [];
  const chess = new Chess(end);
  for (let i = 0; i < 2; i += 1) { // one move for each side
    const m = chess.moves({ verbose: true }).find((x) => !x.promotion) ?? chess.moves({ verbose: true })[0];
    await click(page, m.from, black); await click(page, m.to, black);
    chess.move(m.san);
    played.push(m.san);
    await page.waitForFunction((n) => document.querySelectorAll('#free-line .pz-mv').length === n, line.length + i + 1);
    assert.equal(await fenOf(page), chess.fen(), 'the board and the line agree');
    await page.waitForFunction(() => !document.querySelector('#bar').classList.contains('is-idle'));
  }
  assert.deepEqual(await page.locator('#free-line .pz-mv').allTextContents(), [...line, ...played]);
  assert.equal(await page.locator('#free-line .pz-mv[aria-current="true"]').textContent(), played[1]);
  assert.equal(await page.locator('#turn-text').textContent(), `${chess.turn() === 'w' ? 'White' : 'Black'} to move`);

  await page.click('#free-back');
  assert.equal(await page.locator('#free-line .pz-mv[aria-current="true"]').textContent(), played[0]);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await fenOf(page), end, 'two steps back is the puzzle position');
  for (let i = 0; i < line.length; i += 1) await page.keyboard.press('ArrowLeft'); // and on, to the question
  assert.equal(await page.locator('#free-back').isDisabled(), true);
  assert.equal((await fenOf(page)).split(' ')[1], black ? 'b' : 'w', 'the solver is to move again');
  for (let i = 0; i < line.length; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.click('#free-fwd');
  assert.equal(await page.locator('#free-line .pz-mv[aria-current="true"]').textContent(), played[1]);
  await page.click('#btn-restore');
  assert.equal(await fenOf(page), end);
  assert.equal(await page.locator('#turn-text').textContent(), 'Solution shown');
  assert.equal(await page.locator('#free-line .pz-mv').count(), line.length + 2, 'the moves are kept: Forward still works');
  await page.waitForFunction(() => !document.querySelector('#bar').classList.contains('is-idle'));
  assert.match(await page.locator('#link-analyse').getAttribute('href'), /^analysis\.html\?fen=/);
  await ctx.close();
});

test('on a phone the bar is a strip under the board and nothing scrolls sideways', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=lichess&band=850', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await click(page, 'a7', true); await click(page, 'a6', true);
  await waitNumber(page);
  const bar = await page.locator('#bar').boundingBox();
  const board = await page.locator('#board').boundingBox();
  assert.ok(bar.y >= board.y + board.height, 'under the board');
  assert.ok(Math.abs(bar.width - board.width) < 2, 'as wide as the board');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await ctx.close();
});

test('on a phone nothing jumps when the strip appears, and a puzzle that ends in mate can be analysed from its first position', { skip }, async () => {
  const { ctx, page } = await open('gap=king_safety&source=lichess&band=850', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const panel = (await page.locator('.pz-panel').boundingBox()).y;
  await click(page, 'a7', true); await click(page, 'a6', true);
  await waitNumber(page);
  assert.ok(Math.abs((await page.locator('.pz-panel').boundingBox()).y - panel) < 2, 'nothing jumps when the strip appears');
  await page.waitForTimeout(1500);
  await page.click('#btn-show');
  await page.waitForFunction(() => /That was the move/.test(document.querySelector('#status-head').textContent));
  await page.waitForSelector('#free:not([hidden])');
  assert.match(await page.locator('#free-note').textContent(), /^Checkmate\. (White|Black) wins\.$/);
  const ask = await fenOf(page);
  assert.equal(new Chess(ask).isGameOver(), false, 'the link opens the position before the mate');
  await page.click('#free-back');
  await page.waitForFunction(() => document.querySelectorAll('#free-lines:not(.is-early) .rp-eline-mv:not([disabled])').length > 0, null, { timeout: 60000 });
  await page.evaluate(() => scrollTo(0, 0));
  await click(page, 'a7', true); await click(page, 'a6', true); // another move from there: a branch of the player's own
  await page.waitForFunction(() => document.querySelector('#free-line .pz-mv[aria-current=true]')?.textContent === 'a6');
  assert.equal(await page.locator('#btn-restore').isDisabled(), false);
  await page.click('#btn-restore');
  assert.equal(await page.locator('#turn-text').textContent(), 'Solution shown');
  assert.equal(await page.locator('#btn-restore').isDisabled(), true, 'the solution is back');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await ctx.close();
});

test('on a phone the result and Next come before the free-play controls', { skip }, async () => {
  const { ctx, page } = await open('gap=hung_piece&source=lichess&band=800', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.click('#btn-show');
  await page.waitForFunction(() => /That was the move/.test(document.querySelector('#status-head').textContent));
  await page.waitForSelector('#free:not([hidden])');
  const status = await page.locator('#status').boundingBox();
  const next = await page.locator('#btn-next').boundingBox();
  const free = await page.locator('#free').boundingBox();
  assert.ok(next.y + next.height <= 844, 'Next puzzle is on the first screen');
  assert.ok(status.y < free.y && next.y < free.y, 'the free controls come after');
  assert.equal(await page.locator('.pz-keys-hint').isVisible(), false, 'no arrow keys on a touch screen');
  await ctx.close();
});

test('after a puzzle the bar, the moves and the engine lines are in view without scrolling; a later move of a line opens a small board (#418, #419)', { skip }, async () => {
  const { ctx, page, problems } = await open('gap=king_safety&source=lichess&band=850', { viewport: { width: 1280, height: 720 } });
  const before = await page.locator('#board').boundingBox();
  await click(page, 'd8', true); await click(page, 'h4', true);
  await page.waitForSelector('#free:not([hidden])');
  await page.click('#free-back');
  await page.waitForSelector('#free-lines .rp-eline-mv');
  assert.equal(await page.evaluate(() => scrollY), 0);
  for (const id of ['#free-back', '#free-line', '#free-lines']) {
    const box = await page.locator(id).boundingBox();
    assert.ok(box.y + box.height <= 720, `${id} ends at ${box.y + box.height}`);
  }
  assert.deepEqual(await page.locator('#board').boundingBox(), before, 'the board has not moved');

  await page.hover('.rp-eline-mv[data-row="1-0"]');
  assert.equal(await page.locator('#board .cb-mark--amber').count(), 1, 'the next move is one arrow');
  await page.hover('.rp-eline-mv[data-row="1-2"]');
  await page.waitForSelector('.line-preview:not([hidden]) .mb');
  await page.waitForFunction(() => !document.querySelector('#board .cb-marks-layer .cb-mark:not(.cb-marks-out *)'));
  assert.equal(await page.locator('#board .cb-mark--blue').count(), 0);
  await page.hover('#status');
  assert.equal(await page.locator('.line-preview').isVisible(), false);

  // a move of the line is played, and the pointer rests where the next lines are drawn: nothing is pointed at
  await page.click('.rp-eline-mv[data-row="1-1"]');
  await page.waitForTimeout(900);
  assert.equal(await page.locator('.line-preview').isVisible(), false);
  assert.equal(await page.locator('#board .cb-mark--amber').count(), 0, 'no arrow nobody asked for');
  assert.deepEqual(problems, []);
  await ctx.close();
});
