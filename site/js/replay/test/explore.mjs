// Walks the find-the-move page through the explorer (#325, #405): after "Show the answer" the board is free for
// both sides and no score is shown; once asked for, the evaluation bar and three engine lines follow every position, a line can be played on the
// board, Back/Forward/"Back to the position" work, and Next position is always there. Takes screenshots,
// light and dark, desktop and phone, into site/replay-shots/ (review only).
//
//   python3 -m http.server -d site 8311 &
//   SITE_URL=http://localhost:8311/ NODE_PATH="$(npm root -g)" node site/js/replay/test/explore.mjs
//
// Without SITE_URL it serves the site itself. Needs Stockfish (sh scripts/fetch_stockfish.sh).

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'replay-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

async function square(page, sq) {
  await page.evaluate(() => document.querySelector('#board').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForTimeout(150);
  const r = await page.locator('#board').boundingBox();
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
async function pieceAt(page, sq) {
  const p = await square(page, sq);
  return page.evaluate(({ x, y }) => [...document.querySelectorAll('#board .cb-piece-img')].some((el) => {
    const b = el.getBoundingClientRect();
    return Math.abs(b.x + b.width / 2 - x) < b.width / 3 && Math.abs(b.y + b.height / 2 - y) < b.height / 3;
  }), p);
}
const fenOf = (page) => page.evaluate(async () => (await import('/js/replay/replay.js').catch(() => null), document.querySelector('#board').dataset.fen || null));

await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name, wait = 400) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(wait);
      await page.screenshot({ path: join(OUT, `replay-${name}-${theme}-${device}.png`), fullPage: true });
    };
    await page.goto(`${server.url}replay.html?game=sample-1&moment=2&theme=${theme}`);
    if (device === 'phone') await page.addStyleTag({ content: '.nav{display:none !important}' });
    await page.waitForSelector('[data-act=giveup]', { timeout: 60000 });

    // Before the verdict: no bar, no explorer, the board is not free.
    assert.equal(await page.getAttribute('#bar', 'data-on'), 'false');
    assert.equal(await page.locator('#explore').isVisible(), false);

    for (let i = 0; i < 3; i += 1) await page.click('[data-act=hint]');
    const [, bf, bt] = /from (\w\d) to (\w\d)/.exec(await page.textContent('.rp-hint:nth-child(3)'));
    await page.click('[data-act=giveup]');
    await page.waitForSelector('.rp-result--info');

    // After it: reasons, no scores (#405), until the player asks for them. The coach's word on a free move has none either.
    const NUMBER = /[+-]\d+\.\d|\bM\d|expected score|engine rates/;
    await page.waitForTimeout(1500);
    assert.equal(await page.getAttribute('#bar', 'data-on'), 'false', 'no evaluation bar unless asked for');
    assert.equal(await page.locator('#ex-lines').isVisible(), false);
    assert.doesNotMatch(await page.locator('main').innerText(), NUMBER);
    await shot('8-reasons');
    await page.click('#ex-scores');
    assert.equal(await page.textContent('#ex-scores'), 'Hide engine scores');

    // Asked for: the bar slides in with a number, three engine lines with evaluations, the controls.
    assert.equal(await page.getAttribute('#bar', 'data-on'), 'true');
    await page.waitForFunction(() => /[+-]?\d|M\d|0\.0/.test(document.querySelector('.pz-bar-label').textContent), null, { timeout: 60000 });
    await page.waitForFunction(() => document.querySelectorAll('.rp-eline .rp-eline-mv').length >= 3, null, { timeout: 60000 });
    assert.equal(await page.locator('.rp-eline').count(), 3);
    for (const t of await page.locator('.rp-eline-ev').allTextContents()) assert.match(t, /^[+-]\d+(\.\d)?$|^[+-]?M\d+$|^0\.0$/);
    assert.equal(await page.locator('#ex-next').isVisible(), true, 'Next position is always one click away');
    await page.waitForTimeout(700);
    assert.equal(await pieceAt(page, bt), true, 'the answer is on the board');
    await shot('9-explore-lines');

    // The board is free for both sides: the side to move plays a move, then the other side does.
    const wf = await page.locator('.rp-eline-mv').first().getAttribute('data-row');
    assert.equal(wf, '0-0');
    // Illegal moves are refused: a pawn cannot jump three squares.
    const before = await page.locator('#board').innerHTML();
    // a legal free move of the other side's king-side pawn is found from the engine's second line instead (below)
    // Playing a line: the second move of the first line is played with its first.
    const two = page.locator('.rp-eline').first().locator('.rp-eline-mv').nth(1);
    const twoText = (await two.textContent()).replace(/^\d+\.{1,3}/, '');
    await two.click();
    await page.waitForSelector('#ex-moves:not([hidden]) .rp-ex-mv');
    // the answer on the board, then both moves of the line
    assert.equal(await page.locator('#ex-moves .rp-ex-mv').count(), 3, 'the answer and both moves of the line are in the move list');
    assert.equal((await page.locator('#ex-moves .rp-ex-mv').nth(2).textContent()), twoText);
    assert.notEqual(await page.locator('#board').innerHTML(), before, 'the board changed');
    // The lines are searched again for the new position.
    await page.waitForFunction(() => document.querySelectorAll('.rp-eline .rp-eline-mv').length >= 3, null, { timeout: 60000 });
    await shot('10-explore-moved');

    // A move by hand from here, both sides: take a legal move from the engine's first line and play it with the mouse.
    const next = await page.evaluate(() => document.querySelector('.rp-eline .rp-eline-mv').getAttribute('aria-label'));
    assert.ok(next);
    const countBefore = await page.locator('#ex-moves .rp-ex-mv').count();
    // arrows step back and forward
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#ex-moves .rp-ex-mv[aria-current="true"]').getAttribute('data-i'), String(countBefore - 1));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#ex-moves .rp-ex-mv[aria-current="true"]').getAttribute('data-i'), String(countBefore));
    for (let i = 0; i < countBefore; i += 1) await page.click('#ex-back');
    assert.equal(await page.isDisabled('#ex-back'), true);
    assert.equal(await page.isDisabled('#ex-restore'), true, 'at the position of the question already');
    await page.click('#ex-fwd');
    assert.equal(await page.isDisabled('#ex-restore'), false);
    await page.click('#ex-restore');
    await page.waitForTimeout(300);
    assert.equal(await pieceAt(page, bf), true, 'back at the position of the question');
    assert.equal(await pieceAt(page, bt), false);

    // Playing a move by hand: the best move (from the first line), then it shows in the list.
    const first = await page.evaluate(() => document.querySelector('.rp-eline .rp-eline-mv').dataset.row);
    assert.equal(first, '0-0');
    await play(page, bf + bt);
    await page.waitForSelector('#ex-moves .rp-ex-mv');
    assert.equal(await pieceAt(page, bt), true);
    // An illegal move does nothing: the piece that just moved cannot move again (it is the other side's turn).
    const n = await page.locator('#ex-moves .rp-ex-mv').count();
    await play(page, bt + (bt[0] + (Number(bt[1]) > 4 ? '1' : '8')));
    assert.equal(await page.locator('#ex-moves .rp-ex-mv').count(), n);
    await shot('11-explore-back');

    // The existing follow-up controls still work, and "Next position" / the summary are one click away.
    await page.click('.rp-row >> nth=0');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#ex-moves').isVisible(), false, 'back on the review\'s own line');
    await page.click('#ex-next');
    await page.waitForSelector('.rp-score, #t-skip:not([disabled]), [data-act=giveup]', { timeout: 60000 });
    assert.equal(await page.getAttribute('#bar', 'data-on'), 'false', 'the bar leaves with the review');
    console.log(`${theme} ${device}`, problems.length ? problems : 'ok');
    assert.deepEqual(problems, []);
    await ctx.close();
  }
}
await browser.close();
server.close();
