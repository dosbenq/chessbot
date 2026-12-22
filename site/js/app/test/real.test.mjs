// The real path in a browser (CB-26, #229): the page's own importers and the real
// WebAssembly engine (Stockfish, #285), with only the two sites' APIs intercepted and answered
// with the fixture games. Needs Playwright and the fetched engine (skipped otherwise):
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/real.test.mjs
//
// The live network (api.chess.com, lichess.org) is not used here.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { serve, SITE } from './server.mjs';
import { stubNetwork, FIXTURE_GAMES, FIXTURE_PGN, FIXTURE_USER } from './real-helpers.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const engineBuilt = existsSync(`${SITE}/engine-sf/stockfish.wasm`);
const skip = !chromium ? 'Playwright is not installed' : !engineBuilt ? 'Stockfish is not fetched (sh scripts/fetch_stockfish.sh)' : false;

let server, browser;
// The no-engine test needs only Playwright, so the browser starts whenever Playwright is there.
before(async () => { if (!chromium) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

const GAMES4 = FIXTURE_GAMES.slice(0, 4);

// cores: what navigator.hardwareConcurrency says, so how many engine workers the run uses (cores - 1, at most 4).
// The default of 2 is one worker: the live-view tests below watch a run that is slow enough to be seen.
async function open({ stub = {}, query = '', width = 1280, height = 800, cores = 2 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await ctx.addInitScript((n) => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n }), cores);
  const log = await stubNetwork(ctx, { games: GAMES4, ...stub });
  const page = await ctx.newPage();
  page.log = log;
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.problems.push(m.text()); });
  await page.goto(`${server.url}?livepace=0.1${query}`);
  await page.waitForFunction(() => document.querySelector('#depth').dataset.status === 'ready', null, { timeout: 60000 });
  return page;
}
const waitState = (page, s, timeout = 120000) => page.waitForFunction((x) => document.body.dataset.state === x, s, { timeout });
/** What the browser has kept, wherever that is (../store.js). */
const stored = (page) => page.evaluate(async () => JSON.parse((await (await import(new URL('js/app/store.js', location.href).href)).browser.all()).get('gapfinder.results.v1') ?? 'null'));

test('the board keeps its place and size from the start of the run to the end (#408)', { skip }, async () => {
  for (const [width, height] of [[1440, 900], [1000, 760]]) {
    const page = await open({ width, height });
    await page.evaluate(() => { // every frame: where the board on show is
      window.places = {};
      const look = () => {
        const board = [...document.querySelectorAll('.cb-board')].map((b) => b.getBoundingClientRect()).find((r) => r.width);
        const key = board ? [board.left, board.top + scrollY, board.width].map(Math.round).join(',') : 'no board';
        const when = document.body.dataset.live === 'on' ? 'live' : document.body.dataset.state;
        (window.places[key] ??= new Set()).add(when);
        requestAnimationFrame(look);
      };
      look();
    });
    await page.fill('#username', FIXTURE_USER);
    await page.check('#depth input[value="quick"]', { force: true });
    await page.press('#username', 'Enter');
    await waitState(page, 'done');
    await page.waitForTimeout(300);
    const places = await page.evaluate(() => Object.entries(window.places).map(([k, v]) => [k, [...v]]));
    assert.ok(places.some(([, when]) => when.includes('live')), 'the analysis was shown');
    assert.equal(places.length, 1, `one place at ${width} px: ${JSON.stringify(places)}`);
    await page.context().close();
  }
});

