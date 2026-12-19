// The state of the marks on a board (#289): who owns a mark, toggling, clearing.
//
//   node --test site/js/board/test/markstate.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel, normalise, resolveOptions, shape } from '../markstate.js';

const player = (m) => normalise(m, 'player');
const page = (m) => normalise(m, 'page');

test('normalise: arrows, rings, defaults and bad input', () => {
  assert.deepEqual(normalise({ from: 'e2', to: 'e4' }), { key: 'page:e2e4', from: 'e2', to: 'e4', color: 'green', owner: 'page' });
  assert.deepEqual(player({ square: 'c3', color: 'red' }), { key: 'player:c3c3', from: 'c3', to: 'c3', color: 'red', owner: 'player' });
  assert.throws(() => normalise({ from: 'e9', to: 'e4' }), TypeError);
  assert.throws(() => normalise({ from: 'e2', to: 'e4', color: 'pink' }), TypeError);
  assert.throws(() => normalise({ from: 'e2', to: 'e4' }, 'robot'), TypeError);
});

test('toggle: the same arrow in the same colour removes it', () => {
  const m = createModel();
  assert.equal(m.toggle(player({ from: 'e2', to: 'e4' })), 'add');
  assert.equal(m.size, 1);
  assert.equal(m.toggle(player({ from: 'e2', to: 'e4' })), 'remove');
  assert.equal(m.size, 0);
});

test('toggle: another colour replaces, and the newest is on top', () => {
  const m = createModel();
  m.toggle(player({ from: 'e2', to: 'e4' }));
  m.toggle(player({ from: 'g1', to: 'f3' }));
  assert.equal(m.toggle(player({ from: 'e2', to: 'e4', color: 'red' })), 'replace');
  assert.deepEqual(shape(m.list()).arrows, [
    { from: 'g1', to: 'f3', color: 'green' },
    { from: 'e2', to: 'e4', color: 'red' },
  ]);
});

test('toggle: a ring is a mark on one square', () => {
  const m = createModel();
  m.toggle(player({ square: 'd5' }));
  assert.deepEqual(shape(m.list()), { arrows: [], rings: [{ square: 'd5', color: 'green' }] });
  m.toggle(player({ square: 'd5' }));
  assert.equal(m.size, 0);
});

test('clear a player: the page marks stay', () => {
  const m = createModel();
  m.setPage([page({ from: 'e2', to: 'e4' })]);
  m.toggle(player({ from: 'g1', to: 'f3' }));
  m.toggle(player({ square: 'c4', color: 'blue' }));
  const gone = m.clear('player');
  assert.deepEqual(gone.sort(), ['player:c4c4', 'player:g1f3']);
  assert.deepEqual(m.list().map((x) => x.key), ['page:e2e4']);
  assert.deepEqual(m.clear('player'), []);
});

test('clear everything', () => {
  const m = createModel();
  m.setPage([page({ from: 'e2', to: 'e4' })]);
  m.toggle(player({ from: 'g1', to: 'f3' }));
  assert.equal(m.clear().length, 2);
  assert.equal(m.size, 0);
});

test('a player arrow on top of a page arrow is a separate mark; toggling it off leaves the page one', () => {
  const m = createModel();
  m.setPage([page({ from: 'e2', to: 'e4' })]);
  assert.equal(m.toggle(player({ from: 'e2', to: 'e4' })), 'add');
  assert.equal(m.size, 2);
  assert.equal(m.toggle(player({ from: 'e2', to: 'e4' })), 'remove');
  assert.deepEqual(m.list().map((x) => x.owner), ['page']);
});

test('setPage: keeps unchanged, fades changed and gone, never touches the player', () => {
  const m = createModel();
  m.toggle(player({ from: 'a1', to: 'a8' }));
  let r = m.setPage([page({ from: 'e2', to: 'e4' }), page({ from: 'g1', to: 'f3', color: 'red' })]);
  assert.deepEqual(r.added.map((x) => x.key), ['page:e2e4', 'page:g1f3']);
  assert.deepEqual(r.removed, []);

  r = m.setPage([page({ from: 'e2', to: 'e4' }), page({ from: 'g1', to: 'f3', color: 'blue' })]);
  assert.deepEqual(r.removed, ['page:g1f3']);
  assert.deepEqual(r.added.map((x) => x.key), ['page:g1f3']);

  r = m.setPage([]);
  assert.deepEqual(r.removed.sort(), ['page:e2e4', 'page:g1f3']);
  assert.deepEqual(m.list().map((x) => x.key), ['player:a1a8']);
});

test('list filters by owner', () => {
  const m = createModel();
  m.setPage([page({ from: 'e2', to: 'e4' })]);
  m.toggle(player({ from: 'b1', to: 'c3' }));
  assert.equal(m.list('page').length, 1);
  assert.equal(m.list('player').length, 1);
  assert.equal(m.list().length, 2);
});

test('resolveOptions: a move clears page marks by default, a press does not', () => {
  assert.deepEqual(resolveOptions(), { clearPageOnPress: false, clearPageOnMove: true });
  assert.deepEqual(resolveOptions({}), { clearPageOnPress: false, clearPageOnMove: true });
});

test('resolveOptions: the old names are honoured, the new names win', () => {
  assert.deepEqual(resolveOptions({ clearOnPress: false, clearOnMove: false }), { clearPageOnPress: false, clearPageOnMove: false });
  assert.deepEqual(resolveOptions({ clearOnPress: true }), { clearPageOnPress: true, clearPageOnMove: true });
  assert.deepEqual(resolveOptions({ clearOnMove: false, clearPageOnMove: true }), { clearPageOnPress: false, clearPageOnMove: true });
});

test('clearAt: a right-click clears the player marks touching a square, never the page ones', () => {
  const m = createModel();
  m.toggle(player({ from: 'e2', to: 'e4' }));
  m.toggle(player({ from: 'g1', to: 'e2', color: 'red' }));
  m.toggle(player({ square: 'e2', color: 'blue' }));
  m.toggle(player({ from: 'd2', to: 'd4' }));
  m.put(page({ from: 'e2', to: 'e3' }));
  assert.deepEqual(m.touching('e2').map((x) => x.key).sort(), ['player:e2e2', 'player:e2e4', 'player:g1e2']);
  assert.deepEqual(m.clearAt('e2').sort(), ['player:e2e2', 'player:e2e4', 'player:g1e2']);
  assert.deepEqual(m.list().map((x) => x.key), ['player:d2d4', 'page:e2e3']);
  assert.deepEqual(m.clearAt('h8'), []);
  assert.equal(m.touching('e3').length, 0, 'only the page marks this square');
});
