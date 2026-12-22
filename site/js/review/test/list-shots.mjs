// The game list and moving between reviews (#319), in a real browser, with screenshots into site/review-shots/.
// Stores a list of games the way the start page does (chess.com stubbed by never being asked), checks the final-position
// thumbnails are drawn lazily, runs "Find my brilliant moves" with the real Stockfish, stops and carries on, then moves
// between the reviews. For review only.
//
//   sh scripts/fetch_stockfish.sh && NODE_PATH="$(npm root -g)" node site/js/review/test/list-shots.mjs
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';
import { fixture, KEY } from '../../report/test/fixture.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { walk } from '../analyse.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'review-shots');
await mkdir(OUT, { recursive: true });

const pgnOf = (moves) => walk(moves).slice(1).map((s, i) => `${i % 2 ? '' : `${i / 2 + 1}. `}${s.san}`).join(' ');
const NAMES = ['opponent_one', 'rook_hunter', 'dana_p', 'quietking', 'le_fou', 'zugzwang99', 'tempo_thief', 'pawn_storm'];
const RESULTS = ['1-0', '0-1', '1/2-1/2'];
function stored(count, { full = false } = {}) {
  const f = fixture();
  f.games = Array.from({ length: count }, (_, i) => {
    const src = SAMPLE_GAMES[full ? i % SAMPLE_GAMES.length : i % 4];
    const moves = full ? src.moves : src.moves.slice(0, Math.min(src.moves.length, 12 + ((i * 7) % Math.max(1, src.moves.length - 11))));
    return {
      index: i,
      headers: { White: i % 2 ? NAMES[i % NAMES.length] : 'knight_errant', Black: i % 2 ? 'knight_errant' : NAMES[i % NAMES.length], Result: RESULTS[i % 3], Date: `2026.12.${String(1 + (i % 28)).padStart(2, '0')}`, WhiteElo: String(1500 + (i * 13) % 300), BlackElo: String(1480 + (i * 17) % 300), Link: '' },
      color: i % 2 ? 'black' : 'white', pgn: pgnOf(moves), records: [],
    };
  });
  f.report.games.analysed = count;
  return JSON.stringify(f);
}

const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    // ---- 200 games: thumbnails are drawn when a row comes near the screen
    {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      await ctx.addInitScript(([key, s]) => { try { if (!localStorage.getItem(key)) localStorage.setItem(key, s); } catch {} }, [KEY, stored(200)]);
      const page = await ctx.newPage();
      const problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}review.html?theme=${theme}`);
      await page.waitForSelector('.rv-game');
      assert.equal(await page.locator('.rv-game').count(), 12, 'a page of cards');
      // pressed without scrolling to it, so only the rows near the top come near the screen
      await page.evaluate(() => { for (let k = 0; k < 4; k += 1) document.querySelector('.glist-more').click(); });
      assert.equal(await page.locator('.rv-game').count(), 60);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(500);
      const drawn = await page.locator('.rv-game .mb').count();
      assert.ok(drawn >= 1 && drawn < 60, `only the rows near the screen are drawn (${drawn})`);
      assert.ok((await page.locator('.gcard-result').allInnerTexts()).every((t) => /^(Won|Lost|Draw|Unfinished)$/.test(t)), 'every card says how the game ended');
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(400);
      assert.ok((await page.locator('.rv-game .mb').count()) > drawn, 'scrolling draws more');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(OUT, `list-200-${theme}-${device}.png`) });
      assert.deepEqual(problems, []);
      await ctx.close();
    }

    // ---- four full games with the real engine: find, stop, carry on, then move between reviews
    {
      const ctx = await browser.newContext({ ...opts, colorScheme: theme });
      await ctx.addInitScript(([key, s]) => { try { if (!localStorage.getItem(key)) localStorage.setItem(key, s); } catch {} }, [KEY, stored(4, { full: true })]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(240000); // looking for brilliant moves is no full review: each game opened below is reviewed then
      const problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${server.url}review.html?theme=${theme}`);
      await page.waitForSelector('.rv-game');
      await page.waitForSelector('[data-act=find]:not([disabled])');
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(OUT, `list-before-${theme}-${device}.png`), fullPage: true });
      await page.click('[data-act=find]');
      await page.waitForSelector('.bf-line b');
      assert.match(await page.locator('.bf-line b').innerText(), /^Checking game 1 of 4/);
      await page.waitForFunction(() => /Checking game 2 of 4/.test(document.querySelector('.bf-line b')?.textContent || ''), null, { timeout: 180000 });
      await page.screenshot({ path: join(OUT, `list-running-${theme}-${device}.png`), fullPage: true });
      await page.click('[data-act=stop]');
      await page.waitForSelector('[data-act=find]');
      assert.match(await page.locator('.bf-line').first().innerText(), /Stopped/);
      assert.ok(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('gapfinder.stars.v1')).games).length) >= 1, 'a game finished before stopping is kept');
      await page.click('[data-act=find]');
      await page.waitForFunction(() => /All 4 games checked/.test(document.querySelector('.bf-line')?.textContent || ''), null, { timeout: 300000 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(OUT, `list-done-${theme}-${device}.png`), fullPage: true });
      const cards = await page.locator('.bf-card').count();
      console.log(theme, device, 'brilliant or great moves found:', cards);

      // a card (if any) opens its review at that move
      if (cards) {
        const href = await page.locator('.bf-card').first().getAttribute('href');
        await page.locator('.bf-card').first().click();
        await page.waitForSelector('.cm-title');
        assert.match(page.url(), /ply=\d+/);
        assert.equal(href.includes('game='), true);
        await page.goBack();
        await page.waitForSelector('.rv-game');
      }

      // move between reviews
      await page.locator('.rv-game').nth(1).click();
      await page.waitForSelector('.sm-table:not(.is-provisional)');
      assert.match(await page.locator('.rv-gn-pos').getAttribute('aria-label'), /Game 2 of 4/);
      await page.screenshot({ path: join(OUT, `review-nav-${theme}-${device}.png`) });
      await page.click('.rv-gn[rel=next]');
      await page.waitForSelector('.sm-table:not(.is-provisional)');
      assert.match(page.url(), /game=2/);
      assert.match(await page.locator('.rv-gn-pos').getAttribute('aria-label'), /Game 3 of 4/);
      await page.keyboard.press(']');
      await page.waitForURL(/game=3/);
      await page.waitForSelector('.sm-table:not(.is-provisional)');
      assert.equal(await page.locator('.rv-gn[rel=next]').count(), 0, 'no next after the last game');
      await page.keyboard.press('Shift+ArrowLeft');
      await page.waitForURL(/game=2/);
      await page.waitForSelector('.sm-table:not(.is-provisional)');
      await page.keyboard.press('ArrowRight');
      assert.match(page.url(), /game=2/, 'plain arrows still step through moves');
      await page.goBack();
      await page.waitForURL(/game=3/);
      await page.goBack();
      await page.waitForURL(/game=2/);
      await page.waitForSelector('.sm-table:not(.is-provisional)');
      assert.match(await page.locator('.rv-gn-pos').getAttribute('aria-label'), /Game 3 of 4/, 'browser Back goes to the previous review');
      await page.click('.rv-gn--all');
      await page.waitForSelector('.rv-games');
      assert.deepEqual(problems, []);
      await ctx.close();
    }
  }
}
await browser.close();
server.close();
console.log('review list flow ok');
