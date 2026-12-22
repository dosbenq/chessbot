// The one openings page in a browser (#369): every old address opens the right view, Back and Forward follow the
// views, the Prepare view does what the analysis board's tab did, and the Practice menu opens with the biggest gap.
//   NODE_PATH="$(npm root -g)" node --test site/js/openings/test/page.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedGames } from './usual-lines.mjs';
import { storedText } from '../../plan/test/fixture.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* no browser here */ }
const skip = chromium ? false : 'playwright is not installed';
let server; let browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function open(path, { stored = storedText(), engine = false, width = 1440 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  if (!engine) await ctx.route('**/engine-sf/**', (r) => r.fulfill({ status: 404, body: 'no' }));
  if (stored) await ctx.addInitScript((s) => localStorage.setItem('gapfinder.results.v1', s), stored);
  const page = await ctx.newPage();
  page.failures = [];
  page.on('pageerror', (e) => page.failures.push(e.message));
  await page.goto(server.url + path);
  return page;
}
const address = (page) => page.url().replace(server.url, '');
const viewOf = async (page, view) => {
  await page.waitForSelector(`#${view}-view:not([hidden])`);
  assert.equal(await page.locator('main [id$="-view"]:not([hidden])').count(), 1, 'one view at a time');
  assert.equal(await page.getAttribute(`#views [data-view=${view}]`, 'aria-pressed'), 'true');
};

const OLD = [
  ['openings.html', 'repertoire', /^openings\.html/],
  ['openings.html#white-italian-game', 'repertoire', /#white-italian-game$/],
  ['openings.html?repair', 'repair', /repair/],
  ['openings.html?repair=white-italian-game&from=plan&item=x', 'repair', /repair=white-italian-game/],
  ['lessons.html', 'lessons', /^openings\.html\?view=lessons$/],
  ['lessons.html?theme=dark&step=5#caro-kann', 'lessons', /theme=dark.*#caro-kann$/, '#ls-board .cb-piece:not(.cb-ghost)'],
  ['analysis.html?tab=openings', 'repertoire', /^openings\.html/],
  ['analysis.html?tab=prep&theme=dark', 'prepare', /^openings\.html\?.*view=prepare/, '#prep-board .cb-piece:not(.cb-ghost)'],
  ['analysis.html?tab=prep&fen=6k1/5ppp/8/8/8/8/5PPP/3R2K1%20w%20-%20-%200%201', 'prepare', /fen=6k1/, '#prep-board .cb-piece:not(.cb-ghost)'],
];
for (const [path, view, now, ready] of OLD) {
  test(`${path} opens ${view}`, { skip, timeout: 60000 }, async () => {
    const page = await open(path);
    await viewOf(page, view);
    if (ready) await page.waitForSelector(ready);
    assert.match(address(page), now);
    if (path.includes('fen=')) assert.equal(await page.locator('#prep-board .cb-piece:not(.cb-ghost)').count(), 9, 'the position of the address is on the board');
    assert.deepEqual(page.failures, []);
    await page.context().close();
  });
}

test('the analysis board without a tab, or with a position, stays the analysis board', { skip, timeout: 60000 }, async () => {
  for (const path of ['analysis.html', 'analysis.html?fen=6k1/5ppp/8/8/8/8/5PPP/3R2K1%20w%20-%20-%200%201']) {
    const page = await open(path);
    await page.waitForSelector('#board .cb-piece:not(.cb-ghost)');
    assert.match(address(page), /^analysis\.html/);
    assert.deepEqual(page.failures, []);
    await page.context().close();
  }
});

test('a forwarding page is not left in the history: Back goes to where the player came from', { skip, timeout: 60000 }, async () => {
  const page = await open('plan.html');
  for (const old of ['lessons.html', 'analysis.html?tab=prep']) {
    await page.evaluate((h) => { location.href = h; }, old);
    await page.waitForURL(/openings\.html/);
    await page.waitForSelector('main [id$="-view"]:not([hidden])');
    await page.goBack();
    await page.waitForURL(/plan\.html/);
  }
  await page.context().close();
});

test('Back and Forward follow the views and the lesson', { skip, timeout: 60000 }, async () => {
  const page = await open('openings.html');
  await viewOf(page, 'repertoire');
  await page.click('#views [data-view=repair]');
  await viewOf(page, 'repair');
  await page.click('#views [data-view=lessons]');
  await viewOf(page, 'lessons');
  await page.locator('#lessons-view [data-open]').first().click();
  await page.waitForSelector('#ls-board .cb-piece:not(.cb-ghost)');
  await page.waitForFunction(() => /view=lessons#/.test(location.href));
  await page.goBack();
  await page.waitForFunction(() => /view=lessons$/.test(location.href));
  await viewOf(page, 'lessons');
  await page.goBack();
  await viewOf(page, 'repair');
  await page.goBack();
  await viewOf(page, 'repertoire');
  await page.goForward();
  await viewOf(page, 'repair');
  assert.deepEqual(page.failures, []);
  await page.context().close();
});

test('Prepare: a move gets a verdict and replies; a line is saved and drilled', { skip, timeout: 120000 }, async (t) => {
  if (!(await engineHere())) { t.skip('no engine here'); return; }
  const page = await open('openings.html?view=prepare&steps=100000', { engine: true, stored: null });
  const moves = () => page.$eval('#prep-line', (e) => (/\d\./.test(e.textContent) ? e.textContent.trim().split(/\s+/).filter((w) => !/^\d+\./.test(w)).length : 0));
  const until = async (n) => { for (let i = 0; i < 100 && (await moves()) !== n; i += 1) await page.waitForTimeout(50); assert.equal(await moves(), n); };
  const play = async (uci) => { // as a player does: press the piece, press the square
    const r = await page.locator('#prep-board').boundingBox();
    const s = r.width / 8;
    for (const sq of [uci.slice(0, 2), uci.slice(2)]) { await page.mouse.click(r.x + (sq.charCodeAt(0) - 96.5) * s, r.y + (8.5 - Number(sq[1])) * s); await page.waitForTimeout(80); }
  };
  await page.waitForSelector('#prep-board .cb-piece:not(.cb-ghost)');
  const family = await page.$$eval('#pick-family option', (os) => os.filter((o) => o.textContent.trim() === 'Italian Game').at(-1).value);
  await page.selectOption('#pick-family', family);
  await page.selectOption('#pick-line', { index: 1 });
  await until(5);
  await play('g8f6');
  await page.waitForFunction(() => !document.querySelector('#prep-move').hidden && !document.querySelector('#prep-replies').hidden, null, { timeout: 60000 });
  assert.match(await page.textContent('#prep-move'), /Nf6/);
  assert.ok(await page.locator('#prep-replies .reply').count() >= 1);
  await page.click('#prep-save');
  assert.equal(await page.locator('#rep-list .rep-row').count(), 1);
  // Drill as White: another move is put back with the line's move named; the line's own moves are right.
  await page.click('#rep-list [data-drill]');
  await until(0);
  await play('d2d4');
  await page.waitForFunction(() => /your line goes e4/.test(document.querySelector('#coach-lines').textContent));
  for (const [n, uci] of [[0, 'e2e4'], [2, 'g1f3'], [4, 'f1c4']]) { await until(n); await page.waitForTimeout(400); await play(uci); }
  await page.waitForFunction(() => /Done/.test(document.querySelector('#drill-text').textContent));
  assert.deepEqual(page.failures, []);
  await page.context().close();
});
async function engineHere() {
  const { readdir } = await import('node:fs/promises');
  return (await readdir(new URL('../../../engine-sf/', import.meta.url)).catch(() => [])).some((f) => f.endsWith('.wasm') || f.endsWith('.js'));
}

test('Your openings: the weak move of the usual line is named, marked, explained and shown', { skip, timeout: 180000 }, async (t) => {
  if (!(await engineHere())) { t.skip('no engine here'); return; }
  for (const width of [1440, 390]) {
    const page = await open('openings.html#black-petrovs-defense', { engine: true, stored: JSON.stringify(storedGames()), width });
    const said = () => page.$$eval('#line-coach-lines .coach-say', (ps) => ps.map((p) => p.textContent));
    await page.waitForSelector('#check-n'); // the page is there while the engine still looks
    await page.waitForSelector('#line-coach', { timeout: 90000 });
    assert.deepEqual(await said(), ['In your game you played 3...Qe7 here. Better is 3...d6.']);
    assert.match(await page.textContent('.op-chip.is-weak'), /^Qe7/);
    assert.match(await page.textContent('#caption'), /^Move 3: your Qe7 in red, d6 in green/);
    assert.equal(await page.locator('.op-chip[data-src=best]').count(), 0, 'the better line waits for "Show me"');
    await page.click('#line-coach-why');
    assert.match((await said())[1], /^The engine prefers 3\.\.\.d6/);
    await page.click('#line-coach-show');
    await page.waitForFunction(() => /engine line, after/.test(document.querySelector('#caption').textContent));
    assert.match(await page.locator('.op-chip[data-src=best]').nth(1).textContent(), /d6/);
    // The whole board is on screen while the line plays.
    await page.waitForFunction(() => { const r = document.querySelector('#board').getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }, null, { timeout: 5000 });
    await page.click('#line-coach-next'); // the next reason: the board is back at the position it is about
    assert.match(await page.textContent('#caption'), /^Move 3/);
    await page.waitForTimeout(900);
    assert.match(await page.textContent('#caption'), /^Move 3/, '"Show me" stopped');
    await page.click('[data-act=practise]');
    await page.waitForSelector('#pr-text');
    // An opening whose usual line holds up says so, and names no weak move.
    await page.evaluate(() => { location.hash = '#white-italian-game'; });
    await page.waitForFunction(() => /Your usual line holds up/.test(document.querySelector('#wrong').textContent), null, { timeout: 90000 });
    assert.equal(await page.locator('.op-chip.is-weak, #line-coach').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(page.failures, []);
    await page.context().close();
  }
});

test('Prepare does not scroll sideways on a phone', { skip, timeout: 60000 }, async () => {
  for (const width of [390, 360]) {
    const page = await open('openings.html?view=prepare', { width });
    await page.waitForSelector('#prep-board .cb-piece:not(.cb-ghost)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.focus('#prep-flip');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'with the tip on show');
    await page.context().close();
  }
});

test('without an engine every view still opens', { skip, timeout: 60000 }, async () => {
  const page = await open('openings.html?view=prepare');
  await page.waitForFunction(() => /not built here/.test(document.querySelector('#engine-note').textContent));
  for (const v of ['repertoire', 'repair', 'lessons', 'prepare']) { await page.click(`#views [data-view=${v}]`); await viewOf(page, v); }
  assert.deepEqual(page.failures, []);
  await page.context().close();
});

test('the Practice menu opens with the biggest gap, on a wide screen and a phone, and is reached with the keyboard', { skip, timeout: 60000 }, async () => {
  for (const width of [1440, 390]) {
    for (const [stored, kicker, href] of [[storedText(), 'Your biggest gap', /plan\.html#\w+/], [null, 'Start here', /index\.html/]]) {
      const page = await open('openings.html', { width, stored });
      if (width === 390) await page.click('.nav-toggle');
      const lead = page.locator('.nav-lead');
      if (!(await lead.isVisible())) { await page.focus('.nav-menu-btn'); await page.keyboard.press('ArrowDown'); }
      await page.waitForFunction(([k, h]) => document.querySelector('.nav-lead-kicker').textContent === k
        && new RegExp(h).test(document.querySelector('.nav-lead').getAttribute('href')), [kicker, href.source]);
      assert.ok(await lead.isVisible());
      assert.match(await lead.getAttribute('href'), href);
      assert.ok((await lead.boundingBox()).height >= 44);
      if (width === 1440) assert.equal(await page.evaluate(() => document.activeElement.className), 'nav-lead');
      assert.equal(await page.locator('.nav-sub a[aria-current]').count(), 1);
      await page.context().close();
    }
  }
});
