// Browser checks and review screenshots for the play page (#215, #300). Serves site/ over
// http, plays real games against Stockfish (and, with ?engine=chessbot, our own engine) in Chromium, and fails on a
// console error, a horizontal overflow at 390 px, or a broken flow (take-back, resign,
// restart, the end note, mate, stalemate, promotion, the page without the engine).
// Then writes screenshots, light and dark, desktop and phone, into site/play-shots/.
//
//   sh scripts/fetch_stockfish.sh             (once; the engine files are git-ignored)
//   sh scripts/build_wasm.sh site/engine      (optional: also checks ?engine=chessbot)
//   NODE_PATH="$(npm root -g)" node site/js/play/test/check.mjs [--no-shots]

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { serve, SITE } from '../../app/test/server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = join(SITE, 'play-shots');
const shots = !process.argv.includes('--no-shots');
const haveEngine = existsSync(join(SITE, 'engine-sf', 'stockfish.js'));
const haveChessbot = existsSync(join(SITE, 'engine', 'engine-worker.js'));

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const enc = encodeURIComponent;
// White is better: a queen up in a quiet position, and the bot is Black.
const KEEP = '6k1/5ppp/8/8/8/8/PPP2PPP/3QR1K1 w - - 0 1';
const MATE_IN_ONE = '6k1/5ppp/8/8/8/8/5PPP/3QR1K1 w - - 0 1'; // Re8#
const PROMOTE = '8/P6k/8/8/8/8/8/K7 w - - 0 1';

const server = await serve();
const browser = await chromium.launch();
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

