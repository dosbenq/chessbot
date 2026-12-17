// Screenshots of the background-analysis pill (CB-34, #245): running, paused, done;
// light and dark, desktop and phone, into site/nav-shots/. For review only.
// The two sites' APIs are intercepted with the fixture games; the real engine runs.
//
//   NODE_PATH="$(npm root -g)" node site/js/nav/shots/shots-background.mjs
//
// Needs the built engine in site/engine (git-ignored).

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { stubNetwork, FIXTURE_GAMES, FIXTURE_USER } from '../../app/test/real-helpers.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'nav-shots');
await mkdir(OUT, { recursive: true });
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 400 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 400 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const server = await serve();
const browser = await chromium.launch();

// One stored game from an account, as the start page would have left it.
const seed = {
  version: 1, savedAt: '2026-12-17T10:00:00.000Z',
  report: { player: { username: FIXTURE_USER, site: 'chesscom', rating: null, band: 1450, nextBand: 1600 }, games: { analysed: 1, from: '', to: '' }, engine: { nodes: 20000, threshold: 0.15 }, gaps: {}, norms: {}, normsSample: true, positions: [] },
  games: [{ index: 0, headers: { White: FIXTURE_USER, Black: 'x', Result: '1-0', Date: '2026.12.12', Link: '' }, color: 'white', pgn: FIXTURE_GAMES[0], records: [] }],
};

for (const theme of ['light', 'dark']) {
  for (const device of Object.keys(DEVICES)) {
    const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme });
    await stubNetwork(ctx);
    await ctx.addInitScript((s) => { if (!localStorage.getItem('gapfinder.results.v1')) localStorage.setItem('gapfinder.results.v1', s); }, JSON.stringify(seed));
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${server.url}report.html`);
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(OUT, `pill-${name}-${theme}-${device}.png`), clip: { x: 0, y: 0, width: DEVICES[device].viewport.width, height: 120 } });
    };
    await page.waitForFunction(() => /of \d+/.test(document.querySelector('.bg-text')?.textContent || ''), null, { timeout: 60000 });
    await page.click('.bg-btn'); // pause
    await page.waitForFunction(() => document.querySelector('.bg-pill')?.dataset.phase === 'paused');
    await page.waitForTimeout(300);
    await shot('paused');
    await page.click('.bg-btn'); // resume
    await page.waitForFunction(() => document.querySelector('.bg-pill')?.dataset.phase === 'running');
    await page.waitForTimeout(150);
    await shot('running');
    await page.waitForFunction(() => document.querySelector('.bg-pill')?.dataset.phase === 'done', null, { timeout: 120000 });
    await page.waitForTimeout(400);
    await shot('done');
    const text = await page.textContent('.bg-text');
    console.log(theme, device, JSON.stringify(text), problems.length ? problems : 'no errors');
    await ctx.close();
  }
}
await browser.close();
server.close();
