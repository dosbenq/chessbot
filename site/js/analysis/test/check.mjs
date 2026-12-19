// Browser checks and review screenshots for the analysis board (#212). Serves site/ over http,
// opens analysis.html in Chromium with the fetched Stockfish (site/engine-sf/), and checks: no console
// errors, the score, the best-move and threat arrows, the "why?" panel on the sample game, the
// keyboard path through the moves, 390 px without horizontal overflow, and the polite message when
// the engine files are absent. For #341: Pip (moods, reduced motion), one sentence at a time with its marks,
// Why?, Show me, asking about a piece, the bar number on a flipped board, no window scroll while moving,
// My openings (with the stored-results fixture) and Prep (verdict, replies, save, drill). Then writes
// screenshots (light/dark, 390 and 1440 px, at 2x) and a frame sequence and GIF of Pip explaining into
// site/analysis-shots/ (review only).
//
//   NODE_PATH="$(npm root -g)" node site/js/analysis/test/check.mjs [--no-shots] [--only=<part of a check's name>]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';
import { storedText } from '../../plan/test/fixture.mjs';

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
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? null; // run the checks whose name has this in it
const check = async (name, fn) => {
  if (only && !name.includes(only)) return;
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
const paste = async (page, text) => { await page.evaluate(() => { document.querySelector('#position').open = true; }); await page.fill('#paste', text); };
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
  await paste(page, 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3');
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
  assert.equal(await page.isVisible('#why-card'), false, 'nothing to compare before the first move');
  await page.keyboard.press('End');
  await settled(page);
  assert.match(await page.textContent('#score'), /M|0-1|1-0/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('the engine\u2019s first line, played from the Engine card, is its first choice in the why card (depth 18+, #347)', async () => {
  // a middlegame position where the old comparison (two searches) could disagree with the lines shown
  const fen = 'r2qk2r/ppp2ppp/2n2n2/1B1pp3/1b2P1b1/2NP1N2/PPPB1PPP/R2QK2R b KQkq - 3 7';
  const page = await open('desktop', `?steps=100000,2000000&fen=${encodeURIComponent(fen)}`);
  await settled(page);
  const first = page.locator('#lines button').first();
  const san = (await first.locator('.pv').textContent()).trim().split(/\s+/).find((t) => !/^\d+\./.test(t));
  await first.click();
  await page.waitForFunction(() => /first choice|was /.test(document.querySelector('#why')?.textContent ?? ''), null, { timeout: 90000 });
  await settled(page);
  const why = await page.textContent('#why');
  assert.match(why, /was the engine\u2019s first choice/, why);
  assert.ok(why.includes(san), `${san} named`);
  const depth = Number((await page.textContent('#why-head')).match(/depth (\d+)/)?.[1]);
  assert.ok(depth >= 18, `graded at depth ${depth}`);
  if (shots) await page.locator('#why-card').screenshot({ path: join(OUT, 'why-first-choice-light-desktop.png') });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('a pasted FEN loads, a bad one says why', async () => {
  const page = await open('desktop');
  await paste(page, 'nonsense');
  await page.click('#load');
  assert.ok(await page.isVisible('#paste-error'));
  await paste(page, '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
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
  assert.match(await page.textContent('#evalbar-label'), /^\d\.\d$/);
  assert.equal(await page.textContent('#evalbar-label'), (await page.textContent('#score')).replace(/^[+-]/, ''));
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

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FEN3 = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R%20w%20KQkq%20-%202%203';
const marksOf = (page, color) => page.locator(`.cb-marks-arrows .cb-mark--${color}, .cb-marks-rings .cb-mark--${color}`).count();
const sayNow = (page) => page.textContent('#coach-lines .is-now');

await check('Pip: an SVG coach with a mood, who blinks and talks only with motion allowed', async () => {
  const page = await open('desktop', `?coach=on&fen=${FEN3}`);
  await settled(page);
  assert.equal(await page.locator('#coach-face svg.pip').count(), 1);
  assert.match(await page.getAttribute('#coach-face svg', 'data-mood'), /^(neutral|thinking|pleased|concerned|surprised)$/);
  assert.notEqual(await page.$eval('.pip .ch-eyes', (e) => getComputedStyle(e).animationName), 'none', 'blinks');
  await page.context().close();
  const reduced = await browser.newContext({ ...DEVICES.desktop, reducedMotion: 'reduce' });
  const p2 = await reduced.newPage();
  await p2.goto(`${server.url}analysis.html?steps=100000&fen=${FEN3}`);
  await p2.waitForSelector('.pip');
  assert.equal(await p2.$eval('.pip .ch-eyes', (e) => getComputedStyle(e).animationName), 'none', 'no blink under reduced motion');
  assert.equal(await p2.$eval('.pip .ch-head', (e) => getComputedStyle(e).animationName), 'none', 'no tilt under reduced motion');
  await reduced.close();
});

await check('coach, explain: one sentence at a time, marks in step, Why?, Show me, fold', async () => {
  const page = await open('desktop', `?coach=on&fen=${FEN3}`);
  await settled(page);
  await page.waitForFunction(() => document.querySelectorAll('#coach-chips .chip').length === 4);
  assert.equal(await page.locator('#coach-lines .coach-say').count(), 1, 'one sentence to begin with');
  await page.click('#coach-chips .chip:nth-child(2)');
  assert.match(await sayNow(page), /^3\.\S+ is the engine's first choice\./);
  assert.ok(await marksOf(page, 'green') >= 1, 'the move it talks about is a green arrow');
  assert.equal(await page.isVisible('#toggles'), false, 'the coach draws the arrows');
  await page.waitForFunction(() => document.querySelector('#coach-face svg')?.dataset.pointing === 'true', null, { timeout: 3000 })
    .catch(() => assert.fail('Pip points at the board'));
  const before = await page.locator('#coach-lines .coach-say').count();
  await page.click('#coach-why');
  assert.ok(await page.locator('#coach-lines .coach-say').count() > before, 'Why? says more');
  assert.match(await page.getAttribute('#coach-lines .is-now', 'class'), /tone-(good|bad|neutral)/);
  assert.equal(await page.isVisible('#coach-why'), false);
  // Show me plays the engine's line on the board without touching the game.
  const fen = await page.evaluate(() => window.board.fen());
  await page.click('#coach-show');
  await page.waitForFunction((f) => window.board.fen() !== f, fen);
  assert.equal(await page.isVisible('#showing'), true);
  assert.equal(await page.locator('#moves button').count(), 0, 'the game is not changed');
  await page.click('#showing-back');
  assert.equal(await page.evaluate(() => window.board.fen()), fen);
  // Folded to the face: no coach arrows, the engine's own toggles are back.
  await page.click('#coach-face');
  assert.equal(await page.isVisible('#coach-bubble'), false);
  assert.equal(await page.getAttribute('#coach-face', 'aria-expanded'), 'false');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('Pip: tall beside the board, says the mate threat first and points his arm at f7; Why? is a real button', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  const fen = encodeURIComponent('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3');
  await page.goto(`${server.url}analysis.html?steps=100000,500000&coach=on&fen=${fen}`);
  await page.waitForFunction(() => /threatens Qxf7#, mate in one/.test(document.querySelector('#coach-lines .is-now')?.textContent ?? ''), null, { timeout: 60000 });
  const pip = await page.locator('#coach-face svg').boundingBox();
  assert.ok(pip.height >= 140, `Pip is ${pip.height} px tall`);
  await page.waitForFunction(() => document.querySelector('#coach-face svg').dataset.pointing === 'true', null, { timeout: 3000 });
  // The arm's angle is the one from his shoulder to the centre of f7 on screen (up and to the left of him).
  const aim = await page.evaluate(() => {
    const svg = document.querySelector('#coach-face svg');
    const box = svg.getBoundingClientRect();
    const b = document.querySelector('#board').getBoundingClientRect();
    const sx = box.left + (37 / 120) * box.width; const sy = box.top + (88 / 120) * box.height;
    const tx = b.left + 5.5 * b.width / 8; const ty = b.top + 1.5 * b.height / 8; // f7, White at the bottom
    return { arm: parseFloat(svg.style.getPropertyValue('--arm')), want: Math.atan2(-(ty - sy), -(tx - sx)) * 180 / Math.PI };
  });
  assert.ok(Math.abs(aim.arm - aim.want) <= 1, `arm ${aim.arm} aims at f7 (${aim.want.toFixed(1)})`);
  assert.equal(await page.getAttribute('#coach-face svg', 'data-mood'), 'concerned');
  const why = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('#coach-why')); return { border: s.borderTopWidth, style: s.borderTopStyle }; });
  assert.ok(parseFloat(why.border) >= 1 && why.style !== 'none', 'Why? has a border');
  assert.ok(await page.locator('#coach-why svg').count() === 1, 'and an icon');
  // A move that stops the mate says so, before the numbers.
  await page.click('#coach-chips .chip:nth-child(2)');
  await page.click('#coach-next');
  assert.match(await page.textContent('#coach-lines .is-now'), /^It stops Qxf7#, the mate White threatened\.$/);
  assert.deepEqual(page.errors, []);
  await context.close();
});

await check('My openings: the list of openings stays above the fold at 1440x900 once one is open', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript((text) => localStorage.setItem('gapfinder.results.v1', text), storedText());
  const page = await context.newPage();
  await page.goto(`${server.url}analysis.html?steps=100000&tab=openings`);
  await page.waitForSelector('#mine-list button');
  await page.click('#mine-list button');
  await page.waitForFunction(() => !document.querySelector('#compare').hidden);
  const list = await page.locator('#mine-list').boundingBox();
  assert.ok(list.y + list.height <= 900, `the list ends at ${Math.round(list.y + list.height)} px`);
  await context.close();
});

await check('coach: ask about a piece by clicking it', async () => {
  const page = await open('desktop', `?coach=on&fen=${FEN3}`);
  await settled(page);
  await page.click('#coach-ask');
  assert.match(await sayNow(page), /Click a piece/);
  const box = await page.$eval('#board', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, s: r.width / 8 }; });
  await page.mouse.click(box.x + box.s * 5.5, box.y + box.s * 5.5); // f3
  assert.equal(await sayNow(page), 'Your knight on f3 attacks the pawn on e5.');
  assert.ok(await marksOf(page, 'red') >= 1, 'the attack is drawn');
  assert.equal(await page.locator('#moves button').count(), 0, 'asking picked nothing up');
  await page.click('#coach-next');
  assert.match(await sayNow(page), /^It defends /);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('the bar number reads on its fill with the board flipped', async () => {
  const page = await open('desktop', '?fen=4k3/8/8/8/8/8/2QQ4/4K3%20w%20-%20-%200%201');
  await settled(page);
  const colours = () => page.evaluate(() => {
    const l = document.querySelector('#evalbar-label');
    const lum = (c) => { const [r, g, b] = c.match(/\d+/g).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    return { text: lum(getComputedStyle(l).color), fill: lum(getComputedStyle(document.querySelector('#evalbar-white')).backgroundColor), cls: l.className };
  });
  for (const flip of [false, true]) {
    if (flip) await page.click('#flip');
    const c = await colours();
    assert.match(c.cls, /on-white/);
    assert.ok(Math.abs(c.text - c.fill) > 100, `label readable on White's fill (flipped: ${flip})`);
    assert.equal(await page.$eval('#evalbar-label', (e) => getComputedStyle(e).fontFamily.includes('Mono')), false, 'sans');
    assert.ok(await page.$eval('#evalbar-label', (e) => parseFloat(getComputedStyle(e).fontSize)) >= 12);
  }
  await page.context().close();
});

await check('no window scroll while moving (10 moves, 1440x900 and 390x844)', async () => {
  const LINE = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3', 'd7d6', 'e1g1', 'e8g8', 'a2a4', 'a7a6', 'h2h3', 'h7h6', 'b2b4', 'c5a7', 'f1e1', 'c8e6'];
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, ...(w < 500 ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.goto(`${server.url}analysis.html?steps=100000&coach=on`);
    await page.waitForSelector('.pip');
    await page.evaluate(() => { document.querySelector('#position').open = true; });
    for (const start of [0, 60]) {
      await page.click('#start');
      await page.evaluate((y) => window.scrollTo(0, y), start);
      await page.waitForTimeout(100);
      const y0 = await page.evaluate(() => scrollY);
      for (const uci of LINE.slice(0, 10)) {
        await page.evaluate((u) => window.board.move(u.slice(0, 2), u.slice(2, 4)), uci);
        await page.waitForTimeout(80);
      }
      for (let i = 0; i < 10; i += 1) { await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(40); }
      for (let i = 0; i < 10; i += 1) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(40); }
      assert.equal(await page.evaluate(() => scrollY), y0, `${w}x${h} from ${start}: the window did not scroll`);
    }
    await context.close();
  }
});

await check('My openings: the usual line against the best line, why, and a click jumps the board', async () => {
  const context = await browser.newContext(DEVICES.desktop);
  await context.addInitScript((text) => localStorage.setItem('gapfinder.results.v1', text), storedText());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.goto(`${server.url}analysis.html?steps=100000&tab=openings`);
  await page.waitForSelector('#mine-list button');
  assert.match(await page.textContent('#mine-source'), /From your 4 analysed games/);
  for (const color of ['white', 'black']) {
    await page.click(`#mine-color [data-color=${color}]`);
    if (!(await page.locator('#mine-list button').count())) continue;
    await page.click('#mine-list button');
    await page.waitForFunction(() => /part at move|No clear improvement|Needs/.test(document.querySelector('#compare-status').textContent), null, { timeout: 120000 });
    assert.equal(await page.locator('.cmp-col').count(), 2);
    assert.match(await page.textContent('#coach-bubble'), /In your games you played|holds up/);
    await page.click('.cmp-col--best .cmp-mv >> nth=1');
    assert.equal(await page.locator('#moves [aria-current]').getAttribute('data-ply'), '2', 'the board jumped to the best line');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('.cmp-col--best [aria-current]').count(), 1, 'the arrow keys step through the line');
  }
  assert.deepEqual(page.errors, []);
  await context.close();
});

await check('Prep: a move gets a verdict and replies; save a line and drill it', async () => {
  const page = await open('desktop', '?tab=prep&coach=on');
  await page.evaluate(() => localStorage.removeItem('analysis.prep.v1'));
  await page.selectOption('#pick-family', { label: 'Italian Game' });
  await page.selectOption('#pick-line', { index: 1 });
  await page.waitForFunction(() => document.querySelectorAll('#moves button').length === 5);
  await page.evaluate(() => window.board.move('g8', 'f6'));
  await page.waitForFunction(() => !document.querySelector('#prep-move').hidden, null, { timeout: 60000 });
  assert.match(await page.textContent('#prep-move'), /Nf6/);
  await page.waitForFunction(() => !document.querySelector('#prep-replies').hidden);
  assert.ok(await page.locator('#prep-replies .reply').count() >= 1);
  assert.match(await page.textContent('#coach-title'), /Your move: Nf6/);
  await page.click('#prep-save');
  assert.equal(await page.locator('#rep-list .rep-row').count(), 1);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('analysis.prep.v1')).lines[0].ucis.length), 6);
  // Drill as White: the line's own moves are right, another one is put back with the line's move shown.
  await page.click('#rep-list [data-drill]');
  assert.equal(await page.locator('#moves button').count(), 0);
  await page.evaluate(() => window.board.move('d2', 'd4'));
  await page.waitForFunction(() => /your line goes e4/.test(document.querySelector('#coach-lines').textContent), null, { timeout: 5000 });
  for (const [ply, uci] of [[0, 'e2e4'], [2, 'g1f3'], [4, 'f1c4']]) {
    await page.waitForFunction((n) => document.querySelectorAll('#moves button').length === n, ply);
    await page.evaluate((u) => window.board.move(u.slice(0, 2), u.slice(2, 4)), uci);
  }
  await page.waitForFunction(() => /Line done/.test(document.querySelector('#coach-lines').textContent), null, { timeout: 5000 });
  assert.match(await page.textContent('#drill-text'), /Done/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

await check('phone: the coach fits and nothing overflows', async () => {
  const page = await open('phone', '?coach=on');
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
  const seed = (context) => context.addInitScript((text) => { localStorage.setItem('gapfinder.results.v1', text); localStorage.removeItem('analysis.prep.v1'); }, storedText());
  const SCENES = [
    ['explain', `?coach=on&steps=100000,500000,2000000&fen=${FEN3}`, async (page) => { await settled(page); await page.click('#coach-chips .chip:nth-child(2)'); await page.click('#coach-why'); }],
    ['openings', '?tab=openings&steps=100000', async (page) => {
      await page.click('#mine-list button');
      await page.waitForFunction(() => /part at move|No clear/.test(document.querySelector('#compare-status').textContent), null, { timeout: 120000 });
      await page.click('#coach-next');
    }],
    ['prep', '?tab=prep&steps=100000', async (page) => {
      await page.selectOption('#pick-family', { label: 'Italian Game' });
      await page.selectOption('#pick-line', { index: 1 });
      await page.waitForFunction(() => document.querySelectorAll('#moves button').length === 5);
      await page.evaluate(() => window.board.move('g8', 'f6'));
      await page.waitForFunction(() => !document.querySelector('#prep-replies').hidden, null, { timeout: 60000 });
      await page.click('#prep-save');
    }],
    ['piece', `?coach=on&steps=100000&fen=${FEN3}`, async (page) => {
      await settled(page);
      await page.click('#coach-ask');
      const box = await page.$eval('#board', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, s: r.width / 8 }; });
      await page.mouse.click(box.x + box.s * 5.5, box.y + box.s * 5.5);
    }],
  ];
  const SIZES = { 390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } };
  for (const [w, device] of Object.entries(SIZES)) {
    for (const theme of ['light', 'dark']) {
      for (const [name, query, act] of SCENES) {
        const context = await browser.newContext({ ...device, reducedMotion: 'reduce' });
        await seed(context);
        const page = await context.newPage();
        await page.goto(`${server.url}analysis.html${query}&theme=${theme}`);
        await page.waitForSelector('.pip');
        await act(page);
        await page.waitForTimeout(900);
        await page.screenshot({ path: join(OUT, `${name}-${w}-${theme}.png`), fullPage: w === '390' });
        await context.close();
      }
    }
  }
  // Pip on the practice card (play it out), at the first level of "Guide me".
  for (const [w, device] of Object.entries(SIZES)) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ ...device, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(`${server.url}play.html?level=1&theme=${theme}`);
      await page.waitForFunction(() => window.play && window.play.game.state === 'player', null, { timeout: 120000 });
      await page.click('.gc-ask');
      await page.waitForFunction(() => document.querySelector('.gc-step') && !document.querySelector('.gc-wait'), null, { timeout: 120000 });
      if (await page.locator('.gc-next').count()) await page.click('.gc-next');
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(OUT, `practice-${w}-${theme}.png`), fullPage: w === '390' });
      await context.close();
    }
  }
  // Pip explaining, frame by frame: each "Next" draws what the sentence is about (coach-frames/, and a GIF when ffmpeg is there).
  const frames = join(OUT, 'coach-frames');
  await mkdir(frames, { recursive: true });
  const context = await browser.newContext({ ...SIZES[1440] });
  await seed(context);
  const page = await context.newPage();
  await page.goto(`${server.url}analysis.html?tab=openings&steps=100000&theme=light`);
  await page.click('#mine-list button');
  await page.waitForFunction(() => /part at move|No clear/.test(document.querySelector('#compare-status').textContent), null, { timeout: 120000 });
  const clip = await page.evaluate(() => { const a = document.querySelector('.board-col').getBoundingClientRect(); const b = document.querySelector('#coach').getBoundingClientRect(); return { x: a.left, y: Math.min(a.top, b.top), width: b.right - a.left, height: Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top) }; });
  let n = 0;
  const frame = async () => { await page.waitForTimeout(700); await page.screenshot({ path: join(frames, `frame-${String(n++).padStart(2, '0')}.png`), clip }); };
  await frame();
  for (let i = 0; i < 6; i += 1) {
    if (await page.isVisible('#coach-next') && !(await page.isDisabled('#coach-next'))) await page.click('#coach-next');
    else if (await page.isVisible('#coach-why')) await page.click('#coach-why');
    else break;
    await frame();
  }
  await context.close();
  const { spawnSync } = await import('node:child_process');
  const gif = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '0.8', '-i', join(frames, 'frame-%02d.png'), '-vf', 'scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', join(OUT, 'coach-explaining.gif')]);
  if (gif.status !== 0) console.log('no GIF (ffmpeg missing); the frames are in coach-frames/');
  const noEngine = await open('desktop', '?theme=light', { block: true });
  await noEngine.waitForFunction(() => !document.querySelector('#engine-notice').hidden);
  await noEngine.screenshot({ path: join(OUT, 'no-engine-1280-light.png'), fullPage: true });
}
await browser.close();
server.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
