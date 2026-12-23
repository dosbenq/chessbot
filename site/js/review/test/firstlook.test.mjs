// A move tried in the game review is answered at once, while the deep search still runs (#416). Playwright, Chromium
// and the fetched Stockfish.
//   NODE_PATH="$(npm root -g)" node --test site/js/review/test/firstlook.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { ENGINE_FETCHED } from '../../engine/test/node-worker.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { LOOK_DEPTH } from '../../engine/grade.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = !chromium ? 'Playwright is not installed (set NODE_PATH to a folder that has it)' : !ENGINE_FETCHED ? 'Stockfish is not fetched (sh scripts/fetch_stockfish.sh)' : false;

let server, browser;
before(async () => { if (!skip) { server = await serve(); browser = await chromium.launch(); } });
after(async () => { await browser?.close(); server?.close(); });

test('a tried move has its score, lines and a solid mark before any search of depth 18 has answered', { skip, timeout: 60000 }, async () => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  // A worker's answers stop at the depth of the first look: nothing deeper, and no final word of a deep search, gets out.
  await page.addInitScript((most) => {
    window.held = 0;
    window.Worker = class extends Worker {
      postMessage(m) { const d = /^go depth (\d+)/.exec(m); if (d) this.deep = Number(d[1]) > most; super.postMessage(m); }
      addEventListener(type, fn, ...rest) { super.addEventListener(type, type === 'message' ? (e) => this.pass(e) && fn(e) : fn, ...rest); }
      set onmessage(fn) { super.onmessage = (e) => { if (this.pass(e)) fn(e); }; }
      pass(e) {
        const text = String(e.data);
        const d = /^info .*?\bdepth (\d+)/.exec(text);
        const stop = this.deep && (text.startsWith('bestmove') || (d && Number(d[1]) > most));
        if (stop) window.held += 1;
        return !stop;
      }
    };
  }, LOOK_DEPTH);
  const g = SAMPLE_GAMES[0];
  const ply = 16;
  await page.goto(`${server.url}review.html?game=${g.id}&ply=${ply}`);
  await page.waitForSelector('#el');
  const chess = new Chess();
  for (const u of g.moves.slice(0, ply)) chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  const m = chess.moves({ verbose: true }).find((x) => x.from + x.to !== g.moves[ply] && !x.promotion && !x.captured);
  const box = await page.locator('#board').boundingBox();
  const black = g.player === 'black';
  for (const sq of [m.from, m.to]) {
    const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
    await page.mouse.click(box.x + (((black ? 7 - f : f) + 0.5) * box.width) / 8, box.y + (((black ? r : 7 - r) + 0.5) * box.height) / 8);
  }
  await page.waitForFunction((san) => document.querySelector('#cm b')?.textContent.includes(san), m.san);
  await page.waitForSelector('#cm .cls');
  await page.waitForSelector('#el .el-mv');
  await page.waitForFunction(() => document.querySelector('#bar-num').textContent !== '');
  await page.waitForFunction(() => window.held > 0); // the deep search has had more to say, and was kept quiet
  assert.match(await page.locator('#cm').innerText(), /First look/);
  assert.equal(await page.locator('.ml-v[aria-current] .cls').evaluate((e) => getComputedStyle(e).opacity), '1', 'the mark is solid from the start');
  // and so is the one on the board, which the engine's updates leave alone
  const redrawn = await page.evaluate(() => new Promise((done) => {
    let n = 0;
    const seen = new MutationObserver((list) => { n += list.length; });
    seen.observe(document.querySelector('.rv-badges'), { childList: true, subtree: true });
    setTimeout(() => { seen.disconnect(); done(n); }, 1000);
  }));
  assert.equal(redrawn, 0);
  assert.equal(await page.locator('.rv-badge').evaluate((e) => getComputedStyle(e).opacity), '1');
  assert.deepEqual(problems, []);
});
