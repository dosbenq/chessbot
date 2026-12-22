// The layout matrix of #331: every board page at five window sizes, light and dark, into
// site/layout-shots/. For review only. Also prints, for each picture, the board's side, the
// space the page leaves empty to the left and right of its content, and whether anything
// overflows sideways, so a regression shows in the log as well as in the pictures.
//
//   NODE_PATH="$(npm root -g)" node site/js/app/test/layout-shots.mjs [filter ...]
//
// A filter keeps the pictures whose name contains it (for example `analysis` or `390`).
// Stored results come from the plan fixture (made-up games); nothing is fetched from a
// chess site.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from './server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';
import { stubNetwork, FIXTURE_USER } from './real-helpers.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'layout-shots');

const SIZES = {
  1280: { viewport: { width: 1280, height: 800 } },
  1440: { viewport: { width: 1440, height: 900 } },
  1920: { viewport: { width: 1920, height: 1080 } },
  2560: { viewport: { width: 2560, height: 1440 } },
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

// name -> {path, ready: selector that shows the page is drawn, results: store results?}
const PAGES = {
  analysis: { path: 'analysis.html', ready: '.cb-board' },
  board: { path: 'board.html', ready: '.cb-board' },
  openings: { path: 'openings.html', ready: '.op-name-h', results: true },
  lessons: { path: 'lessons.html', ready: '.ls-card' },
  'lessons-lesson': { path: 'lessons.html', ready: '.ls-card [data-open]', open: '.ls-card [data-open]' },
  middlegame: { path: 'middlegame.html', ready: '.mg-theme', results: true },
  endgames: { path: 'endgames.html', ready: '.cb-board, .eg-card' },
  report: { path: 'report.html?open=none', ready: '.gap .pos .cb-board' },
  plan: { path: 'plan.html', ready: '.pstep' },
  'plan-own': { path: 'plan.html', ready: '.pstep', results: true },
  home: { path: 'index.html', ready: '.picture .cb-board' },
  live: { path: 'live.html?pause=1', ready: '.lv-bar' },
  // The start page once the first games are checked: a run on a stubbed chess.com account.
  'home-live': {
    path: 'index.html?livepace=0.25', ready: '#username', stub: true,
    async prepare(page) {
      await page.waitForFunction(() => document.querySelector('#depth').dataset.status !== 'measuring', null, { timeout: 60000 });
      await page.fill('#username', FIXTURE_USER);
      await page.check('#depth input[value="quick"]', { force: true });
      await page.press('#username', 'Enter');
      await page.waitForFunction(() => document.body.dataset.live === 'on', null, { timeout: 120000 });
      await page.waitForTimeout(2500);
    },
  },
};

const only = process.argv.slice(2);
await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
const results = JSON.stringify(storedResults());

for (const [name, pg] of Object.entries(PAGES)) {
  for (const theme of ['light', 'dark']) {
    for (const [size, opts] of Object.entries(SIZES)) {
      const file = `${name}-${size}-${theme}`;
      if (only.length && !only.some((o) => file.includes(o))) continue;
      const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 1, colorScheme: theme });
      if (pg.stub) await stubNetwork(ctx, {});
      else await ctx.route(/chess\.com|lichess\.org/, (route) => route.abort());
      if (pg.results) await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch {} }, results);
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      const sep = pg.path.includes('?') ? '&' : '?';
      await page.goto(`${server.url}${pg.path}${sep}theme=${theme}&motion=reduce`);
      try {
        await page.waitForSelector(pg.ready, { timeout: 15000 });
        if (pg.prepare) await pg.prepare(page);
        if (pg.open) { await page.click(pg.open); await page.waitForSelector('.cb-board', { timeout: 15000 }); }
      } catch (e) { problems.push(`not ready: ${e.message.split('\n')[0]}`); }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(900);
      const m = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const boards = [...document.querySelectorAll('.cb-board')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
        const big = boards.sort((a, b) => b.width - a.width)[0];
        const main = document.querySelector('main');
        let left = vw; let right = 0;
        for (const el of main ? main.querySelectorAll('*') : []) {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2 || r.width >= vw - 1) continue;
          left = Math.min(left, r.left); right = Math.max(right, r.right);
        }
        return {
          board: big ? Math.round(big.width) : 0,
          boardBottom: big ? Math.round(big.bottom) : 0,
          margins: [Math.round(left), Math.round(vw - right)],
          overflow: document.documentElement.scrollWidth > vw + 1,
        };
      });
      await page.screenshot({ path: join(OUT, `${file}.png`) });
      console.log(`${file.padEnd(32)} board ${String(m.board).padStart(4)} (bottom ${m.boardBottom})  margins ${m.margins.join('/')}${m.overflow ? '  OVERFLOW' : ''}${problems.length ? `  ${problems.join(' | ')}` : ''}`);
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
