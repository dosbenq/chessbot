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
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};
// The search stops after two steps here (the page's own `steps=` address, node counts only) so the checks are quick,
// and the coach is off unless a check asks for it, so the arrows of the best move and the threat can be tested.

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
  const params = new URLSearchParams(query);
  if (!params.has('steps')) params.set('steps', '100000,500000');
  if (!params.has('coach')) params.set('coach', 'off');
  await page.goto(`${server.url}analysis.html?${params}`);
  return page;
}
const settled = (page) => page.waitForFunction(() => document.querySelector('#engine-card').getAttribute('aria-busy') === 'false', null, { timeout: 60000 });

await check('start position: no threat, several moves are fine, no arrows', async () => {
  const page = await open('desktop');
  await settled(page);
  assert.match(await page.textContent('#score'), /^[+-]?\d\.\d$/);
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

await check('the bar carries the number, the card the depth, and three lines with numbers', async () => {
  const page = await open('desktop', '?fen=r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R%20w%20KQkq%20-%202%203');
  await settled(page);
  assert.match(await page.textContent('#evalbar-label'), /^[+-]?\d\.\d$/);
  assert.equal(await page.textContent('#evalbar-label'), await page.textContent('#score'));
  assert.match(await page.getAttribute('#evalbar', 'aria-label'), /depth \d+/);
  assert.match(await page.textContent('#score-depth'), /^depth (1[5-9]|2\d)$/);
  assert.equal(await page.locator('#lines button').count(), 3);
  assert.match(await page.locator('#lines .ev').first().textContent(), /^[+-]?\d\.\d$/);
  await page.click('#lines li:nth-child(2) button');
  await page.waitForFunction(() => document.querySelectorAll('#moves button').length === 1);
  await page.context().close();
});

await check('deeper steps replace the answer, and moving on stops the search', async () => {
  const page = await open('desktop', '?steps=100000,2000000');
  await page.waitForFunction(() => /^depth \d+$/.test(document.querySelector('#score-depth').textContent));
  const first = Number((await page.textContent('#score-depth')).split(' ')[1]);
  assert.match(await page.textContent('#engine-status'), /Looking deeper/);
  await settled(page);
  const last = Number((await page.textContent('#score-depth')).split(' ')[1]);
  assert.ok(last > first, `${first} then ${last}`);
  assert.equal(await page.textContent('#engine-status'), 'Done');
  await page.context().close();
});

await check('coach, explain: overview, three replies with arrows, Back and Next, Play it', async () => {
  const page = await open('desktop', '?coach=explain&fen=r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R%20w%20KQkq%20-%202%203');
  await settled(page);
  assert.match(await page.textContent('#coach-bubble'), /White to move\..*White wants.*Black wants/s);
  assert.equal(await page.locator('#coach-chips .chip').count(), 4);
  assert.equal(await page.isDisabled('#coach-back'), true);
  await page.click('#coach-next');
  assert.match(await page.textContent('#coach-bubble'), /The good.*The bad.*Line/s);
  assert.ok(await page.locator('.cb-marks-arrows .cb-mark--green').count() >= 1, 'the first reply is a green arrow');
  assert.equal(await page.isVisible('#toggles'), false, 'the coach draws the arrows');
  await page.click('#coach-next');
  assert.ok(await page.locator('.cb-marks-arrows .cb-mark--blue').count() >= 1);
  await page.click('#coach-back');
  assert.match(await page.textContent('#coach-count'), /2 \/ 4/);
  const san = await page.getAttribute('#coach-play', 'data-uci');
  await page.click('#coach-play');
  await page.waitForFunction(() => document.querySelectorAll('#moves button').length === 1);
  assert.ok(san);
  await settled(page);
  assert.match(await page.textContent('#coach-bubble'), /Black to move/);
  await page.click('#nav-prev');
  await settled(page);
  assert.match(await page.textContent('#coach-bubble'), /The good.*The bad/s, 'Back returns to the reply that was played');
  assert.equal(await page.getAttribute('#coach-play', 'data-uci'), san);
  await page.click('#coach-hide');
  assert.equal(await page.isVisible('#coach-bubble'), false);
  assert.equal(await page.locator('.cb-marks-arrows .cb-mark').count(), 0, 'hidden coach, no coach arrows');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('coach, opening: pick an opening, theory\'s replies with their names, click through', async () => {
  const page = await open('desktop', '?coach=opening');
  await page.waitForFunction(() => /King's Pawn Game/.test(document.querySelector('#coach-bubble').textContent));
  await page.selectOption('#pick-family', { label: 'Italian Game' });
  await page.selectOption('#pick-line', { index: 1 });
  await page.waitForFunction(() => document.querySelectorAll('#coach-chips .chip').length >= 3, null, { timeout: 60000 });
  assert.match(await page.textContent('#coach-bubble'), /You are in the Italian Game \(C50\)/);
  assert.ok(await page.locator('.cb-marks-arrows .cb-mark').count() >= 2);
  await page.click('#coach-chips .chip:nth-child(2)');
  assert.match(await page.textContent('#coach-bubble'), /The good.*The bad/s);
  assert.match(await page.textContent('#coach-bubble'), /Italian Game: /);
  await page.click('#coach-play');
  await page.waitForFunction(() => document.querySelectorAll('#moves button').length >= 6);
  await page.waitForFunction(() => document.querySelectorAll('#coach-chips .chip').length >= 3, null, { timeout: 60000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('phone: the coach fits and nothing overflows', async () => {
  const page = await open('phone', '?coach=explain');
  await settled(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.context().close();
});

await check('phone: the bar number is whole, and the board buttons are visible', async () => {
  for (const fen of ['?fen=r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R%20w%20KQkq%20-%202%203', '?fen=1nb1kbn1/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR%20w%20KQ%20-%200%201', '?fen=4k3/8/8/8/8/8/2QQ4/4K3%20w%20-%20-%200%201']) {
    const page = await open('phone', fen);
    await page.waitForFunction(() => /\d/.test(document.querySelector('#evalbar-label').textContent), null, { timeout: 60000 });
    await settled(page);
    const fits = await page.evaluate(() => { const l = document.querySelector('#evalbar-label'); return { text: l.textContent, scroll: l.scrollWidth, client: l.clientWidth }; });
    assert.ok(fits.text.length >= 2 && fits.scroll <= fits.client, `label "${fits.text}" ${fits.scroll} > ${fits.client}`);
    for (const id of ['#nav-prev', '#nav-next', '#flip']) assert.equal(await page.isVisible(id), true, `${id} visible at 390 px`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.board-nav')).position), 'static');
    await page.context().close();
  }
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
  const SCENES = [
    ['explain', '?coach=explain&steps=100000,500000,2000000&fen=r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R%20w%20KQkq%20-%202%203', async (page) => { await settled(page); await page.click('#coach-next'); }],
    ['opening', '?coach=opening', async (page) => {
      await page.selectOption('#pick-family', { label: 'Italian Game' });
      await page.selectOption('#pick-line', { index: 1 });
      await page.waitForFunction(() => document.querySelectorAll('#coach-chips .chip').length >= 3, null, { timeout: 60000 });
      await page.click('#coach-chips .chip:nth-child(2)');
    }],
    ['trap', '?sample=1&coach=explain', async (page) => { await settled(page); await page.click('#coach-next'); }],
  ];
  for (const device of ['phone', 'desktop', 'wide']) {
    for (const theme of ['light', 'dark']) {
      for (const [name, query, act] of SCENES) {
        const page = await open(device, `${query}&theme=${theme}`);
        await act(page);
        await page.waitForTimeout(700);
        await page.screenshot({ path: join(OUT, `${name}-${DEVICES[device].viewport.width}-${theme}.png`), fullPage: device === 'phone' });
        await page.context().close();
      }
    }
  }
  const page = await open('desktop', '?theme=light', { block: true });
  await page.waitForFunction(() => !document.querySelector('#engine-notice').hidden);
  await page.screenshot({ path: join(OUT, 'no-engine-1280-light.png'), fullPage: true });
}
await browser.close();
server.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
