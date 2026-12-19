// Browser checks for the site shell (#191 stage 1), with Playwright and Chromium.
// Playwright is not a dependency of this repository; point Node at an install:
//
//   NODE_PATH="$(npm root -g)" node --test site/js/app/test/shell.test.mjs
//
// The test serves the site folder itself over http (server.mjs).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { serve } from './server.mjs';
import { STATES, EXTRA_STATES } from '../dev.js';

const require = createRequire(import.meta.url);
const ENGINE_BUILT = existsSync(new URL('../../../engine/chessbot-core.wasm', import.meta.url));
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  chromium = null;
}

const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;

before(async () => {
  if (skip) return;
  server = await serve();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** A page that records console errors and warnings, and uncaught exceptions. */
async function open(path, { width = 1280, height = 800, reducedMotion = 'no-preference', colorScheme = 'light', touch = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion, colorScheme, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage();
  page.problems = [];
  // Without the built engine the start page's probe of the engine files logs a 404; that is expected there.
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    if (!ENGINE_BUILT && /Failed to load resource.*404/.test(m.text())) return;
    page.problems.push(m.text());
  });
  page.on('pageerror', (e) => page.problems.push(e.message));
  await page.goto(server.url + path);
  return page;
}

const state = (page) => page.evaluate(() => document.body.dataset.state);
const waitState = (page, s, timeout = 10000) => page.waitForFunction((x) => document.body.dataset.state === x, s, { timeout });

test('the extra review views load without console errors', { skip }, async () => {
  for (const s of EXTRA_STATES) {
    const page = await open(`?state=${s}`);
    await page.waitForFunction(() => document.body.dataset.state === 'analysing');
    await page.waitForTimeout(400);
    assert.equal(await page.getAttribute('#batch', 'data-reached'), 'false');
    assert.match(await page.textContent('#batch-text'), /First report after 10 games\. It sharpens as the other 40 finish/);
    assert.deepEqual(page.problems, [], s);
    await page.context().close();
  }
});

test('every state is reachable from the dev switch, with no console errors', { skip }, async () => {
  for (const theme of ['light', 'dark']) {
    for (const s of STATES) {
      const page = await open(`?state=${s}&theme=${theme}`);
      await waitState(page, s);
      if (['importing', 'analysing', 'done', 'empty', 'network', 'cancelled'].includes(s)) await page.waitForTimeout(600);
      assert.equal(await state(page), s);
      assert.deepEqual(page.problems, [], `${s} (${theme})`);
      await page.context().close();
    }
  }
});

test('keyboard: type, Enter submits, Tab reaches Cancel, Enter cancels at once', { skip }, async () => {
  const page = await open('?speed=20');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'username', 'field has focus on desktop');
  await page.keyboard.type('sample_player');
  assert.equal(await state(page), 'typing');
  await page.keyboard.press('Enter');
  assert.equal(await state(page), 'submitting');
  await waitState(page, 'importing');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'progress-title', 'focus moves to the progress heading');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'cancel');
  await waitState(page, 'analysing');
  await page.keyboard.press('Enter');
  assert.equal(await state(page), 'cancelled');
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'outcome-title');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Start again');
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('site switch by keyboard, and the field remembers the last username', { skip }, async () => {
  const page = await open('?speed=20');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'PGN file');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Lichess');
  await page.keyboard.press('Space');
  assert.equal(await page.getByRole('textbox', { name: 'Your Lichess username' }).count(), 1);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('sample_player');
  await page.keyboard.press('Enter');
  await waitState(page, 'importing');
  await page.reload();
  assert.equal(await page.inputValue('#username'), 'sample_player');
  assert.equal(await page.getAttribute('[data-site="lichess"]', 'aria-pressed'), 'true');
  await page.context().close();
});

