// Find the move does not keep the player waiting for the engine (#385). Playwright, Chromium and the fetched Stockfish.
//   NODE_PATH="$(npm root -g)" node --test site/js/replay/test/speed.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { ENGINE_FETCHED } from '../../engine/test/node-worker.mjs';
import { SAMPLE_GAMES } from '../sample.js';
import { Chess } from '../../../vendor/chess.js/chess.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = !chromium ? 'Playwright is not installed (set NODE_PATH to a folder that has it)' : !ENGINE_FETCHED ? 'Stockfish is not fetched (sh scripts/fetch_stockfish.sh)' : false;

let server, browser;
before(async () => { if (!skip) { server = await serve(); browser = await chromium.launch(); } });
after(async () => { await browser?.close(); server?.close(); });

const game = SAMPLE_GAMES.find((g) => g.id === 'sample-1');
const context = () => browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

/** Open the game; `held` stops the deep searches from answering until release() is called. */
async function open(ctx, { held = false } = {}) {
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.route(/chess\.com|lichess\.org/, (r) => r.abort());
  await page.addInitScript((hold) => {
    window.searches = [];
    const waiting = [];
    let holding = hold;
    window.release = () => { holding = false; for (const go of waiting.splice(0)) go(); };
    window.Worker = class extends Worker {
      postMessage(m) {
        if (!String(m).startsWith('go ')) { super.postMessage(m); return; }
        window.searches.push(m);
        if (holding && m.startsWith('go depth')) waiting.push(() => super.postMessage(m)); else super.postMessage(m);
      }
    };
  }, held);
  // again=1: the second visit asks the same position on purpose
  await page.goto(`${server.url}replay.html?game=${game.id}&again=1`);
  await page.waitForSelector('[data-act=start]');
  await page.click('#t-skip');
  await page.waitForSelector('[data-act=hint]');
  return { page, problems };
}

async function move(page, uci) {
  await page.locator('#board').evaluate((b) => b.scrollIntoView({ block: 'nearest', behavior: 'instant' })); // clicking a button may have scrolled the board off
  const box = await page.locator('#board').boundingBox();
  const black = game.player === 'black';
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
    await page.mouse.click(box.x + (((black ? 7 - f : f) + 0.5) * box.width) / 8, box.y + (((black ? r : 7 - r) + 0.5) * box.height) / 8);
  }
}

/** The position asked about (the page names its move) and a move in it that gives the queen or a piece away for nothing. */
async function question(page) {
  const n = Number(/move (\d+)/.exec(await page.textContent('.rp-over'))[1]);
  const { record } = game.moments.find((m) => m.record.move_number === n);
  const chess = new Chess(record.fen);
  const value = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const loses = chess.moves({ verbose: true }).filter((m) => !m.captured && !m.promotion).map((m) => {
    chess.move(m);
    const taken = Math.max(0, ...chess.moves({ verbose: true }).filter((x) => x.to === m.to && x.captured).map((x) => value[x.captured] - value[x.piece]));
    chess.undo();
    return { uci: m.from + m.to, taken };
  }).sort((a, b) => b.taken - a.taken);
  return { record, bad: loses[0].uci };
}

