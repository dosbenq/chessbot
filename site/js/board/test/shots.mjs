// Screenshots of the crisper board (#338) into site/board-shots/, for review only, and a
// pixel check that no coordinate touches a piece.
//
//   NODE_PATH="$(npm root -g)" node site/js/board/test/shots.mjs
//
// Pictures at device pixel ratio 2 (and the thumbnails at 1 as well), 390 and 1440 px wide,
// light and dark. Stored results come from the plan fixture; nothing is fetched from a chess site.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'board-shots');
const SETS = ['cburnett', 'chessnut', 'merida', 'fantasy', 'spatial', 'studio'];
const SIZES = {
  1440: { viewport: { width: 1440, height: 900 } },
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
// A middlegame with pieces on every edge: coordinates have neighbours to collide with.
const FEN = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 9';

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
const results = JSON.stringify(storedResults());
const shot = (name) => join(OUT, `${name}.png`);
let worst = 0;

async function open(size, theme, path, scale = 2, extra = {}) {
  const ctx = await browser.newContext({ ...SIZES[size], deviceScaleFactor: scale, colorScheme: theme, ...extra });
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch {} }, results);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  page error: ${e.message}`));
  await page.goto(`${server.url}${path}${path.includes('?') ? '&' : '?'}theme=${theme}&motion=reduce`);
  await page.evaluate(() => document.fonts.ready);
  return { ctx, page };
}

/** Squares as client points for the board element. */
async function squares(page, sel = '#board') {
  const r = await page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width }; }, sel);
  const S = r.w / 8;
  return { r, S, at: (sq, o = 'white') => {
    const f = sq.charCodeAt(0) - 97; const k = Number(sq[1]) - 1;
    const col = o === 'white' ? f : 7 - f; const row = o === 'white' ? 7 - k : k;
    return { x: r.x + (col + 0.5) * S, y: r.y + (row + 0.5) * S };
  } };
}

async function rightDrag(page, a, b, mods = []) {
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' });
  await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up({ button: 'right' });
  for (const m of mods) await page.keyboard.up(m);
}

/**
 * Pixels where a coordinate is within one device pixel of a piece's opaque art, over the
 * whole board: pieces alone, coordinates alone and bare squares are shot and compared.
 */
async function coordOverlap(page) {
  const clip = await page.evaluate(() => { const b = document.querySelector('#board').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; });
  const style = (css) => page.evaluate((c) => { let s = document.getElementById('probe-style'); if (!s) { s = document.createElement('style'); s.id = 'probe-style'; document.head.append(s); } s.textContent = c; }, css);
  const quiet = '.cb-hl,.cb-hints,.cb-marks{display:none!important}.cb-board{box-shadow:none!important}';
  await style(`${quiet}.cb-coord{visibility:hidden}`);
  const pieces = (await page.screenshot({ clip })).toString('base64');
  await style(`${quiet}.cb-piece{visibility:hidden}`);
  const coords = (await page.screenshot({ clip })).toString('base64');
  await style(`${quiet}.cb-piece,.cb-coord{visibility:hidden}`);
  const bare = (await page.screenshot({ clip })).toString('base64');
  await style('');
  return page.evaluate(async (imgs) => {
    const data = await Promise.all(imgs.map(async (b64) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      return { w: img.width, h: img.height, d: x.getImageData(0, 0, img.width, img.height).data };
    }));
    const [p, k, z] = data;
    const diff = (a, i) => Math.abs(a.d[i] - z.d[i]) + Math.abs(a.d[i + 1] - z.d[i + 1]) + Math.abs(a.d[i + 2] - z.d[i + 2]) > 24;
    let n = 0;
    for (let y = 1; y < z.h - 1; y++) for (let x = 1; x < z.w - 1; x++) {
      const i = (y * z.w + x) * 4;
      if (!diff(k, i)) continue;
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (diff(p, ((y + dy) * z.w + x + dx) * 4)) { n++; if (!globalThis.firstHit) globalThis.firstHit = [x / z.w * 8, y / z.h * 8].map((v) => v.toFixed(2)).join(','); break; }
      }
    }
    const at = globalThis.firstHit; globalThis.firstHit = null;
    return n ? `${n} px (first at square units ${at})` : 0;
  }, [pieces, coords, bare]);
}

for (const size of Object.keys(SIZES)) {
  for (const theme of ['light', 'dark']) {
    const { ctx, page } = await open(size, theme, `board.html?fen=${encodeURIComponent(FEN)}`);
    await page.waitForSelector('#board .cb-piece-img');
    const { at, S, r } = await squares(page);
    // A move for the last-move wash, then marks: an arrow, a knight arrow in red, a blue ring.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.click(at('c3').x, at('c3').y); await page.mouse.click(at('b5').x, at('b5').y);
    await page.waitForTimeout(300);
    await rightDrag(page, at('d4'), at('d5'));
    await rightDrag(page, at('f3'), at('e5'), ['Shift']);
    await rightDrag(page, at('c6'), at('c6'), ['Alt']);
    await page.waitForTimeout(200);
    await page.screenshot({ path: shot(`board-${size}-${theme}`) });
    // Coordinates, close up: the a1 and h1 corners.
    await page.screenshot({ path: shot(`coords-${size}-${theme}`), clip: { x: r.x, y: r.y + 6 * S, width: 8 * S, height: 2 * S } });
    // Black to move: a selected knight's hints (dots and a capture ring), then a bishop in the hand.
    await page.mouse.click(at('f6').x, at('f6').y);
    await page.waitForTimeout(150);
    await page.screenshot({ path: shot(`hints-${size}-${theme}`), clip: { x: r.x, y: r.y, width: 8 * S, height: 5 * S } });
    await page.mouse.click(at('f6').x, at('f6').y);
    await page.mouse.move(at('e7').x, at('e7').y); await page.mouse.down();
    await page.mouse.move(at('e7').x - S * 0.8, at('e7').y + S * 1.2, { steps: 5 });
    await page.screenshot({ path: shot(`drag-${size}-${theme}`), clip: { x: r.x + 2 * S, y: r.y, width: 5 * S, height: 5 * S } });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(200);
    for (const orientation of ['white', 'black']) {
      for (const set of SETS) {
        await page.evaluate(([s, o]) => { document.documentElement.setAttribute('data-pieces', s); }, [set, orientation]);
        await page.waitForTimeout(150);
        const n = await coordOverlap(page);
        worst = Math.max(worst, parseInt(n, 10) || 0);
        if (n) console.log(`  coordinates touch a piece: ${size} ${theme} ${set} ${orientation}: ${n}`);
        if (size === '1440' && theme === 'light' && orientation === 'white') {
          await page.screenshot({ path: shot(`set-${set}`), clip: { x: r.x, y: r.y + 4 * S, width: 8 * S, height: 4 * S } });
        }
      }
      await page.evaluate(() => document.querySelector('#flip')?.click());
      await page.waitForTimeout(150);
    }
    console.log(`board ${size} ${theme}: side ${Math.round(8 * S)} px, coordinate ${await page.evaluate(() => { const c = document.querySelector('.cb-coord'); return `${getComputedStyle(c).fontSize} in a ${(document.querySelector('#board').getBoundingClientRect().width / 8).toFixed(1)} px square`; })}`);
    await ctx.close();
  }
}

// Thumbnails: the review page's game list and fork thumbnails, and a 96 px thumbnail at 1x and 2x.
for (const size of Object.keys(SIZES)) {
  for (const theme of ['light', 'dark']) {
    const { ctx, page } = await open(size, theme, 'review.html');
    try { await page.waitForSelector('.rv-thumb .mb', { timeout: 10000 }); } catch { console.log('  no review thumbnails'); }
    await page.waitForTimeout(600);
    await page.screenshot({ path: shot(`review-list-${size}-${theme}`) });
    await ctx.close();
  }
}
for (const scale of [1, 2]) {
  for (const theme of ['light', 'dark']) {
    const { ctx, page } = await open('1440', theme, 'board.html', scale);
    await page.waitForSelector('#board .cb-piece-img');
    await page.evaluate(async () => {
      const { miniBoard } = await import('./js/review/miniboard.js');
      const wrap = document.createElement('div');
      wrap.id = 'thumbs';
      wrap.style.cssText = 'position:fixed;left:16px;top:16px;z-index:999;display:flex;gap:16px;padding:16px;background:var(--surface)';
      const cases = [
        ['rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', { marks: ['g1', 'f3'] }],
        ['r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', { arrow: { from: 'h5', to: 'f7' } }],
        ['r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R2QKB1R w KQ - 0 9', { orientation: 'black', arrow: { from: 'f6', to: 'e4' }, marks: ['f8', 'g8'] }],
      ];
      for (const [fen, o] of cases) {
        const box = document.createElement('span');
        box.style.cssText = 'display:block;width:96px';
        box.innerHTML = miniBoard(fen, { set: 'cburnett', ...o });
        wrap.append(box);
      }
      document.body.append(wrap);
    });
    await page.waitForTimeout(400);
    await page.locator('#thumbs').screenshot({ path: shot(`thumbs-96px-${scale}x-${theme}`) });
    await ctx.close();
  }
}

console.log(worst ? `coordinates touch pieces (worst ${worst} px)` : 'no coordinate touches a piece in any set, size, theme or orientation');
await browser.close();
server.close();
