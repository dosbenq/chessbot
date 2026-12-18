// Unit checks for the shell's pure modules (#191 stage 1). No browser needed:
//
//   node --test site/js/app/test/units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInput, validate } from '../username.js';
import { Smoother, Estimator, trueFraction, formatRemaining } from '../progress.js';
import { MockAdapter } from '../mock-adapter.js';
import { PRESETS, estimateMs, formatEstimate, noteFor } from '../depth.js';
import { SECTIONS } from '../../nav/nav.js';

test('parseInput tidies names and profile links', () => {
  assert.deepEqual(parseInput('  some_name '), { username: 'some_name', site: null });
  assert.deepEqual(parseInput('@some_name'), { username: 'some_name', site: null });
  assert.deepEqual(parseInput('https://www.chess.com/member/some-name'), { username: 'some-name', site: 'chesscom' });
  assert.deepEqual(parseInput('chess.com/member/some-name?tab=games'), { username: 'some-name', site: 'chesscom' });
  assert.deepEqual(parseInput('https://lichess.org/@/SomeName'), { username: 'SomeName', site: 'lichess' });
  assert.deepEqual(parseInput('lichess.org/@/SomeName/all'), { username: 'SomeName', site: 'lichess' });
});

test('validate is gentle while typing and firm on submit', () => {
  assert.equal(validate('', 'chesscom').message, '');
  assert.match(validate('', 'chesscom', { final: true }).message, /Type your chess.com username/);
  assert.equal(validate('ab', 'chesscom').message, ''); // still typing
  assert.match(validate('ab', 'chesscom', { final: true }).message, /at least 3/);
  assert.equal(validate('ab', 'lichess', { final: true }).ok, true);
  assert.match(validate('a b', 'chesscom').message, /no spaces/);
  assert.match(validate('name!', 'chesscom').message, /not !/);
  assert.match(validate('x'.repeat(26), 'chesscom').message, /longer/);
  assert.match(validate('name_', 'lichess', { final: true }).message, /start and end/);
  assert.equal(validate('some_name', 'chesscom', { final: true }).ok, true);
});

test('the bar never goes backwards and never passes the truth', () => {
  const s = new Smoother(280);
  let prev = 0;
  const targets = [0.1, 0.05, 0.3, 0.3, 0.29, 0.8, 1];
  for (const t of targets) {
    s.setTarget(t);
    for (let i = 0; i < 20; i++) {
      s.step(16);
      assert.ok(s.value >= prev, `went back from ${prev} to ${s.value}`);
      assert.ok(s.value <= s.target + 1e-9);
      prev = s.value;
    }
  }
  s.step(16, true);
  assert.equal(s.value, 1);
});

test('trueFraction weights download and analysis', () => {
  assert.equal(trueFraction({}), 0);
  assert.ok(Math.abs(trueFraction({ fetchDone: 2, fetchTotal: 4 }) - 0.04) < 1e-9);
  assert.equal(trueFraction({ fetched: true, analyseDone: 100, analyseTotal: 100 }), 1);
});

test('the estimate follows the measured rate', () => {
  const e = new Estimator();
  assert.equal(e.remaining(0), null);
  for (let t = 0; t <= 10000; t += 500) e.add(t, t / 1000, 100); // 1 game per second
  const left = e.remaining(10000);
  assert.ok(Math.abs(left - 90000) < 5000, `expected about 90 s, got ${left}`);
  assert.equal(formatRemaining(null), 'Estimating time left');
  assert.equal(formatRemaining(5000), 'A few seconds left');
  assert.equal(formatRemaining(30000), 'About 30 seconds left');
  assert.equal(formatRemaining(70000), 'About a minute left');
  assert.equal(formatRemaining(150000), 'About 3 minutes left');
});

globalThis.performance ??= { now: () => Date.now() };

