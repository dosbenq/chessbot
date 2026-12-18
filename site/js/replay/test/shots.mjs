// Walks the replay page through its states and takes screenshots, light and
// dark, desktop and phone, into site/replay-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/replay/test/shots.mjs
//
// It also checks the flow: a wrong answer is taken back, hints fill in, the right
// answer is accepted, the summary counts add up.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';
import { SAMPLE_GAMES } from '../sample.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'replay-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const game = SAMPLE_GAMES.find((g) => g.id === 'sample-1');
const m1 = game.moments[1]; // the only one Stockfish finds critical (the first is quiet: h4 is fine there)

async function square(page, sq) {
  await page.evaluate(() => document.querySelector('#board').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForTimeout(250);
  const r = await page.locator('#board .cb-board, #board.cb-board').first().boundingBox();
  const file = sq.charCodeAt(0) - 97;
  const rank = Number(sq[1]) - 1;
  const s = r.width / 8;
  return { x: r.x + (file + 0.5) * s, y: r.y + (7 - rank + 0.5) * s };
}
async function play(page, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    const p = await square(page, sq);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(120);
  }
}

await mkdir(OUT, { recursive: true });
// SITE_URL lets a run use a server on a chosen port (the site must be served from site/).
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(OUT, `replay-${name}-${theme}-${device}.png`), fullPage: true });
    };
    await page.goto(`${server.url}replay.html?game=sample-1&theme=${theme}`);
    // Works around the shell nav: its closed menu's sub links stay hit-testable on a phone (filed as an issue), which swallows taps on the bottom-left squares.
    if (device === 'phone') await page.addStyleTag({ content: '.nav{display:none !important}' });
    await page.waitForSelector('text=Replay your game', { timeout: 60000 });
    assert.match(await page.textContent('#panel'), /1 critical moment/);
    await shot('1-start');

    await page.click('#t-skip');
    await page.waitForSelector('text=Find the move');
    // Nothing about the game is drawn or said until it is asked for.
    assert.doesNotMatch(await page.textContent('#panel'), new RegExp(m1.record.san.replace('+', '\\+')));
    for (let i = 0; i < 3; i += 1) await page.click('[data-act=hint]');
    // The third hint names the engine's best move; it is the one the page then accepts.
    const [, from, to] = /from (\w\d) to (\w\d)/.exec(await page.textContent('.rp-hint:nth-child(3)'));
    const best = from + to;
    await page.click('[data-act=played]');
    assert.match(await page.textContent('#panel'), /was played/);
    // A wrong move is taken back and explained.
    await play(page, m1.record.move);
    await page.waitForSelector('.rp-note.is-bad', { timeout: 8000 }).catch(async (e) => { await page.screenshot({ path: '/tmp/fail.png' }); console.log(await page.textContent('#note')); throw e; });
    assert.match(await page.textContent('#note'), /gives up (\d+(\.\d)?) points/);
    assert.ok(Number(/gives up ([\d.]+) points/.exec(await page.textContent('#note'))[1]) > 5, 'a rejected move never costs 5 points or less');
    await shot('2-ask');

    await play(page, best);
    await page.waitForSelector('.rp-verdict .tag');
    assert.match(await page.textContent('.rp-verdict'), /with 3 hints/);
    assert.ok((await page.textContent('.rp-reason')).includes(m1.gap.reason));
    await page.waitForTimeout(800);
    await page.click('[data-tab=game]');
    await page.click('.rp-chip[data-ply="2"]');
    await shot('3-review');

    await page.click('[data-act=next]');
    await page.waitForSelector('.rp-score');
    const counts = await page.$$eval('.rp-score dd', (n) => n.map((e) => Number(e.textContent)));
    assert.deepEqual(counts, [0, 1, 0]);
    assert.match(await page.textContent('.rp-h2'), /Every moment found/);
    await page.waitForSelector('.rp-mini .cb-board, .rp-mini');
    await shot('4-summary');
    // Looking at a position again from the summary, and back.
    await page.click('.rp-card');
    await page.waitForSelector('.rp-verdict');
    await page.click('[data-act=next]');
    await page.waitForSelector('.rp-cards');
    // Several cards: the same card repeated, for the layout only.
    await page.evaluate(() => { const ul = document.querySelector('.rp-cards'); ul.append(ul.firstElementChild.cloneNode(true), ul.firstElementChild.cloneNode(true)); });
    await shot('5-summary-many');
    console.log(`${theme} ${device}`, problems.length ? problems : 'ok');
    await ctx.close();
  }
}
// The plan page's link (report game number, ply) opens a sample game at the moment (#228).
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const m = game.moments[1];
  await page.goto(`${server.url}replay.html?gap=${m.gap.label}&game=12&ply=${m.record.ply}`);
  await page.waitForSelector('text=Find the move', { timeout: 60000 });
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
