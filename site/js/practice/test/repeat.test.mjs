// Practised positions do not come up again, in the browser (#388): done in find the move, gone from the puzzles, and
// the other way round; the engine follows the moves made after an answer; nothing gives the answer away before a try.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/practice/test/repeat.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (!skip) { server = await serve(); browser = await chromium.launch(); } });
after(async () => { await browser?.close(); server?.close(); });

/** One visitor with stored games; ``go`` opens pages that share its storage. */
async function visitor(results = storedResults()) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((v) => { if (!localStorage.getItem('gapfinder.results.v1')) localStorage.setItem('gapfinder.results.v1', v); }, JSON.stringify(results));
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  return { ctx, page, problems, go: (path) => page.goto(`${server.url}${path}${path.includes('?') ? '&' : '?'}motion=reduce`) };
}
const place = (fen) => fen.split(' ').slice(0, 3).join(' ');
const report = () => storedResults().report.positions;
/** The gap with the most different positions of the player's. */
const gapOf = () => {
  const by = new Map();
  for (const p of report()) by.set(p.gap.label, (by.get(p.gap.label) || new Set()).add(place(p.record.fen)));
  return [...by].sort((a, b) => b[1].size - a[1].size)[0];
};
const LONG = { timeout: 60000 };

test('own positions: each comes once, the next visit goes on with a new one, and the end offers something else', { skip }, async () => {
  const [gap, all] = gapOf();
  const { ctx, page, problems, go } = await visitor();
  const seen = [];
  for (let i = 0; i < all.size; i += 1) {
    await go(`puzzles.html?gap=${gap}&source=own`); // a new visit each time
    await page.waitForSelector('#stage:not([hidden])');
    seen.push(place(await page.evaluate(() => puzzles.S.puzzle.fen)));
    assert.match(await page.locator('.pz-count').textContent(), new RegExp(`^${i + 1} of ${all.size}$`));
    await page.click('#btn-show');
    await page.waitForSelector('#btn-next:not([hidden])');
  }
  assert.deepEqual([...new Set(seen)].sort(), [...all].sort(), 'every position once');
  await go(`puzzles.html?gap=${gap}&source=own`);
  await page.waitForSelector('#empty:not([hidden])');
  assert.match(await page.locator('#empty-sub').textContent(), /already done all/);
  await page.locator('#empty-actions .btn', { hasText: 'again' }).click();
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(await page.locator('.pz-count').textContent(), /^1 of/);
  await page.click('#btn-show');
  await page.waitForSelector('#btn-next:not([hidden])');
  await page.click('#btn-next');
  await page.reload(); // going through them again goes on where it was
  await page.waitForSelector('#stage:not([hidden])');
  assert.match(await page.locator('.pz-count').textContent(), /^2 of/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a Lichess puzzle that was done is not the first one again', { skip }, async () => {
  const { ctx, page, go } = await visitor();
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    await go(i === 1 ? 'puzzles.html?theme=fork' : 'puzzles.html?gap=hung_piece&source=lichess');
    await page.waitForSelector('#stage:not([hidden])');
    ids.push(await page.evaluate(() => puzzles.S.puzzle.id));
    while (await page.locator('#btn-next').isHidden()) {
      await page.waitForFunction(() => !puzzles.S.busy || !document.querySelector('#btn-next').hidden);
      if (await page.locator('#btn-show').isVisible()) await page.click('#btn-show');
    }
  }
  assert.equal(new Set(ids).size, 3, ids.join());
  await ctx.close();
});