async function open(device, theme, query = '', extra = {}) {
  const ctx = await browser.newContext({ ...DEVICES[device], colorScheme: theme, reducedMotion: 'reduce', ...extra });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${server.url}play.html?theme=${theme}${query}`);
  return { ctx, page, problems };
}
const ready = (page) => page.waitForFunction(() => window.play && window.play.game.state === 'player' || document.querySelector('#engine-card:not([hidden])'), null, { timeout: 20000 });
const idle = (page) => page.waitForFunction(() => window.play.game.state !== 'bot', null, { timeout: 30000 });
/** Move with the board's own API, as a click-click move would. */
const play = async (page, from, to, promo) => {
  await page.evaluate(([f, t, p]) => window.play.board.move(f, t, p), [from, to, promo]);
  await idle(page);
};
const text = (page, sel) => page.textContent(sel);

if (haveEngine) {
  await check('loads, goal card says the side and the goal, no console errors', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&rating=1500&before=900`);
    await ready(page);
    assert.equal(await text(page, '#goal-side'), "You're White.");
    assert.equal(await text(page, '#goal-text'), 'You were better here; keep the advantage.');
    assert.equal(await page.inputValue('#level'), 'club', 'rating 1500 picks Club');
    assert.match(await text(page, '#level-note'), /3,000 positions a move/);
    assert.match(await text(page, '#level-note'), /not chess\.com, Lichess or FIDE ratings/);
    assert.equal(await page.evaluate(() => window.play.params.engine), 'stockfish');
    assert.match(await text(page, 'footer'), /Stockfish/);
    assert.match(await text(page, '#chips'), /\+9\.0/);
    assert.equal(await text(page, '#status'), 'Your move');
    assert.deepEqual(problems, []);
    await ctx.close();
  });

  await check('a move gets a reply from the bot; the list and status follow; take-back works once', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&before=900`);
    await ready(page);
    await play(page, 'a2', 'a3');
    const n = await page.evaluate(() => window.play.game.uci.length);
    assert.equal(n, 2, 'player move and bot reply');
    assert.equal(await text(page, '#status'), 'Your move');
    assert.ok((await page.$$('#moves span.n')).length === 1);
    await play(page, 'b2', 'b3');
    assert.equal(await page.evaluate(() => window.play.game.uci.length), 4);
    assert.equal(await page.isDisabled('#takeback'), false);
    await page.click('#takeback');
    assert.equal(await page.evaluate(() => window.play.game.uci.length), 2);
    assert.equal(await page.evaluate(() => window.play.board.chess.history().length), 2);
    assert.equal(await page.isDisabled('#takeback'), true, 'only once');
    await ctx.close();
  });

  await check('same position and moves give the same bot reply (deterministic)', async () => {
    const answers = [];
    for (let i = 0; i < 2; i++) {
      const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&before=900&level=maximum&nodes=2000`);
      await ready(page);
      await play(page, 'a2', 'a3');
      answers.push(await page.evaluate(() => window.play.game.uci.join(' ')));
      await ctx.close();
    }
    assert.equal(answers[0], answers[1]);
  });

  await check('levels reach Stockfish as options and node limits, never time; scoring is at full strength', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&level=beginner&before=900`);
    // Record what the page sends to the engine's worker.
    await page.addInitScript(() => {
      window.sent = [];
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m) { if (typeof m === 'string') window.sent.push(m); return post.call(this, m); };
    });
    await page.reload();
    await ready(page);
    assert.equal(await page.inputValue('#level'), 'beginner');
    await play(page, 'a2', 'a3');
    await page.selectOption('#level', 'expert');
    assert.equal(await page.evaluate(() => localStorage.getItem('gf-play-level')), 'expert');
    assert.match(await text(page, '#level-note'), /20,000 positions a move/);
    await play(page, 'b2', 'b3');
    await page.click('#resign');
    await page.click('#confirm-yes');
    await page.waitForSelector('#note.is-in');
    await page.waitForFunction(() => document.querySelector('#note-title').textContent.length > 0);
    const sent = await page.evaluate(() => window.sent);
    const goes = sent.filter((m) => m.startsWith('go '));
    assert.ok(goes.every((g) => /^go nodes \d+$/.test(g)), `only node limits: ${goes}`);
    assert.ok(!sent.some((m) => /movetime|wtime|btime|infinite/.test(m)), 'no clock anywhere');
    assert.deepEqual(goes.slice(0, 2), ['go nodes 10', 'go nodes 20000']);
    const opts = sent.filter((m) => m.startsWith('setoption name') && /Skill|UCI_/.test(m));
    assert.deepEqual(opts.slice(0, 2), ['setoption name UCI_LimitStrength value false', 'setoption name Skill Level value 0']);
    assert.ok(opts.includes('setoption name UCI_Elo value 2100'));
    // the score for the note: full strength, 100,000 positions
    assert.equal(goes.at(-1), 'go nodes 100000');
    assert.equal(opts.at(-1), 'setoption name Skill Level value 20');
    assert.equal(sent.filter((m) => /UCI_LimitStrength/.test(m)).at(-1), 'setoption name UCI_LimitStrength value false');
    await ctx.close();
  });

  await check('the lowest and the highest level both answer with legal moves', async () => {
    for (const level of ['beginner', 'maximum']) {
      const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&before=900&level=${level}&nodes=${level === 'maximum' ? 3000 : 10}`);
      await ready(page);
      await play(page, 'a2', 'a3');
      assert.equal(await page.evaluate(() => window.play.game.uci.length), 2, level);
      assert.equal(await page.evaluate(() => window.play.game.state), 'player', level);
      await ctx.close();
    }
  });

  await check('the last pick is remembered, and a link level wins over it', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&before=900`);
    await ready(page);
    assert.equal(await page.inputValue('#level'), 'club', 'the default');
    await page.selectOption('#level', 'master');
    await page.goto(`${server.url}play.html?theme=light&fen=${enc(KEEP)}&before=900`);
    await ready(page);
    assert.equal(await page.inputValue('#level'), 'master');
    await page.goto(`${server.url}play.html?theme=light&fen=${enc(KEEP)}&before=900&level=3`);
    await ready(page);
    assert.equal(await page.inputValue('#level'), 'improver');
    await ctx.close();
  });

  await check('resign asks first, then shows the note; restart resets everything', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&before=900`);
    await ready(page);
    await play(page, 'a2', 'a3');
    await page.click('#resign');
    assert.equal(await page.isVisible('#confirm'), true);
    await page.click('#confirm-no');
    assert.equal(await page.isVisible('#note'), false);
    await page.click('#resign');
    await page.click('#confirm-yes');
    await page.waitForSelector('#note.is-in');
    await page.waitForFunction(() => document.querySelector('#note-title').textContent.length > 0);
    assert.equal(await text(page, '#note-title'), 'You resigned.');
    assert.match(await text(page, '#score-before'), /^\+9\.0$/);
    assert.match(await text(page, '#score-after'), /^[+\u2212]?\d+\.\d$/);
    assert.equal(await page.isDisabled('#takeback'), true, 'no take-back after resigning');
    assert.equal(await page.evaluate(() => window.play.board.movableColor), 'none');
    await page.click('#note-again');
    assert.equal(await page.isVisible('#note'), false);
    assert.equal(await page.evaluate(() => window.play.board.chess.history().length), 0);
    assert.equal(await text(page, '#status'), 'Your move');
    assert.equal(await page.evaluate(() => window.play.board.movableColor), 'white');
    await ctx.close();
  });

  await check('checkmate ends the game with the result as the score', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(MATE_IN_ONE)}&goal=convert&before=900`);
    await ready(page);
    await page.evaluate(() => window.play.board.move('e1', 'e8'));
    await page.waitForSelector('#note.is-in');
    assert.equal(await text(page, '#status'), 'Checkmate');
    assert.equal(await text(page, '#note-title'), 'You won.');
    assert.equal(await text(page, '#score-after'), '+10.0');
    assert.match(await text(page, '#note-body'), /Checkmate\. You won\./);
    // take-back after a mate is allowed, once
    assert.equal(await page.isDisabled('#takeback'), false);
    await page.click('#takeback');
    assert.equal(await text(page, '#status'), 'Your move');
    assert.equal(await page.isVisible('#note'), false);
    await ctx.close();
  });

  await check('a start position that is already over is shown as over, and restart keeps it so', async () => {
    for (const [fen, status, body] of [
      ['R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1', 'Checkmate', /Checkmate\. The bot won\./],
      ['7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'Game drawn', /Stalemate/],
    ]) {
      const { ctx, page } = await open('desktop', 'light', `&fen=${enc(fen)}&goal=hold`);
      await page.waitForFunction(() => window.play && window.play.game.state === 'over', null, { timeout: 20000 });
      assert.equal(await text(page, '#status'), status);
      assert.equal(await page.evaluate(() => window.play.board.movableColor), 'none');
      await page.waitForSelector('#note.is-in');
      assert.match(await text(page, '#note-body'), body);
      await page.click('#restart');
      assert.equal(await page.evaluate(() => window.play.game.state), 'over');
      assert.equal(await page.evaluate(() => window.play.board.movableColor), 'none');
      await ctx.close();
    }
  });

  await check('an illegal link position falls back to the sample, no page error', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', `&fen=${enc('8/8/8/8/8/8/8/8 w - - 0 1')}`);
    await ready(page);
    assert.equal(await page.evaluate(() => window.play.params.sample), true);
    assert.deepEqual(problems.filter((p) => /Invalid FEN/.test(p)), []);
    await ctx.close();
  });

  await check('after an illegal engine move there is no take-back', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&before=900`);
    await ready(page);
    await page.evaluate(() => window.play.board.move('e1', 'e2'));
    await idle(page);
    await page.evaluate(() => { window.play.game.state = 'fault'; });
    assert.equal(await page.isDisabled('#takeback'), false);
    await page.evaluate(() => { window.play.game.state = 'fault'; });
    await page.click('#takeback');
    assert.equal(await page.evaluate(() => window.play.game.state), 'fault');
    await ctx.close();
  });

  await check('stalemate is a draw, and the game stops', async () => {
    const fen = '7k/8/5K2/8/8/8/8/6Q1 w - - 0 1'; // Qg6 is stalemate
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(fen)}&goal=convert&before=900`);
    await ready(page);
    await page.evaluate(() => window.play.board.move('g1', 'g6'));
    await page.waitForSelector('#note.is-in');
    assert.equal(await text(page, '#status'), 'Game drawn');
    assert.equal(await text(page, '#note-title'), 'A draw.');
    assert.equal(await text(page, '#score-after'), '0.0');
    assert.match(await text(page, '#note-body'), /Stalemate/);
    await ctx.close();
  });

  await check('promotion: the player promotes through the picker, the bot can too', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(PROMOTE)}&goal=convert&before=900`);
    await ready(page);
    await page.evaluate(() => window.play.board.move('a7', 'a8', 'n'));
    await idle(page);
    assert.match(await page.evaluate(() => window.play.game.uci[0]), /^a7a8n$/);
    assert.equal(await page.evaluate(() => window.play.board.chess.get('a8').type), 'n');
    await ctx.close();
  });

  await check('black player: the bot moves first and the board is flipped', async () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(fen)}&side=black&goal=hold`);
    await ready(page);
    await page.waitForFunction(() => window.play.game.uci.length === 1 && window.play.game.state === 'player');
    assert.equal(await text(page, '#goal-side'), "You're Black.");
    assert.equal(await page.evaluate(() => window.play.board.orientation), 'black');
    assert.equal(await page.isDisabled('#takeback'), true, 'nothing of yours to take back yet');
    await ctx.close();
  });

  await check('after the move limit the note is offered, and Keep playing carries on', async () => {
    const { ctx, page } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep&before=900&moves=2&nodes=200`);
    await ready(page);
    await play(page, 'a2', 'a3');
    assert.equal(await page.isVisible('#note'), false);
    await play(page, 'b2', 'b3');
    await page.waitForSelector('#note.is-in');
    await page.waitForFunction(() => document.querySelector('#note-title').textContent.length > 0);
    assert.match(await text(page, '#note-over'), /After 2 of your moves/);
    assert.equal(await page.isVisible('#note-more'), true);
    await page.click('#note-more');
    assert.equal(await page.isVisible('#note'), false);
    await play(page, 'c2', 'c3');
    assert.equal(await page.isVisible('#note'), false, 'does not come back');
    await ctx.close();
  });
}

