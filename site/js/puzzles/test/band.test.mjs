// Run with: node --test site/js/puzzles/test/band.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerRating, ratingSource, newBand, bandOf, floorOf, adapt, nudged, choose, BAND_SPAN } from '../band.js';

const res = (rating, games = []) => ({ report: { player: { rating } }, games });
const game = (color, w, b) => ({ color, headers: { WhiteElo: w, BlackElo: b } });

test('rating: stored rating first, then the average of your own side in the headers, else null', () => {
  assert.equal(playerRating(res(1850)), 1850);
  assert.equal(playerRating(res(null, [game('white', '1000', '2000'), game('black', '2100', '1200')])), 1100);
  assert.equal(playerRating(res(null, [game('white', '1000', '1900'), game('white', '', '1900')])), 1000);
  assert.equal(playerRating(res(null, [{ color: 'white', headers: {} }])), null);
  assert.equal(playerRating(null), null);
  assert.equal(playerRating(res('x')), null);
  assert.match(ratingSource(res(null)), /no rating/);
});

test('band selection: from the rating up 300; the default without one', () => {
  const b = newBand({ rating: 1000 });
  assert.deepEqual(bandOf(b), { low: 1000, high: 1300, target: 1000 });
  assert.deepEqual(bandOf(newBand({ rating: 2000 })), { low: 2000, high: 2300, target: 2000 });
  assert.equal(bandOf(newBand({ rating: null })).low, 1450);
  assert.equal(bandOf(newBand({ rating: 3000 })).high, 2800); // kept inside the data
  assert.equal(bandOf(newBand({ rating: 500 })).low, 600);
});

test('adaptation: up after a solve, down after two misses in a row, inside the band', () => {
  let b = newBand({ rating: 1200 });
  b = adapt(b, true); b = adapt(b, true);
  assert.equal(bandOf(b).target, 1300);
  b = adapt(b, false);
  assert.equal(bandOf(b).target, 1300); // one miss changes nothing
  b = adapt(b, true); // a solve resets the miss count
  b = adapt(b, false);
  assert.equal(bandOf(b).target, 1350);
  b = adapt(b, false);
  assert.equal(bandOf(b).target, 1300);
  for (let i = 0; i < 20; i++) b = adapt(b, true);
  assert.equal(bandOf(b).target, 1200 + BAND_SPAN);
  for (let i = 0; i < 40; i++) b = adapt(b, false);
  assert.equal(bandOf(b).target, 1200);
});

test('easier and harder move the band, are limited, and restart the climb', () => {
  let b = adapt(newBand({ rating: 1500 }), true);
  b = nudged(b, -1);
  assert.deepEqual(bandOf(b), { low: 1400, high: 1700, target: 1400 });
  b = nudged(nudged(b, 1), 1);
  assert.equal(bandOf(b).low, 1600);
  for (let i = 0; i < 20; i++) b = nudged(b, -1);
  assert.equal(bandOf(b).low, 700);
  assert.equal(newBand({ rating: 1500, nudge: 250, climb: 120 }).nudge, 300);
});

test('choosing: nearest the target, nothing more than 400 below the band unless made easier', () => {
  const ps = [700, 1000, 1100, 1250, 1400, 1700, 2100].map((rating, i) => ({ id: `p${i}`, rating }));
  const b = newBand({ rating: 1500 });
  const got = choose(ps, b).map((p) => p.rating);
  assert.deepEqual(got, [1400, 1700, 1250, 1100, 2100]);
  assert.ok(got.every((r) => r >= 1100));
  assert.equal(floorOf(b), 1100);
  const easier = nudged(nudged(b, -1), -1); // band 1300 to 1600, floor 900
  assert.deepEqual(choose(ps, easier).map((p) => p.rating)[0], 1250);
  assert.ok(choose(ps, easier).every((p) => p.rating >= 900));
  // a puzzle exactly 400 below is allowed; ties go to the easier one
  assert.deepEqual(choose([{ id: 'a', rating: 1400 }, { id: 'b', rating: 1600 }], b).map((p) => p.id), ['a', 'b']);
});

test('with no rating of the player\'s own there is no floor: the default band hides nothing', () => {
  const b = newBand({});
  assert.equal(b.fromPlayer, false);
  assert.equal(floorOf(b), 0);
  const ps = [700, 1050, 1100, 1500, 2100].map((rating, i) => ({ id: `p${i}`, rating }));
  assert.equal(choose(ps, b).length, 5);
  assert.equal(choose(ps, newBand({ rating: 1500 })).length, 3); // a player's rating still has the 400 floor
});
