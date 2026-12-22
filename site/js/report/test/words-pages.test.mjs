// The pages as they render (#368, GF-14): with the sample games, no visible text or label on the report, plan,
// middlegame and openings pages has an engine term in it, unless it is inside a "?" note.
// Needs Playwright (installed, or on NODE_PATH); without it the test is skipped and words.test.mjs stands alone.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { BANNED } from './banned.mjs';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }

const SITE = fileURLToPath(new URL('../../../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
/** The version numbers in the engine's licence line are not evaluations. */
const LICENCE = /stockfish(\.js)? \d+(\.\d+)*|GPL-3\.0/gi;

function serve() {
  const server = createServer(async (req, res) => {
    const file = path.join(SITE, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** Every text and label a person can meet, outside the "?" notes. */
function read() {
  const out = [];
  const open = (e) => !e.closest('details.help .help-body, [hidden], script, style, noscript')
    && !(e.closest('details:not([open])') && !e.closest('summary'))
    && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) if (n.textContent.trim() && open(n.parentElement)) {
    const copy = n.parentElement.cloneNode(true);
    for (const help of copy.querySelectorAll('.help-body')) help.remove();
    out.push(copy.textContent);
  }
  for (const e of document.querySelectorAll('[aria-label], [title], [data-tip], [alt]')) {
    if (open(e)) out.push(...['aria-label', 'title', 'data-tip', 'alt'].map((a) => e.getAttribute(a)).filter(Boolean));
  }
  return out;
}

const PAGES = [
  ['report.html?open=all', ['.pos-show']],
  ['plan.html', ['#more summary']],
  ['middlegame.html', ['[data-next]', '[data-stage="1"]']],
  ['openings.html', ['#tree a.op-row', '[data-act=practise]', '[data-act=hint]']],
  ['openings.html?repair', ['[data-r=drill]', '[data-r=skip]', '[data-r=show]', '[data-r=prepare]', '[data-p=next]', '[data-r=overview]', '[data-r=free]']],
  ['openings.html?view=prepare', ['#coach-next', '#coach-why', '#prep-replies button']],
  ['openings.html?view=lessons#italian-game', ['#btn-next']],
];

test('no engine terms on the running pages outside a "?" note', { skip: !chromium && 'Playwright is not installed', timeout: 170000 }, async () => {
  const server = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const bad = new Map();
    const check = async (where) => {
      for (const text of await page.evaluate(read)) {
        const said = text.replace(/\s+/g, ' ').replace(LICENCE, '').trim();
        if (BANNED.test(said)) bad.set(said, where);
      }
    };
    const settle = async () => {
      await page.waitForTimeout(300);
      // Where the engine is built, wait for what it has to say: that is where its numbers would appear.
      await page.waitForFunction(() => ![...document.querySelectorAll('.op-working, .is-busy')].some((e) => e.offsetParent), null, { timeout: 8000 }).catch(() => {});
    };
    for (const [address, presses] of PAGES) {
      await page.goto(`http://127.0.0.1:${server.address().port}/${address}`);
      await settle();
      await check(address);
      for (const press of presses) {
        const button = page.locator(press).first();
        if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
        await button.click({ timeout: 3000 }).catch(() => {}); // a button that moved on is not what is tested
        await settle();
        await check(`${address} after ${press}`);
      }
    }
    assert.deepEqual([...bad], []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
