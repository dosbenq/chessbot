// Browser checks of the practice pages on stored results (#232), with Playwright.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/plan/test/real.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedText } from './fixture.mjs';
import { RESULTS_KEY } from '../stored.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

/** A page with the given stored text (null: nothing stored) and a list of page errors. */
async function open(text, path) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  if (text !== null) await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [RESULTS_KEY, text]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${server.url}${path}`);
  return { page, errors, ctx };
}

test('plan: built from the stored report, says whose games, links to stored games', { skip }, async () => {
  const { page, errors, ctx } = await open(storedText(), 'plan.html');
  await page.waitForSelector('.sess');
  assert.match(await page.locator('#sample-note').textContent(), /^From your games, hana_chess/);
  assert.equal(await page.locator('[data-out=user]').first().textContent(), 'hana_chess');
  assert.equal(await page.locator('.pstep--todo[id]').filter({ has: page.locator('.pstep-count') }).count() >= 3, true);
  const compares = await page.locator('.pstep-because', { hasText: 'Showed up' }).allTextContents();
  assert.equal(compares.length, 3);
  for (const c of compares) assert.match(c, /^Showed up in \d of your 4 games\./);
  assert.ok(!compares.some((c) => /100 games\./.test(c.split('Players')[0])));
  const hrefs = await page.locator('.sess-open').evaluateAll((a) => a.map((x) => x.getAttribute('href')));
  const replays = hrefs.filter((h) => h.startsWith('replay.html'));
  assert.ok(replays.length >= 3);
  for (const h of replays) assert.match(h, /game=[0-3]&ply=\d+&from=plan&step=\w+&item=/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('plan: missing and corrupt results fall back to the sample with a note', { skip }, async () => {
  for (const [text, want] of [[null, /^Sample plan.*Analyse your games on the start page/], ['{broken', /could not be read/]]) {
    const { page, errors, ctx } = await open(text, 'plan.html');
    await page.waitForSelector('.sess');
    assert.match(await page.locator('#sample-note').textContent(), want);
    assert.equal(await page.locator('[data-out=user]').first().textContent(), 'sample_player');
    assert.equal(await page.locator('#hung_piece .sess, #missed_tactic .sess, #bad_trade .sess').count(), 11);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('plan: #<gap> scrolls to that step and marks it, also when the hash changes', { skip }, async () => {
  const { page, ctx } = await open(storedText(), 'plan.html#opening_trouble');
  await page.waitForSelector('.sess');
  // A link from before #366: the opening is a phase now, trained by the openings step.
  await page.waitForFunction(() => document.querySelector('#openings.is-target'));
  const top = await page.locator('#openings').evaluate((e) => e.getBoundingClientRect().top);
  assert.ok(top >= -2 && top < 450, `series scrolled near the top, at ${top}`);
  await page.evaluate(() => { location.hash = '#hung_piece'; });
  await page.waitForFunction(() => document.querySelector('#hung_piece.is-target') && !document.querySelector('#openings.is-target'));
  assert.equal(await page.locator('.is-target').count(), 1);
  // A hash that is not a gap in the plan marks nothing.
  await page.evaluate(() => { location.hash = '#rescan'; });
  await page.waitForFunction(() => !document.querySelector('.is-target'));
  await ctx.close();
});

test('replay: a stored game by index, stopped at its flagged moment', { skip }, async () => {
  const { page, errors, ctx } = await open(storedText(), 'replay.html?gap=hung_piece&game=2&ply=22');
  await page.waitForSelector('#panel h2');
  assert.match(await page.locator('#sample-note').textContent(), /^From your games, hana_chess/);
  assert.match(await page.locator('#kicker').textContent(), /Game 3 .* hana_chess v opp_okafor/);
  await page.waitForFunction(() => !/Checking the positions/.test(document.querySelector('#panel h2').textContent), null, { timeout: 60000 });
  assert.match(await page.locator('#panel h2').innerText(), /Find the move/);
  assert.match(await page.locator('#panel .rp-over').textContent(), /Moment 1 of 1 · move 12/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('replay: an unknown stored game is a polite message, not a sample game', { skip }, async () => {
  const { page, errors, ctx } = await open(storedText(), 'replay.html?game=99&ply=4');
  await page.waitForSelector('#panel h2');
  assert.match(await page.locator('#panel').innerText(), /no game 100 among the games analysed/);
  assert.ok(await page.locator('.rp-game').count() >= 3);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('replay: with nothing stored the sample games are used, with their note', { skip }, async () => {
  const { page, ctx } = await open(null, 'replay.html?game=sample-1');
  await page.waitForSelector('#panel h2');
  assert.match(await page.locator('#sample-note').textContent(), /^Sample games.*Analyse your games on the start page/);
  assert.match(await page.locator('#kicker').textContent(), /sample_player v opp_ivanov/);
  await ctx.close();
});

test('puzzles: "From your games" uses the stored positions; corrupt falls back to the sample', { skip }, async () => {
  const real = await open(storedText(), 'puzzles.html?gap=missed_tactic&source=own');
  await real.page.waitForSelector('.pz-count');
  assert.match(await real.page.locator('#sample-note').textContent(), /^From your games, hana_chess/);
  assert.equal(await real.page.locator('.pz-count').innerText(), '1 of 2');
  assert.match(await real.page.locator('#tags').innerText(), /From your games/);
  assert.match(await real.page.locator('#tags').innerText(), /Game [1-4] · move \d+/);
  assert.equal(await real.page.locator('.pz-gap[data-gap=hung_piece] .pz-gap-n').innerText(), '1');
  assert.equal(await real.page.locator('.pz-gap[data-gap=king_safety] .pz-gap-n').innerText(), '0');
  assert.deepEqual(real.errors, []);
  await real.ctx.close();

  const bad = await open('{broken', 'puzzles.html?gap=hung_piece&source=own');
  await bad.page.waitForSelector('.pz-count');
  assert.match(await bad.page.locator('#sample-note').textContent(), /could not be read/);
  assert.deepEqual(bad.errors, []);
  await bad.ctx.close();
});
