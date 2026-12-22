// The old always-on background runner's keys are removed by the header (#273).
//   node --test site/js/nav/test/stale-keys.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { removeStaleKeys, STALE_KEYS } from '../nav.js';

test('removeStaleKeys drops the queue, lock and pause keys and leaves the results alone', () => {
  const m = new Map([...STALE_KEYS.map((k) => [k, '1']), ['gapfinder.results.v1', '{}'], ['gapfinder.more.v1', '{}']]);
  removeStaleKeys({ removeItem: (k) => m.delete(k) });
  assert.deepEqual([...m.keys()].sort(), ['gapfinder.more.v1', 'gapfinder.results.v1']);
  assert.deepEqual(STALE_KEYS, ['gapfinder.background.v1', 'gapfinder.background.lock', 'gapfinder.background.paused']);
});

test('blocked storage does not throw', () => {
  assert.doesNotThrow(() => removeStaleKeys({ removeItem() { throw new Error('blocked'); } }));
});

test('the header no longer starts any background work', () => {
  const src = readFileSync(new URL('../nav.js', import.meta.url), 'utf8');
  assert.ok(!/background-pill|attachPill|createBackground|bg-pill/.test(src));
});