test('screen-reader names and live messages', { skip }, async () => {
  const page = await open('?speed=20');
  assert.equal(await page.getByRole('textbox', { name: 'Your chess.com username' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Find my gaps' }).count(), 1);
  assert.equal(await page.getByRole('group', { name: 'Where your games are' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: /Use (dark|light) theme/ }).count(), 1);
  assert.equal(await page.getByRole('application', { name: /Example position/ }).count(), 1);
  await page.fill('#username', 'sample_player');
  await page.press('#username', 'Enter');
  await waitState(page, 'importing');
  const bar = page.getByRole('progressbar', { name: /your games|every move/ });
  assert.equal(await bar.count(), 1);
  await page.waitForFunction(() => /Downloading games/.test(document.getElementById('announcer').textContent));
  await waitState(page, 'analysing');
  await page.waitForFunction(() => document.getElementById('announcer').textContent.length > 0);
  assert.match(await bar.getAttribute('aria-valuetext'), /%/);
  assert.equal(await page.evaluate(() => document.getElementById('hero-board').inert), true, 'the illustrating board is out of the tab order while reading');
  await page.context().close();
});

test('validation is gentle while typing and clear on submit', { skip }, async () => {
  const page = await open('');
  await page.keyboard.type('sample player');
  assert.match(await page.textContent('#entry-message'), /no spaces/);
  assert.equal(await page.getAttribute('#username', 'aria-invalid'), 'false', 'a typing hint is not an error');
  await page.fill('#username', '');
  await page.press('#username', 'Enter');
  assert.match(await page.textContent('#entry-message'), /Type your chess.com username/);
  assert.equal(await page.getAttribute('#username', 'aria-invalid'), 'true');
  // Pasting a profile link keeps the name and follows the link's site.
  await page.fill('#username', 'https://lichess.org/@/sample_player');
  assert.equal(await page.inputValue('#username'), 'sample_player');
  assert.equal(await page.getAttribute('[data-site="lichess"]', 'aria-pressed'), 'true');
  await page.context().close();
});

test('unknown user returns to the field with the problem said', { skip }, async () => {
  const page = await open('?state=unknown');
  await waitState(page, 'unknown');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'username');
  assert.equal(await page.getAttribute('#username', 'aria-invalid'), 'true');
  assert.match(await page.textContent('#entry-message'), /couldn't find/);
  await page.context().close();
});

test('progress is smooth and never goes backwards; done is reached', { skip }, async () => {
  const page = await open('?speed=12');
  await page.fill('#username', 'sample_player');
  await page.evaluate(() => {
    window.__samples = [];
    const fill = document.getElementById('bar-fill');
    const pct = document.getElementById('pct');
    const tick = () => {
      const m = /translateX\((-?[\d.]+)%\)/.exec(fill.style.transform);
      if (m && document.body.dataset.state !== 'idle') window.__samples.push([parseFloat(m[1]) + 100, parseInt(pct.textContent, 10), document.body.dataset.state]);
      if (document.body.dataset.state !== 'done') requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.press('#username', 'Enter');
  await waitState(page, 'done', 30000);
  const samples = await page.evaluate(() => window.__samples.filter((s) => s[2] !== 'submitting'));
  assert.ok(samples.length > 100, `only ${samples.length} frames`);
  let maxStep = 0;
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i][0] >= samples[i - 1][0] - 1e-6, `bar went back at frame ${i}`);
    assert.ok(samples[i][1] >= samples[i - 1][1], `percentage went back at frame ${i}`);
    maxStep = Math.max(maxStep, samples[i][0] - samples[i - 1][0]);
  }
  const lastProgress = samples.filter((s) => s[2] === 'analysing').at(-1);
  assert.ok(lastProgress[0] > 99.9, 'the bar reaches the end before the result shows');
  // At 12x speed the work itself jumps; at 1x frames move far less than this.
  assert.ok(maxStep < 6, `largest single-frame step ${maxStep.toFixed(2)}%`);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('cancel takes effect in the same task, and nothing arrives after it', { skip }, async () => {
  const page = await open('?state=analysing');
  await waitState(page, 'analysing');
  const after = await page.evaluate(() => {
    document.getElementById('cancel').click();
    return document.body.dataset.state;
  });
  assert.equal(after, 'cancelled');
  const lead = await page.textContent('#outcome-lead');
  await page.waitForTimeout(800);
  assert.equal(await state(page), 'cancelled');
  assert.equal(await page.textContent('#outcome-lead'), lead);
  await page.context().close();
});

test('reduced motion: no smoothing, no spinning, moves land at once', { skip }, async () => {
  const page = await open('?state=submitting', { reducedMotion: 'reduce' });
  await waitState(page, 'submitting');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.go-spinner')).animationName), 'none');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-move').trim()), '0ms');
  await page.context().close();
  const p2 = await open('?state=analysing', { reducedMotion: 'reduce' });
  await waitState(p2, 'analysing');
  await p2.waitForFunction(() => /^38 of/.test(document.querySelector('[data-out="analyse"]').textContent), null, { timeout: 10000 });
  await p2.waitForTimeout(100);
  const shown = await p2.evaluate(() => parseFloat(/translateX\((-?[\d.]+)%\)/.exec(document.getElementById('bar-fill').style.transform)[1]) + 100);
  assert.ok(shown > 35, `bar shows the true value at once (${shown})`);
  await p2.context().close();
});

test('header: six sections, the current one marked, keyboard reachable', { skip }, async () => {
  const page = await open('');
  const nav = page.getByRole('navigation', { name: 'Sections' });
  // Practice is a menu button now; its three pages are links that only show once it is open.
  assert.deepEqual(await nav.getByRole('link').allTextContents(), ['Start', 'Report', 'Your plan', 'Game review', 'Analysis board']);
  assert.equal(await nav.getByRole('button', { name: 'Practice' }).getAttribute('aria-expanded'), 'false');
  assert.equal(await nav.locator('[aria-current="page"]').textContent(), 'Start');
  assert.equal(await page.getByRole('link', { name: /home$/ }).getAttribute('href'), 'index.html');
  assert.equal(await page.locator('.nav-toggle').isVisible(), false, 'no menu button on a wide window');
  // Tab order: brand, each section (Practice is a button, its pages are skipped while closed), then the theme button.
  await page.focus('.brand');
  const order = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement.textContent.trim() || document.activeElement.id));
  }
  assert.deepEqual(order, ['Start', 'Report', 'Your plan', 'Practice', 'Game review', 'Analysis board', 'theme-toggle']);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('header on a phone: a menu that opens, closes with Escape, and returns focus', { skip }, async () => {
  const page = await open('', { width: 390, height: 844, touch: true });
  const toggle = page.getByRole('button', { name: 'Menu' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.nav-link').first().isVisible(), false, 'sections are hidden until the menu opens');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.nav-link').last().isVisible(), true);
  const sizes = await page.locator('.nav-link').evaluateAll((a) => a.map((x) => x.getBoundingClientRect().height));
  assert.ok(sizes.every((h) => h >= 44), `menu rows under 44 px: ${sizes}`);
  await page.keyboard.press('Escape');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement.className.includes('nav-toggle')), true);
  // Keyboard: Enter opens, Tab walks the links in order, and the menu stays open.
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const walked = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    walked.push(await page.evaluate(() => document.activeElement.textContent.trim()));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'menu stays open while tabbing its links');
  }
  assert.deepEqual(walked, ['Start', 'Report', 'Your plan', 'Practice', 'Game review', 'Analysis board']);
  await page.keyboard.press('Escape');
  await toggle.click();
  await page.mouse.click(200, 700);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'a press outside closes it');
  await page.context().close();
});

