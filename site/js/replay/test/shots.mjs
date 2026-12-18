// Walks the find-the-move page through a wrong answer and a right one, checks that the answer is a move on
// the board (never an arrow), and takes screenshots, light and dark, desktop and phone, into
// site/replay-shots/. For review only.
//
//   python3 -m http.server -d site 8311 &
//   SITE_URL=http://localhost:8311/ NODE_PATH="$(npm root -g)" node site/js/replay/test/shots.mjs
//
// Without SITE_URL it serves the site itself. Needs Stockfish (sh scripts/fetch_stockfish.sh).

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';
import { SAMPLE_GAMES } from '../sample.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'replay-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const game = SAMPLE_GAMES.find((g) => g.id === 'sample-1');
const m1 = game.moments[1]; // the only one Stockfish finds critical (the first is quiet: h4 is fine there)

const boardRect = async (page) => {
  await page.evaluate(() => document.querySelector('#board').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForTimeout(200);
  return page.locator('#board').boundingBox();
};
async function square(page, sq) {
  const r = await boardRect(page);
  const black = await page.evaluate(() => document.querySelector('#board').getAttribute('aria-label').includes('black at the bottom'));
  const file = sq.charCodeAt(0) - 97;
  const rank = Number(sq[1]) - 1;
  const s = r.width / 8;
  return black ? { x: r.x + (7 - file + 0.5) * s, y: r.y + (rank + 0.5) * s } : { x: r.x + (file + 0.5) * s, y: r.y + (7 - rank + 0.5) * s };
}
async function play(page, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    const p = await square(page, sq);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(140);
  }
}
/** The square a piece element stands on, from its place on the page. */
async function pieceAt(page, sq) {
  const p = await square(page, sq);
  return page.evaluate(({ x, y }) => [...document.querySelectorAll('#board .cb-piece-img')].some((el) => {
    const b = el.getBoundingClientRect();
    return Math.abs(b.x + b.width / 2 - x) < b.width / 3 && Math.abs(b.y + b.height / 2 - y) < b.height / 3;
  }), p);
}

await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name, wait = 450) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(wait);
      await page.screenshot({ path: join(OUT, `replay-${name}-${theme}-${device}.png`), fullPage: true });
    };
    await page.goto(`${server.url}replay.html?game=sample-1&theme=${theme}`);
    // Works around the shell nav: its closed menu's sub links stay hit-testable on a phone (filed as an issue), which swallows taps on the bottom-left squares.
    if (device === 'phone') await page.addStyleTag({ content: '.nav{display:none !important}' });
    await page.waitForSelector('text=Replay your game', { timeout: 60000 });
    assert.match(await page.textContent('#panel'), /1 critical moment/);
    await shot('1-start');

    await page.click('#t-skip');
    await page.waitForSelector('[data-act=giveup]', { timeout: 60000 });
    // Nothing about the game is drawn or said until it is asked for.
    assert.doesNotMatch(await page.textContent('#panel'), new RegExp(m1.record.san.replace('+', '\\+')));
    await shot('2-ask');

    // A wrong move: the piece moves, a cross lands on its square, the piece goes back, the panel says what goes wrong.
    const from = m1.record.move.slice(0, 2);
    const to = m1.record.move.slice(2, 4);
    await play(page, m1.record.move);
    await page.waitForSelector(`.rp-badge--bad[data-square="${to}"]`, { timeout: 15000 });
    assert.equal(await pieceAt(page, to), true, 'the piece is on the square it was moved to while the cross shows');
    assert.equal(await page.locator('#board .cb-mark').count(), 0, 'no arrow is drawn');
    await shot('3-wrong-cross', 0);
    await page.waitForSelector('.rp-result--bad', { timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('.rp-badge'));
    await page.waitForTimeout(300);
    assert.equal(await pieceAt(page, from), true, 'the wrong move is taken back');
    assert.equal(await pieceAt(page, to), false);
    assert.match(await page.textContent('.rp-result--bad'), /Not quite/);
    assert.match(await page.textContent('.rp-result--bad'), /[+-]\d\.\d|[+-]M\d/, 'the numbers are shown');
    assert.doesNotMatch(await page.textContent('.rp-result--bad'), /Best move!/);
    await shot('4-wrong-feedback');

    // The losing line can be played on the board and stepped through; back to the question afterwards.
    await page.click('[data-act=refute]');
    await page.waitForSelector('.rp-vctl');
    await page.waitForTimeout(500);
    assert.equal(await pieceAt(page, to), true, 'the wrong move is played on the board');
    await page.click('[data-v=next]');
    await page.waitForTimeout(400);
    assert.match(await page.textContent('.rp-line .is-on'), /\S/);
    await shot('5-refutation');
    await page.click('[data-act=back]');
    await page.waitForSelector('[data-act=giveup]');
    await page.waitForTimeout(300);
    assert.equal(await pieceAt(page, from), true, 'back at the position of the question');

    // What was played: the game move is played on the board, not drawn as an arrow.
    await page.click('[data-act=played]');
    await page.waitForSelector('.rp-vctl');
    await page.waitForTimeout(500);
    assert.equal(await pieceAt(page, to), true);
    assert.equal(await page.locator('#board .cb-mark').count(), 0);
    await page.click('[data-act=back]');
    await page.waitForSelector('[data-act=giveup]');

    // Hints name the best move; it is the one the page then accepts.
    for (let i = 0; i < 3; i += 1) await page.click('[data-act=hint]');
    const [, bf, bt] = /from (\w\d) to (\w\d)/.exec(await page.textContent('.rp-hint:nth-child(3)'));
    await play(page, bf + bt);
    await page.waitForSelector(`.rp-badge--good[data-square="${bt}"]`, { timeout: 15000 });
    assert.equal(await pieceAt(page, bt), true, 'the right piece stays on the square it was moved to');
    assert.equal(await page.locator('#board .cb-mark').count(), 0, 'no arrow replaces the move');
    await page.waitForSelector('.rp-result--good');
    assert.match(await page.textContent('.rp-result--good'), /Best move!/);
    assert.match(await page.textContent('.rp-result--good'), /3 hints/);
    await page.waitForTimeout(600);
    await shot('6-right');
    assert.ok((await page.textContent('#panel')).includes(m1.gap.reason));
    assert.ok((await page.locator('.rp-row').count()) >= 2, 'the best line and the game line are listed');
    assert.equal(await pieceAt(page, bt), true, 'the answer is still on the board in the review');

    // The follow-up is played on the board, move by move, and the position can be returned to.
    await page.click('[data-v=play]');
    await page.waitForFunction(() => document.querySelectorAll('.rp-line .is-on').length === 1 && !document.querySelector('.rp-line .is-on[data-ply="0"]'));
    await page.waitForTimeout(2500);
    assert.ok(Number(await page.getAttribute('.rp-line .is-on', 'data-ply')) >= 2, 'the follow-up advanced');
    await page.click('[data-v=first]');
    await page.waitForTimeout(400);
    assert.equal(await pieceAt(page, bf), true, 'back at the position');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(400);
    assert.equal(await pieceAt(page, bt), true, 'the arrow key steps');
    // What was played, after the answer.
    await page.click('.rp-row:has-text("In the game"), .rp-row:has-text("in the game")');
    await page.waitForTimeout(700);
    assert.equal(await pieceAt(page, to), true, 'the game move is played on the board');
    await shot('7-review-game');

    // On: there is a next step, and the summary is one more click.
    assert.ok(await page.locator('[data-act=summary]').first().isVisible());
    await page.click('[data-act=summary]');
    await page.waitForSelector('.rp-score');
    const counts = await page.$$eval('.rp-score dd', (n) => n.map((e) => Number(e.textContent)));
    assert.deepEqual(counts, [0, 1, 0]);
    assert.match(await page.textContent('.rp-h2'), /Every moment found/);
    await shot('8-summary');
    // Looking at a position again from the summary, and back.
    await page.click('.rp-card');
    await page.waitForSelector('.rp-result');
    await page.click('[data-act=summary]');
    await page.waitForSelector('.rp-cards');
    console.log(`${theme} ${device}`, problems.length ? problems : 'ok');
    await ctx.close();
  }
}

