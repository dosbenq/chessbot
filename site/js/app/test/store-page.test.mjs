// The site's database in a real browser (#370): what was in localStorage moves over and shows, a save is safe the moment it
// is reported, and a browser without a working database behaves as before. Needs Playwright (skipped otherwise); runs in
// WebKit and Firefox too where they are installed.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/store-page.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { serve } from './server.mjs';
import { fixture, KEY } from '../../report/test/fixture.mjs';
import { CACHE_PREFIX } from '../../review/analyse.js';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = null; }
const has = (name) => { try { return existsSync(playwright[name].executablePath()); } catch { return false; } };
const engines = playwright ? ['chromium', 'webkit', 'firefox'].filter(has) : [];
let server;
const browsers = {};
before(async () => { if (!engines.length) return; server = await serve(); for (const n of engines) browsers[n] = await playwright[n].launch(); });
after(async () => { for (const b of Object.values(browsers)) await b.close(); server?.close(); });

const mine = () => { const r = fixture(); r.report.player.site = 'pgn'; return r; }; // so that no page asks Lichess for more games
const text = JSON.stringify(mine());
/** Everything the site keeps: {local: names in localStorage, all: [[key, length]]}. */
const kept = (page) => page.evaluate(async () => {
  const { browser } = await import(new URL('js/app/store.js', location.href).href);
  await browser.settled();
  await browser.moved();
  return { local: Object.keys(localStorage), all: Object.fromEntries([...await browser.all()].map(([k, v]) => [k, v.length])) };
});
const real = (page) => page.waitForSelector('html[data-results=real] .gap');

/** A context whose localStorage holds ``entries``, put there once. ``script`` runs before every page's own code. */
async function visitor(name, entries, script) {
  const ctx = await browsers[name].newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
  await page.goto(`${server.url}css/tokens.css`);
  await page.evaluate((items) => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); }, entries);
  if (script) await ctx.addInitScript(script);
  return { ctx, page };
}

if (!engines.length) test('the database in a browser', { skip: 'Playwright is not installed' }, () => {});

for (const name of engines) {
  test(`${name}: an analysis from before the move shows at once, moves, and shows on every page after that`, async () => {
    const { ctx, page } = await visitor(name, { [KEY]: text, 'gf-theme': 'dark' });
    await page.goto(`${server.url}report.html`);
    await real(page);
    const now = await kept(page);
    assert.equal(now.local.includes(KEY), false);
    assert.equal(now.all[KEY], text.length);
    assert.equal(now.all['gf-theme'], 4);
    await page.reload();
    await real(page);
    for (const [url, sign] of [['plan.html', /knight_errant/], ['replay.html', /From your games/], ['openings.html', /knight_errant/], ['endgames.html', /knight_errant/], ['middlegame.html', /knight_errant/], ['review.html', /knight_errant/]]) {
      await page.goto(server.url + url);
      await page.waitForFunction((s) => new RegExp(s).test(document.body.textContent), sign.source, { timeout: 15000 });
    }
    await page.hover('.nav-menu-btn');
    await page.waitForFunction(() => /practise|plan\.html#/i.test(document.querySelector('.nav-lead').href));
    assert.deepEqual(page.problems, []);
    await ctx.close();
  });

  test(`${name}: leaving the page the moment a save is reported loses nothing, at 200 games of full size`, async () => {
    const { ctx, page } = await visitor(name, {});
    await page.goto(`${server.url}privacy.html`);
    const big = mine();
    const pad = 'x'.repeat(24000);
    big.games = Array.from({ length: 200 }, (_, index) => ({ ...big.games[index % 64], index, pgn: `1. e4 e5 {${pad}} *` }));
    big.report.games.analysed = 200;
    await page.evaluate(async (results) => {
      const { saveResultsSoon } = await import(new URL('js/app/results.js', location.href).href);
      window.saved = await saveResultsSoon(results);
      sessionStorage.setItem('saved', JSON.stringify(window.saved));
      location.href = 'report.html';
    }, big).catch(() => {}); // the page is gone
    await page.waitForURL(/report\.html/);
    await real(page);
    assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem('saved'))), { ok: true, level: 0, games: 200 });
    assert.equal((await kept(page)).all[KEY], JSON.stringify(big).length);
    await ctx.close();
  });

  for (const [what, script] of [
    ['no database', () => { Object.defineProperty(window, 'indexedDB', { get: () => undefined }); }],
    ['a refused database', () => { Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('no', 'SecurityError'); } }); }],
    ['a database that never answers', () => { IDBFactory.prototype.open = () => ({}); }],
  ]) {
    test(`${name}: ${what}: the pages show the analysis in localStorage`, async () => {
      const { ctx, page } = await visitor(name, { [KEY]: text }, script);
      for (const url of ['report.html', 'replay.html']) {
        await page.goto(server.url + url);
        await page.waitForFunction(() => /knight_errant|From your games/.test(document.body.textContent), null, { timeout: 15000 });
      }
      assert.ok(await page.evaluate((k) => localStorage.getItem(k), KEY));
      assert.deepEqual(page.problems, []);
      await ctx.close();
    });
  }

  test(`${name}: a backup is taken and put back from the Settings panel, with the database's part`, async () => {
    const review = `${CACHE_PREFIX}0`;
    const { ctx, page } = await visitor(name, { [KEY]: text, [review]: JSON.stringify({ v: 3, moves: 'e2e4', positions: [null, null], grades: [null] }), 'gf-puzzle-best': '7' });
    await page.goto(`${server.url}report.html`);
    await real(page);
    await kept(page);
    await page.click('.nav-settings');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download my data' }).click()]);
    const file = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(file.keys[KEY], text);
    assert.ok(file.keys[review]);
    await ctx.close();

    const there = await visitor(name, { 'gf-puzzle-best': '2', 'gf-puzzle-streak': '3' });
    await there.page.goto(`${server.url}report.html`);
    await there.page.waitForSelector('.gap');
    await there.page.click('.nav-settings');
    await there.page.setInputFiles('.st-data input[type=file]', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await there.page.getByText('Your report: 64 games for knight_errant').waitFor();
    await there.page.getByRole('button', { name: 'Replace my data' }).click();
    await there.page.getByRole('button', { name: 'Reload the page' }).click();
    await real(there.page);
    const now = await kept(there.page);
    assert.equal(now.all[KEY], text.length);
    assert.ok(now.all[review]);
    assert.deepEqual(now.local.filter((k) => k.startsWith('gf-puzzle')), ['gf-puzzle-best']);
    assert.equal(await there.page.evaluate(() => localStorage.getItem('gf-puzzle-best')), '7');
    await there.ctx.close();
  });
}
