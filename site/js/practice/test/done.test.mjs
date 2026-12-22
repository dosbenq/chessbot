// The positions already practised (#388): one list for the puzzles and find the move.
//   node --test site/js/practice/test/done.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDone, doneFirst, positionKey, puzzleKey, quietKey, DONE_KEY, KEEP } from '../done.js';
import { describe, makeBackup, parseBackup } from '../../app/backup.js';

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, m };
};
const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

test('a position is the same whatever its move counters and its en passant field say', () => {
  assert.equal(positionKey(FEN), positionKey(FEN.replace('- 2 3', 'e6 0 9')));
  assert.notEqual(positionKey(FEN), positionKey(FEN.replace(' w ', ' b ')));
  assert.notEqual(positionKey(FEN), positionKey(FEN.replace('KQkq', 'kq')));
});

test('what one page adds the other finds, and damage in the store is an empty list', () => {
  const s = memory();
  const a = createDone(s);
  const b = createDone(s);
  assert.equal(b.has(positionKey(FEN)), false);
  a.add(positionKey(FEN));
  a.add(puzzleKey('00abc'));
  assert.equal(b.has(positionKey(FEN)), true);
  assert.equal(b.has(puzzleKey('00abc')), true);
  assert.equal(createDone(memory({ [DONE_KEY]: '{oops' })).has(positionKey(FEN)), false);
});

test('the list is bounded: the oldest are forgotten', () => {
  const s = memory({ [DONE_KEY]: JSON.stringify(Array.from({ length: KEEP }, (_, i) => `#${i}`)) });
  const d = createDone(s);
  d.add('#new');
  assert.equal(d.has('#0'), false);
  assert.equal(d.has('#1'), true);
  assert.equal(JSON.parse(s.m.get(DONE_KEY)).length, KEEP);
});

test('a store that cannot be written still remembers for this visit', () => {
  const d = createDone({ getItem: () => null, setItem: () => { throw new Error('full'); } });
  d.add('#a');
  assert.equal(d.has('#a'), true);
});

test('practised ones first, the same position once, and where the first new one is', () => {
  const items = ['a', 'b', 'a', 'c', 'd'];
  assert.deepEqual(doneFirst(items, (x) => x, (k) => k === 'c'), { list: ['c', 'a', 'b', 'd'], from: 1 });
  assert.deepEqual(doneFirst(items, (x) => x, () => true), { list: ['a', 'b', 'c', 'd'], from: 4 });
  assert.deepEqual(doneFirst([], (x) => x, () => true), { list: [], from: 0 });
});

test('a backup carries the list, and takes it back as it was', () => {
  const s = memory();
  const d = createDone(s);
  for (const key of [positionKey(FEN), quietKey(FEN), puzzleKey('00abc')]) d.add(key);
  const storage = { ...s, get length() { return s.m.size; }, key: (i) => [...s.m.keys()][i] ?? null };
  const made = makeBackup(storage);
  assert.deepEqual([made.count, made.skipped], [1, 0]);
  assert.deepEqual(describe(parseBackup(made.text).keys), ['Practice: 2 positions done']);
  assert.equal(parseBackup(made.text).keys.get(DONE_KEY), s.m.get(DONE_KEY));
});
