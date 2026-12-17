// Run with: node --test site/js/puzzles/test/rank.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { difficulty, rankOwn, labelOf, payoffPly } from '../rank.js';
import { storedResults } from '../../plan/test/fixture.mjs';
import { ownFromStored } from '../own.js';

const sample = JSON.parse(readFileSync(new URL('../../../data/puzzles-sample.json', import.meta.url)));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// Quiet move, long line, small swing: hard. Capture, one move, big swing: quick.
const hard = { id: 'h', fen: START, best: 'g1f3', bestLine: ['g1f3', 'b8c6', 'e2e4', 'e7e5'], drop: 0.16 };
const quick = { id: 'q', fen: '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', best: 'e4d5', bestLine: ['e4d5'], drop: 0.4 };
const mid = { id: 'm', fen: START, best: 'e2e4', bestLine: ['e2e4', 'e7e5'], drop: 0.25 };

test('difficulty reads the line, the capture or check, and the swing', () => {
  assert.deepEqual(difficulty(quick), { score: -2, hard: false, forcing: true, payoff: 1, plies: 1, drop: 0.4 });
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

test('payoff ply: the first ply at which the mover is ahead in material or mates', () => {
  assert.equal(payoffPly(quick.fen, ['e4d5']), 1);                    // wins a pawn at once
  assert.equal(payoffPly(START, ['g1f3', 'b8c6', 'e2e4', 'e7e5']), null); // quiet: never ahead
  // wins a pawn, loses it back, then wins a knight: the first time ahead is ply 1
  assert.equal(payoffPly('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', ['e4d5', 'e8d7', 'd5d6', 'd7d6']), 1);
  // a quiet move, a reply, then a capture: ahead only at ply 3
  assert.equal(payoffPly('4k3/8/3n4/8/8/8/8/R3K3 w - - 0 1', ['a1a6', 'e8e7', 'a6d6']), 3);
  assert.equal(payoffPly('7k/6Q1/6K1/8/8/8/8/8 w - - 0 1', ['g7g8']), null); // not mate here: stays null
  assert.equal(payoffPly('7k/8/5K2/8/8/8/8/6Q1 w - - 0 1', ['g1g7']), 1);     // mate counts
  assert.equal(payoffPly('garbage', ['e2e4']), null);
});

test('on records shaped like real ones (4-ply best lines) the difficulty varies and drives the label', () => {
  const items = Object.values(ownFromStored(storedResults())).flat();
  assert.ok(items.length >= 5);
  assert.ok(items.every((o) => o.bestLine.length === 4), 'real records spell out the same number of plies');
  const payoffs = new Set(items.map((o) => difficulty(o).payoff));
  assert.ok(payoffs.size >= 3, `payoff takes several values, got ${[...payoffs]}`);
  const scores = new Set(items.map((o) => difficulty(o).score));
  assert.ok(scores.size >= 3, 'scores differ');
  const hung = items.filter((o) => o.id === 'own-1-28')[0];
  const tactic = items.filter((o) => o.id === 'own-0-34')[0];
  assert.equal(labelOf(difficulty(hung)), 'Quick check');   // wins a piece at once
  assert.equal(labelOf(difficulty(tactic)), 'Harder');      // pays off on the third ply
  assert.ok(difficulty(hung).score < difficulty(tactic).score);
  const up = rankOwn(items, 1000).map((o) => difficulty(o).score);
  assert.deepEqual(up, [...up].sort((a, b) => a - b)); // quick first
  const down = rankOwn(items, 2000).map((o) => difficulty(o).score);
  assert.deepEqual(down, [...down].sort((a, b) => b - a)); // harder first
});
