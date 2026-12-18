// Openings games from the cache (#272): what comes back from the cache is what computing gives.
//
//   node --test site/js/openings/test/cache.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { storedResults } from '../../plan/test/fixture.mjs';
import { gamesFromStored as openingGames, buildRepertoire } from '../repertoire.js';

const withStamp = (r, savedAt) => ({ ...r, savedAt });
const plainOf = (v) => JSON.parse(JSON.stringify(v));

test('openings games and repertoire: the same from the cache', () => {
  const base = storedResults();
  const uncached = openingGames(withStamp(base, ''));
  const first = openingGames(withStamp(base, 'og-1'));
  const again = openingGames(withStamp(base, 'og-1'));
  assert.deepEqual(first, uncached);
  assert.deepEqual(again, uncached);
  assert.deepEqual(plainOf(buildRepertoire(again)), plainOf(buildRepertoire(uncached)));
  for (const g of again) assert.ok(g.sans.length > 0 && g.sans.length === g.ucis.length);
});
