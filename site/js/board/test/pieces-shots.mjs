// Screenshots for #349 into site/pieces-shots/, for review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/board/test/pieces-shots.mjs
//
// * compare-<width>-<theme>.png: the same position with Cburnett (left) and Studio (right) on the
//   green board, at 390 and 1440 px wide, light and dark, device pixel ratio 2.
// * boards-1440-light.png: Studio on the green, stone and tide boards.
// * settings-1440-light.png: the settings panel, Cburnett first (the default), Studio optional.
// * cburnett-crisp.png comes from scripts/pieces/crisp_bench.mjs and crisp_metrics.py instead.
// * crops.png: the white knight on c3, magnified so every device pixel shows, at device pixel
//   ratios 1, 2 and 3: Cburnett as drawn before #349 (picture 0.92 of the square, a fraction of a
//   pixel wide), Cburnett now (margin rounded to a whole pixel) and Studio.
// Nothing is fetched from a chess site.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'pieces-shots');
const FEN = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 9';
const SIZES = {
  1440: { viewport: { width: 1440, height: 900 } },
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
// What the board did before #349, put back for the "before" crops.
const BEFORE = '.cb-piece{background-size:calc(var(--cb-piece)*100%) calc(var(--cb-piece)*100%)!important}';

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();

async function boardShot({ size, theme, set, dpr = 2, css = '', square = null, board = 'green' }) {
  const ctx = await browser.newContext({ ...SIZES[size], deviceScaleFactor: dpr, colorScheme: theme });
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  await ctx.addInitScript((s) => { try { localStorage.setItem('gf-pieces', s); } catch {} }, set);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  page error: ${e.message}`));
  await page.goto(`${server.url}board.html?fen=${encodeURIComponent(FEN)}&theme=${theme}&board=${board}&motion=reduce`);
  await page.evaluate(() => document.fonts.ready);
  if (css) await page.addStyleTag({ content: css });
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => { const b = document.querySelector('#board').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; });
  let clip = r;
  if (square) {
    const S = r.width / 8;
    clip = { x: r.x + square[0] * S, y: r.y + square[1] * S, width: S, height: S };
  }
  const png = await page.screenshot({ clip });
  await ctx.close();
  return png.toString('base64');
}

/** Lay PNGs out in a grid with captions and save it; ``pixelated`` magnifies without smoothing. */
async function montage(path, rows, { cell, pixelated = false, bg = '#fff' }) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const html = `<body style="margin:0;padding:16px;background:${bg};font:500 14px system-ui;color:#333">${rows.map((row) => `<div style="display:flex;gap:16px;margin-bottom:16px">${row.map(([cap, b64]) => `<figure style="margin:0"><img src="data:image/png;base64,${b64}" style="display:block;width:${cell}px;${pixelated ? 'image-rendering:pixelated;' : ''}"><figcaption style="margin-top:6px">${cap}</figcaption></figure>`).join('')}</div>`).join('')}</body>`;
  await page.setContent(html);
  await page.waitForTimeout(200);
  await page.screenshot({ path, fullPage: true });
  await page.close();
}

for (const size of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    const a = await boardShot({ size, theme, set: 'cburnett' });
    const b = await boardShot({ size, theme, set: 'studio' });
    await montage(join(OUT, `compare-${size}-${theme}.png`), [[['Cburnett', a], ['Studio', b]]], { cell: size === 390 ? 374 : 720, bg: theme === 'dark' ? '#1c1b19' : '#fff' });
    console.log(`compare-${size}-${theme}`);
  }
}

// Studio on each board colour, so the white pieces can be checked on every light square.
{
  const shots = [];
  for (const board of ['green', 'stone', 'tide']) shots.push([`Studio on ${board}`, await boardShot({ size: 1440, theme: 'light', set: 'studio', board })]);
  await montage(join(OUT, 'boards-1440-light.png'), [shots], { cell: 520 });
  console.log('boards-1440-light');
}

// The white knight on c3 (column 2, row 5 from the top).
{
  const rows = [];
  for (const dpr of [1, 2, 3]) {
    const shot = (set, css = '') => boardShot({ size: 1440, theme: 'light', set, dpr, css, square: [2, 5] });
    rows.push([[`Cburnett before, ${dpr}x`, await shot('cburnett', BEFORE)], [`Cburnett now, ${dpr}x`, await shot('cburnett')], [`Studio, ${dpr}x`, await shot('studio')]]);
  }
  await montage(join(OUT, 'crops.png'), rows, { cell: 480, pixelated: true });
  console.log('crops');
}

// The settings panel, where the set is chosen.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  const page = await ctx.newPage();
  await page.goto(`${server.url}board.html?motion=reduce`);
  await page.evaluate(async () => { const m = await import('./js/settings/settings.js'); m.openSettings(); });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, 'settings-1440-light.png') });
  await ctx.close();
  console.log('settings-1440-light');
}

await browser.close();
server.close();