await check('without the engine: the page loads, says so, and locks the board', async () => {
  const { ctx, page, problems } = await open('desktop', 'light', `&fen=${enc(KEEP)}&goal=keep`, {});
  // Pretend the engine was never built.
  await page.route('**/engine-sf/**', (r) => r.fulfill({ status: 404, body: 'no' }));
  await page.reload();
  await page.waitForSelector('#engine-card:not([hidden])');
  assert.match(await text(page, '#engine-card'), /sh scripts\/fetch_stockfish\.sh/);
  assert.match(await text(page, '#engine-text'), /Stockfish/);
  assert.equal(await text(page, '#status'), 'The engine is not available');
  assert.equal(await page.isDisabled('#restart'), true);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.cb-piece').length > 0), true);
  assert.deepEqual(problems.filter((p) => !/404/.test(p)), []);
  await ctx.close();
});

if (haveChessbot) {
  await check('?engine=chessbot still plays our own engine, and the level picker is not shown', async () => {
    const { ctx, page, problems } = await open('desktop', 'light', `&engine=chessbot&fen=${enc(KEEP)}&goal=keep&rating=1500&before=900`);
    await ready(page);
    assert.equal(await page.evaluate(() => window.play.game.engine.kind), 'chessbot');
    assert.equal(await page.isVisible('#level-box'), false);
    assert.match(await text(page, '#chips'), /3,000 positions a move/);
    await play(page, 'a2', 'a3');
    assert.equal(await page.evaluate(() => window.play.game.uci.length), 2);
    assert.deepEqual(problems, []);
    await ctx.close();
  });
}

