// Browser checks and review screenshots for "Guide me" (#332) on the three practice pages: find the move
// (replay.html), puzzles.html and play it out (play.html). Serves site/ over http and uses the fetched
// Stockfish (site/engine-sf/, sh scripts/fetch_stockfish.sh). Checks: no page errors; G and the button go
// through the three levels on each page (on the question, on a puzzle while solving, and in a game); level 3
// on a puzzle counts as shown; a free move after a puzzle and a move in play get a word with a Why?; the
// coach's take-back works after a mistake; the word can be turned off; the board is larger than before and
// nothing overflows at 390 px; Guide me is on the first screen (on a phone, its floating copy when the
// card is lower down); the puzzle board stays in view while the side column scrolls; Pip (#341) says one
// sentence at a time, answers a click on a piece and folds to its face. Then screenshots light and dark at 390, 1280 and 1920 px into
// site/guide-shots/ (review only).
//
//   NODE_PATH="$(npm root -g)" node site/js/coach/test/check.mjs [--no-shots] [--only=<part of a check's name>]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'guide-shots');
const shots = !process.argv.includes('--no-shots');
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
};
const LONG = { timeout: 240000 };

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? null; // run the checks whose name has this in it
const check = async (name, fn) => {
  if (only && !name.includes(only)) return;
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures += 1; console.log(`FAIL ${name}\n     ${e.message.split('\n')[0]}`); }
};

async function open(path, device, theme) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme });
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  await page.goto(`${server.url}${path}${path.includes('?') ? '&' : '?'}theme=${theme}`);
  return page;
}

/** Press Guide me (by key or button) until `n` levels are on the coach card. */
async function guideTo(page, n, { key = true } = {}) {
  for (let i = await page.locator('.gc-step').count(); i < n; i += 1) {
    if (key) await page.keyboard.press('g'); else await page.click('.gc-ask');
    await page.waitForFunction((k) => document.querySelectorAll('.gc-step').length === k && !document.querySelector('.gc-wait'), i + 1, LONG);
  }
}

const levels = (page) => page.$$eval('.gc-step-t', (els) => els.map((e) => e.textContent));
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const boardWidth = (page) => page.$eval('.cb-board', (e) => e.getBoundingClientRect().width);

/** A "Guide me" button (the card's, or its floating copy on a phone) is on the first screen. */
const guideInView = (page) => page.evaluate(() => [...document.querySelectorAll('.gc-ask, .gc-fab')].some((b) => {
  const r = b.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(b).display !== 'none' && r.top >= 0 && r.bottom <= window.innerHeight;
}));

async function shot(page, name) {
  if (!shots) return;
  await page.evaluate(() => { window.scrollTo(0, 0); return document.fonts.ready; });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, name), fullPage: true });
}

if (shots) await mkdir(OUT, { recursive: true });

