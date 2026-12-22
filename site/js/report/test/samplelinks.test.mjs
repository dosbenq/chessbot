// With nothing stored, every link on the sample pages opens something (#366): none leads to "Nothing to replay here".
//
//   NODE_PATH="$(npm root -g)" node --test site/js/report/test/samplelinks.test.mjs
//
// The pages are opened with an empty browser, their links collected, and each is resolved as its page resolves it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { parseParams } from '../../play/logic.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { chooseFromQuery } from '../../replay/session.js';
import { classifyMistake } from '../mistakes.js';
import { findMoveHref, sample } from '../results.js';
import { opensSample, sampleHref } from '../samplelinks.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

/** The position a link of a sample page opens, or null for "Nothing to replay here" and for a position that cannot be read. */
function opens(href) {
  const search = href.includes('?') ? href.slice(href.indexOf('?')).split('#')[0] : '';
  if (href.startsWith('replay.html')) return chooseFromQuery(SAMPLE_GAMES, search, { classify: classifyMistake }).game?.id ?? null;
  const { sample: other, fen } = parseParams(search);
  return other ? null : fen;
}

test('a sample position the replay page does not have opens on the play page, and it is that position', () => {
  const positions = sample().positions;
  const links = positions.map((p) => [p, sampleHref(findMoveHref(p), p)]);
  assert.ok(links.some(([, h]) => h.startsWith('replay.html')) && links.some(([, h]) => h.startsWith('play.html')));
  for (const [p, href] of links) {
    if (href.startsWith('replay.html')) assert.ok(opens(href), href);
    else { assert.equal(opensSample(findMoveHref(p)), false); assert.equal(opens(href), p.record.fen); }
  }
});

test('every replay and play link of the sample pages opens a position', { skip }, async () => {
  const page = await (await browser.newContext()).newPage();
  let count = 0;
  for (const [name, ready] of [['report.html?open=all', '#types:not([hidden]) .type-link'], ['plan.html', '.sess-open'], ['middlegame.html', '[data-replay]'], ['puzzles.html', 'main a, main button'], ['index.html', '.nav-menu-btn']]) {
    await page.goto(`${server.url}${name}`);
    await page.waitForSelector(ready, { state: 'attached' });
    const hrefs = await page.$$eval('main a[href], .nav-lead', (as) => as.map((a) => a.getAttribute('href')).filter((h) => /^(replay|play)\.html/.test(h)));
    if (/report|plan/.test(name)) assert.ok(hrefs.length >= 7, `${name}: ${hrefs.length} links`);
    for (const h of hrefs) assert.ok(opens(h), `${name}: ${h}`);
    count += hrefs.length;
  }
  assert.ok(count >= 25, `${count} links`);
  await page.context().close();
});

test('the replay page itself agrees: a link of the sample report that goes there asks for a move', { skip }, async () => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${server.url}report.html?open=all`);
  await page.waitForSelector('#types:not([hidden]) .type-link');
  const hrefs = await page.$$eval('main a[href^="replay.html"]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
  for (const h of hrefs) {
    await page.goto(`${server.url}${h}`);
    await page.waitForSelector('#panel h2');
    assert.notEqual(await page.textContent('#panel h2'), 'Nothing to replay here', h);
  }
  await page.context().close();
});