test('no page links to the removed How it was built page', { skip }, async () => {
  for (const f of ['index.html', 'report.html', 'board.html', 'styleguide.html']) {
    const res = await fetch(server.url + f);
    assert.doesNotMatch(await res.text(), /built\.(html|css|js)|js\/built|built-shots/, f);
  }
  assert.equal((await fetch(server.url + 'built.html')).status, 404);
});

test('depth picker: three presets, device-measured estimates, remembered, keyboard operable', { skip }, async () => {
  const page = await open('?speed=40');
  const group = page.getByRole('group', { name: 'How many games should we read?' });
  assert.equal(await group.getByRole('radio').count(), 3);
  await page.waitForFunction(() => document.getElementById('depth').dataset.status === 'ready');
  const times = await page.locator('[data-time]').allTextContents();
  assert.deepEqual(times, ['~25 s', '~1 min', '~3 min']);
  assert.match(await page.textContent('#depth-note'), /short test on this device/);
  assert.equal(await group.getByRole('radio', { name: /Standard/ }).isChecked(), true);
  await page.focus('input[value="standard"]');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.inputValue('input[value="deep"]:checked'), 'deep');
  await page.reload();
  assert.equal(await page.isChecked('input[value="deep"]'), true, 'the choice is remembered');
  await page.context().close();
});

