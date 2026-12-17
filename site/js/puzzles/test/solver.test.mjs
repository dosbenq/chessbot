// Run with: node --test site/js/puzzles/test/solver.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Run, stepsFromLichess, stepsFromOwn } from '../solver.js';

test('a Lichess line starts with the opponent and alternates', () => {
  const steps = stepsFromLichess(['g2g4', 'd8h4']);
  assert.deepEqual(steps.map((s) => s.who), ['opp', 'me']);
  const run = new Run(steps);
  assert.deepEqual(run.setup(), ['g2g4']);
  assert.equal(run.solution(), 'd8h4');
  assert.equal(run.total, 1);
});

test('a wrong move counts a mistake and changes nothing else', () => {
  const run = new Run(stepsFromLichess(['a', 'b', 'c', 'd']));
  run.setup();
  assert.deepEqual(run.attempt('x'), { ok: false, done: false, replies: [] });
  assert.equal(run.mistakes, 1);
  assert.equal(run.solution(), 'b');
  assert.equal(run.clean, false);
});

test('a right move brings the opponent reply, the last one finishes', () => {
  const run = new Run(stepsFromLichess(['a', 'b', 'c', 'd']));
  run.setup();
  assert.deepEqual(run.attempt('b'), { ok: true, done: false, replies: ['c'] });
  assert.equal(run.made, 1);
  assert.deepEqual(run.attempt('d'), { ok: true, done: true, replies: [] });
  assert.equal(run.clean, true);
});

test('another checkmating move solves it, but only as the last move', () => {
  const run = new Run(stepsFromLichess(['a', 'b', 'c', 'd']));
  run.setup();
  assert.equal(run.attempt('z', { mate: true }).ok, false);
  run.attempt('b');
  assert.deepEqual(run.attempt('z', { mate: true }), { ok: true, done: true, replies: [] });
});

test('hints and reveals spoil a clean run', () => {
  const run = new Run(stepsFromOwn('e2e4'));
  assert.equal(run.hint(), 'e2');
  assert.equal(run.clean, false);
  const r = run.reveal();
  assert.equal(r.uci, 'e2e4');
  assert.equal(r.done, true);
  assert.equal(run.revealed, true);
});

test('nothing happens after the end', () => {
  const run = new Run(stepsFromOwn('e2e4'));
  run.attempt('e2e4');
  assert.equal(run.attempt('e2e4').ok, false);
  assert.equal(run.solution(), null);
});