test('done in find the move: gone from the puzzles, and find the move itself goes on to new ones', { skip }, async () => {
  const { ctx, page, problems, go } = await visitor();
  const target = report().find((p) => p.gap.label === 'hung_piece'); // one clear best move, so it is asked
  await go(`replay.html?game=${target.game.index}&ply=${target.record.ply}`);
  await page.waitForSelector('[data-act=giveup]:not([disabled])', LONG);
  assert.equal(await page.locator('#board .cb-marks-layer .cb-mark').count(), 0, 'no arrow on the question');
  await page.click('[data-act=giveup]');
  await page.waitForSelector('#explore:not([hidden])', LONG);
  await go(`puzzles.html?gap=${target.gap.label}&source=own`);
  await page.waitForSelector('#stage:not([hidden]), #empty:not([hidden])');
  const left = await page.evaluate(() => puzzles.S.queue.slice(puzzles.S.index).map((q) => q.fen));
  if (await page.locator('#stage').isVisible()) assert.ok(!left.map(place).includes(place(target.record.fen)));
  else assert.match(await page.locator('#empty-sub').textContent(), /already done all/);
  // The other way round: everything done, so the game says so instead of asking again.
  await page.evaluate((keys) => localStorage.setItem('gf-practised', JSON.stringify(keys)), report().map((p) => place(p.record.fen)));
  await go(`replay.html?game=${target.game.index}`);
  await page.waitForFunction(() => /All done in this game/.test(document.querySelector('#panel').textContent), null, LONG);
  // A link that names the position still asks it: the player chose it.
  await go(`replay.html?game=${target.game.index}&ply=${target.record.ply}`);
  await page.waitForSelector('[data-act=giveup]', LONG);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the engine follows every move made after a puzzle, however quickly they come', { skip }, async () => {
  const { ctx, page, problems, go } = await visitor();
  await go('puzzles.html?gap=hung_piece&source=lichess&band=800&data=sample');
  await page.waitForSelector('#stage:not([hidden])');
  while (await page.locator('#btn-next').isHidden()) {
    await page.waitForFunction(() => !puzzles.S.busy || !document.querySelector('#btn-next').hidden);
    if (await page.locator('#btn-show').isVisible()) await page.click('#btn-show');
  }
  await page.waitForSelector('#free:not([hidden])');
  // Four moves in a row, each with the coach's word about it: they used to queue ahead of the board's own number.
  const box = await page.locator('#board').boundingBox();
  for (let i = 0; i < 4; i += 1) {
    const at = await page.evaluate(() => {
      const { board } = puzzles.S;
      const m = board.chess.moves({ verbose: true }).find((x) => !x.promotion && !x.san.includes('#'));
      const xy = (sq) => { const f = sq.charCodeAt(0) - 97; const r = Number(sq[1]) - 1; return board.orientation === 'black' ? [7 - f, r] : [f, 7 - r]; };
      return m && [xy(m.from), xy(m.to)];
    });
    if (!at) break;
    for (const [x, y] of at) await page.mouse.click(box.x + ((x + 0.5) * box.width) / 8, box.y + ((y + 0.5) * box.height) / 8);
    await page.waitForTimeout(150);
  }
  const t0 = Date.now();
  await page.waitForFunction(() => !document.querySelector('#bar').classList.contains('is-idle'), null, { timeout: 8000 });
  assert.ok(Date.now() - t0 < 8000);
  // The lines are read beside the board, and a line played from the keyboard leaves the keyboard there.
  await page.waitForSelector('#free-lines:not(.is-early) .rp-eline-mv', LONG);
  const [board, lines] = [await page.locator('#board').boundingBox(), await page.locator('#free-lines').boundingBox()];
  assert.ok(lines.x > board.x + board.width, 'beside the board');
  await page.locator('#free-lines .rp-eline-mv').first().focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#free-lines')), true);
  // Off the board the keys are the page's again.
  await page.click('#tabs [data-tab=themes]');
  await page.waitForSelector('#theme-grid .mb');
  await page.evaluate(() => scrollTo(0, 400));
  await page.keyboard.press('Home');
  await page.waitForFunction(() => scrollY === 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('nothing gives an answer away before a try: theme cards draw no move', { skip }, async () => {
  const { ctx, page, go } = await visitor();
  await go('puzzles.html?tab=themes');
  await page.waitForSelector('#theme-grid .mb');
  assert.equal(await page.locator('#theme-grid .mb-arrow').count(), 0);
  await go('puzzles.html?tab=you');
  await page.waitForSelector('#you:not([hidden])');
  await ctx.close();
});