test('depth picker: while measuring, the cards say so and the choice still works', { skip }, async () => {
  const page = await open('?state=measuring');
  await waitState(page, 'measuring');
  assert.equal(await page.getAttribute('#depth', 'data-status'), 'measuring');
  assert.deepEqual(await page.locator('[data-time]').allTextContents(), ['Measuring', 'Measuring', 'Measuring']);
  assert.match(await page.textContent('#depth-note'), /Measuring how fast/);
  await page.check('input[value="quick"]', { force: true });
  assert.equal(await page.isChecked('input[value="quick"]'), true);
  await page.context().close();
});

test('depth picker: a slow device gets longer estimates; failing to measure says so', { skip }, async () => {
  const slow = await open('?speed=40&device=slow');
  await slow.waitForFunction(() => document.getElementById('depth').dataset.status === 'ready');
  assert.deepEqual(await slow.locator('[data-time]').allTextContents(), ['~1 min', '~3 min', '~10 min']);
  await slow.context().close();
  const fail = await open('?speed=40&device=fail');
  await fail.waitForFunction(() => document.getElementById('depth').dataset.status === 'failed');
  assert.deepEqual(await fail.locator('[data-time]').allTextContents(), ['no estimate', 'no estimate', 'no estimate']);
  assert.match(await fail.textContent('#depth-note'), /couldn.t time this device/);
  // The run still works without an estimate.
  await fail.fill('#username', 'sample_player');
  await fail.press('#username', 'Enter');
  await waitState(fail, 'importing');
  await fail.context().close();
});

test('the chosen depth sets how many games are read, and progress explains the first report', { skip }, async () => {
  const page = await open('?speed=60&depth=quick');
  await page.fill('#username', 'sample_player');
  await page.press('#username', 'Enter');
  await waitState(page, 'importing');
  assert.match(await page.textContent('#batch-text'), /first report (comes )?after 10 games/i);
  await waitState(page, 'analysing');
  assert.equal(await page.locator('#bar-mark').isVisible(), true);
  await page.waitForFunction(() => document.getElementById('batch').dataset.reached === 'true');
  assert.match(await page.textContent('#batch-text'), /First report ready, from 10 games/);
  assert.match(await page.textContent('[data-out="analyse"]'), /of 20$/);
  await waitState(page, 'done', 30000);
  assert.match(await page.textContent('#result-meta'), /^20 games/);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('390 px: nothing overflows and touch targets are big enough', { skip }, async () => {
  for (const s of STATES) {
    const page = await open(`?state=${s}`, { width: 390, height: 844, touch: true });
    await waitState(page, s);
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      small: [...document.querySelectorAll('button:not([hidden]), input')]
        .filter((b) => b.offsetParent && !b.closest('.cb-board') && !b.closest('.seg')) // .seg buttons are 32 px with a 44 px hit area (base.css)
        .map((b) => [b.textContent.trim() || b.id, b.getBoundingClientRect().height])
        .filter(([, h]) => h < 40),
    }));
    assert.equal(r.overflow, 0, `${s} overflows by ${r.overflow}px`);
    assert.deepEqual(r.small, [], `${s}: controls under 40 px tall (hit areas extend to 44)`);
    if (s === 'idle') assert.notEqual(await page.evaluate(() => document.activeElement.id), 'username', 'the keyboard does not pop up on load');
    await page.context().close();
  }
});
