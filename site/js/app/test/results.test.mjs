// The stored results' band fields (#287). No browser.
//   node --test site/js/app/test/results.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildResults, mergeResults } from '../results.js';

const game = (index, elo, date = '2026.12.01') => ({
  index,
  headers: { White: 'me', Black: 'them', Result: '1-0', Date: date, WhiteElo: elo === null ? undefined : String(elo), BlackElo: '1500' },
  color: 'white',
  moves: [],
  gaps: [],
});
const analysisOf = (...games) => ({ nodes: 1000, games, positions: [] });
const build = (elo) => buildResults({ username: 'me', site: 'lichess', pgns: ['1. e4 *'], analysis: analysisOf(game(0, elo)) });

test('the band is the hundred below the rating, aiming two hundred higher', () => {
  for (const [rating, band] of [[1710, 1700], [1700, 1700], [1699, 1600], [650, 600], [1450, 1400], [2205, 2200]]) {
    const { player } = build(rating).report;
    assert.equal(player.rating, rating);
    assert.equal(player.band, band, `rating ${rating}`);
    assert.equal(player.nextBand, band + 200, `rating ${rating}`);
  }
});

test('with no rating there is no band, and none is invented', () => {
  const { report } = build(null);
  assert.equal(report.player.rating, null);
  assert.equal(report.player.band, null);
  assert.equal(report.player.nextBand, null);
  assert.deepEqual(report.norms, {});
});

test('the sample norms sit under the player\'s own bands, so the plan page keeps reading them', () => {
  const { norms } = build(1710).report;
  assert.deepEqual(Object.keys(norms), ['1700', '1900']);
});

test('adding games keeps the band in step with the rating', () => {
  const stored = build(null);
  const merged = mergeResults(stored, { pgns: ['1. d4 *'], analysis: analysisOf(game(0, 1710, '2026.12.05')) });
  assert.equal(merged.report.player.rating, 1710);
  assert.equal(merged.report.player.band, 1700);
  assert.equal(merged.report.player.nextBand, 1900);
  assert.deepEqual(Object.keys(merged.report.norms), ['1700', '1900']);
});