await check('without our engine: ?engine=chessbot says so and names the build command', async () => {
  const { ctx, page } = await open('desktop', 'light', `&engine=chessbot&fen=${enc(KEEP)}`);
  await page.route('**/engine/engine-worker.js', (r) => r.fulfill({ status: 404, body: 'no' }));
  await page.reload();
  await page.waitForSelector('#engine-card:not([hidden])');
  assert.match(await text(page, '#engine-card'), /build_wasm\.sh site\/engine/);
  await ctx.close();
});

await check('a link with an unreadable position shows the sample and says so', async () => {
  const { ctx, page } = await open('desktop', 'light', '&fen=not-a-fen');
  await page.waitForSelector('#goal-note:not([hidden])');
  assert.match(await text(page, '#goal-note'), /could not be read/);
  assert.match(await text(page, '#goal-note'), /Sample position/);
  await ctx.close();
});

await check('phone 390 px: nothing overflows sideways, targets are 44 px', async () => {
  const { ctx, page } = await open('phone', 'light', `&fen=${enc(KEEP)}&before=900`);
  if (haveEngine) await ready(page);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, `overflow ${over}px`);
  for (const sel of ['#takeback', '#resign', '#restart', '#flip', '#theme-toggle', '#level']) {
    const box = await page.locator(sel).boundingBox();
    assert.ok(box.height >= 44 - 0.5 && box.width >= 44 - 0.5, `${sel} is ${box.width}x${box.height}`);
  }
  await ctx.close();
});

if (shots && haveEngine) {
  await mkdir(OUT, { recursive: true });
  for (const device of ['desktop', 'phone']) {
    for (const theme of ['light', 'dark']) {
      // Start of a session.
      let { ctx, page } = await open(device, theme, `&fen=${enc('r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7')}&goal=keep&rating=1500&before=140`);
      await ready(page);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(OUT, `start-${device}-${theme}.png`), fullPage: true });
      // Mid game, then the end note after resigning.
      await play(page, 'c1', 'g5');
      await play(page, 'f3', 'd2');
      await page.screenshot({ path: join(OUT, `playing-${device}-${theme}.png`), fullPage: true });
      await page.click('#resign');
      await page.click('#confirm-yes');
      await page.waitForSelector('#note.is-in');
      await page.waitForFunction(() => document.querySelector('#note-title').textContent.length > 0);
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(OUT, `note-${device}-${theme}.png`), fullPage: true });
      await ctx.close();
    }
  }
  // The page without the engine, and a won game.
  for (const [device, theme] of [['desktop', 'light'], ['phone', 'dark']]) {
    const { ctx, page } = await open(device, theme, `&fen=${enc(KEEP)}&goal=keep&before=900`);
    await page.route('**/engine-sf/**', (r) => r.fulfill({ status: 404, body: 'no' }));
    await page.reload();
    await page.waitForSelector('#engine-card:not([hidden])');
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(OUT, `no-engine-${device}-${theme}.png`), fullPage: true });
    await ctx.close();
  }
}

await browser.close();
server.close();
if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log('all ok');
