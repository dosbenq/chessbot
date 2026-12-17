// Screenshots of the puzzle page, light and dark, desktop and phone, at device
// scale 2, into site/puzzles-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/puzzles/test/shots.mjs [filter]
//   SITE_URL=http://127.0.0.1:8851/ ...   use a server that is already running

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const KEY = 'gapfinder.results.v1';
const withRating = (rating) => { const r = storedResults(); r.report.player.rating = rating; return r; };

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'puzzles-shots');

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

// name suffix -> query, and what to do before the picture
const SCENES = {
  '': { query: 'gap=king_safety&source=lichess&band=1250' },
  '-own-solved': {
    query: 'gap=hung_piece&source=own&n=1',
    act: async (page) => { await page.click('#btn-show'); await page.waitForFunction(() => !document.querySelector('#why').hidden); await page.waitForTimeout(500); },
  },
  '-hint': {
    query: 'gap=missed_tactic&source=lichess&band=1100',
    act: async (page) => { await page.click('#btn-hint'); await page.waitForTimeout(400); },
  },
  '-empty': { query: 'gap=king_safety&source=own', empty: true },
  // The band from the stored rating (#240): a 1000 player, and a 2000 player whose own positions lead with the harder ones.
  '-rated1000': { query: 'gap=missed_tactic&source=lichess', rating: 1000 },
  '-rated1000-own': { query: 'gap=hung_piece&source=own', rating: 1000 },
  '-rated2000-own': { query: 'gap=missed_tactic&source=own', rating: 2000 },
  '-rated2000': { query: 'gap=missed_tactic&source=lichess', rating: 2000, empty: true },
};
const only = process.argv.slice(2);

await mkdir(OUT, { recursive: true });
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const [suffix, scene] of Object.entries(SCENES)) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const name = `puzzles-${theme}-${device}${suffix}`;
      if (only.length && !only.some((o) => name.includes(o))) continue;
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      if (scene.rating) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(withRating(scene.rating))]);
      // The sample on purpose: the built files are not committed.
      await page.goto(`${server.url}puzzles.html?${scene.query}&theme=${theme}&data=sample`);
      await page.waitForSelector(scene.empty ? '#empty:not([hidden])' : '#stage:not([hidden])');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      if (scene.act) await scene.act(page);
      const file = join(OUT, `${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(file.slice(SITE.length + 1), problems.length ? problems : '');
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
