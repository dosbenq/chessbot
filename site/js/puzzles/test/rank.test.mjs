// Run with: node --test site/js/puzzles/test/rank.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { difficulty, rankOwn, labelOf } from '../rank.js';

const sample = JSON.parse(readFileSync(new URL('../../../data/puzzles-sample.json', import.meta.url)));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// Quiet move, long line, small swing: hard. Capture, one move, big swing: quick.
const hard = { id: 'h', fen: START, best: 'g1f3', bestLine: ['g1f3', 'b8c6', 'e2e4', 'e7e5'], drop: 0.16 };
const quick = { id: 'q', fen: '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', best: 'e4d5', bestLine: ['e4d5'], drop: 0.4 };
const mid = { id: 'm', fen: START, best: 'e2e4', bestLine: ['e2e4', 'e7e5'], drop: 0.25 };

test('difficulty reads the line, the capture or check, and the swing', () => {
  assert.deepEqual(difficulty(quick), { score: -2, hard: false, forcing: true, plies: 1, drop: 0.4 });
  assert.equal(difficulty(hard).score, 4);
  assert.equal(difficulty(hard).hard, true);
  assert.equal(difficulty({ ...quick, fen: '4k3/8/8/8/8/8/8/4K2R w - - 0 1', best: 'h1h8', bestLine: ['h1h8'], drop: 0.3 }).forcing, true); // check
  assert.equal(difficulty({ ...hard, fen: 'garbage' }).forcing, false);
  assert.equal(labelOf(difficulty(hard)), 'Harder');
  assert.equal(labelOf(difficulty(quick)), 'Quick check');
});

test('ranking: quick checks lead up to 1600, harder ones lead above it, all labelled', () => {
  const items = [mid, hard, quick];
  assert.deepEqual(rankOwn(items, 1000).map((o) => o.id), ['q', 'm', 'h']);
  assert.deepEqual(rankOwn(items, 1600).map((o) => o.id), ['q', 'm', 'h']);
  assert.deepEqual(rankOwn(items, 2000).map((o) => o.id), ['h', 'm', 'q']);
  assert.deepEqual(rankOwn(items, null).map((o) => o.id), ['q', 'm', 'h']);
  assert.deepEqual(rankOwn(items, 1000).map((o) => o.label), ['Quick check', 'Harder', 'Harder']);
  assert.deepEqual(items.map((o) => o.id), ['m', 'h', 'q']); // the input is left alone
});

test('ties keep the larger swing first, then the input order; the sample ranks without error', () => {
  const a = { ...mid, id: 'a', drop: 0.25 }, b = { ...mid, id: 'b', drop: 0.3 }, c = { ...mid, id: 'c', drop: 0.25 };
  assert.deepEqual(rankOwn([a, b, c], 1000).map((o) => o.id), ['b', 'a', 'c']);
  for (const list of Object.values(sample.own)) assert.equal(rankOwn(list, 1450).length, list.length);
});
