// Page counting sends the page's path only, and only from the live site (#390).
//   node --test site/js/app/test/measure.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { SCRIPT, asksNotToCount, cleanUrl, createBeforeSend, isOurHost, startMeasuring } from '../measure.js';

const site = new URL('../../../', import.meta.url);

function fakeWindow({ hostname = 'gapfinder-murex.vercel.app', navigator = {} } = {}) {
  const added = [];
  return {
    added,
    location: { hostname },
    navigator,
    document: {
      querySelector: () => added.find((n) => n.src) ?? null,
      createElement: () => ({}),
      head: { append: (...n) => added.push(...n) },
    },
  };
}

test('only the live site and its previews are counted', () => {
  for (const h of ['gapfinder-murex.vercel.app', 'gapfinder-git-main-someone.vercel.app', 'gapfinderchess.com', 'www.gapfinderchess.com']) assert.ok(isOurHost(h), h);
  for (const h of ['localhost', '127.0.0.1', '', 'other.vercel.app', 'gapfinder.evil.example', 'notgapfinder.com']) assert.ok(!isOurHost(h), h);
});

test('positions, games, usernames and fragments never leave with the address', () => {
  const send = createBeforeSend();
  const out = send({ type: 'pageview', url: 'https://gapfinder-murex.vercel.app/analysis.html?fen=8/8/8/8/8/8/8/K1k5&game=3&user=someone#move-4' });
  assert.deepEqual(out, { type: 'pageview', url: 'https://gapfinder-murex.vercel.app/analysis.html' });
});

test('the start page has one name', () => {
  assert.equal(cleanUrl('https://gapfinderchess.com/index.html?theme=dark'), 'https://gapfinderchess.com/');
  assert.equal(cleanUrl('https://gapfinderchess.com/'), 'https://gapfinderchess.com/');
});

test('a page that rewrites its own address counts once', () => {
  const send = createBeforeSend();
  assert.ok(send({ type: 'pageview', url: 'https://gapfinderchess.com/lessons.html' }));
  assert.equal(send({ type: 'pageview', url: 'https://gapfinderchess.com/lessons.html?step=2' }), null);
});

test('anything but a page view is dropped', () => {
  assert.equal(createBeforeSend()({ type: 'event', url: 'https://gapfinderchess.com/' }), null);
});

test('the script is added once, with the filter and the referrer rule in place first', () => {
  const win = fakeWindow();
  assert.equal(startMeasuring(win), true);
  assert.deepEqual(win.added.map((n) => n.src ?? `${n.name}=${n.content}`), ['referrer=strict-origin', SCRIPT]);
  const [name, filter] = win.vaq[0];
  assert.equal(name, 'beforeSend');
  assert.equal(filter({ type: 'pageview', url: 'https://gapfinderchess.com/review.html?game=3' }).url, 'https://gapfinderchess.com/review.html');
  assert.equal(startMeasuring(win), false);
  assert.equal(win.added.length, 2);
});

test('nothing is loaded elsewhere, or when the browser asks not to be counted', () => {
  assert.ok(asksNotToCount({ doNotTrack: '1' }));
  assert.ok(!asksNotToCount({ doNotTrack: null }));
  for (const win of [fakeWindow({ hostname: 'localhost' }), fakeWindow({ navigator: { doNotTrack: '1' } }), fakeWindow({ navigator: { globalPrivacyControl: true } })]) {
    assert.equal(startMeasuring(win), false);
    assert.equal(win.added.length, 0);
    assert.equal(win.vaq, undefined);
  }
});

test('every page has the header, which starts the counting without depending on it', () => {
  const nav = readFileSync(new URL('js/nav/nav.js', site), 'utf8');
  assert.match(nav, /import\('\.\.\/app\/measure\.js'\)\.then\(\(m\) => m\.startMeasuring\(\)\)\.catch\(/);
  assert.doesNotMatch(nav, /from '[^']*measure\.js'/);
  const viaScript = { 'index.html': 'js/app/app.js', 'report.html': 'js/report/report.js' };
  const forwards = { 'lessons.html': /location\.replace\(/ };
  for (const page of readdirSync(site).filter((f) => f.endsWith('.html'))) {
    const src = readFileSync(new URL(viaScript[page] ?? page, site), 'utf8');
    // An old address that only forwards has no header: the visit is counted on the page it forwards to.
    if (page in forwards) {
      assert.match(src, forwards[page], page);
      continue;
    }
    assert.match(src, /mountNav\(/, page);
  }
});

test('the privacy page tells visitors about it', () => {
  const text = readFileSync(new URL('privacy.html', site), 'utf8');
  assert.match(text, /Vercel Web Analytics/);
  assert.doesNotMatch(text, /no analytics/i);
});