for (const theme of ['light', 'dark']) {
  for (const device of Object.keys(DEVICES)) {
    const full = theme === 'light' && device === 'desktop'; // the long walk-through once; the rest are views

    // ---------------------------------------------------------------- play it out
    await check(`play ${theme} ${device}`, async () => {
      const page = await open('play.html?level=1', device, theme);
      await page.waitForFunction(() => window.play && window.play.game.state === 'player', null, LONG);
      await page.waitForTimeout(300);
      assert.ok(await guideInView(page), 'Guide me is on the first screen');
      if (device === 'phone') {
        // The card is below the board and the game card here: its floating copy guides and scrolls to it.
        await page.click('.gc-fab');
        await page.waitForFunction(() => document.querySelectorAll('.gc-step').length === 1 && !document.querySelector('.gc-wait'), null, LONG);
        assert.ok(await page.$eval('#coach', (e) => e.getBoundingClientRect().top < window.innerHeight), 'the coach is brought into view');
      }
      await guideTo(page, 3, { key: device !== 'phone' });
      assert.deepEqual(await levels(page), ['White to move: what to think about', 'A plan', 'The move']);
      assert.equal(await page.locator('.gc-ask').isDisabled(), true, 'nothing beyond level 3');
      if (device === 'desktop') assert.ok(await boardWidth(page) > 576, 'the board is bigger than before');
      if (device === 'wide') assert.ok(await boardWidth(page) > 820, 'a wide screen gets a wide board');
      assert.ok(await noOverflow(page), 'no horizontal overflow');
      await shot(page, `play-guide-${theme}-${device}.png`);
      if (full) {
        // A blunder: the bishop takes on f7 and is taken. A word, a Why?, and the coach's take-back.
        await page.evaluate(() => window.play.board.move('c4', 'f7'));
        await page.waitForFunction(() => { const c = document.querySelector('.gc-comment'); return c && !c.hidden && c.dataset.grade !== 'wait'; }, null, LONG);
        assert.equal(await page.getAttribute('.gc-comment', 'data-grade'), 'blunder');
        assert.match(await page.textContent('.gc-cmt-text'), /^Bxf7\+ is a blunder: /);
        await page.click('.gc-why-btn');
        assert.equal(await page.locator('.gc-why').isVisible(), true);
        await page.waitForFunction(() => window.play.game.state === 'player', null, LONG);
        await shot(page, 'play-comment-light-desktop.png');
        await page.click('.gc-take');
        await page.waitForFunction(() => window.play.game.uci.length === 0 && window.play.game.state === 'player', null, LONG);
        assert.equal(await page.locator('.gc-comment').isVisible(), false);
        // Turned off: no word after the next move.
        await page.click('.gc-switch input');
        await page.evaluate(() => window.play.board.move('a2', 'a3'));
        await page.waitForTimeout(1500);
        assert.equal(await page.locator('.gc-comment').isVisible(), false, 'no word when turned off');
        await page.click('.gc-switch input');
      }
      assert.deepEqual(page.problems, []);
      await page.context().close();
    });

    // ---------------------------------------------------------------- puzzles
    await check(`puzzles ${theme} ${device}`, async () => {
      const page = await open('puzzles.html?gap=hung_piece&source=lichess&band=800&data=sample', device, theme);
      await page.waitForSelector('#stage:not([hidden])', LONG);
      await page.waitForFunction(() => !document.querySelector('#btn-hint').disabled, null, LONG);
      await page.waitForTimeout(800);
      assert.ok(await guideInView(page), 'Guide me is on the first screen');
      await guideTo(page, 2, { key: device !== 'phone' });
      if (device === 'desktop') {
        // The side column runs longer than the board: the board stays in view beside it.
        await page.evaluate(() => window.scrollTo(0, 400));
        assert.ok(await page.$eval('.cb-board', (e) => e.getBoundingClientRect().top) >= 0, 'the board stays in view');
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      assert.equal(await page.locator('#bar').getAttribute('data-on'), 'false', 'guidance while solving does not bring the bar in');
      assert.ok(!(await page.textContent('#coach')).includes('engine rates the position'), 'no evaluation while solving');
      if (device === 'desktop') assert.ok(await boardWidth(page) > 576, 'the board is bigger than before');
      assert.ok(await noOverflow(page), 'no horizontal overflow');
      await shot(page, `puzzles-guide-${theme}-${device}.png`);
      if (full) {
        await guideTo(page, 3);
        await page.click('.gc-play');
        await page.waitForSelector('#free:not([hidden])', LONG);
        assert.match(await page.textContent('#status-head'), /That was the move/, 'level 3 counts as shown');
        // The engine's line can be played on the free board, and a new position starts again at level 1.
        await guideTo(page, 3);
        await page.click('.gc-step--move .gc-mv');
        await page.waitForFunction(() => document.querySelectorAll('#free-line .pz-mv').length >= 1, null, LONG);
        assert.equal(await page.locator('.gc-step').count(), 0, 'a new position starts again at level 1');
        // A move by hand on the free board gets a word with a Why?.
        await page.evaluate(() => {
          const b = window.puzzles.S.board;
          const m = b.chess.moves({ verbose: true }).find((x) => !x.promotion);
          b.userMove(m.from, m.to);
        });
        await page.waitForFunction(() => { const c = document.querySelector('.gc-comment'); return c && !c.hidden && c.dataset.grade !== 'wait'; }, null, LONG);
        assert.match(await page.textContent('.gc-cmt-text'), / is (the engine's choice|a good move|an inaccuracy|a mistake|a blunder)/);
        await shot(page, 'puzzles-free-light-desktop.png');
      }
      assert.deepEqual(page.problems, []);
      await page.context().close();
    });

    // ---------------------------------------------------------------- find the move
    await check(`replay ${theme} ${device}`, async () => {
      const page = await open('replay.html?game=sample-1&moment=2', device, theme);
      await page.waitForSelector('[data-act=giveup]', LONG);
      await page.waitForSelector('.gc-ask:not([disabled])', LONG); // the deep search of the question comes first (#385)
      await page.waitForTimeout(300);
      assert.ok(await guideInView(page), 'Guide me is on the first screen');
      await guideTo(page, 2, { key: device !== 'phone' });
      const words = await page.textContent('#coach');
      assert.ok(!/Other moves are about as good/.test(words), 'a question has one answer');
      assert.ok(await noOverflow(page), 'no horizontal overflow');
      if (device === 'desktop') assert.ok(await boardWidth(page) > 512, 'the board is bigger than before');
      await shot(page, `replay-guide-${theme}-${device}.png`);
      if (full) {
        await guideTo(page, 3);
        await page.waitForSelector('#explore:not([hidden])', LONG);
        assert.equal(await page.locator('.gc-step').count(), 3, 'the move stays on the card while the review shows it');
        assert.match(await page.textContent('.rp-panel'), /best move/i, 'level 3 on the question shows the answer');
        await page.click('.gc-play');
        await page.waitForSelector('#ex-moves:not([hidden]) .rp-ex-mv', LONG);
        await shot(page, 'replay-explore-light-desktop.png');
      }
      assert.deepEqual(page.problems, []);
      await page.context().close();
    });
  }
}

// ---------------------------------------------------------------- Pip on the practice card (#341)
await check('Pip: one sentence at a time with its marks, Why? deeper, ask about a piece, fold to the face', async () => {
  const page = await open('play.html?level=1', 'desktop', 'light');
  await page.waitForFunction(() => window.play && window.play.game.state === 'player', null, LONG);
  assert.equal(await page.locator('#coach .gc-face svg.pip').count(), 1, 'Pip replaces the old avatar');
  await guideTo(page, 1);
  const items = await page.locator('.gc-step:not(.is-past) .gc-item').count();
  assert.equal(items, 1, 'one sentence to begin with');
  if (await page.locator('.gc-next').count()) {
    await page.click('.gc-next');
    assert.equal(await page.locator('.gc-step:not(.is-past) .gc-item').count(), 2, 'Next says the next one');
  }
  // Why? (shown on the last sentence) goes one level deeper, like G.
  while (await page.locator('.gc-next').count()) await page.click('.gc-next');
  await page.click('.gc-deeper');
  await page.waitForFunction(() => document.querySelectorAll('.gc-step').length === 2 && !document.querySelector('.gc-wait'), null, LONG);
  // Ask about a piece: the click asks, it does not pick the piece up.
  await page.click('.gc-askp');
  const box = await page.$eval('.cb-board', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, s: r.width / 8 }; });
  await page.mouse.click(box.x + box.s * 7.5, box.y + box.s * 7.5); // h1
  await page.waitForSelector('.gc-piece .gc-item');
  assert.match(await page.textContent('.gc-piece .gc-step-t'), /^Your (knight|rook|king|bishop|queen|pawn) on h1$/);
  assert.match(await page.textContent('.gc-piece .gc-item'), /on h1 attacks/);
  assert.equal(await page.evaluate(() => window.play.game.uci.length), 0, 'no move was made');
  // Folded to the face, and open again.
  await page.click('.gc-face');
  assert.equal(await page.isVisible('.gc-ladder'), false);
  await page.click('.gc-face');
  assert.equal(await page.isVisible('.gc-ladder'), true);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

await browser.close();
server.close();
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1); }
console.log('all checks passed');
