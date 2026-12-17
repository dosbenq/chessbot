// Screenshots of the plan page, light and dark, desktop and phone, at device
// scale 2, into site/plan-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/plan/test/shots.mjs [filter]
//
// "-started" pictures have three sessions ticked off. "-empty" has none.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'plan-shots');
const KEY = 'gf-plan-chesscom-sample_player';

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const STATES = {
  '': ['hung_piece-1', 'hung_piece-2', 'hung_piece-3'],
  '-fresh': [],
  '-done': null, // every session
};
const only = process.argv.slice(2);

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
for (const [suffix, done] of Object.entries(STATES)) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const name = `plan-${theme}-${device}${suffix}`;
      if (only.length && !only.some((o) => name.includes(o))) continue;
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      const ids = done ?? ['hung_piece', 'missed_tactic', 'threw_away_win'].flatMap((g) => [1, 2, 3, 4].map((n) => `${g}-${n}`));
      await page.addInitScript(([k, v]) => { try { localStorage.setItem(k, JSON.stringify({ v: 1, start: '2026-12-17', done: v })); } catch {} }, [KEY, ids]);
      await page.goto(`${server.url}plan.html?theme=${theme}&start=2026-12-17`);
      await page.waitForSelector('.sess');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      const file = join(OUT, `${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(file.slice(SITE.length + 1), problems.length ? problems : '');
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
