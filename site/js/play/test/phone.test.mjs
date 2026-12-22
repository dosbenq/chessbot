// GF-7 (#361): on a 390 x 844 phone, Play it out and Find the move cover no control and no text,
// at any scroll position, and Play it out starts from the player's own mistake when results are
// stored. Needs Playwright (skipped otherwise); the engine is not needed.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/play/test/phone.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults, storedText } from '../../plan/test/fixture.mjs';
import { ownMistake, SAMPLE_FEN } from '../logic.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed';

let server;
let browser;
before(async () => { if (!chromium) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function open(path, stored) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  if (stored) await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch { /* blocked */ } }, stored);
  const page = await ctx.newPage();
  await page.goto(`${server.url}${path}`);
  await page.waitForSelector('.gc-fab', { state: 'attached' });
  await page.waitForTimeout(1500);
  return { ctx, page };
}

/** Scroll the whole page; at each stop, name every control or line of text that something else lies over. */
const covered = (page) => page.evaluate(async () => {
  const found = new Set();
  const CONTROLS = 'a[href], button, select, input, summary';
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !el.closest('.sr-only, .skip, .cb-board, [inert]');
  const rects = () => {
    const out = [];
    for (const el of document.querySelectorAll(CONTROLS)) if (shown(el)) out.push([el, el.getBoundingClientRect()]);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || el.closest('script, style, option') || !shown(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) out.push([el, r]);
    }
    return out;
  };
  const max = document.documentElement.scrollHeight - innerHeight;
  for (let y = 0; ; y = Math.min(max, y + 40)) {
    scrollTo({ top: y, behavior: 'instant' });
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
    for (const [el, r] of rects()) {
      if (r.width < 4 || r.height < 4) continue;
      for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.3], [0.85, 0.3], [0.15, 0.7], [0.85, 0.7]]) {
        const x = r.left + r.width * fx;
        const py = r.top + r.height * fy;
        if (x < 0 || x >= innerWidth || py < 0 || py >= innerHeight) continue;
        const top = document.elementFromPoint(x, py);
        if (top && top !== el && !el.contains(top) && !top.contains(el) && top.closest('button, a, .gc-fab')) {
          found.add(`${top.className || top.tagName} over "${el.textContent.trim().slice(0, 30) || el.id}" at scroll ${y}`);
        }
      }
    }
    if (y >= max) break;
  }
  return [...found];
});

for (const path of ['play.html', 'replay.html']) {
  test(`${path} at 390x844: nothing is covered, and Guide me is within reach`, { skip }, async () => {
    const { ctx, page } = await open(path, storedText());
    assert.deepEqual(await covered(page), []);
    if (path === 'replay.html') { // the question, where the coach has something to say
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await page.click('#t-skip');
      await page.waitForSelector('.rp-hints', { timeout: 60000 });
      assert.deepEqual(await covered(page), []);
    }
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.gc-fab, .gc-ask')].some((b) => {
      const r = b.getBoundingClientRect();
      return b.checkVisibility({ visibilityProperty: true }) && r.top >= 0 && r.bottom <= innerHeight;
    })), 'a Guide me button is on the first screen');
    assert.equal(await page.locator('.rp-keys:visible, .gc-kbd:visible').count(), 0, 'no keyboard hints on touch');
    await ctx.close();
  });
}

test('play.html opened from the menu: your own mistake, else the sample', { skip }, async () => {
  const own = ownMistake(storedResults());
  for (const [stored, fen] of [[storedText(), own.fen], [null, SAMPLE_FEN]]) {
    const { ctx, page } = await open('play.html', stored);
    assert.equal(await page.textContent('h1'), 'Play it out');
    assert.equal((await page.textContent('#goal-note')).includes('Sample position.'), !stored);
    const squares = await page.evaluate(async (f) => {
      const { Chess } = await import('/vendor/chess.js/chess.js');
      return new Chess(f).board().flat().filter(Boolean).length;
    }, fen);
    assert.equal(await page.locator('#board .cb-piece:not(.cb-ghost)').count(), squares);
    if (stored) assert.ok((await page.textContent('#goal-note')).includes(own.note));
    await ctx.close();
  }
});
