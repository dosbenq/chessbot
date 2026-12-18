// Screenshots of the real path (CB-26, #229): the page runs its real importers and
// the real engine; only the two sites' APIs are intercepted and answered with the
// fixture games in fixtures/games.pgn (the live network is not used). Light and
// dark, desktop and phone, into site/shell-shots/real-*.png. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/app/test/shots-real.mjs
//
// Needs Stockfish fetched into site/engine-sf (sh scripts/fetch_stockfish.sh; git-ignored).

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from './server.mjs';
import { stubNetwork, FIXTURE_PGN, FIXTURE_USER } from './real-helpers.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'shell-shots');
await mkdir(OUT, { recursive: true });

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const server = await serve();
const browser = await chromium.launch();

async function open(theme, device, { stub = {}, query = '' } = {}) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme });
  await stubNetwork(ctx, stub);
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  await page.goto(`${server.url}?theme=${theme}&livepace=0.25${query}`);
  await page.waitForFunction(() => document.querySelector('#depth').dataset.status !== 'measuring', null, { timeout: 60000 });
  return page;
}
const shot = async (page, name, theme, device) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const file = join(OUT, `real-${name}-${theme}-${device}.png`);
  await page.screenshot({ path: file, fullPage: device === 'phone' });
  console.log(file.slice(SITE.length + 1), page.problems.length ? page.problems : '');
};
const state = (page, s, timeout = 120000) => page.waitForFunction((x) => document.body.dataset.state === x, s, { timeout });

for (const theme of ['light', 'dark']) {
  for (const device of ['desktop', 'phone']) {
    // 1. a run on a chess.com account: downloading (slow stub), reading, done
    let page = await open(theme, device, { stub: { delayMs: 1800 } });
    await shot(page, 'home', theme, device);
    await page.fill('#username', FIXTURE_USER);
    await page.check('#depth input[value="quick"]', { force: true });
    await page.press('#username', 'Enter');
    await state(page, 'importing');
    await page.waitForFunction(() => /games/.test(document.querySelector('[data-out="fetch"]').textContent));
    await page.waitForTimeout(3500);
    await shot(page, 'importing', theme, device);
    await page.waitForFunction(() => document.body.dataset.live === 'on' && /^[4-9] of/.test(document.querySelector('[data-out="analyse"]').textContent), null, { timeout: 120000 });
    await page.waitForTimeout(2500);
    await shot(page, 'analysing', theme, device);
    await state(page, 'done');
    await shot(page, 'done', theme, device);
    await page.context().close();

    // 2. a PGN pasted in
    page = await open(theme, device);
    await page.click('#site-switch [data-site="pgn"]');
    await page.fill('#pgn-text', FIXTURE_PGN.split(/\n\n(?=\[Event )/).slice(0, 3).join('\n\n'));
    await shot(page, 'pgn', theme, device);
    await page.context().close();

    // 3. the site cannot be reached; and the engine is missing
    page = await open(theme, device, { stub: { status: 500 } });
    await page.fill('#username', FIXTURE_USER);
    await page.press('#username', 'Enter');
    await state(page, 'network');
    await shot(page, 'unreachable', theme, device);
    await page.context().close();
  }
}

// The engine missing: its files answer 404.
for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ ...DEVICES.desktop, colorScheme: theme });
  await ctx.route(/\/engine-sf\//, (r) => r.fulfill({ status: 404, body: 'not found' }));
  const page = await ctx.newPage();
  page.problems = [];
  await page.goto(`${server.url}?theme=${theme}`);
  await page.waitForFunction(() => document.querySelector('#depth').dataset.status === 'failed');
  await shot(page, 'no-engine-home', theme, 'desktop');
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await state(page, 'network');
  await shot(page, 'no-engine', theme, 'desktop');
  await ctx.close();
}

await browser.close();
server.close();
