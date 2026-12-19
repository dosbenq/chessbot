// One header on every page (#337): at 1440 px the mark, the first section and the right-hand buttons sit at
// the same place on every page, the row is --header-h tall, and the page font is Inter.
//   NODE_PATH="$(npm root -g)" node --test site/js/nav/test/header.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';

const PAGES = ['index', 'report', 'plan', 'lessons', 'replay', 'puzzles', 'play', 'openings', 'middlegame', 'endgames',
  'review', 'analysis', 'board', 'live', 'styleguide'];

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* no browser here */ }
const skip = chromium ? false : 'playwright is not installed';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function measure(width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  const p = await ctx.newPage();
  const rows = {};
  for (const name of PAGES) {
    await p.goto(`${server.url}${name}.html`);
    await p.waitForSelector('.top .brand');
    await p.evaluate(() => document.fonts.ready);
    rows[name] = await p.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.top .nav-actions button')].map((b) => b.getBoundingClientRect());
      return {
        brand: r('.top .brand').left,
        link: matchMedia('(min-width: 860px)').matches ? Math.round(r('.top .nav-link').left) : null,
        right: Math.round(buttons.at(-1).right),
        height: r('.top').height,
        headerH: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')),
        font: getComputedStyle(document.body).fontFamily.split(',')[0].replace(/"/g, ''),
        icons: [...document.querySelectorAll('.top .nav-icon')].every((b) => b.getAttribute('aria-label') && b.dataset.tip),
      };
    });
  }
  await ctx.close();
  return rows;
}

for (const width of [1440, 390]) {
  test(`the header is the same on every page at ${width} px`, { skip, timeout: 120000 }, async () => {
    const rows = await measure(width);
    const ref = rows.index;
    for (const [name, r] of Object.entries(rows)) {
      assert.ok(Math.abs(r.brand - ref.brand) <= 1, `${name}: mark at ${r.brand}, start page ${ref.brand}`);
      assert.equal(r.link, ref.link, `${name}: first section`);
      assert.equal(r.right, ref.right, `${name}: right-hand buttons`);
      assert.equal(r.height, r.headerH, `${name}: the row is --header-h tall`);
      assert.equal(r.font, 'Inter', `${name}: Inter`);
      assert.ok(r.icons, `${name}: header icon buttons have a label and a tooltip`);
    }
  });
}
