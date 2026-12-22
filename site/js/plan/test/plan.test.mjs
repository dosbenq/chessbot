// Browser checks for the plan page (#288), with Playwright and Chromium.
//
//   NODE_PATH="$(npm root -g)" node --test site/js/plan/test/plan.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../../app/test/server.mjs';
import { storedResults } from './fixture.mjs';
import { RESULTS_KEY } from '../stored.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (set NODE_PATH to a folder that has it)';
let server, browser;
before(async () => { if (skip) return; server = await serve(); browser = await chromium.launch(); });
after(async () => { if (skip) return; await browser.close(); server.close(); });

const URL_ = (q = '') => `${server.url}plan.html${q ? `?${q}` : ''}`;

// Stand-ins for the course summaries, which are built separately. A module not
// listed answers 404, as it does on a site where the course is not built yet.
const stubModule = (stage, n) => `export function courseSummary() { return { stage: '${stage}', title: 'Your ${stage}', headline: 'Stub headline for ${stage}', steps: [${Array.from({ length: n }, (_, i) => `{ id: 's${i + 1}', title: '${stage} step ${i + 1}', why: 'Stub reason.', href: '${stage}.html#s${i + 1}', minutes: 10, priority: ${i + 1} }`).join(', ')}] }; }`;
async function stubs(ctx, which = {}) {
  await ctx.route(/\/js\/(openings|middlegame|endgames)\/summary\.js$/, (route) => {
    const stage = /js\/(\w+)\/summary/.exec(route.request().url())[1];
    return which[stage]
      ? route.fulfill({ contentType: 'text/javascript', body: stubModule(stage, which[stage]) })
      : route.fulfill({ status: 404, body: 'not found' });
  });
}
const withNoise = (page, errors) => page.on('pageerror', (e) => errors.push(e.message));

const GAPIDS = ['hung_piece', 'missed_tactic', 'bad_trade'].flatMap((g) => [1, 2, 3, 4].map((n) => `gaps:${g}-${n}`));
const seed = (ctx, done, extra = {}) => ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['gf-path-chesscom-sample_player', JSON.stringify({ v: 2, pace: { perWeek: 5, minutes: 25 }, done, snapshot: null, note: null, ...extra })]);

test('the first screen is the next exercise: a board, why, one button, no time question', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  // The name is the lesson, with the game under it: never a side and a move number (#360).
  assert.doesNotMatch(await page.locator('#next-title').innerText(), /(White|Black), move \d+/);
  assert.match(await page.locator('#next .next-game').innerText(), /^against \S+$/);
  assert.equal(await page.locator('#next .cb-board').count(), 1);
  assert.equal(await page.locator('#next .cb-piece, #next .cb-board img').count() > 0, true);
  assert.equal(await page.locator('#next .btn--primary').count(), 1);
  assert.match(await page.locator('#next .btn--primary').getAttribute('href'), /^replay\.html\?gap=hung_piece&game=[\w-]+&ply=\d+&from=plan&step=hung_piece&item=gaps%3Ahung_piece-1$/);
  assert.match(await page.locator('.next-why').innerText(), /^Look at every capture/);
  assert.equal(await page.locator('#next select').count(), 0);
  assert.doesNotMatch(await page.locator('#next').innerText(), /\bgame \d|minutes a session/i);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the plan lists ordered steps with contents and progress; missing courses are "coming soon"', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 3 });
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  assert.deepEqual(await page.locator('.pstep-title').allInnerTexts(), [
    'See every capture, theirs and yours', 'Spot the forks, pins and short mates', 'Count every trade before you start it',
    'Learn the openings that cost you points', 'Work on what loses you middlegames', 'Practise the endgames', 'Check your progress']);
  assert.match(await page.locator('#hung_piece .pstep-contents .sr-only').textContent(), /^1 position · 1 puzzle set · 1 game to play$/);
  assert.equal(await page.locator('#hung_piece .pstep-count').innerText(), '0 of 3');
  assert.equal(await page.locator('.pstep--soon').count(), 2);
  assert.equal(await page.locator('#hung_piece > details').evaluate((d) => d.open), true, 'the current step is open');
  assert.equal(await page.locator('#missed_tactic > details').evaluate((d) => d.open), false);
  await ctx.close();
});

