// Screenshots of the Themes tab, light and dark, desktop and phone, into site/puzzles-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/puzzles/test/themes-shots.mjs
//   SITE_URL=http://127.0.0.1:8751/ ...   use a server that is already running

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'puzzles-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const SCENES = { 'themes-grid': 'tab=themes', 'themes-fork': 'theme=fork', 'themes-mate': 'theme=mateIn2' };

await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? null : await serve();
const base = process.env.SITE_URL || server.url;
const browser = await chromium.launch();
for (const [device, opts] of Object.entries(DEVICES)) {
  for (const theme of ['light', 'dark']) {
    for (const [name, query] of Object.entries(SCENES)) {
      const ctx = await browser.newContext(opts);
      // theme= names a puzzle theme here, so the colour theme goes through the saved setting.
      await ctx.addInitScript((t) => localStorage.setItem('gf-theme', t), theme);
      const page = await ctx.newPage();
      await page.goto(`${base}puzzles.html?${query}&motion=reduce`);
      await page.waitForSelector('#stage:not([hidden]), #themes:not([hidden])');
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(OUT, `${name}-${device}-${theme}.png`), fullPage: name === 'themes-grid' });
      await ctx.close();
    }
  }
}
await browser.close();
if (server) server.close();
