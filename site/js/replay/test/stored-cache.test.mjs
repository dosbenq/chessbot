// Replay games from the cache (#272): what comes back from the cache is what computing gives.
//
//   node --test site/js/replay/test/stored-cache.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { storedResults } from '../../plan/test/fixture.mjs';
import { gamesFromStored as replayGames } from '../stored.js';

const withStamp = (r, savedAt) => ({ ...r, savedAt });
const plainOf = (v) => JSON.parse(JSON.stringify(v));

test('replay games: uncached, first cached and cached again are the same', () => {
  const base = storedResults();
  const uncached = replayGames(withStamp(base, ''));
  const first = replayGames(withStamp(base, 'rg-1'));
  const again = replayGames(withStamp(base, 'rg-1'));
  assert.ok(uncached.length >= 3 && uncached[0].moments.length);
  assert.deepEqual(plainOf(first), plainOf(uncached));
  assert.deepEqual(plainOf(again), plainOf(uncached));
});
