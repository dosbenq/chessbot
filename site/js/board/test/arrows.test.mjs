// Left and Right step through the moves on every page that has moves to step through, also when the board
// itself was clicked or has the keyboard focus (#386). They used to move a focus square on the board instead.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/board/test/arrows.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* no browser here */ }
const skip = chromium ? false : 'playwright is not installed';

let server;
let browser;
let results;
before(async () => {
  if (skip) return;
  server = await serve();
  browser = await chromium.launch();
  const { storedResults } = await import('../../plan/test/fixture.mjs');
  results = JSON.stringify(storedResults());
});
after(async () => { await browser?.close(); server?.close(); });

/** Press the centre of ``square`` on a board with White at the bottom. */
async function press(page, board, square) {
  const r = await page.locator(board).first().boundingBox();
  const s = r.width / 8;
  await page.mouse.click(r.x + (square.charCodeAt(0) - 96.5) * s, r.y + (8.5 - Number(square[1])) * s);
  await page.waitForTimeout(150);
}
const play = async (page, board, ...ucis) => {
  for (const u of ucis) { await press(page, board, u.slice(0, 2)); await press(page, board, u.slice(2, 4)); }
};

// name -> {path, board, setup, first: the key that has somewhere to go once the page is set up}
const PAGES = {
  analysis: { path: 'analysis.html?coach=off', first: 'ArrowLeft', setup: (page, b) => play(page, b, 'e2e4', 'e7e5', 'g1f3') },
  review: { path: 'review.html?game=sample-1', first: 'ArrowRight' },
  'review, a line of your own': { path: 'review.html?game=sample-1', first: 'ArrowLeft', setup: (page, b) => play(page, b, 'a2a3', 'h7h6') },
  replay: { path: 'replay.html', first: 'ArrowRight' },
  puzzles: {
    path: 'puzzles.html?gap=hung_piece&source=lichess&band=800&data=sample', first: 'ArrowRight',
    setup: async (page) => {
      await page.click('#btn-show');
      await page.waitForSelector('#free:not([hidden])');
      await page.waitForTimeout(400);
      const moved = await page.evaluate(() => { // any legal move for the side to move, played as a player does
        const pieces = [...document.querySelectorAll('#board .cb-piece:not(.cb-ghost)')].map((p) => p.getBoundingClientRect());
        return pieces.map((r) => [r.left + r.width / 2, r.top + r.height / 2]);
      });
      for (const [x, y] of moved) {
        await page.mouse.click(x, y);
        const hint = await page.evaluate(() => { const h = document.querySelector('#board .cb-hint')?.getBoundingClientRect(); return h ? [h.left + h.width / 2, h.top + h.height / 2] : null; });
        if (!hint) continue;
        await page.mouse.click(...hint);
        break;
      }
      await page.waitForSelector('#free-line .pz-mv');
      await page.waitForTimeout(300);
      await page.click('#free-back');
    },
  },
  lessons: { path: 'lessons.html#italian-game', board: '#ls-board', first: 'ArrowRight' },
  openings: { path: 'openings.html', first: 'ArrowLeft', results: true },
  'openings, prepare': { path: 'openings.html', board: '#rp-board', first: 'ArrowRight', results: true, open: ['[data-view="repair"]', '[data-r="prepare"]', '[data-p="next"]', '[data-p="next"]'] }, // the first three steps show the same position
  'openings, the Prepare view': { path: 'openings.html?view=prepare', board: '#prep-board', first: 'ArrowLeft', results: true },
  middlegame: { path: 'middlegame.html', board: '.mg-board', first: 'ArrowRight' },
  live: { path: 'live.html?pause=1&upto=12', board: '.lv .cb-board, #view .cb-board', first: 'ArrowLeft' },
};
const OPPOSITE = { ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft' };

/** Where every piece stands. */
const position = (page, board) => page.locator(board).first().evaluate((el) => {
  const b = el.getBoundingClientRect();
  return [...el.querySelectorAll('.cb-piece:not(.cb-ghost)')].map((p) => {
    const r = p.getBoundingClientRect();
    return `${p.className.replace(/\bis-\S+/g, '').trim()}@${Math.round(((r.left - b.left) / b.width) * 8)},${Math.round(((r.top - b.top) / b.height) * 8)}`;
  }).sort().join(' ');
});
const cursor = (page, board) => page.locator(board).first().evaluate((el) => {
  const f = el.querySelector('.cb-hl--focus');
  return f.hidden ? null : f.getAttribute('style');
});

for (const [name, pg] of Object.entries(PAGES)) {
  test(`${name}: Left and Right step through the moves with the board clicked or focused`, { skip, timeout: 120000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route(/chess\.com|lichess\.org/, (route) => route.abort());
    if (pg.results) await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch { /* private */ } }, results);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const [path, hash] = pg.path.split('#');
    await page.goto(`${server.url}${path}${path.includes('?') ? '&' : '?'}motion=reduce${hash ? `#${hash}` : ''}`);
    for (const sel of pg.open || []) { await page.click(sel); await page.waitForTimeout(300); }
    const board = pg.board || '#board';
    await page.waitForFunction((b) => document.querySelector(b)?.querySelector('.cb-piece:not(.cb-ghost)')?.getBoundingClientRect().width > 0, board, { timeout: 20000 });
    await page.waitForTimeout(700);
    await pg.setup?.(page, board);
    await page.waitForTimeout(400);
    const step = async (key) => { await page.keyboard.press(key); await page.waitForTimeout(500); return position(page, board); };

    // 1. The board was clicked last.
    await page.locator(board).first().evaluate((el) => el.focus({ preventScroll: true, focusVisible: false }));
    const start = await position(page, board);
    const next = await step(pg.first);
    assert.notEqual(next, start, `${pg.first} steps`);
    assert.equal(await cursor(page, board), null, 'no square is picked out');
    await page.locator(board).first().evaluate((el) => { document.activeElement.blur(); el.focus({ preventScroll: true, focusVisible: false }); });
    assert.equal(await step(OPPOSITE[pg.first]), start, `${OPPOSITE[pg.first]} steps back again`);

    // 2. The board was reached with the keyboard: the same, and Shift or Up and Down move the square.
    await page.locator(board).first().evaluate((el) => { document.activeElement.blur(); el.focus({ preventScroll: true, focusVisible: true }); });
    const square = await cursor(page, board);
    assert.ok(square, 'the focus square shows');
    assert.equal(await step('Shift+ArrowLeft'), start, 'Shift with an arrow does not step');
    const moved = await cursor(page, board);
    assert.notEqual(moved, square, 'it moves the focus square');
    assert.equal(await step('ArrowUp'), start);
    assert.notEqual(await cursor(page, board), moved);
    assert.equal(await step(pg.first), next, `${pg.first} still steps`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('the coach\'s idea on the analysis board: the arrows step through it, and back past its first move ends it', { skip, timeout: 120000 }, async (t) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${server.url}analysis.html?sample=1&steps=100000&coach=on&motion=reduce`);
  const show = page.locator('button:visible', { hasText: /^Show me$/ }).first();
  try { await show.waitFor({ timeout: 40000 }); } catch { await ctx.close(); t.skip('no engine here, so the coach has no idea to show'); return; }
  const start = await position(page, '#board');
  await show.click();
  await page.waitForFunction(() => document.querySelector('#showing-text').textContent.trim() && !document.querySelector('#showing').hidden);
  const words = () => page.locator('#showing-text').textContent();
  for (let i = 0; i < 12 && !(await page.locator('#showing').isHidden()); i += 1) {
    const was = (await words()).trim().split(' ').length;
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    if (!(await page.locator('#showing').isHidden())) assert.ok((await words()).trim().split(' ').length < was, 'one move fewer');
  }
  assert.equal(await page.locator('#showing').isHidden(), true, 'the idea is put away');
  await page.waitForTimeout(400);
  assert.equal(await position(page, '#board'), start, 'the board is back where it was');
  await ctx.close();
});

test('the arrows do nothing behind the promotion picker or the settings window', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const fen = encodeURIComponent('7k/P7/8/8/8/8/8/K7 w - - 0 1');
  await page.goto(`${server.url}analysis.html?fen=${fen}&coach=off&motion=reduce`);
  await page.waitForSelector('#board .cb-piece:not(.cb-ghost)');
  await play(page, '#board', 'a1b1', 'h8h7');
  const start = await position(page, '#board');
  for (const focusPicker of [false, true]) {
    await press(page, '#board', 'e4'); // nothing is picked up
    await press(page, '#board', 'a7');
    await press(page, '#board', 'a8');
    await page.waitForSelector('.cb-promo__option');
    if (focusPicker) await page.focus('.cb-promo__option');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.cb-promo__option').first().isVisible(), true, 'the picker stays');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.equal(await position(page, '#board'), start, 'no move was taken back');
  }
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(async () => (await import('./js/settings/settings.js')).openSettings());
  await page.locator('dialog[open] button').first().focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  assert.equal(await position(page, '#board'), start);
  await ctx.close();
});

test('find the move: a key pressed before the engine is there does no harm', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route(/\.wasm/, async (route) => { await held; await route.continue().catch(() => {}); });
  await page.goto(`${server.url}replay.html?motion=reduce`, { waitUntil: 'commit' });
  await page.waitForSelector('#board .cb-piece:not(.cb-ghost)');
  await page.locator('#board').evaluate((el) => el.focus({ focusVisible: true }));
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
  release();
  await page.waitForTimeout(300);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a board with no moves to step through keeps the arrows for its focus square', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${server.url}board.html`);
  await page.waitForSelector('#board .cb-piece:not(.cb-ghost)');
  await page.locator('#board').evaluate((el) => el.focus({ focusVisible: true }));
  const a = await cursor(page, '#board');
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await cursor(page, '#board'), a);
  await ctx.close();
});
