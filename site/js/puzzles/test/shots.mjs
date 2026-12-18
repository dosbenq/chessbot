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
import { Chess } from '../../../vendor/chess.js/chess.js';

const KEY = 'gapfinder.results.v1';
const withRating = (rating) => { const r = storedResults(); r.report.player.rating = rating; return r; };

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'puzzles-shots');

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

// The evaluation bar and free play (#318) need the engine: sh scripts/fetch_stockfish.sh
async function click(page, sq) {
  const black = (await page.locator('#turn-chip').getAttribute('data-side')) === 'black';
  const box = await page.locator('#board').boundingBox();
  const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
  const col = black ? 7 - f : f, row = black ? r : 7 - r;
  await page.mouse.click(box.x + ((col + 0.5) * box.width) / 8, box.y + ((row + 0.5) * box.height) / 8);
}
const number = (page) => page.waitForFunction(() => document.querySelector('.pz-bar-label').textContent.trim() !== '' && !document.querySelector('#bar').classList.contains('is-idle'));
const fenNow = async (page) => decodeURIComponent((await page.locator('#link-analyse').getAttribute('href')).split('fen=')[1]);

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
  // The bar after the first guess: a wrong move (still on the board while the bar says why), a right one, and free play afterwards.
  '-bar-wrong': {
    query: 'gap=king_safety&source=lichess&band=850',
    act: async (page) => { await click(page, 'a7'); await click(page, 'a6'); await number(page); },
  },
  '-bar-right': {
    query: 'gap=king_safety&source=lichess&band=1250',
    act: async (page) => { await click(page, 'c4'); await click(page, 'f7'); await number(page); await page.waitForTimeout(900); },
  },
  '-free': {
    query: 'gap=hung_piece&source=lichess&band=800',
    act: async (page) => {
      await page.click('#btn-show');
      await page.waitForSelector('#free:not([hidden])');
      const chess = new Chess(await fenNow(page));
      for (let i = 0; i < 3; i += 1) {
        const m = chess.moves({ verbose: true }).find((x) => !x.promotion && !x.captured) ?? chess.moves({ verbose: true })[0];
        await click(page, m.from); await click(page, m.to);
        chess.move(m.san);
        await page.waitForFunction((n) => document.querySelectorAll('#free-line .pz-mv').length === n, i + 1);
      }
      await page.click('#free-back');
      await number(page);
      await page.waitForTimeout(600);
    },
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
