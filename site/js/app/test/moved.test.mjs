// Bringing saved data over from the site's old address (#389). The browser part needs Playwright (skipped otherwise): it
// serves the site at two addresses, which browsers keep apart just like the real two.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/moved.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { serve } from './server.mjs';
import { fixture, KEY } from '../../report/test/fixture.mjs';
import { FLAG_KEY, NEW_ORIGIN, OLD_ORIGIN, packed, sendToOpener, withoutNote } from '../moved.js';
import { isOwned } from '../backup.js';

test('the note comes out of the address and nothing else changes', () => {
  assert.equal(withoutNote('https://x.example/?from=old-address'), '/');
  assert.equal(withoutNote('https://x.example/analysis.html?fen=8/8/8%20w&from=old-address#m4'), '/analysis.html?fen=8/8/8%20w#m4');
  assert.equal(withoutNote('https://x.example/?from=old-data'), '/');
  assert.equal(withoutNote('https://x.example/plan.html?from=elsewhere'), null);
  assert.equal(withoutNote('https://x.example/'), null);
});

test('the data is handed to the new address only, and to nobody when no page asked', async () => {
  const sent = [];
  assert.equal(await sendToOpener({ opener: { postMessage: (data, to) => sent.push([data.kind, to]) } }), true);
  assert.deepEqual(sent, [['gapfinder-move', NEW_ORIGIN]]);
  assert.equal(await sendToOpener({ opener: null }), false);
});

test('nothing saved and not readable are told apart', async () => {
  assert.equal((await packed(async () => new Map())).text, null);
  assert.equal((await packed(async () => { throw new Error('shut'); })).failed, true);
  assert.match((await packed(async () => new Map([['gf-theme', 'dark']]))).text, /"gf-theme":"dark"/);
});

test('the note about the old address is not part of a backup', () => assert.equal(isOwned(FLAG_KEY), false));

test('the old address sends every page on, but not move.html or the files it needs', () => {
  const { redirects } = JSON.parse(readFileSync(new URL('../../../../vercel.json', import.meta.url), 'utf8'));
  const go = (path) => {
    for (const r of redirects) {
      assert.deepEqual(r.has, [{ type: 'host', value: new URL(OLD_ORIGIN).host }]);
      assert.equal(r.permanent, false); // the domain is bought for a year: browsers must not remember it
      const m = path.match(new RegExp(`^${r.source.replace(/^\/:page/, '/')}$`));
      if (m) return r.destination.replace(':page', m[1]);
    }
    return null;
  };
  assert.equal(go('/'), `${NEW_ORIGIN}/?from=old-address`);
  for (const p of ['index', 'report', 'openings', 'lessons', 'remove']) assert.equal(go(`/${p}.html`), `${NEW_ORIGIN}/${p}.html?from=old-address`);
  for (const p of ['/move.html', '/js/app/moved.js', '/css/base.css', '/_vercel/insights/script.js']) assert.equal(go(p), null, p);
});

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = null; }
const has = (name) => { try { return existsSync(playwright[name].executablePath()); } catch { return false; } };
const engines = playwright ? ['chromium', 'webkit', 'firefox'].filter(has) : [];
const browsers = {};
let before_;
let now;
before(async () => {
  if (!engines.length) return;
  before_ = await serve();
  now = await serve();
  for (const n of engines) browsers[n] = await playwright[n].launch();
});
after(async () => { for (const b of Object.values(browsers)) await b.close(); before_?.close(); now?.close(); });

const mine = () => { const r = fixture(); r.report.player.site = 'pgn'; return r; };
/** A visitor with ``entries`` saved at the old address, who has been sent on. The two real addresses are swapped for the test servers'. */
async function visitor(name, entries) {
  const ctx = await browsers[name].newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.route('**/js/app/moved.js', async (route) => {
    const body = readFileSync(new URL('../moved.js', import.meta.url), 'utf8')
      .replace(OLD_ORIGIN, before_.url.slice(0, -1)).replace(NEW_ORIGIN, now.url.slice(0, -1));
    await route.fulfill({ body, contentType: 'text/javascript' });
  });
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  await page.goto(`${before_.url}css/tokens.css`);
  await page.evaluate((items) => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); }, entries);
  return { ctx, page };
}
const card = (page) => page.locator('.nav-moved');
const press = (page, name) => card(page).getByRole('button', { name }).click();

