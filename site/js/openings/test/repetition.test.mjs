import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, review, queue, isDue, dueCount, whenText, load, save, dayNumber, itemOf, INTERVALS, STORAGE_KEY } from '../repetition.js';

const T = 20000; // a day number

test('a new position is due now; a right answer pushes it out, a wrong one brings it back today', () => {
  let s = emptyState();
  assert.ok(isDue(s, 'a', T));
  s = review(s, 'a', true, T);
  assert.equal(itemOf(s, 'a').box, 1);
  assert.equal(itemOf(s, 'a').due, T + INTERVALS[1]);
  assert.ok(!isDue(s, 'a', T) && isDue(s, 'a', T + 1));
  s = review(s, 'a', true, T + 1);
  assert.equal(itemOf(s, 'a').due, T + 1 + INTERVALS[2]);
  s = review(s, 'a', false, T + 4);
  assert.deepEqual([itemOf(s, 'a').box, itemOf(s, 'a').due, itemOf(s, 'a').wrong, itemOf(s, 'a').seen], [0, T + 4, 1, 3]);
  assert.equal(whenText(s, 'a', T + 4), 'later today');
});

test('boxes stop at the top, and review does not change the old state', () => {
  const s0 = emptyState();
  let s = s0;
  for (let i = 0; i < 12; i += 1) s = review(s, 'k', true, T);
  assert.equal(itemOf(s, 'k').box, INTERVALS.length - 1);
  assert.equal(itemOf(s, 'k').due, T + 30);
  assert.deepEqual(s0, emptyState());
});

test('the queue: due first, answered-wrong before new, the one just answered last, the rest by date', () => {
  let s = emptyState();
  s = review(s, 'old', true, T - 10); // due T-9
  s = review(s, 'wrong', false, T);
  s = review(s, 'later', true, T); // due T+1
  const keys = ['new', 'later', 'wrong', 'old'];
  assert.deepEqual(queue(keys, s, T), ['old', 'wrong', 'new', 'later']);
  assert.deepEqual(queue(keys, s, T, { after: 'old' }), ['wrong', 'new', 'old', 'later']);
  assert.deepEqual(queue(['wrong'], s, T, { after: 'wrong' }), ['wrong'], 'a lone position comes straight back');
  assert.equal(dueCount(keys, s, T), 3);
  assert.equal(whenText(s, 'later', T), 'tomorrow');
  assert.equal(whenText(review(s, 'x', true, T), 'x', T), 'tomorrow');
  assert.equal(whenText(review(review(s, 'y', true, T), 'y', true, T + 1), 'y', T + 1), 'in 3 days');
});

test('storage: round trip, and unreadable data starts again', () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual(load(storage), emptyState());
  const s = review(emptyState(), 'a', false, T);
  assert.ok(save(storage, s));
  assert.deepEqual(load(storage), s);
  mem.set(STORAGE_KEY, '{nope');
  assert.deepEqual(load(storage), emptyState());
  mem.set(STORAGE_KEY, JSON.stringify({ v: 2, items: {} }));
  assert.deepEqual(load(storage), emptyState());
  assert.equal(save({ setItem() { throw new Error('full'); } }, s), false);
  assert.deepEqual(load(null), emptyState());
});

test('dayNumber is the local day', () => {
  const a = dayNumber(new Date(2026, 11, 18, 0, 5));
  const b = dayNumber(new Date(2026, 11, 18, 23, 55));
  assert.equal(a, b);
  assert.equal(dayNumber(new Date(2026, 11, 19, 0, 5)), a + 1);
});
