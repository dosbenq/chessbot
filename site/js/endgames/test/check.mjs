// Browser checks and review screenshots for the endgames page (#243). Serves site/ over http, plays
// real positions against the WebAssembly engine in Chromium, and fails on a console error, a
// horizontal overflow at 390 px, or a broken flow (a win, a wrong try and the hint, a take-back,
// saved progress, your own mistakes, the page without the engine). Then writes screenshots, light
// and dark, desktop and phone, into site/endgames-shots/.
//
//   sh scripts/build_wasm.sh site/engine      (once; the engine files are git-ignored)
//   NODE_PATH="$(npm root -g)" node site/js/endgames/test/check.mjs [--no-shots]

import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const SITE = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const OUT = join(SITE, 'endgames-shots');
const shots = !process.argv.includes('--no-shots');
const haveEngine = existsSync(join(SITE, 'engine', 'engine-worker.js'));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.cbni': 'application/octet-stream' };
function serve() {
  const server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(SITE, path));
    if (!file.startsWith(SITE)) { res.writeHead(403).end(); return; }
    try {
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() })));
}

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

async function open(device, theme, query = '', { storage = null, noEngine = false } = {}) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, reducedMotion: 'reduce' });
  if (storage) await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  if (noEngine) await ctx.route('**/engine/engine-worker.js', (r) => r.fulfill({ status: 404, body: '' }));
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}endgames.html?theme=${theme}${query}`);
  await page.waitForFunction(() => window.eg && window.eg.engineState !== 'loading', null, { timeout: 30000 });
  return { ctx, page, problems };
}
const text = (page, sel) => page.textContent(sel);
const idle = (page) => page.waitForFunction(() => !window.eg.busy || window.eg.over, null, { timeout: 30000 });
const play = async (page, uci) => {
  await page.evaluate((u) => window.eg.userMove(u), uci);
  await idle(page);
};
/** Play the engine's own best move for the player until the position is over (at most `max` moves). */
async function solve(page, max = 40) {
  for (let i = 0; i < max; i++) {
    if (await page.evaluate(() => !!window.eg.over)) return;
    const uci = await page.evaluate(async () => (await window.eg.engine.analyse({ fen: window.eg.board.fen(), nodes: 300000 })).bestmove);
    await play(page, uci);
  }
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const RESULTS = {
  version: 1, savedAt: '2026-12-17T10:00:00Z',
  report: {
    player: { username: 'sample_player', site: 'chesscom', rating: 1462, band: 1450, nextBand: 1600 },
    games: { analysed: 2, from: '1 December 2026', to: '12 December 2026' },
    engine: { nodes: 60000, threshold: 0.15 }, gaps: {}, norms: { 1450: {}, 1600: {} }, positions: [],
  },
  games: [
    { index: 0, headers: {}, color: 'white', pgn: '', records: [
      { ply: 80, move_number: 41, color: 'white', fen: '3k4/8/3K4/3P4/8/8/8/8 w - - 4 41', move: 'd6e5', best: 'd6e6', san: 'Ke5', best_line: ['d6e6'], reply_line: [], drop: 0.45, expected_before: 0.95, severity: 'blunder' },
      { ply: 92, move_number: 47, color: 'white', fen: '4k3/8/8/4KP2/8/8/8/8 w - - 2 47', move: 'e5d5', best: 'e5e6', san: 'Kd5', best_line: ['e5e6'], reply_line: [], drop: 0.4, expected_before: 0.95, severity: 'blunder' },
      { ply: 60, move_number: 31, color: 'white', fen: '8/5k2/4p3/3pP3/3P4/2K2B2/8/2b5 w - - 0 31', move: 'f3e2', best: 'c3b4', san: 'Be2', best_line: ['c3b4'], reply_line: [], drop: 0.2, expected_before: 0.6, severity: 'mistake' },
    ] },
    { index: 1, headers: {}, color: 'black', pgn: '', records: [
      { ply: 90, move_number: 45, color: 'black', fen: '4k3/8/r7/3KP3/8/8/8/6R1 b - - 5 63', move: 'a6c6', best: 'e8f7', san: 'Rc6', best_line: ['e8f7'], reply_line: [], drop: 0.6, expected_before: 0.5, severity: 'blunder' },
    ] },
  ],
};

if (haveEngine) {
  await check('loads a lesson, no console errors, the course and the panel are filled in', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', '&lesson=lucena');
    assert.equal(await page.locator('#stages > li').count(), 5);
    assert.equal(await text(page, '#lesson-title'), 'The Lucena position (a win)');
    assert.equal(await page.locator('#positions button').count(), 2);
    assert.match(await text(page, '#goal-text'), /promote the pawn/);
    assert.equal(await page.locator('.eg-stage-btn[aria-pressed="true"]').getAttribute('data-stage'), 'rook-endings');
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('a win is judged on the board, saved, and offers the next position', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', '&lesson=queen-mate&pos=1');
    await solve(page);
    assert.equal(await page.evaluate(() => window.eg.over.state), 'success');
    assert.equal(await text(page, '#status-head'), 'Done.');
    assert.equal(await page.locator('#btn-next').isVisible(), true);
    assert.equal(await text(page, '#btn-next'), 'Next position');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gapfinder.endgames.v1')));
    assert.ok(saved.solved['qm-1']);
    await page.reload();
    await page.waitForFunction(() => window.eg && window.eg.engineState !== 'loading');
    assert.equal(await page.locator('#positions button').first().textContent().then((t) => /Solved/.test(t)), true);
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('a wrong try is noticed, the hint then shows the engine move, and take back restores the position', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', '&lesson=opposition&pos=1');
    const start = await page.evaluate(() => window.eg.board.fen());
    await play(page, 'd6e5'); // steps back to the fifth rank and lets the draw in
    assert.equal(await page.evaluate(() => window.eg.slipped), true);
    // King and pawn against king: the exact result is known, so the move ends the try at once.
    assert.equal(await text(page, '#status-head'), 'Not this time.');
    assert.match(await text(page, '#status-sub'), /gave the win away/);
    await page.click('#btn-back');
    assert.equal(await page.evaluate(() => window.eg.board.fen()), start);
    await page.click('#btn-hint');
    await page.waitForFunction(() => /move/.test(document.querySelector('#status-head').textContent) && !/thought/.test(document.querySelector('#status-head').textContent));
    assert.match(await text(page, '#status-sub'), /shown on the board/);
    assert.ok(await page.locator('.cb-marks *').count() > 0, 'an arrow is drawn');
    assert.equal(await page.evaluate(() => window.eg.attempt.played), 0);
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('a failed try says why and offers to start again', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', '&lesson=queen-mate&pos=2');
    await play(page, 'g5g6'); // stalemate: the lone king has no move
    assert.equal(await page.evaluate(() => window.eg.over.state), 'fail');
    assert.match(await text(page, '#status-sub'), /Stalemate/);
    await page.click('#btn-restart');
    assert.equal(await page.evaluate(() => !!window.eg.over), false);
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('your own endgame mistakes are listed, matched to lessons, and playable', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', '', { storage: { 'gapfinder.results.v1': JSON.stringify(RESULTS) } });
    assert.match(await text(page, '#own-note'), /From your games, sample_player/);
    assert.equal(await page.locator('.eg-item').count(), 4);
    const groups = await page.locator('.eg-group-title').allTextContents();
    assert.deepEqual(groups, ['Opposition', 'Key squares', 'The Philidor position (a draw)', 'General endgame practice']);
    await page.click('[data-own="own-0-80"]');
    assert.equal(await page.evaluate(() => window.eg.mode), 'own');
    await play(page, 'd6e5'); // wrong
    await page.waitForFunction(() => !window.eg.busy);
    assert.match(await text(page, '#status-head'), /Not that one/);
    await play(page, 'd6e6');
    assert.equal(await page.evaluate(() => window.eg.over.state), 'success');
    assert.match(await text(page, '#status-sub'), /Practise this idea: Opposition/);
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('no stored games: sample positions with a one-line note', async () => {
    const { ctx, page, problems } = await open('desktop', 'light');
    assert.match(await text(page, '#own-note'), /Sample positions/);
    assert.equal(await page.locator('.eg-item').count(), 3);
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('390 px wide: no sideways scroll, every pointer target is large enough', async () => {
    const { ctx, page } = await open('phone', 'light', '&lesson=rook-mate', { storage: { 'gapfinder.results.v1': JSON.stringify(RESULTS) } });
    assert.equal(await overflow(page), 0);
    const small = await page.evaluate(() => [...document.querySelectorAll('button, a.btn, .eg-link')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40).map((b) => b.className));
    assert.deepEqual(small, []);
    await ctx.close();
  });

  await check('keyboard: the course, the positions and the actions are reachable and labelled', async () => {
    const { ctx, page } = await open('desktop', 'light', '&lesson=philidor');
    const unlabelled = await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length);
    assert.equal(unlabelled, 0);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.className.includes('skip')), true);
    assert.equal(await page.locator('#board').getAttribute('aria-roledescription'), 'chess board');
    assert.equal(await page.locator('#status').getAttribute('role'), 'status');
    await ctx.close();
  });
}

await check('without the engine files the page still reads, and says so', async () => {
  const { ctx, page, problems } = await open('desktop', 'light', '&lesson=lucena', { noEngine: true });
  assert.equal(await page.evaluate(() => window.eg.engineState), 'missing');
  assert.match(await text(page, '#status-head'), /engine is not available/);
  assert.equal(await page.locator('#btn-hint').isDisabled(), true);
  assert.equal(await text(page, '#lesson-title'), 'The Lucena position (a win)');
  assert.deepEqual(problems.filter((p) => !/404|Failed to load resource/.test(p)), []);
  await ctx.close();
});

if (shots && haveEngine) {
  await mkdir(OUT, { recursive: true });
  for (const device of ['desktop', 'phone']) {
    for (const theme of ['light', 'dark']) {
      const storage = { 'gapfinder.results.v1': JSON.stringify(RESULTS) };
      const mid = await open(device, theme, '&lesson=opposition&pos=2', { storage });
      await mid.page.waitForTimeout(400);
      await mid.page.screenshot({ path: join(OUT, `lesson-${device}-${theme}.png`), fullPage: true });
      await mid.ctx.close();

      const won = await open(device, theme, '&lesson=queen-mate&pos=1', { storage });
      await solve(won.page);
      await won.page.waitForTimeout(300);
      await won.page.screenshot({ path: join(OUT, `solved-${device}-${theme}.png`), fullPage: true });
      await won.ctx.close();

      const slip = await open(device, theme, '&lesson=opposition&pos=1', { storage });
      await play(slip.page, 'd6e5');
      await slip.page.click('#btn-hint');
      await slip.page.waitForFunction(() => document.querySelector('#status-head').textContent.includes('engine'));
      await slip.page.waitForTimeout(300);
      await slip.page.screenshot({ path: join(OUT, `hint-${device}-${theme}.png`), fullPage: true });
      await slip.ctx.close();

      const own = await open(device, theme, '&own=own-0-80', { storage });
      await own.page.waitForTimeout(300);
      await own.page.screenshot({ path: join(OUT, `own-${device}-${theme}.png`), fullPage: true });
      await own.ctx.close();
    }
  }
}

await browser.close();
server.close();
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1); }
console.log('all checks passed');
