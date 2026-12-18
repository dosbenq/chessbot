// Screenshots of "Your mistakes by type", light and dark, at 390 and 1280 px, into site/report-shots/. Review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/report/test/types-shots.mjs

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { fixture, KEY } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'report-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
for (const real of [false, true]) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      if (real) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(fixture())]);
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}report.html?theme=${theme}`);
      await page.waitForSelector('#types:not([hidden]) .type .mb');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      const file = join(OUT, `types-${theme}-${device}${real ? '-real' : ''}.png`);
      await page.locator('#types').screenshot({ path: file });
      const links = await page.$$eval('.type-link', (a) => a.map((x) => x.getAttribute('href')));
      console.log(file.slice(SITE.length + 1), problems, links.join(' '));
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
