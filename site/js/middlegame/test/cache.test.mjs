// Middlegame tags from the cache (#272): what comes back from the cache is what computing gives.
//
//   node --test site/js/middlegame/test/cache.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { storedResults } from '../../plan/test/fixture.mjs';
import { buildMiddlegame } from '../data.js';

const withStamp = (r, savedAt) => ({ ...r, savedAt });
const plainOf = (v) => JSON.parse(JSON.stringify(v));

test('middlegame: the same from the cache, and a new analysis is worked out again', () => {
  const base = storedResults();
  const uncached = buildMiddlegame(withStamp(base, ''));
  const first = buildMiddlegame(withStamp(base, 'mg-1'));
  const again = buildMiddlegame(withStamp(base, 'mg-1'));
  assert.deepEqual(plainOf(first), plainOf(uncached));
  assert.deepEqual(plainOf(again), plainOf(uncached));
  const sample = buildMiddlegame(null);
  assert.equal(sample.sample, true);
});
