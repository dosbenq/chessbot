// Screenshots of the practice pages on stored results and on the sample
// fallback, light and dark, desktop and phone (#232). For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/plan/test/real-shots.mjs
//
// Files: site/{plan,replay,puzzles}-shots/<page>-<state>-<theme>-<device>.png

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedText } from './fixture.mjs';
import { RESULTS_KEY } from '../stored.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
// [folder, page file, state name, url, stored text (null: nothing stored)]
const SHOTS = [
  ['plan', 'plan', 'real', 'plan.html?start=2026-12-17', storedText()],
  ['plan', 'plan', 'real-anchor', 'plan.html?start=2026-12-17#missed_tactic', storedText()],
  ['plan', 'plan', 'sample', 'plan.html?start=2026-12-17', null],
  ['plan', 'plan', 'corrupt', 'plan.html?start=2026-12-17', '{broken'],
  ['replay', 'replay', 'real', 'replay.html?gap=hung_piece&game=2&ply=22', storedText()],
  ['replay', 'replay', 'real-start', 'replay.html?game=0', storedText()],
  ['replay', 'replay', 'sample', 'replay.html?game=sample-3&gap=hung_piece&ply=22', null],
  ['puzzles', 'puzzles', 'real', 'puzzles.html?gap=missed_tactic&source=own', storedText()],
  ['puzzles', 'puzzles', 'sample', 'puzzles.html?gap=hung_piece&source=own', null],
];
const only = process.argv[2];

const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
for (const [dir, name, state, path, text] of SHOTS) {
  if (only && !`${dir}-${state}`.includes(only)) continue;
  await mkdir(join(SITE, `${dir}-shots`), { recursive: true });
  for (const theme of ['light', 'dark']) {
    for (const [device, opts] of Object.entries(DEVICES)) {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      if (text !== null) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [RESULTS_KEY, text]);
      const page = await ctx.newPage();
      const problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      const [base, hash] = path.split('#');
      await page.goto(`${server.url}${base}${base.includes('?') ? '&' : '?'}theme=${theme}${hash ? `#${hash}` : ''}`);
      await page.waitForSelector(dir === 'plan' ? '.sess' : dir === 'replay' ? '#panel h2' : '.pz-count');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(SITE, `${dir}-shots`, `${name}-${state}-${theme}-${device}.png`), fullPage: !path.includes('#') });
      if (problems.length) console.error(`${dir} ${state} ${theme} ${device}:`, problems);
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