test('the mock runs 100 games, monotonic, with an early finding', async () => {
  const events = [];
  const summary = await new MockAdapter({ speed: 5000 }).run({ site: 'chesscom', username: 'sample_player', limit: 100 }, (e) => events.push(e));
  assert.equal(summary.games, 100);
  let last = -1;
  for (const e of events.filter((x) => x.type === 'analyse')) {
    assert.ok(e.done >= last);
    last = e.done;
  }
  assert.equal(last, 100);
  const firstFinding = events.findIndex((e) => e.type === 'finding');
  const analyseAt = (i) => events.slice(0, i).filter((e) => e.type === 'analyse').at(-1).done;
  assert.ok(analyseAt(firstFinding) < 3, 'first finding within the first games');
  assert.ok(summary.findings.length >= 3);
  // Realistic timing at speed 1: the simulated clock says about 1.5 to 2.5 minutes.
  const m = new MockAdapter({ speed: 5000 });
  await m.run({ site: 'chesscom', username: 'sample_player', limit: 100 }, () => {});
  assert.ok(m.now() > 60000 && m.now() < 180000, `simulated ${m.now()} ms`);
});

test('mock scenarios fail the way the contract says', async () => {
  for (const [scenario, code] of [['unknown', 'unknown-user'], ['empty', 'no-games'], ['network', 'network']]) {
    await assert.rejects(
      new MockAdapter({ scenario, speed: 5000 }).run({ site: 'chesscom', username: 'sample_player' }, () => {}),
      (err) => err.code === code,
    );
  }
  const c = new AbortController();
  const p = new MockAdapter({ speed: 1 }).run({ site: 'chesscom', username: 'sample_player', signal: c.signal }, () => {});
  c.abort();
  await assert.rejects(p, (err) => err.code === 'aborted');
});

test('depth presets and estimates', () => {
  assert.deepEqual(Object.values(PRESETS).map((p) => [p.min, p.limit]), [[10, 20], [25, 50], [100, 200]]);
  assert.equal(formatEstimate(estimateMs(20, 1000)), '~25 s');
  assert.equal(formatEstimate(estimateMs(50, 1000)), '~1 min');
  assert.equal(formatEstimate(estimateMs(200, 1000)), '~3 min');
  assert.equal(formatEstimate(estimateMs(200, 3000)), '~10 min');
  // A slower device never gets a shorter estimate.
  let last = 0;
  for (const ms of [200, 500, 1000, 2000, 5000]) {
    const v = estimateMs(100, ms);
    assert.ok(v > last);
    last = v;
  }
  assert.match(noteFor('measuring'), /Measuring/);
  assert.match(noteFor('failed'), /couldn.t time/);
  assert.match(noteFor('ready', 1000), /1\.0 s a game/);
});

test('the mock times the device, and can fail to', async () => {
  const fast = await new MockAdapter({ speed: 5000 }).calibrate({});
  const slow = await new MockAdapter({ speed: 5000, device: 'slow' }).calibrate({});
  assert.equal(slow.msPerGame, fast.msPerGame * 3);
  await assert.rejects(new MockAdapter({ speed: 5000, device: 'fail' }).calibrate({}), (e) => e.code === 'unavailable');
  const c = new AbortController();
  const p = new MockAdapter({ speed: 1 }).calibrate({ signal: c.signal });
  c.abort();
  await assert.rejects(p, (e) => e.code === 'aborted');
});

test('the mock reads as many games as each depth asks for', async () => {
  for (const p of Object.values(PRESETS)) {
    const s = await new MockAdapter({ speed: 5000 }).run({ site: 'chesscom', username: 'sample_player', limit: p.limit }, () => {});
    assert.equal(s.games, p.limit);
  }
});

test('the header lists the five sections, in order', () => {
  assert.deepEqual(SECTIONS.map((s) => s.label), ['Start', 'Report', 'Your plan', 'Practice', 'Game review', 'Analysis board']);
  assert.deepEqual(SECTIONS.map((s) => s.href), ['index.html', 'report.html', 'plan.html', 'replay.html', 'review.html', 'analysis.html']);
});
