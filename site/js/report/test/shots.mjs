// Screenshots of the gap report, light and dark, at 390, 768, 1280, 1440 and 1920 px, at device
// scale 2, into site/report-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/report/test/shots.mjs
//
// Each picture is the whole page. "-open" pictures have every "Show more" open.
// "-real" uses a stored import (rated 1710), "-norating" one without a rating.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { fixture, KEY } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'report-shots');

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  tablet: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  xwide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
// Sample report (no stored results) and the player's real results (a fixture in localStorage).
const VARIANTS = { '': 'open=none', '-open': 'open=all', '-real': 'open=none', '-real-open': 'open=all', '-norating': 'open=none' };
// Tablet and the two wide screens only for the sample and the open real report.
const EXTRA = { tablet: 1, wide: 1, xwide: 1 };
const only = process.argv.slice(2);

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
for (const [suffix, query] of Object.entries(VARIANTS)) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      if (EXTRA[device] && suffix !== '' && suffix !== '-real-open') continue;
      const name = `report-${theme}-${device}${suffix}`;
      if (only.length && !only.some((o) => name.includes(o))) continue;
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      if (suffix.startsWith('-real') || suffix === '-norating') {
        const stored = fixture();
        if (suffix === '-norating') Object.assign(stored.report.player, { rating: null, band: null, nextBand: null });
        await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(stored)]);
      }
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}report.html?${query}&theme=${theme}`);
      await page.waitForSelector('.gap .pos .cb-board');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      const file = join(OUT, `${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(file.slice(SITE.length + 1), problems.length ? problems : '');
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