test('ticking moves the next exercise on, keeps focus, survives a reload and a reset', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 3, middlegame: 2, endgames: 2 });
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const first = await page.locator('#next .btn--primary').getAttribute('href');
  const box = page.locator('#hung_piece .tick input').first();
  await box.focus();
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.fid), 'gaps:hung_piece-1');
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.equal(await page.locator('#hung_piece .pstep-count').innerText(), '1 of 3');
  assert.notEqual(await page.locator('#next .btn--primary').getAttribute('href'), first);
  await page.reload();
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  await page.locator('.more-head').click();
  await page.locator('#reset').click();
  await page.locator('#reset').click();
  assert.equal(await page.locator('#progress-done').innerText(), '0');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('when the gaps are done the next exercise is a lesson without a board', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 3 });
  await seed(ctx, GAPIDS);
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#next .cb-board').count(), 0);
  assert.equal(await page.locator('#next .btn--primary').innerText(), 'Open the line');
  assert.match(await page.locator('#next .btn--primary').getAttribute('href'), /^openings\.html\?from=plan&step=openings&item=openings%3As1#s1$/);
  assert.equal(await page.locator('#hung_piece').getAttribute('class').then((c) => c.includes('pstep--done')), true);
  await ctx.close();
});

test('re-scan, pace and ticks sit in one closed section, with a default pace that is kept', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 1 });
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#more').evaluate((d) => d.open), false);
  assert.equal(await page.locator('#pace-week').isVisible(), false);
  await page.locator('.more-head').click();
  assert.match(await page.locator('#pace-now').innerText(), /^Now 5 sessions a week, 25 minutes each\.$/);
  await page.locator('#pace-week').selectOption('3');
  await page.locator('#pace-min').selectOption('15');
  assert.match(await page.locator('#pace-now').innerText(), /^Now 3 sessions a week, 15 minutes each\.$/);
  await page.reload();
  await page.waitForSelector('.pstep');
  await page.locator('.more-head').click();
  assert.equal(await page.locator('#pace-week').inputValue(), '3');
  assert.equal(await page.locator('#pace-min').inputValue(), '15');
  await ctx.close();
});

test('every exercise link carries from=plan, the step and the exercise', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2 });
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const hrefs = await page.locator('#next .btn--primary, .sess-open').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  assert.equal(hrefs.length > 10, true);
  for (const h of hrefs) assert.match(h, /[?&]from=plan&step=[\w%]+&item=[\w%.-]+/);
  assert.match(hrefs[0], /^replay\.html\?gap=hung_piece&game=[\w-]+&ply=\d+&from=plan&step=hung_piece&item=gaps%3Ahung_piece-1$/);
  assert.equal(hrefs.some((h) => /^openings\.html\?from=plan&step=openings&item=openings%3As1#s1$/.test(h)), true);
  await ctx.close();
});

test('an exercise page that marks its exercise done and leads on: the plan shows it, and the next exercise comes first', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2 });
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const first = await page.locator('#next .btn--primary').getAttribute('href');
  const q = new URLSearchParams(first.slice(first.indexOf('?')));
  // What the exercise page does when it is finished.
  const res = await page.evaluate(async (search) => {
    const { planReturn, markDone } = await import('./js/plan/handoff.js');
    const params = new URLSearchParams(search);
    const ok = markDone(params.get('step'), params.get('item'));
    return { ok, back: planReturn(params) };
  }, first.slice(first.indexOf('?')));
  assert.equal(res.ok, true);
  assert.equal(res.back.label, 'Next: Puzzles: loose pieces');
  assert.match(res.back.nextHref, /item=gaps%3Ahung_piece-2$/);
  assert.equal(q.get('from'), 'plan');
  // Back on the plan, by the link the exercise page gave.
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.equal(await page.locator('#hung_piece .pstep-count').innerText(), '1 of 3');
  assert.equal(await page.locator('#next .btn--primary').getAttribute('href'), res.back.nextHref);
  await ctx.close();
});

