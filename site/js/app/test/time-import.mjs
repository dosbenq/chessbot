// Times one import in a real browser: N stubbed chess.com games, the real importers and the real engine
// (#285). Prints the calibration the depth cards were built from and the wall time of the run.
//
//   NODE_PATH="$(npm root -g)" node site/js/app/test/time-import.mjs [--games 50] [--preset standard] [--cores 4] [--url http://127.0.0.1:8285/]
//
// Without --url it serves site/ itself. The games are the twelve fixture games repeated with distinct
// headers, so a run has the length and the mix of positions of a real import, not their variety.

import { createRequire } from 'node:module';
import { serve } from './server.mjs';
import { FIXTURE_GAMES, FIXTURE_USER, stubNetwork } from './real-helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const count = Number(args.games ?? 50);
const preset = args.preset ?? 'standard';
const cores = args.cores ? Number(args.cores) : null;

const games = Array.from({ length: count }, (_, i) => FIXTURE_GAMES[i % FIXTURE_GAMES.length].replace(/\[Event "[^"]*"\]/, `[Event "Stub game ${i + 1}"]`));
const local = args.url ? null : await serve();
const url = args.url ?? local.url;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
if (cores) await ctx.addInitScript((n) => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n }), cores);
// one archive month holding every game, as chess.com lists them: oldest first
await stubNetwork(ctx, { games, user: FIXTURE_USER });
await ctx.route(/api\.chess\.com\/pub\/player\/[^/]+\/games\/archives$/, (r) => r.fulfill({
  status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
  body: JSON.stringify({ archives: [`https://api.chess.com/pub/player/${FIXTURE_USER}/games/2026/12`] }),
}));
await ctx.route(/api\.chess\.com\/pub\/player\/[^/]+\/games\/2026\/12$/, (r) => r.fulfill({
  status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
  body: JSON.stringify({ games: [...games].reverse().map((pgn, i) => ({ pgn, url: `https://www.chess.com/game/live/${i}`, rules: 'chess' })) }),
}));
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('page error:', e.message));
await page.goto(`${url}?livepace=0`);
await page.waitForFunction(() => document.querySelector('#depth').dataset.status === 'ready', null, { timeout: 120000 });
const cardText = await page.textContent('#depth-note');
const workers = await page.evaluate(() => navigator.hardwareConcurrency);
await page.fill('#username', FIXTURE_USER);
await page.check(`#depth input[value="${preset}"]`, { force: true });
const t0 = Date.now();
await page.press('#username', 'Enter');
await page.waitForFunction(() => ['done', 'network', 'error'].includes(document.body.dataset.state), null, { timeout: 3600000 });
const ms = Date.now() - t0;
const state = await page.evaluate(() => document.body.dataset.state);
const stored = await page.evaluate(async () => JSON.parse((await (await import(new URL('js/app/store.js', location.href).href)).browser.all()).get('gapfinder.results.v1') || 'null'));
console.log(JSON.stringify({
  state, games: stored?.games?.length ?? 0, positions: stored?.report?.positions?.length ?? 0, engine: stored?.report?.engine?.name ?? stored?.report?.engine,
  cores: workers, seconds: Math.round(ms / 100) / 10, secondsPerGame: Math.round(ms / count / 10) / 100, note: cardText,
}));
await browser.close();
local?.close();