if (!engines.length) test('bringing it over in a browser', { skip: 'Playwright is not installed' }, () => {});

for (const name of engines) {
  test(`${name}: a report saved at the old address shows at the new one, and the offer is gone`, async () => {
    const { ctx, page } = await visitor(name, { [KEY]: JSON.stringify(mine()), 'gf-theme': 'dark' });
    await page.goto(`${now.url}report.html?from=old-address`);
    await card(page).waitFor();
    assert.equal(page.url(), `${now.url}report.html`);
    await press(page, 'Bring it over');
    await card(page).getByText(/^Your report: \d+ games/).waitFor();
    assert.equal(ctx.pages().length, 1, 'the small window closed');
    await press(page, 'Put it here');
    await page.waitForSelector('html[data-results=real] .gap');
    assert.equal(await page.evaluate(() => localStorage.getItem('gf-theme')), 'dark');
    assert.equal(await card(page).count(), 0);
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), FLAG_KEY), 'answered');
    assert.deepEqual(page.problems, []);
    await ctx.close();
  });

  test(`${name}: the offer stays on the next page until it is turned down`, async () => {
    const { ctx, page } = await visitor(name, {});
    await page.goto(`${now.url}?from=old-address`);
    await card(page).waitFor();
    await page.goto(`${now.url}privacy.html`);
    await press(page, 'No thanks');
    for (const address of [now.url, `${now.url}?from=old-address`]) { // an old bookmark does not ask again
      await page.goto(address);
      await page.waitForSelector('.nav-list');
      await page.waitForTimeout(300);
      assert.equal(await card(page).count(), 0);
      assert.equal(page.url(), now.url);
    }
    await page.goto(`${now.url}?from=old-data`); // the moving page's own link does
    await card(page).waitFor();
    await ctx.close();
  });

  test(`${name}: nothing saved there, and a report here is only replaced after saying so`, async () => {
    const { ctx, page } = await visitor(name, {});
    await page.goto(`${now.url}privacy.html?from=old-address`);
    await press(page, 'Bring it over');
    await card(page).getByText('Nothing was saved at the old address').waitFor();
    await press(page, 'OK');
    assert.equal(await card(page).count(), 0);

    await page.goto(`${before_.url}css/tokens.css`);
    await page.evaluate(() => localStorage.setItem('gf-theme', 'dark'));
    await page.goto(`${now.url}css/tokens.css`);
    await page.evaluate(([k, v]) => {
      localStorage.setItem(k, v);
      localStorage.setItem('gapfinder.lessons.v1', '{"done":{"a":1}}');
    }, [KEY, JSON.stringify(mine())]);
    await page.goto(`${now.url}privacy.html?from=old-data`);
    await press(page, 'Bring it over');
    await card(page).getByText(/It replaces what is saved/).waitFor();
    await card(page).getByText(/^Your report: /).waitFor();
    await card(page).getByText('1 lesson done').waitFor();
    await press(page, 'No thanks');
    await page.goto(`${now.url}report.html`);
    await page.waitForSelector('html[data-results=real] .gap');
    await ctx.close();
  });

  test(`${name}: a stopped or closed window says so and can be tried again`, async () => {
    const { ctx, page } = await visitor(name, { 'gf-theme': 'dark' });
    await page.goto(`${now.url}privacy.html?from=old-address`);
    await card(page).waitFor();
    await page.evaluate(() => { window.realOpen = window.open; window.open = () => null; });
    await press(page, 'Bring it over');
    await card(page).getByText(/Allow pop-ups/).waitFor();
    await page.evaluate(() => { window.open = () => ({ closed: true, close() {} }); });
    await press(page, 'Try again');
    await card(page).getByText(/closed before it was done/).waitFor();
    await page.evaluate(() => { window.open = window.realOpen; });
    await press(page, 'Try again');
    await card(page).getByText('Your settings').waitFor();
    await ctx.close();
  });

  test(`${name}: the moving page opened by itself leads to the new address`, async () => {
    const { ctx, page } = await visitor(name, {});
    await page.goto(`${before_.url}move.html`);
    const go = page.getByRole('link', { name: 'Go to gapfinderchess.com' });
    await go.waitFor();
    assert.equal(await go.getAttribute('href'), `${NEW_ORIGIN}/?from=old-data`);
    await ctx.close();
  });
}
