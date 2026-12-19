// Screenshots of the site header with the mark, light and dark, 390 and 1440 px wide, at 1x and
// 2x, into site/brand-shots/. Serve the site first:
//
//   python3 -m http.server -d site 8351 &
//   NODE_PATH="$(npm root -g)" node scripts/brand/header-shots.mjs [base-url]
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'site', 'brand-shots');
const base = process.argv[2] || 'http://localhost:8351';

const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  for (const width of [390, 1440]) {
    for (const scale of [1, 2]) {
      const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: scale, colorScheme: theme });
      await page.route(/chess\.com|lichess\.org/, (r) => r.fulfill({ status: 404, body: '' }));
      await page.goto(`${base}/index.html`);
      await page.waitForSelector('.top .brand-mark');
      await page.evaluate(() => document.fonts.ready);
      await page.locator('header.top').screenshot({ path: join(out, `header-${theme}-${width}@${scale}x.png`) });
      // The mark alone, big enough to judge its edges.
      if (width === 1440) await page.locator('.top .brand').screenshot({ path: join(out, `brand-${theme}@${scale}x.png`) });
      await page.close();
    }
  }
}
await browser.close();
console.log('header shots written to site/brand-shots/');
