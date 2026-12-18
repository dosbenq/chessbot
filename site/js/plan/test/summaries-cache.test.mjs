// Course summaries from the cache (#272): what comes back from the cache is what computing gives.
//
//   node --test site/js/plan/test/summaries-cache.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { storedResults } from './fixture.mjs';
import { loadSummaries } from '../path.js';

const withStamp = (r, savedAt) => ({ ...r, savedAt });
const plainOf = (v) => JSON.parse(JSON.stringify(v));

test('course summaries are kept per analysis', async () => {
  const base = withStamp(storedResults(), 'ps-1');
  let calls = 0;
  const importers = { openings: async () => ({ courseSummary: () => { calls += 1; return { steps: [{ id: 'a', title: 'A', href: 'x.html' }] }; } }), middlegame: async () => null, endgames: async () => { throw new Error('missing'); } };
  const one = await loadSummaries(base, importers);
  const two = await loadSummaries(base, importers);
  assert.equal(calls, 1);
  assert.deepEqual(two, one);
  assert.equal(one.openings.steps[0].id, 'a');
  assert.equal(one.middlegame, null);
  assert.equal(one.endgames, null);
  await loadSummaries(withStamp(base, 'ps-2'), importers);
  assert.equal(calls, 2);
});
