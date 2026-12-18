// The queue and the collection of the brilliant-move finder (#319). node --test site/js/review/test/finder.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingGames, foundMoves, sortFound, runFinder } from '../finder.js';

const game = (id, player = 'white') => ({ id, player, moves: ['e2e4'], white: { name: 'w' }, black: { name: 'b' } });
const mv = (ply, cls, color) => ({ ply, class: cls, color, san: `m${ply}`, uci: 'e2e4', fenBefore: 'fen' });

test('the queue is the games not yet reviewed, in list order', () => {
  const games = ['a', 'b', 'c', 'd'].map((id) => game(id));
  assert.deepEqual(pendingGames(games, (g) => ['b', 'd'].includes(g.id)).map((g) => g.id), ['a', 'c']);
  assert.deepEqual(pendingGames(games, () => true), []);
});

test('only the player\'s own brilliant and great moves are found', () => {
  const review = { moves: [mv(1, 'brilliant', 'white'), mv(2, 'brilliant', 'black'), mv(3, 'great', 'white'), mv(4, 'best', 'white'), mv(5, 'blunder', 'white')] };
  assert.deepEqual(foundMoves(game('g'), review).map((f) => f.ply), [1, 3]);
  assert.deepEqual(foundMoves(game('g', 'black'), review).map((f) => f.ply), [2]);
  const [first] = foundMoves(game('g'), review);
  assert.deepEqual([first.gameId, first.label, first.class, first.side], ['g', '1. m1', 'brilliant', 'white']);
  assert.equal(foundMoves(game('g'), { moves: [mv(2, 'great', 'white')] })[0].label, '1... m2');
});

test('found moves are listed brilliant first, then by game, then by move', () => {
  const games = [game('a'), game('b')];
  const f = (gameId, ply, cls) => ({ gameId, ply, class: cls });
  const sorted = sortFound([f('b', 1, 'great'), f('a', 9, 'great'), f('b', 5, 'brilliant'), f('a', 3, 'great'), f('a', 2, 'brilliant')], games);
  assert.deepEqual(sorted.map((x) => `${x.gameId}${x.ply}`), ['a2', 'b5', 'a3', 'a9', 'b1']);
});

test('the run reviews the queue one game at a time and reports each', async () => {
  const queue = ['a', 'b', 'c'].map((id) => game(id));
  const order = [];
  const progress = [];
  const seen = [];
  const r = await runFinder({
    queue,
    review: async (g) => { order.push(`start ${g.id}`); await Promise.resolve(); order.push(`end ${g.id}`); return { moves: [mv(1, 'brilliant', 'white')] }; },
    onProgress: ({ index, total, game: g }) => progress.push(`${index}/${total} ${g.id}`),
    onGame: (g, review, found) => seen.push([g.id, found.length]),
  });
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  assert.deepEqual(progress, ['1/3 a', '2/3 b', '3/3 c']);
  assert.deepEqual(seen, [['a', 1], ['b', 1], ['c', 1]]);
  assert.deepEqual([r.completed, r.stopped, r.failed.length], [3, false, 0]);
});

test('stopping ends the run before the next game and what was done stays done', async () => {
  const queue = ['a', 'b', 'c'].map((id) => game(id));
  const ctl = new AbortController();
  const done = [];
  const r = await runFinder({
    queue, signal: ctl.signal,
    review: async (g) => { done.push(g.id); if (g.id === 'a') ctl.abort(); return { moves: [] }; },
  });
  assert.deepEqual(done, ['a']);
  assert.deepEqual([r.completed, r.stopped], [1, true]);
});

test('an engine abort in the middle of a game is a stop, and a game that fails is skipped', async () => {
  const queue = ['a', 'b', 'c'].map((id) => game(id));
  const r = await runFinder({
    queue,
    review: async (g) => { if (g.id === 'a') throw new Error('boom'); if (g.id === 'b') throw Object.assign(new Error('x'), { name: 'AbortError' }); return { moves: [] }; },
  });
  assert.deepEqual([r.completed, r.stopped, r.failed.map((f) => f.game.id)], [0, true, ['a']]);
});

test('an empty queue finishes at once', async () => {
  const r = await runFinder({ queue: [], review: async () => assert.fail('nothing to review') });
  assert.deepEqual([r.completed, r.stopped], [0, false]);
});