test('the pieces can be moved and a verdict is asked for while the deep search still runs; a hint waits for it', { skip, timeout: 60000 }, async () => {
  const ctx = await context();
  const { page, problems } = await open(ctx, { held: true });
  const { bad } = await question(page);
  assert.equal(await page.locator('[data-act=hint]').isEnabled(), true);
  const guide = page.locator('#coach .gc-ask');
  assert.equal(await guide.isDisabled(), true, 'the coach waits for the search too');
  await page.click('[data-act=hint]');
  assert.match(await page.textContent('#note'), /finishing its look/);
  assert.equal(await page.locator('.rp-hint.is-open').count(), 0, 'no hint from a search that is not finished');
  await move(page, bad);
  await page.waitForSelector('.rp-badge--pending', { state: 'attached' });
  assert.equal(await page.locator('.rp-result').count(), 0, 'no verdict before the search that gives it');
  await page.evaluate(() => release());
  await page.waitForSelector('.rp-result--bad');
  await page.waitForFunction(() => !document.querySelector('.rp-result .rp-spin'), null, { timeout: 30000 });
  assert.equal(await page.locator('.rp-result .rp-spin').count(), 0, 'the words have come in');
  assert.equal(await guide.isDisabled(), false, 'and is there again after a try made before it was done');
  assert.equal(await page.textContent('#note'), '');
  await page.click('[data-act=hint]');
  assert.equal(await page.locator('.rp-hint.is-open').count(), 1);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('after the answer the lines are there at once: the position is not searched again to the same depth, nor on the next visit', { skip, timeout: 60000 }, async () => {
  const ctx = await context();
  const first = await open(ctx);
  await first.page.click('[data-act=giveup]');
  await first.page.waitForSelector('#ex-lines .rp-eline-mv');
  const lines = await first.page.locator('#rows').textContent();
  await first.page.waitForTimeout(300); // the browser's store is written
  await first.page.close();
  const again = await open(ctx);
  assert.deepEqual((await again.page.evaluate(() => searches)).filter((s) => s.startsWith('go depth') && !s.includes('searchmoves')), [], 'the deep search is remembered');
  await again.page.click('[data-act=giveup]');
  await again.page.waitForSelector('#rows .rp-row');
  const best = (t) => /Best\s*([a-hKQRBNO][\w+#=-]*)/.exec(t)?.[1];
  assert.ok(best(lines), lines);
  assert.equal(best(await again.page.locator('#rows').textContent()), best(lines));
  assert.deepEqual(again.problems.concat(first.problems), []);
  await ctx.close();
});

test('no score is shown until the move is answered; then the bar and the lines are there, and hiding them is remembered (#405, #417)', { skip, timeout: 60000 }, async () => {
  const ctx = await context();
  const { page, problems } = await open(ctx);
  const { bad } = await question(page);
  const clean = async (when) => {
    assert.doesNotMatch(await page.locator('main').innerText(), /[+-]\d+\.\d|\bM\d|expected score|engine rates/, when);
    assert.equal(await page.getAttribute('#bar', 'data-on'), 'false', when);
  };
  await move(page, bad);
  await page.waitForSelector('.rp-result--bad');
  await page.waitForFunction(() => !document.querySelector('.rp-result .rp-spin'), null, { timeout: 30000 });
  assert.ok((await page.textContent('.rp-result--bad .rp-text')).trim().length > 20, 'a reason is given');
  await clean('after a wrong try');
  await page.click('[data-act=played]');
  await page.waitForTimeout(600);
  await clean('what was played');
  await page.click('[data-act=back]');
  await page.click('[data-act=giveup]');
  await page.waitForSelector('#rows .rp-row');
  await page.waitForSelector('#ex-lines .rp-eline-mv');
  assert.equal(await page.getAttribute('#bar', 'data-on'), 'true');
  // the verdict, the step buttons and the engine's lines are on the screen with the board, nothing scrolled (#418)
  assert.equal(await page.evaluate(() => scrollY), 0);
  for (const id of ['.rp-result', '#ex-back', '#ex-lines']) {
    const box = await page.locator(id).boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height, `${id} is in view`);
  }
  await page.click('#ex-scores');
  await clean('scores put away');
  assert.equal(await page.locator('#ex-lines').isVisible(), false);
  const again = await open(ctx);
  await again.page.click('[data-act=giveup]');
  await again.page.waitForSelector('#rows .rp-row');
  assert.equal(await again.page.getAttribute('#bar', 'data-on'), 'false', 'the choice is kept');
  assert.deepEqual(problems.concat(again.problems), []);
  await ctx.close();
});
