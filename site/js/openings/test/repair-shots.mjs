// Walks the opening repair view (#324) in a real browser with stored games of a made-up player, checks the drill,
// the free board, the repetition and the prepare walk, and takes screenshots, light and dark, desktop and phone, into
// site/openings-shots/. For review only. The engine (site/engine-sf, `sh scripts/fetch_stockfish.sh`) must be there.
//
//   NODE_PATH="$(npm root -g)" node site/js/openings/test/repair-shots.mjs
//   (SITE_URL=http://localhost:8753/ uses a server you started in site/)
//
// The games are made up: short opening lines with results and invented evaluations; the engine's numbers on the page are searched live.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'openings-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

// [color, result, moves, ply of the leak or null, the better move (UCI)]
const BXF7 = 'e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7 Nxe5+ Nxe5 d4 ';
const FIXTURE = [
  ['white', '0-1', `${BXF7}Bxd4`, 6, 'c2c3'],
  ['white', '0-1', `${BXF7}Bd6`, 6, 'c2c3'],
  ['white', '1-0', `${BXF7}Bb4+`, 6, 'c2c3'],
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O', null],
  ['white', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5', null],
  ['white', '0-1', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5', null],
  ['white', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5', null],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Nxe4 Bxf7+ Ke7 Nxe4 d5', 7, 'd7d5'],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Nxe4 Bxf7+ Ke7 Nxe4 d5', 7, 'd7d5'],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Nxe4 Bxf7+ Ke7 Nxe4 d5', 7, 'd7d5'],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5', null],
];

async function fixture() {
  const { Chess } = await import('../../../vendor/chess.js/chess.js');
  const { SAMPLE } = await import('../../report/sample.js');
  const games = FIXTURE.map(([color, result, text, leak, better], index) => {
    const chess = new Chess();
    const records = [];
    text.split(' ').forEach((san, ply) => {
      const fen = chess.fen();
      const mine = (ply % 2 === 0) === (color === 'white');
      const m = chess.move(san);
      if (!mine) return;
      const bad = ply === leak;
      records.push({
        ply, move_number: Math.floor(ply / 2) + 1, color, fen, move: m.from + m.to + (m.promotion || ''), san, best: bad ? better : m.from + m.to + (m.promotion || ''),
        best_line: [], reply_line: [], expected_before: 0.55, expected_after: bad ? 0.3 : 0.55, drop: bad ? 0.25 : 0, severity: bad ? 'blunder' : null,
        endgame_guard: false, clock: null, initial_clock: null, result: 'unknown',
      });
    });
    return { index, headers: { White: color === 'white' ? 'sample_me' : 'opp', Black: color === 'white' ? 'opp' : 'sample_me', Result: result, Date: '2026.12.01', Link: '' }, color, pgn: `[Result "${result}"]\n\n${text} ${result}`, records };
  });
  const positions = games.flatMap((g) => g.records.filter((r) => r.severity).map((record) => ({ game: { index: g.index }, previous: null, record, gap: { label: 'opening_trouble', reason: 'Saved reason for this move.', also: [], facts: [] } })));
  const band = SAMPLE.player.band;
  return {
    version: 1, savedAt: '2026-12-17T10:00:00.000Z',
    report: { player: { username: 'sample_me', site: 'lichess', rating: 1400, band, nextBand: SAMPLE.player.nextBand }, games: { analysed: games.length, from: '', to: '' }, engine: { nodes: 20000, threshold: 0.15 }, gaps: {}, norms: SAMPLE.norms, normsSample: true, positions },
    games,
  };
}

await mkdir(OUT, { recursive: true });
const stored = await fixture();
const server = process.env.SITE_URL ? { url: process.env.SITE_URL, close() {} } : await serve();
const browser = await chromium.launch();
let failures = 0;

for (const theme of ['light', 'dark']) {
  for (const [device, opts] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...opts, colorScheme: theme });
    await ctx.addInitScript((s) => { try { if (!localStorage.getItem('gapfinder.results.v1') && !location.search.includes('sample')) localStorage.setItem('gapfinder.results.v1', s); } catch {} }, JSON.stringify(stored));
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(OUT, `repair-${name}-${theme}-${device}.png`), fullPage: true });
    };
    const settled = () => page.waitForFunction(() => !document.querySelector('#rp-panel .op-working, #rp-free .op-working'), null, { timeout: 120000 });
    const square = async (name) => {
      await page.locator('#rp-board').scrollIntoViewIfNeeded();
      const r = await page.locator('#rp-board').boundingBox();
      const flipped = await page.evaluate(() => document.querySelector('#rp-board').dataset.orientation === 'black' || document.querySelector('#rp-board').classList.contains('is-black'));
      const f = name.charCodeAt(0) - 97; const rk = Number(name[1]) - 1; const s = r.width / 8;
      return { x: r.x + ((flipped ? 7 - f : f) + 0.5) * s, y: r.y + ((flipped ? rk : 7 - rk) + 0.5) * s };
    };
    const play = async (from, to) => { for (const n of [from, to]) { const p = await square(n); await page.mouse.click(p.x, p.y); await page.waitForTimeout(130); } };
    try {
      // 1. The list and the overview of the opening that costs most.
      await page.goto(`${server.url}openings.html?theme=${theme}&repair`);
      await page.waitForSelector('#rp-panel .op-name-h');
      await settled();
      const overview = await page.locator('#rp-panel').innerText();
      assert.match(overview, /Italian Game/);
      assert.match(overview, /You usually play Bxf7\+ here; better is/);
      assert.match(overview, /searched in your browser/);
      assert.equal(await page.locator('#rp-list .op-row').count(), 2, 'one repair per opening: Italian as White and as Black');
      assert.equal(await page.locator('#rp-bar').getAttribute('data-on'), 'false', 'the bar must not show before the answer');
      assert.equal(await page.locator('#views [data-view=repair]').getAttribute('aria-pressed'), 'true');
      await shot('1-overview');

      // 2. The drill: a wrong move in the line is taken back with a cross; then the line, a wrong answer, the right one.
      await page.click('[data-r=drill]');
      await page.waitForTimeout(300);
      await play('d2', 'd4');
      await page.waitForSelector('.rp-badge.is-bad');
      await page.waitForFunction(() => !document.querySelector('.rp-badge'), null, { timeout: 5000 });
      await play('e2', 'e4'); await page.waitForTimeout(900);
      await play('g1', 'f3'); await page.waitForTimeout(900);
      await play('f1', 'c4'); await page.waitForTimeout(900);
      assert.equal(await page.locator('#rp-panel h2').first().innerText(), 'Find the better move');
      assert.equal(await page.locator('#rp-bar').getAttribute('data-on'), 'false', 'the bar waits for the answer');
      await play('c4', 'f7');
      await page.waitForSelector('.rp-badge.is-bad');
      if (device === 'desktop' && theme === 'light') await shot('2-cross');
      await page.waitForFunction(() => !document.querySelector('.rp-badge'), null, { timeout: 5000 });
      await play('c2', 'c3');
      await page.waitForSelector('.rp-badge.is-ok');
      await page.waitForSelector('.rp-lines');
      await settled();
      assert.equal(await page.locator('.rp-line').count(), 3, 'the engine gives three lines');
      assert.equal(await page.locator('#rp-bar').getAttribute('data-on'), 'true');
      assert.match(await page.locator('#rp-bar .pz-bar-label').innerText(), /^[+-]?\d/);
      await shot('3-free');

      // 3. The board is free: a click on a line plays its first move, and the bar and lines follow.
      const before = await page.locator('.rp-moves li').count();
      await page.locator('.rp-line').first().click();
      await page.waitForFunction((n) => document.querySelectorAll('.rp-moves li').length === n + 1, before);
      await settled();
      assert.equal(await page.locator('.rp-line').count(), 3);
      await page.click('[data-x=start]');
      await page.waitForFunction(() => document.querySelector('[data-x=start]').disabled);

      // 4. The answer was remembered: a miss comes back today, and it survives a reload.
      const memory = await page.evaluate(() => JSON.parse(localStorage.getItem('gapfinder.openings.repair.v1')));
      const items = Object.values(memory.items);
      assert.equal(items.length, 1);
      assert.deepEqual([items[0].box, items[0].wrong, items[0].seen], [0, 1, 1], 'a wrong answer on the way means box 0, due today');
      await page.reload();
      await page.waitForSelector('#rp-panel .op-name-h');
      assert.match(await page.locator('#rp-list').innerText(), /Next drill|Due today|New/);

      // 5. Prepare walk with the coach.
      await settled();
      await page.click('[data-r=prepare]');
      await page.waitForSelector('.rp-bubble');
      assert.ok(await page.locator('.rp-dot').count() >= 6);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      await shot('4-prepare');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-r=drill]');

      // 6. The other opening, as Black: the board is turned round.
      await page.locator('#rp-list .op-row').nth(1).click();
      await page.waitForSelector('#rp-panel .op-name-h');
      await settled();
      assert.match(await page.locator('#rp-panel').innerText(), /BLACK/i);
      assert.match(page.url(), /repair=black-italian-game/);
      await shot('5-black');

      // 6b. An address that has no repair says so and stays; a bare ?repair still opens the costliest.
      await page.goto(`${server.url}openings.html?theme=${theme}&repair=white-sicilian-defense`);
      await page.waitForSelector('#rp-note:not([hidden])');
      assert.match(await page.locator('#rp-note').innerText(), /Not enough games yet to repair Sicilian Defense as White/);
      assert.match(page.url(), /repair=white-sicilian-defense/);
      await page.goto(`${server.url}openings.html?theme=${theme}&repair=nonsense`);
      await page.waitForSelector('#rp-note:not([hidden])');
      assert.match(page.url(), /repair=nonsense/);
      assert.equal(await page.locator('#rp-panel h2').count(), 0, 'no other opening is opened for an unknown address');

      // 6c. Sound moves are accepted, and a hint on the fix means the position comes back today.
      await page.goto(`${server.url}openings.html?theme=${theme}&repair=white-italian-game`);
      await page.waitForSelector('#rp-panel .op-name-h');
      await settled();
      await page.click('[data-r=drill]');
      await page.waitForTimeout(300);
      await page.click('[data-r=hint]');
      await page.click('[data-r=hint]');
      await play('e2', 'e4'); await page.waitForTimeout(900);
      await page.click('[data-r=hint]');
      assert.match(await page.locator('#rp-status').innerText(), /^Look at your/, 'the hint starts again for the next move');
      await play('g1', 'f3'); await page.waitForTimeout(900);
      await play('f1', 'c4'); await page.waitForTimeout(900);
      await page.click('[data-r=hint]');
      assert.match(await page.locator('#rp-status').innerText(), /^Look at your/, 'and again for the fix');
      await page.click('[data-r=hint]');
      await play('d2', 'd3');
      await page.waitForSelector('.rp-badge.is-ok', { timeout: 60000 });
      await page.waitForSelector('.rp-lines');
      const result = await page.locator('#rp-panel').innerText();
      assert.match(result, /Found it: d3/);
      assert.match(result, /Found with a hint/);
      assert.match(result, /Also good/);
      assert.match(result, /numbers beside the board are from White's side/);
      await settled();

      // 7. The repertoire view links here, and back.
      await page.click('#views [data-view=repertoire]');
      await page.waitForSelector('#repertoire-view:not([hidden])');
      assert.ok(!page.url().includes('repair='));
      await page.waitForSelector('[data-act=repair]', { timeout: 60000 });
    } catch (e) {
      problems.push(e.message);
    }

    // 8. Sample games when nothing is stored, said plainly.
    if (device === 'desktop') {
      const sample = await ctx.newPage();
      sample.on('pageerror', (e) => problems.push(e.message));
      await sample.goto(`${server.url}openings.html?theme=${theme}&sample=1&repair`);
      await sample.evaluate(() => localStorage.removeItem('gapfinder.results.v1'));
      await sample.goto(`${server.url}openings.html?theme=${theme}&sample=1&repair`);
      try {
        await sample.waitForSelector('#rp-panel .op-name-h');
        assert.match(await sample.locator('#rp-lead').innerText(), /sample games/);
        assert.match(await sample.locator('#source-note').textContent(), /Sample games/);
        await sample.waitForTimeout(1500);
        await sample.screenshot({ path: join(OUT, `repair-6-sample-${theme}-${device}.png`), fullPage: true });
      } catch (e) { problems.push(`sample: ${e.message}`); }
    }

    if (problems.length) { failures += 1; console.error(`${theme} ${device}:`, problems.join('; ')); }
    await ctx.close();
  }
}
await browser.close();
server.close();
if (failures) process.exit(1);
console.log('opening repair: all checks passed, screenshots in site/openings-shots/');
