// The finish screen says what the report says (GF-9): same gaps, same order, and nothing seen in
// fewer than 3 games is called a habit. The engine is left out: real-adapter.js is swapped for one
// that hands made-up games to the real buildResults and tally.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/shell-finish.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from './server.mjs';
import { recordOf } from '../../report/test/records.mjs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  chromium = null;
}

const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;

before(async () => {
  if (skip) return;
  server = await serve();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** A cause whose record stands for a group in the plans below. */
const RECORDS = Object.fromEntries(Object.entries({
  hung_piece: 'hung_piece', missed_tactic: 'missed_fork', king_safety: 'exposed_king', bad_trade: 'bad_trade', other: 'other',
}).map(([group, cause]) => [group, recordOf(cause)]));

/** ``plan``: {group: [number of games it showed up in, drop in expected score]}. */
const stub = (total, plan) => `
import { buildResults, saveResults, tally } from './results.js';
import { withCauses } from '../report/causes.js';

export class RealAdapter {
  async calibrate() { return { msPerGame: 1000 }; }
  async run({ username }, emit) {
    const plan = ${JSON.stringify(plan)};
    const records = ${JSON.stringify(RECORDS)};
    const games = Array.from({ length: ${total} }, (_, index) => ({
      index, color: 'white', headers: { White: username, Black: 'rival', Date: '2026.12.01' },
      moves: [{ expected_before: 0.9, clock: null, initial_clock: null }], gaps: [],
    }));
    const positions = [];
    for (const [group, [count, drop]] of Object.entries(plan)) {
      for (let index = 0; index < count; index += 1) {
        const p = { game: { index }, previous: null, gap: { label: 'other', reason: '', also: [], facts: [] }, record: { ...records[group], drop } };
        games[index].gaps.push(p);
        games[index].moves.push(p.record);
        positions.push(p);
      }
    }
    const analysis = { nodes: 12000, games, positions };
    const results = buildResults({ username, site: 'chesscom', pgns: games.map(() => ''), analysis });
    emit({ type: 'found', profile: {} });
    emit({ type: 'fetched', games: ${total} });
    return { username, games: ${total}, moves: ${total}, elapsedMs: 1000, results: withCauses(results), saved: saveResults(results), findings: tally(analysis) };
  }
}
`;

async function finishAndReport(total, plan) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.route(/^https:/, (route) => route.abort()); // the report page would look for new games
  await page.route('**/js/app/real-adapter.js', (route) => route.fulfill({ contentType: 'text/javascript', body: stub(total, plan) }));
  await page.goto(server.url);
  await page.fill('#username', 'sample_player');
  await page.press('#username', 'Enter');
  await page.waitForFunction(() => document.body.dataset.state === 'done');
  const out = {
    lead: await page.textContent('#outcome-lead'),
    names: await page.locator('.result-name').allTextContents(),
    counts: await page.locator('.result-count').allTextContents(),
    blurbs: await page.locator('.result-blurb').allTextContents(),
    actions: await page.textContent('#outcome-actions'),
  };
  await page.goto(`${server.url}report.html`);
  await page.locator('#gap-list li.gap').first().waitFor();
  out.report = await page.locator('#gap-list .gap-kicker').evaluateAll((a) => a.map((x) => x.textContent.split(' · ')[1]));
  assert.deepEqual(problems, []);
  await ctx.close();
  return out;
}

test('finish screen: the report\'s gaps in the report\'s order, not the order of counts', { skip }, async () => {
  // Most games first would be trades, hung, king; rate times cost says otherwise. The unnamed moves are never in it.
  const r = await finishAndReport(20, { other: [15, 0.6], bad_trade: [9, 0.16], hung_piece: [6, 0.5], king_safety: [4, 0.2], missed_tactic: [5, 0.4] });
  assert.deepEqual(r.names, ['Loose pieces', 'Missed tactics', 'Trades and captures']);
  assert.deepEqual(r.names, r.report);
  assert.match(r.lead, /these cost you the most\. Start with the first\./);
  assert.doesNotMatch(r.lead + r.actions + r.blurbs.join(), /rating band|habit/);
});

test('finish screen: 20 games with single occurrences claim no habit', { skip }, async () => {
  const r = await finishAndReport(20, { missed_tactic: [1, 0.6], hung_piece: [1, 0.4], king_safety: [2, 0.15] });
  assert.deepEqual(r.names, r.report);
  assert.equal(r.lead, 'Nothing repeated enough to call a habit: no gap showed up in 3 or more of your 20 games.');
  assert.deepEqual(r.counts, ['1 of 20 games', '1 of 20 games', '2 of 20 games']);
  assert.ok(r.blurbs.every((b) => b.startsWith('Not a habit yet. ')), r.blurbs.join(' | '));
});

test('finish screen: a one-off that cost a lot is listed first but not called the habit', { skip }, async () => {
  const r = await finishAndReport(20, { missed_tactic: [2, 0.9], hung_piece: [4, 0.2] });
  assert.deepEqual(r.names, ['Missed tactics', 'Loose pieces']);
  assert.deepEqual(r.names, r.report);
  assert.match(r.lead, /Start with loose pieces, which keeps coming back\./);
  assert.match(r.blurbs[0], /^Not a habit yet\./);
  assert.doesNotMatch(r.blurbs[1], /habit/);
});

test('finish screen: 1 or 2 games are too few to call a habit, and it says so plainly', { skip }, async () => {
  for (const [total, across] of [[1, '1 game'], [2, '2 games']]) {
    const r = await finishAndReport(total, { hung_piece: [total, 0.3] });
    assert.equal(r.lead, `With only ${across}, it is too soon to call anything a habit: that takes the same gap in 3 games.`);
    assert.match(r.blurbs[0], /^Not a habit yet\./);
  }
});
