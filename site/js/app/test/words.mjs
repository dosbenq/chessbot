// The copy budget of #340: how many words each page shows above the fold on a 1440 x 900
// laptop. A word counts when its text node is visible and the top of its box is inside the
// first screen. Board coordinates, chess notation, separators and skip links parked off-screen are
// not copy and are left out. Stored results come from the plan fixture (made-up games); nothing is
// fetched from a chess site.
//
//   NODE_PATH="$(npm root -g)" node site/js/app/test/words.mjs [--shots] [filter ...]
//
// Prints one line per page and exits with 1 when a page is over its budget. With --shots it
// also writes light and dark pictures at 390 and 1440 px (device scale 2) into
// site/copy-shots/, for review only. A filter keeps the pages whose name contains it.

import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { serve, SITE } from './server.mjs';
import { storedResults } from '../../plan/test/fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

// name -> {path, ready: a selector that shows the page is drawn, budget: words above the fold}
export const PAGES = {
  index: { path: 'index.html', ready: '.picture .cb-board', budget: 100 },
  report: { path: 'report.html', ready: '.gap .pos .cb-board', budget: 100 },
  plan: { path: 'plan.html', ready: '.pstep', budget: 100 },
  openings: { path: 'openings.html', ready: '.op-name-h', budget: 100 },
  lessons: { path: 'lessons.html', ready: '.ls-card', budget: 120 },
  middlegame: { path: 'middlegame.html', ready: '.mg-theme', budget: 120 },
  endgames: { path: 'endgames.html', ready: '.cb-board', budget: 120 },
  puzzles: { path: 'puzzles.html', ready: '#btn-start:not(:empty)', budget: 120 },
  play: { path: 'play.html', ready: '.cb-board', budget: 120 },
  replay: { path: 'replay.html', ready: '.cb-board', budget: 120 },
};

/** Count the visible words of the page, and those whose box starts in the first screen. */
export function countWords() {
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const onPage = r.bottom + scrollY > 0 && r.right > 0 && r.left < innerWidth; // not a skip link parked off-screen
    return onPage && r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  };
  const SAN = /^\(?(\d+(\.|\u2026|\.\.\.)+)?(\.\.\.|\u2026)?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=?[QRBN])?|O-O(-O)?)?[+#]?[!?]*[),.;:]*$/;
  let above = 0;
  let total = 0;
  const lines = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const p = n.parentElement;
    if (!p || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue;
    if (p.closest('[hidden], dialog:not([open]), .visually-hidden, .sr-only, .cb-board') || !shown(p)) continue;
    const shut = p.closest('details:not([open])'); // a closed <details> shows its summary only
    if (shut && !shut.querySelector(':scope > summary')?.contains(p)) continue;
    // A lone "·" is not a word, and neither is chess notation: a move ("Nf3", "12.gxf3", "O-O")
    // or a move number ("12.", "4…") is the position's data, like the board's coordinates.
    const words = n.textContent.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w) && !SAN.test(w)).length;
    if (!words) continue;
    total += words;
    if (p.getBoundingClientRect().top + scrollY < innerHeight) { above += words; lines.push(n.textContent.trim()); }
  }
  return { above, total, lines };
}

async function main() {
  const args = process.argv.slice(2);
  const shots = args.includes('--shots');
  const only = args.filter((a) => a !== '--shots');
  const out = join(SITE, 'copy-shots');
  if (shots) await mkdir(out, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();
  const results = JSON.stringify(storedResults());
  const sizes = { 1440: { viewport: { width: 1440, height: 900 } } };
  if (shots) sizes[390] = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  let over = 0;
  for (const [name, pg] of Object.entries(PAGES)) {
    if (only.length && !only.some((o) => name.includes(o))) continue;
    for (const theme of shots ? ['light', 'dark'] : ['light']) {
      for (const [size, opts] of Object.entries(sizes)) {
        const ctx = await browser.newContext({ ...opts, deviceScaleFactor: shots ? 2 : 1, colorScheme: theme });
        await ctx.route(/chess\.com|lichess\.org/, (route) => route.abort());
        await ctx.addInitScript((s) => { try { localStorage.setItem('gapfinder.results.v1', s); } catch {} }, results);
        const page = await ctx.newPage();
        const problems = [];
        page.on('pageerror', (e) => problems.push(e.message));
        const sep = pg.path.includes('?') ? '&' : '?';
        await page.goto(`${server.url}${pg.path}${sep}theme=${theme}&motion=reduce`);
        try { await page.waitForSelector(pg.ready, { timeout: 20000 }); } catch (e) { problems.push(`not ready: ${e.message.split('\n')[0]}`); }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(1200);
        if (size === '1440' && theme === 'light') {
          const m = await page.evaluate(countWords);
          const ok = m.above <= pg.budget;
          if (!ok) over += 1;
          console.log(`${name.padEnd(12)} above the fold ${String(m.above).padStart(4)} / ${pg.budget}  total ${String(m.total).padStart(4)}  ${ok ? 'ok' : 'OVER'}${problems.length ? `  ${problems.join(' | ')}` : ''}`);
          if (process.env.WORDS_VERBOSE) for (const l of m.lines) console.log(`    ${l}`);
        }
        if (shots) await page.screenshot({ path: join(out, `${name}-${size}-${theme}.png`) });
        await ctx.close();
      }
    }
  }
  await browser.close();
  server.close();
  process.exitCode = over ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
