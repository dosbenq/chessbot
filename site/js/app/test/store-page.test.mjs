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

  // Data that has moved, in a database that does not open: never the page of somebody without data.
  const LOST = 'Your saved analysis could not be opened just now.';
  const KEPT = /It has not been deleted\./;
  const refuseIf = (body) => `if (localStorage.getItem('test-shut')) { ${body} }`; // on until the test takes the key away
  for (const [what, script, before] of [
    ['refuses', refuseIf("const o = IDBFactory.prototype.open; IDBFactory.prototype.open = function (n, v) { if (n !== 'gapfinder.data') return o.call(this, n, v); throw new DOMException('no', 'UnknownError'); };")],
    ['is of a higher version', '', async (page) => page.evaluate(() => new Promise((ok, no) => {
      const r = indexedDB.open('gapfinder.data', 2);
      r.onsuccess = () => { r.result.close(); ok(); };
      r.onerror = () => no(r.error);
    }))],
    ['never answers', refuseIf("const o = IDBFactory.prototype.open; IDBFactory.prototype.open = function (n, v) { return n === 'gapfinder.data' ? {} : o.call(this, n, v); };")],
  ]) {
    test(`${name}: moved data, a database that ${what}: every page says so, backup and restore refuse, and it comes back`, async () => {
      const { ctx, page } = await visitor(name, { [KEY]: text, 'gf-theme': 'light' }, script);
      await page.goto(`${server.url}report.html`);
      await real(page);
      await kept(page);
      await page.goto(`${server.url}css/tokens.css`); // nothing holds the database open
      await page.evaluate(() => localStorage.setItem('test-shut', '1'));
      await before?.(page);
      const local = await page.evaluate(() => JSON.stringify(localStorage));
      const box = page.locator('.nav-shut');
      for (const url of ['report.html', 'plan.html', 'index.html']) {
        await page.goto(server.url + url);
        await box.getByText(LOST).waitFor();
        assert.match(await box.textContent(), KEPT);
        assert.ok(await box.getByRole('button', { name: 'Try again' }).isVisible());
        assert.equal(await page.locator('#main').isVisible(), false, `${url} hides what is not the player's`);
      }
      for (const url of ['replay.html', 'review.html', 'openings.html', 'endgames.html', 'middlegame.html', 'puzzles.html', 'play.html', 'privacy.html']) {
        await page.goto(server.url + url);
        await box.getByText(LOST).waitFor();
        assert.match(await box.textContent(), KEPT);
      }
      await page.goto(`${server.url}report.html`);
      await box.getByText(LOST).waitFor();
      await page.click('.nav-settings');
      let downloads = 0;
      page.on('download', () => { downloads += 1; });
      await page.getByRole('button', { name: 'Download my data' }).click();
      await page.getByText(/could not be opened just now\. It has not been deleted\. No file was made/).waitFor();
      await page.setInputFiles('.st-data input[type=file]', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'gapfinder', kind: 'backup', version: 1, savedAt: '2026-11-01T10:00:00.000Z', keys: { [KEY]: text, 'gf-theme': 'dark' } })) });
      await page.getByText(/could not be opened just now\. It has not been deleted\. The backup was not put back, and nothing was changed/).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Replace my data' }).count(), 0);
      assert.equal(downloads, 0);
      const now = JSON.parse(await page.evaluate(() => JSON.stringify(localStorage)));
      for (const [k, v] of Object.entries(JSON.parse(local))) if (k !== 'gf-plan-route') assert.equal(now[k], v, k);
      assert.equal(now[KEY], undefined);
      if (!before) { // it opens again
        await page.evaluate(() => localStorage.removeItem('test-shut'));
        await page.keyboard.press('Escape');
        await box.getByRole('button', { name: 'Try again' }).click();
        await real(page);
        assert.equal(await box.count(), 0);
        assert.equal((await kept(page)).all[KEY], text.length);
      }
      assert.deepEqual(page.problems, []);
      await ctx.close();
    });
  }

  test(`${name}: the player can go on without a database that does not open, and gets the old report back when it does`, async () => {
    const { ctx, page } = await visitor(name, { [KEY]: text }, refuseIf("Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('no', 'SecurityError'); } });"));
    await page.goto(`${server.url}report.html`);
    await real(page);
    await kept(page);
    await page.evaluate(() => localStorage.setItem('test-shut', '1'));
    await page.goto(`${server.url}index.html`);
    const without = page.getByRole('button', { name: 'Go on without it' });
    await without.click();
    await page.getByText('Go on without your saved analysis?').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText(LOST).waitFor();
    await without.click();
    await page.getByText('Go on without your saved analysis?').waitFor();
    await Promise.all([page.waitForEvent('load'), without.click()]);
    await page.locator('#username').waitFor();
    assert.equal(await page.locator('.nav-shut').count(), 0);
    await page.evaluate(() => localStorage.removeItem('test-shut'));
    await page.goto(`${server.url}report.html`);
    await real(page);
    await ctx.close();
  });

  test(`${name}: the database was deleted, only the note is left: the ordinary first visit, and it can be used again`, async () => {
    const { ctx, page } = await visitor(name, { [KEY]: text });
    await page.goto(`${server.url}report.html`);
    await real(page);
    await kept(page);
    await page.goto(`${server.url}css/tokens.css`);
    await page.evaluate(() => new Promise((ok, no) => { const r = indexedDB.deleteDatabase('gapfinder.data'); r.onsuccess = ok; r.onerror = no; }));
    assert.equal(await page.evaluate(() => localStorage.getItem('gapfinder-moved')), 'yes');
    await page.goto(`${server.url}report.html`);
    await page.waitForSelector('.gap');
    assert.equal(await page.locator('.nav-shut').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('gapfinder-moved')), null);
    await page.goto(`${server.url}index.html`);
    assert.ok(await page.locator('#username').isVisible());
    await ctx.close();
  });
}
