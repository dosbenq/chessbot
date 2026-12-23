// The board stays put while games are analysed, and the game lists, in a real browser (#408).
//   NODE_PATH="$(npm root -g)" node --test site/js/gamelist/test/pages.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { stubNetwork, FIXTURE_USER, FIXTURE_GAMES } from '../../app/test/real-helpers.mjs';
import { SKIP } from '../../engine/test/node-worker.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
let server;
let browser;
before(async () => { server = await serve(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

for (const [name, width, height] of [['laptop', 1440, 900], ['narrow window', 1000, 760], ['phone', 390, 844], ['small phone', 320, 640]]) {
  test(`${name}: the board keeps its place and size from the first download to the last game`, { skip: SKIP, timeout: 120000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    await stubNetwork(ctx, { games: FIXTURE_GAMES.slice(0, 3), delayMs: 400 }); // slow enough to see the download too
    const page = await ctx.newPage();
    await page.goto(server.url);
    // Every place the board is seen at while the progress view is up, looked at on every frame.
    await page.evaluate(() => {
      window.seen = new Set();
      window.live = 0;
      window.states = new Set();
      const look = () => {
        const view = document.querySelector('#view-progress');
        if (!view.hidden && ['importing', 'analysing'].includes(document.body.dataset.state) && document.querySelector('#view-home').hidden) {
          const r = [...document.querySelectorAll('.cb-board')].map((b) => b.getBoundingClientRect()).find((b) => b.width);
          window.states.add(document.body.dataset.state);
          if (r) window.seen.add([r.left, r.top + scrollY, r.width].map(Math.round).join());
          if (document.body.dataset.live) window.live += 1;
        }
        requestAnimationFrame(look);
      };
      look();
    });
    await page.fill('#username', FIXTURE_USER);
    await page.click('#go');
    await page.waitForFunction(() => document.body.dataset.state === 'done', null, { timeout: 100000 });
    const { seen, live, states } = await page.evaluate(() => ({ seen: [...window.seen], live: window.live, states: [...window.states] }));
    assert.deepEqual(states, ['importing', 'analysing'], 'both parts of the run were seen');
    assert.ok(live > 5, 'the live view was up');
    assert.equal(seen.length, 1, `the board was at ${seen.join(' and ')}`);
    await ctx.close();
  });
}

async function open(path) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const results = storedResults();
  // One game without a result in its tags, as some PGNs have it.
  results.games[1].headers.Result = '*';
  results.games[1].pgn = results.games[1].pgn.replace(/\[Result "[^"]*"\]/, '[Result "*"]').replace(/(1-0|0-1|1\/2-1\/2)\s*$/, '*');
  const name = results.report.player.username;
  const pgns = FIXTURE_GAMES.map((p) => p.replaceAll(FIXTURE_USER, name));
  await ctx.route(/chess\.com|lichess\.org/, (r) => r.abort());
  await ctx.addInitScript(([r, m]) => { localStorage.setItem('gapfinder.results.v1', r); localStorage.setItem('gapfinder.more.v1', m); },
    [JSON.stringify(results), JSON.stringify({ version: 1, site: 'chesscom', username: name, fetchedAt: Date.now(), pgns })]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${server.url}${path}`);
  await page.waitForSelector('.gcard');
  return { ctx, page, errors };
}

test('game review: every card says how the game ended and what is known; the filter narrows the list', async () => {
  const { ctx, page, errors } = await open('review.html');
  const words = await page.locator('.gcard-result').allInnerTexts();
  assert.equal(words.length, 4);
  assert.ok(words.every((w) => ['Won', 'Lost', 'Draw', 'Unfinished'].includes(w)), words.join());
  assert.equal(words[1], 'Unfinished');
  await page.waitForFunction(() => document.querySelector('.gcard-info').textContent);
  assert.match(await page.locator('.gcard-info').first().innerText(), /blunder|mistake/);
  assert.equal(await page.getByText('Not reviewed').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('find the move: games that are ready and games to check are two lists; the second is paged and filtered', async () => {
  const { ctx, page, errors } = await open('replay.html?game=0');
  assert.equal(await page.locator('#ready-games .gcard').count(), 3, 'the open game is not listed');
  assert.equal(await page.locator('#unchecked-games .gcard').count(), 6);
  await page.click('#unchecked-games .glist-more');
  assert.equal(await page.locator('#unchecked-games .gcard').count(), 12);
  const won = page.locator('#unchecked-games [data-filter=won]');
  if (await won.count()) {
    await won.click();
    assert.ok((await page.locator('#unchecked-games .gcard-result').allInnerTexts()).every((w) => w === 'Won'));
  }
  await page.locator('#ready-games .gcard').first().click();
  await page.waitForURL(/game=1/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('find the move: picking an unchecked game checks it, then opens it or says there is nothing to practise', { skip: SKIP, timeout: 120000 }, async () => {
  const { ctx, page, errors } = await open('replay.html?game=0');
  await page.locator('#unchecked-games button.gcard').first().click();
  await page.waitForSelector('.gcard.is-busy .gcard-bar');
  await page.waitForFunction(() => /game=4/.test(location.search) || document.querySelector('.gcard-note'), null, { timeout: 100000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('find the move on a phone: a long line of gap names never pushes "Practise" off the card (#421)', async () => {
  const { ctx, page } = await open('replay.html');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.gcard-info').first().evaluate((e) => { e.textContent = 'Trades and captures, Missed defences, Loose pieces'; });
  const wide = await page.locator('.gcard').evaluateAll((cards) => cards.filter((c) => c.scrollWidth > c.clientWidth).length);
  assert.equal(wide, 0);
  await ctx.close();
});
