// Draw the twelve Cburnett SVGs, unchanged, as large transparent PNGs (#349), for
// cburnett_raster.py to scale down and for crisp_bench.mjs to use as the reference.
//
//   NODE_PATH="$(npm root -g)" node scripts/pieces/cburnett_masters.mjs <out dir> [size=4096]
//
// Chromium (Skia) draws each file at <size> px on a transparent page; nothing else touches the art.

import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const SRC = resolve(fileURLToPath(new URL('../../site/assets/pieces/cburnett/', import.meta.url)));
const CODES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
const [out, sizeArg] = process.argv.slice(2);
if (!out) { console.error('usage: cburnett_masters.mjs <out dir> [size]'); process.exit(2); }
const size = Number(sizeArg || 4096);

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
for (const code of CODES) {
  const svg = await readFile(join(SRC, `${code}.svg`), 'utf8');
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  await page.setContent(`<html><body style="margin:0;background:transparent"><img src="${src}" style="display:block;width:${size}px;height:${size}px"></body></html>`);
  await page.evaluate(() => document.querySelector('img').decode());
  await writeFile(join(out, `${code}.png`), await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }));
  console.log(code);
}
await browser.close();
