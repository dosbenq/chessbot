// Screenshots of the plan page, light and dark, at 1920, 1280 and 390 px wide, at device
// scale 1, into site/plan-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/plan/test/shots.mjs [filter]
//
// "" is a fresh plan on the sample report; "-started" has the gap steps finished (the next exercise is a lesson);
// "-soon" has two course modules missing; "-more" has the re-scan, pace and ticks section open; "-own-replan"
// is a player's own games, with the re-plan note; "-fold" is only what shows without scrolling.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedResults } from './fixture.mjs';
import { RESULTS_KEY } from '../stored.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'plan-shots');

const DEVICES = {
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};
// Stand-ins for the three course summaries, which are built separately.
const stubModule = (stage, n) => `export function courseSummary() { return { stage: '${stage}', title: 'Your ${stage}', headline: 'Sample steps for ${stage}', steps: [${Array.from({ length: n }, (_, i) => `{ id: 's${i + 1}', title: 'Sample ${stage} step ${i + 1}', why: 'A sample reason for this step.', href: '${stage}.html#s${i + 1}', minutes: 10, priority: ${i + 1} }`).join(', ')}] }; }`;
const lost = () => { const r = storedResults(); for (const i of [0, 1, 2]) r.games[i].headers.Result = '0-1'; return JSON.stringify(r); };
const stored = (done, extra = {}) => JSON.stringify({ v: 2, pace: { perWeek: 5, minutes: 25 }, done, snapshot: null, note: null, ...extra });
const GAPS = ['hung_piece', 'missed_tactic', 'threw_away_win'].flatMap((g) => [1, 2, 3, 4].map((n) => `gaps:${g}-${n}`));
const SAMPLE_KEY = 'gf-path-chesscom-sample_player';
const OWN_KEY = 'gf-path-chesscom-hana_chess';

// name suffix -> {stubs: which courses exist, results: stored results text or null, key, store, view}
const STATES = {
  '': { stubs: { openings: 3, middlegame: 3, endgames: 2 }, results: null, key: SAMPLE_KEY, store: stored([]) },
  '-started': { stubs: { openings: 3, middlegame: 3, endgames: 2 }, results: null, key: SAMPLE_KEY, store: stored(GAPS) },
  '-soon': { stubs: { openings: 3 }, results: null, key: SAMPLE_KEY, store: stored(GAPS.slice(0, 3)) },
  '-more': { stubs: { openings: 3, middlegame: 3, endgames: 2 }, results: null, key: SAMPLE_KEY, store: stored(GAPS.slice(0, 5)), more: true },
  '-fold': { stubs: { openings: 3, middlegame: 3, endgames: 2 }, results: null, key: SAMPLE_KEY, store: stored([]), fold: true },
  '-own-replan': { stubs: { openings: 3, middlegame: 3, endgames: 2 }, results: lost(), key: OWN_KEY, store: stored(GAPS.slice(0, 4), { snapshot: { savedAt: '2026-12-10T00:00:00Z', games: 2 } }) },
};
const only = process.argv.slice(2);

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch();
for (const [suffix, st] of Object.entries(STATES)) {
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const name = `plan-${theme}-${device}${suffix}`;
      if (only.length && !only.some((o) => name.includes(o))) continue;
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      await ctx.route(/\/js\/(openings|middlegame|endgames)\/summary\.js$/, (route) => {
        const stage = /js\/(\w+)\/summary/.exec(route.request().url())[1];
        return st.stubs[stage]
          ? route.fulfill({ contentType: 'text/javascript', body: stubModule(stage, st.stubs[stage]) })
          : route.fulfill({ status: 404, body: 'not found' });
      });
      const page = await ctx.newPage();
      const problems = [];
      page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/404/.test(m.text())) problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      await page.addInitScript(([rk, rv, k, v]) => { try { if (localStorage.getItem(k) !== null || localStorage.getItem('__seeded')) return; localStorage.setItem('__seeded', '1'); if (rv) localStorage.setItem(rk, rv); localStorage.setItem(k, v); } catch {} }, [RESULTS_KEY, st.results, st.key, st.store]);
      await page.goto(`${server.url}plan.html?theme=${theme}`);
      await page.waitForSelector('.pstep');
      if (st.more) await page.locator('.more-head').click();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      const file = join(OUT, `${name}.png`);
      await page.screenshot({ path: file, fullPage: !st.fold });
      console.log(file.slice(SITE.length + 1), problems.length ? problems : '');
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
