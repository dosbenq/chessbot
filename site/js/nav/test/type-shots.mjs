// Screenshots for #337 (review only), into site/type-shots/: the start page, the report and a game review at
// 1440 and 390 px wide, light and dark, at 2x. With "header" it also measures where the brand mark and the first
// nav link sit on every page at 1440 px, and fails if any page differs from the start page by more than 1 px.
//
//   NODE_PATH="$(npm root -g)" node site/js/nav/test/type-shots.mjs after          # screenshots, file prefix "after"
//   NODE_PATH="$(npm root -g)" node site/js/nav/test/type-shots.mjs header         # header positions only
//
// chess.com is stubbed (every request to it fails), the stored results come from the plan fixture.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedText } from '../../plan/test/fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const mode = process.argv[2] || 'after';
const OUT = join(SITE, 'type-shots');
const KEY = 'gapfinder.results.v1';
const PAGES = ['index', 'report', 'plan', 'lessons', 'replay', 'puzzles', 'play', 'openings', 'middlegame', 'endgames',
  'review', 'analysis', 'board', 'live', 'styleguide'];
const SHOTS = { index: 'index.html', report: 'report.html', review: 'review.html?game=0' };
const WIDTHS = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 } };

const server = await serve();
const browser = await chromium.launch();

async function context(width, theme) {
  const phone = width < 600;
  const ctx = await browser.newContext({
    viewport: WIDTHS[width], deviceScaleFactor: mode === 'header' ? 1 : 2, colorScheme: theme, isMobile: phone, hasTouch: phone,
  });
  await ctx.route(/chess\.com/, (r) => r.abort());
  await ctx.addInitScript(([k, v, t]) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, v);
    localStorage.setItem('gf-theme', t);
  }, [KEY, storedText(), theme]);
  return ctx;
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

if (mode === 'header') {
  const ctx = await context(1440, 'light');
  const page = await ctx.newPage();
  const rows = [];
  for (const p of PAGES) {
    await page.goto(`${server.url}${p}.html`);
    await page.waitForSelector('.top .brand', { timeout: 15000 });
    await settle(page);
    rows.push({ page: p, ...(await page.evaluate(() => {
      const r = (s) => document.querySelector(s)?.getBoundingClientRect();
      const brand = r('.top .brand'); const link = r('.top .nav-link'); const top = r('.top');
      const last = [...document.querySelectorAll('.top .nav-actions > *')].pop()?.getBoundingClientRect();
      return { brand: brand.left, firstLink: Math.round(link.left * 10) / 10, actionsRight: last && Math.round(last.right * 10) / 10, height: top.height,
        font: getComputedStyle(document.body).fontFamily.split(',')[0] };
    })) });
  }
  console.table(rows);
  const ref = rows[0];
  const bad = rows.filter((r) => Math.abs(r.brand - ref.brand) > 1 || Math.abs(r.firstLink - ref.firstLink) > 1 || Math.abs(r.height - ref.height) > 1);
  await ctx.close();
  await browser.close();
  server.close();
  if (bad.length) { console.error('header differs on:', bad.map((r) => r.page).join(', ')); process.exit(1); }
  console.log(`header identical on ${rows.length} pages (brand at ${ref.brand}px, first link at ${ref.firstLink}px, ${ref.height}px tall)`);
  process.exit(0);
}

await mkdir(OUT, { recursive: true });
for (const theme of ['light', 'dark']) {
  for (const width of Object.keys(WIDTHS)) {
    const ctx = await context(Number(width), theme);
    const page = await ctx.newPage();
    for (const [name, url] of Object.entries(SHOTS)) {
      await page.goto(`${server.url}${url}`);
      if (name === 'review') await page.waitForSelector('.sm-table, .rv-games', { timeout: 180000 }).catch(() => {});
      await settle(page);
      await page.screenshot({ path: join(OUT, `${mode}-${name}-${width}-${theme}.png`) });
    }
    await ctx.close();
  }
}
await browser.close();
server.close();
console.log(`screenshots in ${OUT}`);