// A right answer reached the other way round: the first try is right, no hints; and "Show the answer" moves the piece.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${server.url}replay.html?game=sample-1&moment=2`);
  await page.waitForSelector('[data-act=giveup]', { timeout: 60000 });
  await page.click('[data-act=hint]');
  await page.click('[data-act=hint]');
  await page.click('[data-act=hint]');
  const [, bf, bt] = /from (\w\d) to (\w\d)/.exec(await page.textContent('.rp-hint:nth-child(3)'));
  await page.click('[data-act=giveup]');
  await page.waitForSelector('.rp-result--info');
  await page.waitForTimeout(900);
  assert.equal(await pieceAt(page, bt), true, 'the answer is played on the board, not drawn');
  assert.equal(await page.locator('#board .cb-mark').count(), 0);
  assert.match(await page.textContent('.rp-result--info'), /best move was/);
  // Opened from the plan: the way on is "Back to your plan" (or the next exercise once the hand-off exists).
  await page.goto(`${server.url}replay.html?game=sample-1&moment=2&from=plan&step=fix&item=x`);
  await page.waitForSelector('[data-act=giveup]', { timeout: 60000 });
  await page.click('[data-act=giveup]');
  await page.waitForSelector('[data-act=plan]');
  assert.match(await page.getAttribute('[data-act=plan]', 'href'), /\.html/);
  await ctx.close();
}

// The plan page's link (report game number, ply) opens a sample game at the moment (#228).
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const m = game.moments[1];
  await page.goto(`${server.url}replay.html?gap=${m.gap.label}&game=12&ply=${m.record.ply}`);
  await page.waitForSelector('[data-act=giveup]', { timeout: 60000 });
  assert.doesNotMatch(await page.textContent('#panel'), /There is no game called/);
  await ctx.close();
}
// A link to a position that is not asked shows that position and says so; it never asks about another one.
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const quiet = game.moments[0];
  for (const q of [`ply=${quiet.record.ply}`, 'moment=1']) {
    await page.goto(`${server.url}replay.html?game=sample-1&${q}`);
    await page.waitForSelector('text=Several moves work here', { timeout: 60000 });
    assert.doesNotMatch(await page.textContent('#panel'), /Find the move/);
  }
  // Nothing critical: the page does not send the player back to the same game.
  await page.goto(`${server.url}replay.html?game=sample-4`);
  await page.waitForSelector('.rp-h2', { timeout: 60000 });
  if ((await page.textContent('.rp-h2')).includes('Nothing critical')) {
    assert.equal(await page.locator('.rp-game[href="?game=sample-4"]').count(), 0);
    assert.doesNotMatch(await page.textContent('#panel'), /flagged/);
  }
  await ctx.close();
}
await browser.close();
server.close();
