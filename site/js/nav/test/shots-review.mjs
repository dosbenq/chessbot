// Screenshots for #307 (review only), into site/nav-shots/: the header with Game review, the phone menu, the
// start page entry and the game list (one game shown as already reviewed, from a stand-in kept evaluation).
//   NODE_PATH="$(npm root -g)" node site/js/nav/test/shots-review.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { cacheKey, MULTIPV, NODES } from '../../review/analyse.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'nav-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
// A stand-in kept evaluation (flat 0.20 pawns, no best move) so the list shows an accuracy; layout only.
const first = SAMPLE_GAMES[0];
const kept = { v: 2, nodes: NODES, multipv: MULTIPV, engine: 'stand-in', moves: first.moves.join(' '),
  positions: Array.from({ length: first.moves.length + 1 }, () => ({ score: 20, mate: null, bestmove: null, pv: [], lines: [] })) };
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [cacheKey(first.id), JSON.stringify(kept)]);
    const page = await ctx.newPage();
    const shot = async (name) => { await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, `review-entry-${name}-${theme}-${device}.png`) }); };
    await page.goto(`${server.url}index.html?theme=${theme}`);
    await shot('start');
    await page.goto(`${server.url}review.html?theme=${theme}`);
    await page.waitForSelector('.rv-games');
    await shot('list');
    if (device === 'phone') {
      await page.getByRole('button', { name: 'Menu' }).click();
      await page.waitForTimeout(300);
      await shot('menu');
    }
    await ctx.close();
  }
}
await browser.close();
server.close();
