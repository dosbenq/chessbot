// Browser checks and review screenshots for the analysis board (#212). Serves site/ over http,
// opens analysis.html in Chromium with the fetched Stockfish (site/engine-sf/), and checks: no console
// errors, the score, the best-move and threat arrows, the "why?" panel on the sample game, the
// keyboard path through the moves, 390 px without horizontal overflow, and the polite message when
// the engine files are absent. Then writes screenshots (light/dark, desktop/phone) into
// site/analysis-shots/ (review only).
//
//   NODE_PATH="$(npm root -g)" node site/js/analysis/test/check.mjs [--no-shots]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'analysis-shots');
const shots = !process.argv.includes('--no-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};
async function open(device, query = '', { block = false } = {}) {
  const context = await browser.newContext(DEVICES[device]);
  const page = await context.newPage();
  page.errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !(block && /404|Failed to load resource/.test(m.text()))) page.errors.push(m.text()); });
  page.on('pageerror', (e) => page.errors.push(String(e)));
  if (block) await page.route('**/engine-sf/**', (r) => r.fulfill({ status: 404, body: 'no' }));
  await page.goto(`${server.url}analysis.html${query}`);
  return page;
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#engine-card').getAttribute('aria-busy') === 'false', null, { timeout: 60000 });

await check('start position: no threat, several moves are fine, no arrows', async () => {
  const page = await open('desktop');
  await settled(page);
  assert.match(await page.textContent('#score'), /^[+-]?\d\.\d\d$/);
  assert.match(await page.textContent('#best'), /^Several moves are fine here: [NBRQKa-h]/);
  assert.equal(await page.isVisible('#threat-row'), false, 'no threat row');
  assert.equal(await page.isVisible('#toggles'), false, 'nothing to toggle');
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark').count(), 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('1.e4: still no threat', async () => {
  const page = await open('desktop');
  await settled(page);
  await page.evaluate(() => window.board.move('e2', 'e4'));
  await page.waitForFunction(() => document.querySelector('#moves button'));
  await settled(page);
  assert.equal(await page.isVisible('#threat-row'), false);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark--red').count(), 0);
  await page.context().close();
});

await check('a clear best move gets one arrow; a real threat is worded and drawn', async () => {
  const page = await open('desktop', '?fen=6k1/5ppp/8/8/8/8/5PPP/3R2K1%20w%20-%20-%200%201');
  await settled(page);
  assert.match(await page.textContent('#best'), /Rd8#/);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark--green').count(), 1);
  assert.equal(await page.isVisible('#toggles'), true);
  await page.click('#tog-best');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark--green').count(), 0);
  // after 1.e4 e5 2.Bc4 Nc6 3.Qh5, Black to move: White threatens Qxf7#
  await page.fill('#paste', 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3');
  await page.click('#load');
  await settled(page);
  assert.equal(await page.isVisible('#threat-row'), true);
  assert.match(await page.textContent('#threat'), /^White threatens Qxf7#, checkmate\./);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark--red').count(), 1);
  await page.click('#tog-threat');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark--red').count(), 0);
  await page.context().close();
});

await check('sample game: why? names the mate, keyboard steps', async () => {
  const page = await open('desktop', '?sample=1');
  await settled(page);
  const why = await page.textContent('#why');
  assert.match(why, /Nf6/);
  assert.match(why, /allows mate in 1/i);
  assert.match(why, /Qxf7#/);
  await page.keyboard.press('ArrowLeft');
  await settled(page);
  assert.equal(await page.locator('#moves [aria-current]').textContent(), 'Qh5');
  await page.keyboard.press('Home');
  assert.match(await page.textContent('#why'), /Step to a move/);
  await page.keyboard.press('End');
  await settled(page);
  assert.match(await page.textContent('#score'), /M|0-1|1-0/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('a pasted FEN loads, a bad one says why', async () => {
  const page = await open('desktop');
  await page.fill('#paste', 'nonsense');
  await page.click('#load');
  assert.ok(await page.isVisible('#paste-error'));
  await page.fill('#paste', '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
  await page.click('#load');
  await settled(page);
  assert.equal(await page.isVisible('#paste-error'), false);
  assert.match(await page.textContent('#best'), /Rd8#/);
  assert.match(await page.textContent('#score'), /M1/);
  await page.context().close();
});

await check('a move on the board restarts the analysis', async () => {
  const page = await open('desktop');
  await settled(page);
  await page.evaluate(() => window.board.move('e2', 'e4'));
  await page.waitForFunction(() => document.querySelector('#moves button'));
  await settled(page);
  assert.equal(await page.locator('#moves button').count(), 1);
  assert.match(await page.textContent('#why'), /e4/);
  await page.context().close();
});

await check('mates, lost positions and results are worded plainly; labels never wrap', async () => {
  for (const device of ['desktop', 'phone']) {
    const page = await open(device, '?fen=6k1/5ppp/8/8/8/8/5PPP/R2R2K1%20w%20-%20-%200%201');
    await settled(page);
    assert.match(await page.textContent('#best'), /^Ra8# and Rd8# both give checkmate\.$/);
    assert.equal(await page.isVisible('#threat-row'), false, 'White mates: Black has no threat to show');
    assert.equal(await page.locator('.cb-marks-arrows .cb-mark--red').count(), 0);
    assert.equal(await page.locator('.cb-marks-arrows .cb-mark--green').count(), 1, 'the first mate is drawn');
    const heights = await page.$$eval('.facts dt', (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)));
    assert.ok(heights.every((h) => h < 1.5), `a label wraps: ${heights}`);
    await page.context().close();
  }
  let page = await open('desktop', '?fen=8/8/8/4k3/8/8/3QK3/8%20b%20-%20-%200%201');
  await settled(page);
  assert.match(await page.textContent("#best"), /^Every move loses; these last longest: /);
  assert.doesNotMatch(await page.textContent('#best'), /fine/);
  await page.context().close();
  page = await open('desktop', '?fen=R5k1/5ppp/8/8/8/8/5PPP/6K1%20b%20-%20-%200%201');
  await settled(page);
  assert.equal(await page.textContent('#best-label'), 'Result');
  assert.doesNotMatch(await page.textContent('#best'), /game is over/);
  await page.context().close();
});

await check('phone: no horizontal overflow', async () => {
  const page = await open('phone', '?sample=1');
  await settled(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.context().close();
});

await check('engine absent: the page loads and says so', async () => {
  const page = await open('desktop', '', { block: true });
  await page.waitForFunction(() => !document.querySelector('#engine-notice').hidden);
  assert.match(await page.textContent('#engine-notice'), /fetch_stockfish\.sh/);
  await page.evaluate(() => window.board.move('e2', 'e4'));
  assert.equal(await page.locator('#moves button').count(), 1);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

if (shots) {
  await mkdir(OUT, { recursive: true });
  for (const device of Object.keys(DEVICES)) {
    for (const theme of ['light', 'dark']) {
      for (const [name, query] of [['sample', '?sample=1'], ['middlegame', '?fen=r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1%20w%20-%20-%200%207']]) {
        const page = await open(device, `${query}${query ? '&' : '?'}theme=${theme}`);
        await settled(page);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(OUT, `${name}-${device}-${theme}.png`), fullPage: true });
        await page.context().close();
      }
    }
  }
  const page = await open('desktop', '?theme=light', { block: true });
  await page.waitForFunction(() => !document.querySelector('#engine-notice').hidden);
  await page.screenshot({ path: join(OUT, 'no-engine-desktop-light.png'), fullPage: true });
}
await browser.close();
server.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
