// Walks the openings page through its states with stored games of a made-up player and takes
// screenshots, light and dark, desktop and phone, into site/openings-shots/. For review only.
//
//   NODE_PATH="$(npm root -g)" node site/js/openings/test/shots.mjs
//   (SITE_URL=http://localhost:8000/ uses a server you started in site/)
//
// The fixture games are made up (short opening lines with results and a few flagged moves);
// the engine lines on the page are searched live, so the engine must be built for those.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'openings-shots');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

// [color, result, moves, ply of the flagged move or null]
const FIXTURE = [
  ['white', '0-1', 'e4 c5 Nf3 d6 Bb5+ Bd7 Bxd7+ Qxd7 c4 Nf6 Nc3 Nc6 d3 g6', 8],
  ['white', '0-1', 'e4 c5 Nf3 d6 Bb5+ Bd7 Bxd7+ Qxd7 c4 Nc6 Nc3 g6 d4 cxd4', 8],
  ['white', '0-1', 'e4 c5 Nf3 e6 Bb5 Nc6 O-O Nge7 Re1 a6 Bxc6 Nxc6 d4 cxd4', 8],
  ['white', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6', null],
  ['white', '0-1', 'e4 c5 Nc3 Nc6 Nge2 e5 Ng3 Nf6 Bc4 d5 exd5 Nxd5', null],
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O', null],
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 b4 Bb6', null],
  ['white', '1/2-1/2', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Bc5 O-O d6 c3 a6', null],
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4', null],
  ['white', '1-0', 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6', null],
  ['white', '1/2-1/2', 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7', null],
  ['white', '1-0', 'd4 Nf6 Bf4 d5 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6', null],
  ['white', '0-1', 'd4 Nf6 Bf4 d5 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6', null],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6', 11],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O', null],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6', null],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6', null],
  ['black', '0-1', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 O-O Nc6', null],
  ['black', '1-0', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 O-O Nc6', null],
  ['black', '1/2-1/2', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5', null],
  ['black', '0-1', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5', null],
];

async function fixture() {
  const { Chess } = await import('../../../vendor/chess.js/chess.js');
  const { SAMPLE } = await import('../../report/sample.js');
  const games = FIXTURE.map(([color, result, text, flagged], index) => {
    const chess = new Chess();
    const records = [];
    text.split(' ').forEach((san, ply) => {
      const fen = chess.fen();
      const mine = (ply % 2 === 0) === (color === 'white');
      const legal = chess.moves({ verbose: true });
      const m = chess.move(san);
      const uci = m.from + m.to + (m.promotion || '');
      if (!mine) return;
      const bad = ply === flagged;
      const other = legal.find((x) => x.from + x.to !== m.from + m.to);
      records.push({
        ply, move_number: Math.floor(ply / 2) + 1, color, fen, move: uci, san, best: bad ? other.from + other.to : uci,
        best_line: [], reply_line: [], expected_before: 0.55, expected_after: bad ? 0.35 : 0.52 + (index % 3) * 0.02,
        drop: bad ? 0.2 : 0, severity: bad ? 'mistake' : null, endgame_guard: false, clock: null, initial_clock: null, result: 'unknown',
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
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(OUT, `openings-${name}-${theme}-${device}.png`), fullPage: true });
    };
    const settled = () => page.waitForFunction(() => !document.querySelector('.op-working'), null, { timeout: 120000 });

    // 1. Your own games: the costliest opening is open, the engine line is searched.
    await page.goto(`${server.url}openings.html?theme=${theme}`);
    await page.waitForSelector('.op-name-h');
    await settled();
    const text = await page.locator('#panel').innerText();
    if (!/Sicilian Defense/.test(text) || !/Searched in your browser/.test(text)) { problems.push('own: expected the Sicilian with a searched line'); }
    if (!(await page.locator('.op-tags .tag--danger').count()) || !(await page.locator('.op-tags .tag--accent').count())) problems.push('own: most played / costliest not marked');
    await shot('1-white');

    // 2. Black repertoire and a variation.
    await page.click('#colours [data-color=black]');
    await page.waitForSelector('.op-name-h');
    await settled();
    await shot('2-black');

    // 3. Practise the engine line (desktop only: it plays through the whole line).
    if (device === 'desktop' && theme === 'light') {
      await page.click('#colours [data-color=white]');
      await settled();
      await page.click('[data-act=practise]');
      const chips = await page.locator('.op-line[aria-label="The engine line"] .op-chip').allTextContents();
      assert.ok(chips.length >= 2, 'engine line has chips');
      await shot('3-practise');
      // A wrong move is taken back.
      const sq = async (name) => {
        const r = await page.locator('#board .cb-board, #board.cb-board').first().boundingBox();
        const f = name.charCodeAt(0) - 97; const rk = Number(name[1]) - 1; const s = r.width / 8;
        const flipped = (await page.locator('#board [data-orientation], #board').first().getAttribute('data-orientation')) === 'black';
        return { x: r.x + ((flipped ? 7 - f : f) + 0.5) * s, y: r.y + ((flipped ? rk : 7 - rk) + 0.5) * s };
      };
      const before = await page.evaluate(() => document.querySelector('#caption').textContent);
      for (const name of ['a2', 'a3']) { const p = await sq(name); await page.mouse.click(p.x, p.y); await page.waitForTimeout(150); }
      await page.waitForSelector('#pr-status.is-bad');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-act=practise]');
      assert.ok(before.length > 0);
    }

    // 4. Sample data and the note.
    await page.goto(`${server.url}openings.html?theme=${theme}&sample=1`);
    await page.evaluate(() => localStorage.removeItem('gapfinder.results.v1'));
    await page.goto(`${server.url}openings.html?theme=${theme}&sample=1`);
    await page.waitForSelector('.op-name-h');
    await settled();
    assert.match(await page.locator('#source-note').textContent(), /Sample games/);
    await shot('4-sample');

    if (problems.length) { failures += 1; console.error(`${theme} ${device}:`, problems.join('; ')); }
    await ctx.close();
  }
}
await browser.close();
server.close();
if (failures) process.exit(1);
console.log('openings page: all checks passed, screenshots in site/openings-shots/');
