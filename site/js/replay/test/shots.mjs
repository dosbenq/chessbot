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
const [m1, m2] = game.moments;

async function square(page, sq) {
  await page.evaluate(() => document.querySelector('#board').scrollIntoView({ block: 'center' }));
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
    await page.waitForSelector('.rp-panel h2');
    await shot('1-start');

    await page.click('#t-skip');
    await page.waitForSelector('text=Find a better move');
    await page.click('[data-act=hint]');
    await page.click('[data-act=hint]');
    // A wrong move is taken back and explained.
    await play(page, m1.record.move);
    await page.waitForSelector('.rp-note.is-bad');
    assert.match(await page.textContent('#note'), /you played in the game/);
    await shot('2-ask');

    await play(page, m1.record.best);
    await page.waitForSelector('.rp-verdict');
    assert.match(await page.textContent('.rp-verdict'), /with 2 hints/);
    assert.ok((await page.textContent('.rp-reason')).includes(m1.gap.reason));
    await page.click('[data-tab=game]');
    await page.click('.rp-chip[data-ply="2"]');
    await shot('3-review');

    await page.click('[data-act=next]');
    await page.click('#t-play'); // pause the replay
    await page.click('#t-skip');
    await page.waitForSelector('[data-act=giveup]');
    await page.click('[data-act=giveup]');
    await page.waitForSelector('.rp-verdict .tag--danger');
    await page.click('[data-act=next]');
    await page.waitForSelector('.rp-score');
    const counts = await page.$$eval('.rp-score dd', (n) => n.map((e) => Number(e.textContent)));
    assert.deepEqual(counts, [0, 1, 1]);
    await shot('4-summary');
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
  await page.waitForSelector('.rp-panel h2');
  assert.doesNotMatch(await page.textContent('#panel'), /There is no game called/);
  assert.match(await page.textContent('#panel'), /Find a better move/);
  await ctx.close();
}
await browser.close();
server.close();
