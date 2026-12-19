// Rebuilds every raster brand file from the SVG sources in site/assets/brand/:
//
//   mark.svg     the mark, drawn on a 32 grid (32 px and up)
//   mark-24.svg  the same mark snapped to a 24 px grid (the site header)
//   mark-16.svg  the same mark snapped to a 16 px grid (browser tabs)
//
// Writes site/favicon.svg, favicon.ico (16/32/48), apple-touch-icon.png (180), icon-192.png,
// icon-512.png, icon-maskable-512.png and og-image.png (1200x630). Chromium (Playwright) does the
// rasterising, so nothing beyond what the site tests already use is needed:
//
//   NODE_PATH="$(npm root -g)" node scripts/brand/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const site = join(root, 'site');
const brand = join(site, 'assets', 'brand');
const read = (f) => readFileSync(join(brand, f), 'utf8');

/** The drawing inside an <svg> element, without its <title>. */
const inner = (svg) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>.*?<\/title>/, '');
const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;

const mark = read('mark.svg');
const mark16 = read('mark-16.svg');
const TILE = '#1a1a18';

// favicon.svg: the 16 px drawing when the tab draws it small, the full drawing otherwise. Inside an
// SVG used as an image, media queries measure the image's own box.
const favicon = svg('0 0 32 32',
  '<title>Gapfinder</title><style>.sm{display:none}@media (max-width:24px){.lg{display:none}.sm{display:inline}}</style>' +
  `<g class="lg">${inner(mark)}</g><g class="sm" transform="scale(2)">${inner(mark16)}</g>`);
writeFileSync(join(site, 'favicon.svg'), favicon);

// Full-bleed square (iOS rounds the corners itself) and the maskable icon (content kept inside the
// central 80% safe circle).
const tileless = inner(mark).replace(/<rect width="32" height="32"[^>]*\/>/, '');
const square = svg('0 0 32 32', `<rect width="32" height="32" fill="${TILE}"/>${tileless}`);
const maskable = svg('0 0 32 32', `<rect width="32" height="32" fill="${TILE}"/><g transform="translate(16 16) scale(.72) translate(-16 -16)">${tileless}</g>`);

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function raster(source, size) {
  await page.setViewportSize({ width: size, height: size });
  const uri = `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${uri}" width="${size}" height="${size}">`);
  await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

/** An .ico holding PNG images (supported by every browser since IE Vista). */
function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size % 256, at); head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8); head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.png)]);
}

writeFileSync(join(site, 'favicon.ico'), ico([
  { size: 16, png: await raster(mark16, 16) },
  { size: 32, png: await raster(mark, 32) },
  { size: 48, png: await raster(mark, 48) },
]));
writeFileSync(join(site, 'apple-touch-icon.png'), await raster(square, 180));
writeFileSync(join(site, 'icon-192.png'), await raster(mark, 192));
writeFileSync(join(site, 'icon-512.png'), await raster(mark, 512));
writeFileSync(join(site, 'icon-maskable-512.png'), await raster(maskable, 512));

// The social card: the mark, the name and one line, on the page colour, with Inter from the site.
const font = (f) => `data:font/woff2;base64,${readFileSync(join(site, 'assets', 'fonts', 'inter', f)).toString('base64')}`;
const markUri = `data:image/svg+xml;base64,${Buffer.from(mark).toString('base64')}`;
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: Inter; font-weight: 100 900; src: url(${font('inter-latin-var.woff2')}) format("woff2"); }
  html, body { margin: 0; width: 1200px; height: 630px; }
  body { box-sizing: border-box; padding: 96px 104px; background: #f4f4f1; color: #1a1a18; font-family: Inter, sans-serif;
         display: flex; flex-direction: column; justify-content: space-between; position: relative; overflow: hidden; }
  .lockup { display: flex; align-items: center; gap: 28px; }
  .lockup img { width: 112px; height: 112px; }
  .name { font-size: 76px; font-weight: 700; letter-spacing: -0.025em; }
  h1 { margin: 0; max-width: 820px; font-size: 56px; line-height: 1.12; font-weight: 600; letter-spacing: -0.02em; }
  h1 em { font-style: normal; color: #c2410c; }
  .url { font-size: 26px; font-weight: 500; color: #55554f; }
  .rule { position: absolute; left: 0; right: 0; bottom: 0; height: 10px; background: #c2410c; }
</style>
<div class="lockup"><img src="${markUri}" alt=""><span class="name">Gapfinder</span></div>
<div><h1>Find the gaps between you and the <em>next rating band</em>.</h1></div>
<div class="url">Chess game analysis that runs in your browser</div>
<div class="rule"></div>`);
await page.evaluate(() => document.fonts.ready);
await page.waitForFunction(() => document.images[0].complete);
writeFileSync(join(site, 'og-image.png'), await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));

await browser.close();
console.log('wrote favicon.svg, favicon.ico, apple-touch-icon.png, icon-192/512.png, icon-maskable-512.png, og-image.png');
