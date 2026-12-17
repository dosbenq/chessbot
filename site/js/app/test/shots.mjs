// Screenshots of every shell state, light and dark, desktop and phone, at
// device scale 2, into site/shell-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/app/test/shots.mjs [state ...]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from './server.mjs';
import { STATES, EXTRA_STATES } from '../dev.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'shell-shots');
const only = process.argv.slice(2);

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

// How to know a state has settled before the picture is taken.
const READY = {
  importing: () => /games/.test(document.querySelector('[data-out="fetch"]').textContent),
  firstbatch: () => /^4 of/.test(document.querySelector('[data-out="analyse"]').textContent),
  analysing: () => /^38 of/.test(document.querySelector('[data-out="analyse"]').textContent),
};

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
for (const s of only.length ? only : [...STATES, ...EXTRA_STATES]) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}?state=${s}&theme=${theme}`);
      await page.waitForFunction((x) => document.body.dataset.state === x, s === 'firstbatch' ? 'analysing' : s, { timeout: 15000 });
      if (READY[s]) await page.waitForFunction(READY[s], null, { timeout: 15000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(s === 'analysing' ? 2600 : 1200);
      const file = join(OUT, `${s}-${theme}-${device}.png`);
      await page.screenshot({ path: file, fullPage: device === 'phone' });
      console.log(file.slice(SITE.length + 1), problems.length ? problems : '');
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
