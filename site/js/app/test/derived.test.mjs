// derived(): hit, miss on a new analysis, and every way storage can fail (#272).
//
//   node --test site/js/app/test/derived.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { derived, clearDerivedMemory, DERIVED_PREFIX } from '../derived.js';

class FakeStorage {
  constructor() { this.map = new Map(); }

  get length() { return this.map.size; }

  key(i) { return [...this.map.keys()][i] ?? null; }

  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }

  setItem(k, v) { this.map.set(k, String(v)); }

  removeItem(k) { this.map.delete(k); }
}

const results = (savedAt, n = 2) => ({ savedAt, games: Array.from({ length: n }, (_, i) => ({ index: i })) });
const counter = () => { const f = (r) => { f.calls += 1; return { n: r.games.length, calls: f.calls }; }; f.calls = 0; return f; };

beforeEach(() => clearDerivedMemory());

test('the second ask is a hit, from storage when memory is gone (a new page)', () => {
  const s = new FakeStorage();
  const compute = counter();
  const r = results('2026-12-01T10:00:00.000Z');
  assert.deepEqual(derived('x', r, compute, s), { n: 2, calls: 1 });
  assert.deepEqual(derived('x', r, compute, s), { n: 2, calls: 1 });
  clearDerivedMemory();
  assert.deepEqual(derived('x', r, compute, s), { n: 2, calls: 1 });
  assert.equal(compute.calls, 1);
  assert.equal(s.length, 1);
});

test('a new savedAt or a different game count is a miss, and the old entry goes', () => {
  const s = new FakeStorage();
  const compute = counter();
  derived('x', results('2026-12-01T10:00:00.000Z'), compute, s);
  derived('x', results('2026-12-01T10:05:00.000Z'), compute, s);
  assert.equal(compute.calls, 2);
  derived('x', results('2026-12-01T10:05:00.000Z', 3), compute, s);
  assert.equal(compute.calls, 3);
  assert.equal(s.length, 1);
  assert.ok([...s.map.keys()][0].startsWith(DERIVED_PREFIX));
});

test('names do not share an entry', () => {
  const s = new FakeStorage();
  const r = results('2026-12-01T10:00:00.000Z');
  assert.equal(derived('a', r, () => 'A', s), 'A');
  assert.equal(derived('b', r, () => 'B', s), 'B');
  assert.equal(derived('a', r, () => 'again', s), 'A');
  assert.equal(s.length, 2);
});

test('results without a savedAt (the sample) are computed every time', () => {
  const s = new FakeStorage();
  let calls = 0;
  const compute = () => { calls += 1; return calls; };
  derived('x', null, compute, s);
  derived('x', {}, compute, s);
  derived('x', { savedAt: '', games: [] }, compute, s);
  assert.equal(calls, 3);
  assert.equal(s.length, 0);
});

test('a full or blocked storage still gives the answer, and memory serves the next ask', () => {
  const full = new FakeStorage();
  full.setItem = () => { throw new Error('QuotaExceededError'); };
  const compute = counter();
  const r = results('2026-12-01T10:00:00.000Z');
  assert.equal(derived('x', r, compute, full).calls, 1);
  assert.equal(derived('x', r, compute, full).calls, 1);
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); }, removeItem() { throw new Error('x'); }, get length() { throw new Error('x'); }, key() { throw new Error('x'); } };
  clearDerivedMemory();
  assert.equal(derived('x', r, compute, blocked).calls, 2);
  clearDerivedMemory();
  assert.equal(derived('x', r, compute, null).calls, 3);
});

test('stored text that is not JSON, or empty, is computed again and replaced', () => {
  const s = new FakeStorage();
  const r = results('2026-12-01T10:00:00.000Z');
  const key = `${DERIVED_PREFIX}x:2026-12-01T10:00:00.000Z|2`;
  s.setItem(key, '{not json');
  const compute = counter();
  assert.deepEqual(derived('x', r, compute, s), { n: 2, calls: 1 });
  assert.deepEqual(JSON.parse(s.getItem(key)), { n: 2, calls: 1 });
  clearDerivedMemory();
  s.setItem(key, '');
  assert.equal(derived('x', r, compute, s).calls, 2);
});

test('a value that cannot be written as JSON is still returned', () => {
  const s = new FakeStorage();
  const r = results('2026-12-01T10:00:00.000Z');
  const circular = {};
  circular.self = circular;
  assert.equal(derived('x', r, () => circular, s), circular);
  assert.equal(s.length, 0);
  assert.equal(derived('y', r, () => undefined, s), undefined);
});

test('without any sessionStorage (Node) it works from memory', () => {
  const compute = counter();
  const r = results('2026-12-02T10:00:00.000Z');
  assert.equal(derived('m', r, compute).calls, 1);
  assert.equal(derived('m', r, compute).calls, 1);
});
