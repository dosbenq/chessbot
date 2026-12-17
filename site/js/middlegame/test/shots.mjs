// Screenshots of the middlegame page, light and dark, desktop and phone, into
// site/middlegame-shots/. For review only.
//   NODE_PATH="$(npm root -g)" node site/js/middlegame/test/shots.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
// The plan fixture's games are all wins on paper; for this page the player lost the first three.
function lostResults() {
  const r = storedResults();
  r.games.forEach((g, i) => { if (i < 3) g.headers.Result = g.color === 'white' ? '0-1' : '1-0'; });
  return r;
}
const OUT = join(SITE, 'middlegame-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
let bad = 0;
for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    for (const mode of ['sample', 'own']) {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      if (mode === 'own') await ctx.addInitScript((t) => localStorage.setItem('gapfinder.results.v1', t), JSON.stringify(lostResults()));
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}middlegame.html?theme=${theme}&motion=reduce`);
      await page.waitForSelector('.mg-theme');
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(OUT, `middlegame-${theme}-${device}-${mode}.png`), fullPage: true });
      if (mode === 'sample') {
        await page.click('.mg-theme [data-stage="2"]');
        await page.waitForTimeout(300);
        await page.locator('.mg-theme').first().screenshot({ path: join(OUT, `middlegame-${theme}-${device}-refutation.png`) });
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (problems.length || overflow) { bad += 1; console.log(theme, device, mode, overflow ? 'overflow' : '', problems); }
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
console.log(bad ? `${bad} problems` : 'no console problems, no horizontal overflow');