test('the page works when localStorage is blocked, and says ticks are not kept', { skip }, async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); });
  await stubs(ctx);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.sess');
  await page.locator('#hung_piece .sess .tick').first().click();
  assert.equal(await page.locator('#progress-done').innerText(), '1');
  assert.match(await page.locator('#keep-note').innerText(), /cannot be kept/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

const lost = (idx) => { const r = storedResults(); for (const i of idx) r.games[i].headers.Result = '0-1'; return JSON.stringify(r); };

test('own games: the course with most lost games comes first among the courses, gap steps stay first', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2, middlegame: 2, endgames: 2 });
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [RESULTS_KEY, lost([1, 2, 0])]);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const titles = await page.locator('.pstep-title').allInnerTexts();
  assert.equal(titles.length, 7);
  assert.deepEqual(titles.slice(3, 6).sort(), ['Learn the openings that cost you points', 'Practise the endgames', 'Work on what loses you middlegames']);
  assert.match(await page.locator('.pstep-because', { hasText: 'lost games' }).first().textContent(), /^\d of your 3 lost games turned in the /);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('newer results re-plan with a note, and finished exercises stay finished', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx, { openings: 2 });
  // The plan was last built on 2 games saved earlier; the stored results now hold 4.
  const seen = JSON.stringify({ v: 2, pace: { perWeek: 5, minutes: 25 }, done: ['gaps:hung_piece-1', 'openings:s1'], snapshot: { savedAt: '2026-12-10T00:00:00Z', games: 2 }, note: null });
  await ctx.addInitScript(([a, b, k, v]) => { if (!localStorage.getItem(k)) { localStorage.setItem(a, b); localStorage.setItem(k, v); } }, [RESULTS_KEY, lost([]), 'gf-path-chesscom-hana_chess', seen]);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#replan-note').isVisible(), true);
  assert.match(await page.locator('#replan-text').innerText(), /^Your plan was updated with 2 more games\./);
  assert.equal(await page.locator('#progress-done').innerText(), '2');
  await page.reload();
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#replan-note').isVisible(), true, 'the note stays until it is dismissed');
  await page.locator('#replan-ok').click();
  await page.reload();
  await page.waitForSelector('.pstep');
  assert.equal(await page.locator('#replan-note').isVisible(), false);
  assert.equal(await page.locator('#progress-done').innerText(), '2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('plan.html#<gap> opens that step and scrolls to it', { skip }, async () => {
  const ctx = await browser.newContext();
  await stubs(ctx);
  const page = await ctx.newPage();
  await page.goto(URL_().replace('plan.html', 'plan.html#missed_tactic'));
  await page.waitForSelector('.pstep');
  await page.waitForFunction(() => document.querySelector('#missed_tactic.is-target'));
  assert.equal(await page.locator('#missed_tactic > details').evaluate((d) => d.open), true);
  await ctx.close();
});

test('a player with no rating (band null, norms empty) sees their own plan, with no invented comparison', { skip }, async () => {
  const r = storedResults();
  Object.assign(r.report.player, { band: null, nextBand: null, rating: null });
  r.report.norms = {};
  const ctx = await browser.newContext();
  await stubs(ctx);
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [RESULTS_KEY, JSON.stringify(r)]);
  const page = await ctx.newPage();
  const errors = [];
  withNoise(page, errors);
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const note = await page.locator('#sample-note').innerText();
  assert.doesNotMatch(note, /could not be read|sample data/i);
  assert.match(note, /hana_chess/);
  assert.match(await page.locator('#next .btn--primary').getAttribute('href'), /^replay\.html\?gap=\w+&game=[\w-]+&ply=\d+&from=plan&step=\w+&item=/);
  const text = await page.locator('body').innerText();
  assert.doesNotMatch(text, /Players at|\bat \d{4}:/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('on a phone each step still shows its progress', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  await stubs(ctx);
  const page = await ctx.newPage();
  await page.goto(URL_());
  await page.waitForSelector('.pstep');
  const count = page.locator('.pstep-count').first();
  assert.equal(await count.isVisible(), true);
  assert.match(await count.innerText(), /^0 of \d+$/);
  await ctx.close();
});
