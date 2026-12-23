// The lessons as pages to read, which scripts/build_lesson_pages.mjs writes at build time (#394):
//
//   NODE_PATH="$(npm root -g)" node --test site/js/lessons/test/lesson-pages.test.mjs
//
// The pages are built into a throwaway copy of the site. The last tests open them in Chromium, one without JavaScript.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { LESSONS } from '../catalog.js';
import { compile } from '../model.js';
import { allLessons } from '../../endgames/curriculum.js';
import { boardSvg, buildInto, forReading, inWords, LINKS_MARK, openingParts } from '../../../../scripts/build_lesson_pages.mjs';
import { BASE, checkFolder } from '../../../../scripts/check_pages.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';

const SITE = fileURLToPath(new URL('../../../', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'lesson-pages-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
let files, server, browser, url;

before(async () => {
  cpSync(SITE, folder, { recursive: true, filter: (from) => !['styleguide.html', 'board.html', 'test', 'engine-sf'].includes(basename(from)) });
  files = buildInto(folder);
  if (skip) return;
  server = createServer((req, res) => {
    const file = join(folder, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!existsSync(file) || !extname(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  url = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  rmSync(folder, { recursive: true, force: true });
});

const read = (file) => readFileSync(join(folder, file), 'utf8');
/** What a reader sees of a page, as plain text. */
const textOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>')).replace(/<svg.*?<\/svg>/gs, '').replace(/<\/?strong>/g, '').replace(/<[^>]+>/g, ' ')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replace(/\s+/g, ' ');

test('there is a page for every lesson, and the site check passes with them', () => {
  assert.deepEqual(files, [...LESSONS.map((l) => `openings/${l.id}.html`), ...allLessons().map((l) => `endgames/${l.id}.html`)]);
  assert.deepEqual(checkFolder(folder), []);
  for (const file of files) assert.ok(read('sitemap.xml').includes(`<loc>${BASE}${file}</loc>`), file);
});

test('the lesson lists link to the pages', () => {
  for (const kind of ['openings', 'endgames']) {
    const html = read(`${kind}.html`);
    assert.ok(!html.includes(LINKS_MARK));
    for (const file of files.filter((f) => f.startsWith(kind))) assert.ok(html.includes(`<a href="${file}">`), file);
  }
});

test('every link of a page leads to a file of the site', () => {
  for (const file of files) {
    for (const [, href] of read(file).matchAll(/<a [^>]*href="([^"]+)"/g)) assert.ok(existsSync(join(folder, href.split(/[?#]/)[0])), `${file}: ${href}`);
  }
});

test('an opening page plays the whole lesson, move by move, and every side line is legal', () => {
  for (const lesson of LESSONS) {
    const parts = openingParts(lesson);
    assert.deepEqual(parts.flatMap((p) => p.sans), compile(lesson).sans, lesson.id);
    const game = new Chess();
    for (const part of parts) {
      for (const san of part.sans) assert.ok(game.move(san), `${lesson.id}: ${san}`);
      if (part.board) assert.equal(part.board.fen.split(' ')[0], game.fen().split(' ')[0], `${lesson.id}: ${part.moves}`);
      for (const side of part.sides) {
        const line = new Chess(game.fen());
        for (const san of side.sans) assert.ok(line.move(san), `${lesson.id}: ${side.moves}`);
        assert.equal(side.board.fen.split(' ')[0], line.fen().split(' ')[0], `${lesson.id}: ${side.moves}`);
      }
    }
  }
});

test('an opening page says everything the lesson says', () => {
  for (const lesson of LESSONS) {
    const text = textOf(read(`openings/${lesson.id}.html`));
    const said = lesson.steps.flatMap((s) => [s.say, ...(s.previews ?? []).map((p) => p.say), ...(s.ask?.answers ?? []).map((a) => a.say), ...Object.values(s.ask?.nudges ?? {})]);
    for (const s of said) assert.ok(text.includes(forReading(s)), `${lesson.id}: ${s}`);
  }
});

test('what is said about another move names that move first', () => {
  for (const lesson of LESSONS) {
    const text = textOf(read(`openings/${lesson.id}.html`));
    const game = new Chess();
    for (const part of openingParts(lesson)) {
      part.sans.slice(0, -1).forEach((san) => game.move(san));
      for (const { move, text: said } of part.also) {
        assert.ok(new Chess(game.fen()).move(move.split(' ').pop()), `${lesson.id}: ${move}`);
        assert.ok(said.startsWith(move.replace(' ', '')) || text.includes(`Instead ${move}: ${said}`), `${lesson.id}: ${move}`);
      }
      if (part.sans.length) game.move(part.sans.at(-1));
    }
  }
  assert.match(textOf(read('openings/caro-kann.html')), /Instead 4\.\.\. e6: That is the trap!/);
});

test('only words about the interactive page are left out', () => {
  assert.equal(forReading("Hello, I am your coach. Today's lesson is short."), "Today's lesson is short.");
  assert.equal(forReading('Black castles. Your turn. Take the pawn. Press Next to go on.'), 'Black castles. Take the pawn.');
  assert.equal(forReading('Your turn: strike in the centre!'), 'Strike in the centre!');
  assert.equal(forReading('White will press on the kingside.'), 'White will press on the kingside.');
  assert.equal(forReading('Yes, 2.Nf3. It attacks e5.'), '2.Nf3. It attacks e5.');
  assert.equal(forReading('1.e4 takes space. 2.Nf3 comes next.'), '1.e4 takes space. 2.Nf3 comes next.');
  for (const lesson of LESSONS) {
    assert.doesNotMatch(textOf(read(`openings/${lesson.id}.html`)), /\b(press next|buttons?|your coach|your turn|welcome back|come back to the lesson)\b/i, lesson.id);
  }
});

test('an endgame page has the idea, the text and every position with its goal', () => {
  for (const lesson of allLessons()) {
    const html = read(`endgames/${lesson.id}.html`);
    const text = textOf(html);
    for (const s of [lesson.title, lesson.idea, ...lesson.text, ...lesson.positions.flatMap((p) => [p.title, p.hint])]) assert.ok(text.includes(s), `${lesson.id}: ${s}`);
    lesson.positions.forEach((p, i) => {
      assert.ok(new Chess(p.fen), p.id);
      assert.ok(html.includes(inWords(p.fen)), p.id);
      assert.ok(html.includes(`href="endgames.html?lesson=${lesson.id}&amp;pos=${i + 1}"`), p.id);
    });
  }
});

test('a board is turned to the side it is for, and says in words what it shows', () => {
  const fen = '8/8/8/8/8/8/4k3/R3K3 w - - 0 1';
  assert.equal(inWords(fen), 'White: king e1, rook a1. Black: king e2.');
  assert.match(boardSvg(fen), /wR\.svg" x="0" y="7"/);
  assert.match(boardSvg(fen, { side: 'black' }), /wR\.svg" x="7" y="0"/);
  assert.match(boardSvg(fen, { label: 'Look.' }), /role="img" aria-label="Look\. White: king e1/);
});

test('a page is whole without JavaScript, and fits a phone and a desktop', { skip }, async () => {
  for (const [width, javaScriptEnabled] of [[390, false], [390, true], [1440, true]]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, javaScriptEnabled });
    const page = await ctx.newPage();
    const failed = [];
    page.on('response', (r) => { if (r.status() >= 400) failed.push(r.url()); });
    page.on('pageerror', (e) => failed.push(e.message));
    for (const file of ['openings/caro-kann.html', 'endgames/queen-v-pawn.html']) {
      await page.goto(url + file);
      assert.ok(await page.locator('.lp-board').count() >= 3);
      assert.ok(await page.locator('.lp-part h2').first().isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${file} at ${width}`);
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.lp-board')].every((b) => b.getBoundingClientRect().width >= 200)));
    }
    assert.deepEqual(failed, []);
    await ctx.close();
  }
});

test('the button of a page opens its lesson on the board', { skip }, async () => {
  const page = await browser.newPage();
  await page.goto(`${url}openings/london-system.html`);
  await page.getByRole('link', { name: 'Play this lesson on the board' }).first().click();
  await page.waitForFunction(() => document.querySelector('.ls')?.dataset.view === 'lesson');
  assert.equal(new URL(page.url()).hash, '#london-system');
  await page.goto(`${url}endgames/lucena.html`);
  await page.getByRole('link', { name: 'Play it against the engine' }).nth(1).click();
  await page.locator('[aria-pressed="true"]', { hasText: 'A pawn on the b-file' }).waitFor();
  await page.close();
});
