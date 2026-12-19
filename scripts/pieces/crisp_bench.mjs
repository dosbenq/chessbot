// How crisp is Cburnett on screen, drawn each possible way? (#349)
//
//   NODE_PATH="$(npm root -g)" node scripts/pieces/crisp_bench.mjs <masters> <rasters> <refs> <out>
//
// <masters> from cburnett_masters.mjs; <rasters> holds <code>-{512,1024,2048}.{png,webp} and <refs>
// holds <code>-<n>.png at the exact device size of the picture in each layout, both from
// cburnett_raster.py. For the 390 px (phone) and 1440 px layouts at device pixel ratios 1, 2 and 3
// it draws board.html once per variant and saves a screenshot plus the pieces' device-pixel boxes;
// crisp_metrics.py then compares each variant with "ref", the exact-size area-averaged picture
// drawn one picture pixel to one screen pixel, which is as sharp as an antialiased edge can be.
// It also saves the white knight lifted (lift-before: with the old will-change; lift-after: now).

import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../../site/js/app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const [, rasters, refs, out] = process.argv.slice(2);
if (!out) { console.error('usage: crisp_bench.mjs <masters> <rasters> <refs> <out>'); process.exit(2); }
const CB = resolve(fileURLToPath(new URL('../../site/assets/pieces/cburnett/', import.meta.url)));
const CODES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
const FEN = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 9';
const LAYOUTS = {
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  1440: { viewport: { width: 1440, height: 900 } },
};
const BEFORE = '.cb-piece{background-size:calc(var(--cb-piece)*100%) calc(var(--cb-piece)*100%)!important}';
const rules = (url) => CODES.map((c) => `.cb-piece-img.${c}{background-image:${url(c)}!important}`).join('\n');
const child = (tag) => async (page) => page.evaluate(async (tag) => {
  for (const p of document.querySelectorAll('.cb-piece-img')) {
    const code = [...p.classList].find((c) => /^[wb][KQRBNP]$/.test(c));
    const url = new URL(`assets/pieces/cburnett/${code}.svg`, location.href).href;
    let el;
    if (tag === 'img') { el = new Image(); el.src = url; await el.decode(); } else {
      const box = document.createElement('div');
      box.innerHTML = await (await fetch(url)).text();
      el = box.firstElementChild;
    }
    Object.assign(el.style, { position: 'absolute', left: 'var(--cb-inset)', top: 'var(--cb-inset)', width: 'calc(100% - 2 * var(--cb-inset))', height: 'calc(100% - 2 * var(--cb-inset))', display: 'block' });
    p.style.backgroundImage = 'none';
    p.append(el);
  }
}, tag);

const VARIANTS = {
  ref: { css: (n) => rules((c) => `url(/bench/ref/${c}-${n}.png)`) },
  before: { css: () => BEFORE },
  svg: {},
  'svg-geometric': { geometric: true },
  'svg-img': { after: child('img') },
  'svg-inline': { after: child('svg') },
  'png-set': { css: () => rules((c) => `image-set(url(/bench/r/${c}-512.png) 1x,url(/bench/r/${c}-1024.png) 2x,url(/bench/r/${c}-2048.png) 3x)`) },
  'webp-set': { css: () => rules((c) => `image-set(url(/bench/r/${c}-512.webp) 1x,url(/bench/r/${c}-1024.webp) 2x,url(/bench/r/${c}-2048.webp) 3x)`) },
  'webp-2048': { css: () => rules((c) => `url(/bench/r/${c}-2048.webp)`) },
};

