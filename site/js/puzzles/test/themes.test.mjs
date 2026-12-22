// Run with: node --test site/js/puzzles/test/themes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { THEMES, GROUPS, gridOf, isTheme, themeInfo, LEVELS, levelByRating, adaptTheme, THEME_SPAN, STREAK_BONUS } from '../themes.js';
import { newBand, bandOf } from '../band.js';
import { orderTheme, readDone, addDone, KEEP_DONE } from '../themequeue.js';

const dataDir = new URL('../../../data/puzzles/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('themes.json', dataDir)));

test('every theme has a unique id, a known group, a name and a one-line description', () => {
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length);
  for (const t of THEMES) {
    assert.ok(GROUPS.some((g) => g.id === t.group), t.id);
    assert.ok(t.name && t.blurb.endsWith('.'), t.id);
    assert.doesNotMatch(t.blurb, /\b(your game|you played|in this game)\b/i, t.id); // nothing relies on remembering a game
  }
  assert.ok(isTheme('fork') && !isTheme('dark') && !isTheme(null));
  assert.equal(themeInfo('mateIn1').name, 'Mate in 1');
});

test('the grid lists every theme once, in groups, with the counts of the index', () => {
  const grid = gridOf(index.themes);
  assert.deepEqual(grid.map((g) => g.id), GROUPS.map((g) => g.id));
  assert.equal(grid.flatMap((g) => g.themes).length, THEMES.length);
  const fork = grid.flatMap((g) => g.themes).find((t) => t.id === 'fork');
  assert.equal(fork.count, index.themes.find((e) => e.id === 'fork').count);
  assert.ok(fork.thumb.fen);
  assert.equal(gridOf(null).flatMap((g) => g.themes).every((t) => t.count === 0 && t.thumb === null), true);
});

test('the shipped index and theme files agree, and stay small', () => {
  const files = readdirSync(dataDir).filter((f) => /^theme-.*\.json$/.test(f));
  const listed = index.themes.filter((e) => e.count > 0).map((e) => `theme-${e.id}.json`);
  assert.deepEqual(files.sort(), listed.sort());
  for (const f of files) {
    const doc = JSON.parse(readFileSync(new URL(f, dataDir)));
    assert.equal(doc.puzzles.length, index.themes.find((e) => `theme-${e.id}.json` === f).count);
    assert.ok(doc.puzzles.every((p) => p.id && p.fen && p.moves.length >= 2 && p.moves.length % 2 === 0));
  }
  const bytes = [...files, 'themes.json'].reduce((n, f) => n + readFileSync(new URL(f, dataDir)).length, 0);
  assert.ok(bytes < 12_000_000);
  assert.ok(index.license.startsWith('CC0') && index.credit.includes('CC0'));
});

test('levels offered when no rating is known', () => {
  assert.equal(levelByRating(1400).id, 'club');
  assert.equal(levelByRating(1401), null);
  assert.deepEqual(LEVELS.map((l) => l.rating), [...LEVELS.map((l) => l.rating)].sort((a, b) => a - b));
});

test('the target rises after clean solves, faster in a streak, and falls after misses', () => {
  let b = { ...newBand({ rating: 1400 }), run: 0 };
  const climbs = [];
  for (let i = 0; i < STREAK_BONUS + 1; i++) { b = adaptTheme(b, true); climbs.push(b.climb); }
  assert.deepEqual(climbs, [50, 100, 200, 300]);
  assert.equal(bandOf(b).target, 1400 + 300);
  b = adaptTheme(b, false);                                 // one miss: a step down at once
  assert.equal(b.climb, 250);
  assert.equal(b.run, 0);
  b = adaptTheme(b, false);                                 // a second in a row: twice as far
  assert.equal(b.climb, 150);
  b = adaptTheme(b, true);                                  // a solve clears the misses
  assert.equal(b.misses, 0);
});

test('the target can fall below the band start, within limits', () => {
  let b = { ...newBand({ rating: 1400 }), run: 0 };
  for (let i = 0; i < 20; i++) b = adaptTheme(b, false);
  assert.equal(b.climb, -THEME_SPAN);
  assert.ok(bandOf(b).target < 1400);
  for (let i = 0; i < 40; i++) b = adaptTheme(b, true);
  assert.equal(b.climb, THEME_SPAN);
});

test('fresh puzzles come first, nearest the target; solved ones follow', () => {
  const ps = [900, 1000, 1100, 1200, 1300].map((r) => ({ id: `p${r}`, rating: r }));
  const b = newBand({ rating: 1000 });
  const ids = (done) => orderTheme(ps, b, done).map((p) => p.id);
  assert.deepEqual(ids([]), ['p1000', 'p900', 'p1100', 'p1200', 'p1300']);
  assert.deepEqual(ids(['p1000']), ['p900', 'p1100', 'p1200', 'p1300', 'p1000']);
  assert.equal(ids(ps.map((p) => p.id)).length, 5);
  assert.deepEqual(orderTheme([], b, []), []);
});

test('the solved list survives damage and stays bounded', () => {
  assert.deepEqual(readDone('["a","b"]'), ['a', 'b']);
  assert.deepEqual(readDone('{oops'), []);
  assert.deepEqual(readDone(null), []);
  assert.deepEqual(readDone('[1,"a"]'), ['a']);
  assert.deepEqual(addDone(['a', 'b'], 'a'), ['b', 'a']);
  let list = [];
  for (let i = 0; i < KEEP_DONE + 20; i++) list = addDone(list, `x${i}`);
  assert.equal(list.length, KEEP_DONE);
  assert.equal(list.at(-1), `x${KEEP_DONE + 19}`);
});