test('a chess.com run: real import, live view of the real games, results saved, done leads on', { skip }, async () => {
  const page = await open();
  assert.match(await page.textContent('#depth-note'), /a game on this device/);
  await page.fill('#username', FIXTURE_USER);
  await page.check('#depth input[value="quick"]', { force: true });
  await page.press('#username', 'Enter');
  await waitState(page, 'importing');
  // while the games load, the picture is one of the player's own
  await page.waitForFunction(() => /Your games, loaded|From game/.test(document.querySelector('#caption-kicker').textContent), null, { timeout: 60000 });
  assert.match(await page.textContent('#caption-text'), /You played (White|Black) against rook_hunter/);
  // the live view appears with the first finished game and shows its real moves
  await page.waitForSelector('.lv', { timeout: 120000 });
  assert.equal(await page.evaluate(() => document.body.dataset.live), 'on');
  await page.waitForFunction(() => /vs rook_hunter\d+/.test(document.querySelector('.lv-game').textContent), null, { timeout: 60000 });
  assert.match(await page.textContent('.lv-game'), /kestrel_fan/);
  await waitState(page, 'done');
  assert.equal(await page.evaluate(() => document.body.dataset.live ?? null), null, 'the live view comes down');
  assert.equal(await page.textContent('#outcome-title'), 'Your report is ready');
  assert.equal(await page.getByRole('link', { name: 'See your gaps' }).getAttribute('href'), 'report.html');
  assert.equal(await page.getByRole('link', { name: 'Start fixing them' }).getAttribute('href'), 'plan.html');
  assert.equal(await page.getByText(/another player/i).count(), 0);
  assert.match(page.log[0], /api\.chess\.com\/pub\/player\/kestrel_fan\/games\/archives/);
  const r = await stored(page);
  assert.equal(r.version, 1);
  assert.equal(r.report.player.username, FIXTURE_USER);
  assert.equal(r.report.games.analysed, 4);
  assert.equal(r.report.engine.nodes, 12000);
  assert.equal(r.games.length, 4);
  assert.ok(r.games.every((g) => g.records.length && g.pgn));
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('Lichess: one streamed request with the right headers and limit, then a report', { skip }, async () => {
  const page = await open({ query: '' });
  await page.click('#site-switch [data-site="lichess"]');
  await page.fill('#username', FIXTURE_USER);
  await page.check('#depth input[value="quick"]', { force: true });
  await page.press('#username', 'Enter');
  await waitState(page, 'done');
  assert.match(page.log.at(-1), /^https:\/\/lichess\.org\/api\/games\/user\/kestrel_fan\?max=20&pgnInJson=false/);
  assert.equal((await stored(page)).report.player.site, 'lichess');
  await page.context().close();
});

test('a PGN pasted in needs no network and no name', { skip }, async () => {
  const page = await open();
  await page.click('#site-switch [data-site="pgn"]');
  await page.press('#username', 'Enter');
  assert.match(await page.textContent('#entry-message'), /Paste your games or choose a PGN file first/);
  await page.fill('#pgn-text', FIXTURE_PGN.split(/\n\n(?=\[Event )/).slice(0, 2).join('\n\n'));
  assert.match(await page.textContent('#pgn-status'), /2 games found/);
  await page.press('#username', 'Enter');
  await waitState(page, 'done');
  assert.equal(page.log.length, 0, 'no request to either site');
  const r = await stored(page);
  assert.equal(r.report.player.username, FIXTURE_USER);
  assert.equal(r.report.player.site, 'pgn');
  assert.equal(r.games.length, 2);
  await page.context().close();
});

test('a PGN file is read into the box', { skip }, async () => {
  const page = await open();
  await page.click('#site-switch [data-site="pgn"]');
  await page.setInputFiles('#pgn-file', { name: 'games.pgn', mimeType: 'text/plain', buffer: Buffer.from(FIXTURE_PGN) });
  await page.waitForFunction(() => /12 games found/.test(document.querySelector('#pgn-status').textContent));
  await page.context().close();
});

test('cancel stops the analysis at once and keeps nothing', { skip }, async () => {
  const page = await open();
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await waitState(page, 'analysing');
  await page.click('#cancel');
  assert.equal(await page.evaluate(() => document.body.dataset.state), 'cancelled');
  assert.equal(await page.evaluate(() => document.body.dataset.live ?? null), null);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => document.body.dataset.state), 'cancelled');
  assert.equal(await stored(page), null);
  await page.context().close();
});

test('an unknown player, and a site that cannot be reached, are said plainly', { skip }, async () => {
  let page = await open();
  await page.fill('#username', 'no_such_player');
  await page.press('#username', 'Enter');
  await waitState(page, 'unknown');
  assert.match(await page.textContent('#entry-message'), /couldn't find no_such_player on chess\.com/);
  await page.context().close();

  page = await open({ stub: { status: 500 } });
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await waitState(page, 'network');
  assert.match(await page.textContent('#outcome-title'), /Couldn't reach chess\.com/);
  await page.getByRole('button', { name: 'Use a PGN file instead' }).click();
  assert.equal(await page.isVisible('#pgn-text'), true);
  await page.context().close();
});

test('a rate limit is explained after one wait', { skip }, async () => {
  const page = await open({ stub: { status: 429 } });
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await waitState(page, 'network', 30000);
  assert.match(await page.textContent('#outcome-title'), /asked us to slow down/);
  assert.equal(page.log.length, 2, 'asked, waited, asked once more');
  await page.context().close();
});

test('with no engine files the page says so and offers the build command', { skip: chromium ? false : skip }, async () => {
  const ctx = await browser.newContext();
  await ctx.route(/\/engine-sf\//, (r) => r.fulfill({ status: 404, body: 'not found' }));
  await stubNetwork(ctx, { games: GAMES4 });
  const page = await ctx.newPage();
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelector('#depth').dataset.status === 'failed', null, { timeout: 30000 });
  assert.match(await page.textContent('#depth-note'), /sh scripts\/fetch_stockfish\.sh/);
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await waitState(page, 'network', 30000);
  assert.match(await page.textContent('#outcome-title'), /engine is not here/);
  assert.match(await page.textContent('#outcome-code'), /sh scripts\/fetch_stockfish\.sh/);
  await ctx.close();
});

test('390 px during a real run: nothing overflows sideways', { skip }, async () => {
  const page = await open({ width: 390, height: 844 });
  await page.fill('#username', FIXTURE_USER);
  await page.press('#username', 'Enter');
  await page.waitForSelector('.lv', { timeout: 120000 });
  await page.waitForTimeout(800);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, `horizontal overflow ${over}px`);
  const board = await page.evaluate(() => document.querySelector('.lv-board').getBoundingClientRect().width);
  assert.ok(board >= 200, `the board is ${board}px wide`);
  await page.context().close();
});

// ---- the engine pool (#274)

/** One standard-sized run of the four fixture games on a device with this many cores; returns what was stored and what the page did. */
async function runWith(cores) {
  const page = await open({ cores });
  const peak = { workers: 0 };
  const watch = setInterval(() => { peak.workers = Math.max(peak.workers, page.workers().length); }, 20);
  await page.fill('#username', FIXTURE_USER);
  await page.check('#depth input[value="quick"]', { force: true });
  await page.press('#username', 'Enter');
  await waitState(page, 'done');
  clearInterval(watch);
  const results = await stored(page);
  results.savedAt = '';
  const scripts = await page.evaluate(() => [...document.querySelectorAll('script[src*="stockfish"], script[src*="engine-worker"]')].length);
  await page.waitForTimeout(300);
  const left = page.workers().length;
  const problems = page.problems;
  await page.context().close();
  return { results, peak: peak.workers, scripts, left, problems };
}

test('four workers give the same stored results as one, add no script to the page and end the extra workers', { skip }, async () => {
  const one = await runWith(2); // cores - 1 = one worker
  const four = await runWith(5); // cores - 1 = four workers
  assert.equal(one.peak, 1);
  assert.equal(four.peak, 4, 'four engine workers searched');
  assert.deepEqual(four.results, one.results, 'identical scores, gaps and records');
  assert.ok(four.results.report.positions.length > 0 && four.results.games.length === 4);
  assert.equal(four.scripts, 0, 'the engine runs in workers: no engine script is added to the page');
  assert.deepEqual([one.problems, four.problems], [[], []], 'no page error, such as an identifier declared twice');
  assert.equal(four.left, 1, 'only the shared worker is left once the run is over');
});

test('stopping a run in the browser ends the extra workers', { skip }, async () => {
  const page = await open({ cores: 5 });
  await page.fill('#username', FIXTURE_USER);
  await page.check('#depth input[value="quick"]', { force: true });
  await page.press('#username', 'Enter');
  await page.waitForFunction(() => document.body.dataset.state === 'analysing', null, { timeout: 60000 });
  assert.ok(page.workers().length >= 2);
  await page.evaluate(() => document.querySelector('#cancel').click());
  await waitState(page, 'cancelled', 30000);
  await page.waitForTimeout(500);
  assert.equal(page.workers().length, 1);
  await page.context().close();
});