await mkdir(out, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
const meta = [];
for (const [layout, opts] of Object.entries(LAYOUTS)) {
  for (const dpr of [1, 2, 3]) {
    for (const [name, v] of Object.entries(VARIANTS)) {
      const ctx = await browser.newContext({ ...opts, deviceScaleFactor: dpr });
      await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
      await ctx.route('**/bench/**', async (r) => {
        const p = new URL(r.request().url()).pathname;
        const file = p.startsWith('/bench/ref/') ? join(refs, p.slice(11)) : join(rasters, p.slice(9));
        await r.fulfill({ body: await readFile(file), contentType: file.endsWith('.webp') ? 'image/webp' : 'image/png' });
      });
      if (v.geometric) {
        await ctx.route('**/pieces/cburnett/*.svg', async (r) => {
          const f = new URL(r.request().url()).pathname.split('/').pop();
          const svg = (await readFile(join(CB, f), 'utf8')).replace('<svg ', '<svg shape-rendering="geometricPrecision" ');
          await r.fulfill({ body: svg, contentType: 'image/svg+xml' });
        });
      }
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.log(`  page error: ${e.message}`));
      await page.goto(`${server.url}board.html?fen=${encodeURIComponent(FEN)}&motion=reduce`);
      await page.evaluate(() => document.fonts.ready);
      const geo = await page.evaluate(() => {
        const b = document.querySelector('#board').getBoundingClientRect();
        const one = document.querySelector('.cb-piece-img');
        const inset = Number(/- ([\d.]+)px/.exec(getComputedStyle(one).backgroundSize)[1]) / 2;
        const all = [...document.querySelectorAll('.cb-piece-img')];
        const pieces = all.map((p) => { const r = p.getBoundingClientRect(); return [r.left, r.top, r.width]; });
        const codes = all.map((p) => [...p.classList].find((c) => /^[wb][KQRBNP]$/.test(c)));
        return { board: [b.left, b.top, b.width], inset, pieces, codes };
      });
      const picture = Math.round((geo.board[2] / 8 - 2 * geo.inset) * dpr);
      if (v.css) await page.addStyleTag({ content: v.css(picture) });
      if (v.after) await v.after(page);
      await page.evaluate(() => Promise.all([...document.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))));
      await page.waitForTimeout(400);
      const file = `${layout}-${dpr}x-${name}.png`;
      await writeFile(join(out, file), await page.screenshot());
      meta.push({ layout: Number(layout), dpr, variant: name, file, picture, ...geo });
      console.log(file, picture, geo.board.join(','));
      await ctx.close();
    }
    // The white knight on c3 lifted: under a finger on the phone layout, under the mouse on
    // the wide one; "lift-before" puts back the will-change the dragged piece had before #349.
    for (const name of ['lift-before', 'lift-after']) {
      const ctx = await browser.newContext({ ...opts, deviceScaleFactor: dpr });
      await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
      const page = await ctx.newPage();
      await page.goto(`${server.url}board.html?fen=${encodeURIComponent(FEN)}&motion=reduce`);
      await page.evaluate(() => document.fonts.ready);
      if (name === 'lift-before') await page.addStyleTag({ content: '.cb-piece.is-dragging{will-change:transform}' });
      const [bx, by, bw] = await page.evaluate(() => { const r = document.querySelector('#board').getBoundingClientRect(); return [r.left, r.top, r.width]; });
      const sq = bw / 8;
      const [cx, cy] = [bx + 2.5 * sq, by + 5.5 * sq];
      if (opts.hasTouch) {
        const cdp = await ctx.newCDPSession(page);
        const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y }] });
        await touch('touchStart', cx, cy);
        for (let i = 1; i <= 10; i++) await touch('touchMove', cx + sq * 0.06 * i, cy - sq * 0.24 * i);
      } else {
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + sq * 0.6, cy - sq * 2.4, { steps: 10 });
      }
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => { const q = document.querySelector('.cb-piece.is-dragging').getBoundingClientRect(); return { x: q.left, y: q.top, width: q.width, height: q.height }; });
      const file = `${layout}-${dpr}x-${name}.png`;
      await writeFile(join(out, file), await page.screenshot({ clip: r }));
      meta.push({ layout: Number(layout), dpr, variant: name, file, lifted: true });
      console.log(file);
      await ctx.close();
    }
  }
}
await writeFile(join(out, 'meta.json'), JSON.stringify(meta, null, 1));
await browser.close();
server.close();
