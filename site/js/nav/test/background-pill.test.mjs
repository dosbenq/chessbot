// The background pill must not push the header off a phone screen (CB-34, #245; review of #250).
//   NODE_PATH="$(npm root -g)" node --test site/js/nav/test/background-pill.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

const SAVED_AT = '2026-12-17T10:00:00.000Z';
const results = {
  version: 1, savedAt: SAVED_AT,
  report: { player: { username: 'u', site: 'chesscom', rating: null, band: 1450, nextBand: 1600 }, games: { analysed: 174, from: '', to: '' }, engine: { nodes: 20000, threshold: 0.15 }, gaps: {}, norms: {}, normsSample: true, positions: [] },
  games: Array.from({ length: 174 }, (_, i) => ({ index: i, headers: { White: 'u', Black: 'x', Result: '1-0', Date: '', Link: '' }, color: 'white', pgn: `1. e4 e5 ${i}`, records: [] })),
};
const base = { version: 1, site: 'chesscom', username: 'u', stamp: SAVED_AT };
const STATES = {
  done: { job: { ...base, finished: true, added: 120, shown: false, queue: [], done: 120, total: 120 }, paused: false },
  paused: { job: { ...base, finished: false, added: 3, queue: ['x'], done: 140, total: 186 }, paused: true },
  running: { job: { ...base, finished: false, added: 3, queue: ['x'], done: 140, total: 186 }, paused: false },
};

for (const [name, state] of Object.entries(STATES)) {
  for (const width of [390, 360]) {
    test(`header fits ${width}px wide with the pill ${name}, and Menu stays on screen`, { skip }, async () => {
      const ctx = await browser.newContext({ viewport: { width, height: 400 } });
      await ctx.route(/chess\.com|lichess/, (r) => r.abort());
      await ctx.addInitScript(([r, j, p]) => {
        localStorage.setItem('gapfinder.results.v1', r);
        localStorage.setItem('gapfinder.background.v1', j);
        if (p) localStorage.setItem('gapfinder.background.paused', '1');
      }, [JSON.stringify(results), JSON.stringify(state.job), state.paused]);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${server.url}report.html`);
      await page.waitForSelector('.bg-pill:not([hidden])');
      const m = await page.evaluate(() => {
        const toggle = document.querySelector('.nav-toggle').getBoundingClientRect();
        return { scroll: document.documentElement.scrollWidth, inner: innerWidth, right: toggle.right, left: toggle.left };
      });
      assert.ok(m.scroll <= m.inner, `page scrolls sideways: ${m.scroll} > ${m.inner}`);
      assert.ok(m.right <= m.inner + 0.5 && m.left >= 0, `Menu is off screen: ${m.left}..${m.right} of ${m.inner}`);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
}
