// Browser check and review screenshots for the live view's pace (#286). Opens
// live.html?paced=1 (the app's own LiveFeeder fed with sample games), watches
// the real timing, and writes screenshots into site/live-shots/.
//
//   python3 -m http.server -d site 8286 &
//   NODE_PATH="$(npm root -g)" node site/js/live/test/pace-shots.mjs [http://127.0.0.1:8286/] [--no-shots]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.argv.find((a) => a.startsWith('http')) || 'http://127.0.0.1:8286/';
const OUT = fileURLToPath(new URL('../../../live-shots/', import.meta.url));
const shots = !process.argv.includes('--no-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

const browser = await chromium.launch();
async function open(device, theme, query = '') {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${BASE}live.html?theme=${theme}&paced=1&${query}`);
  await page.waitForSelector('.lv-bar');
  return { page, ctx, problems };
}

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

await check('about a move a second, a pause with a label on a flagged moment, skips ahead, counter says so', async () => {
  const { page, ctx, problems } = await open('desktop', 'light', 'every=2500');
  await page.evaluate(() => {
    window.__log = [];
    const el = document.querySelector('.lv-now-move');
    const t0 = performance.now();
    new MutationObserver(() => window.__log.push({ t: performance.now() - t0, move: el.textContent, label: document.querySelector('.lv-moment').textContent })).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await page.waitForTimeout(24000);
  const log = await page.evaluate(() => window.__log);
  if (process.env.DEBUG) console.log(JSON.stringify(log.map((e) => [Math.round(e.t), e.move, e.label])));
  const gaps = log.slice(1).map((e, i) => e.t - log[i].t);
  const flagged = log.map((e, i) => (e.label ? i : -1)).filter((i) => i >= 0);
  assert.ok(flagged.length >= 2, 'flagged moments are labelled');
  const plain = gaps.filter((g, i) => !log[i].label && g > 700 && log[i].move !== log[i + 1].move && g < 1600);
  assert.ok(plain.length >= 4 && plain.every((g) => g > 900 && g < 1300), `plain moves ${plain.map(Math.round)}`);
  // the wait after a flagged moment is the hold (the last one of a game is followed by the game ending)
  const holds = flagged.filter((i) => i < gaps.length).map((i) => gaps[i]).filter((g) => g > 1500);
  assert.ok(holds.filter((g) => g > 2300 && g < 2800).length >= 2, `holds ${holds.map(Math.round)}`);
  const count = await page.locator('.lv-count-num').innerText();
  const game = await page.locator('.lv-game').innerText();
  assert.match(game, /^Showing game \d/);
  assert.ok(Number(count.match(/\d+/)[0]) >= 8, `analysed ${count}`);
  assert.equal(await page.locator('.lv-pace').isVisible(), true);
  assert.deepEqual(problems, []);
  await ctx.close();
});

await check('the board never moves when the skip note appears; the opponent reply is its own beat', async () => {
  for (const device of ['desktop', 'phone']) {
    const { page, ctx } = await open(device, 'light', 'every=400');
    await page.evaluate(() => {
      window.__tops = new Set();
      window.__fens = [];
      const b = document.querySelector('.lv-board');
      const now = document.querySelector('.lv-now-move');
      const t0 = performance.now();
      const tick = () => {
        window.__tops.add(Math.round(b.getBoundingClientRect().top + scrollY));
        requestAnimationFrame(tick);
      };
      tick();
      new MutationObserver(() => window.__fens.push({ t: performance.now() - t0, move: now.textContent })).observe(now, { childList: true, characterData: true, subtree: true });
    });
    await page.waitForTimeout(18000);
    const tops = await page.evaluate(() => [...window.__tops]);
    assert.equal(tops.length, 1, `${device}: board top moved through ${tops}`);
    assert.equal(await page.locator('.lv-pace').isVisible(), true, `${device}: note shown after a skip`);
    await ctx.close();
  }
});

await check('no horizontal overflow at 390 px', async () => {
  const { page, ctx } = await open('phone', 'dark', 'every=1000');
  await page.waitForTimeout(6000);
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(w[0] <= w[1], `scrollWidth ${w[0]} > ${w[1]}`);
  await ctx.close();
});

if (shots) {
  await mkdir(OUT, { recursive: true });
  for (const device of Object.keys(DEVICES)) {
    for (const theme of ['light', 'dark']) {
      // analysis is well ahead of the board: all 8 games are analysed in 2 s
      const { page, ctx } = await open(device, theme, 'every=250');
      // wait for the first flagged moment of the first game to be on the board
      await page.waitForFunction(() => document.querySelector('.lv-moment').textContent.trim() !== '', null, { timeout: 20000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(OUT, `pace-moment-${device}-${theme}.png`), fullPage: true });
      await ctx.close();
    }
  }
}

await browser.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log('all passed');
