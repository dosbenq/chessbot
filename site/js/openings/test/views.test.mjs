// The addresses of the openings page's four views (#369).
//   node --test site/js/openings/test/views.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWS, readAddress, addressOf, lessonFor } from '../views.js';
import { LESSONS } from '../../lessons/catalog.js';

test('an address says which view, and unknown ones are the repertoire', () => {
  assert.deepEqual(readAddress('', ''), { view: 'repertoire', id: null });
  assert.deepEqual(readAddress('', '#white-italian-game'), { view: 'repertoire', id: 'white-italian-game' });
  assert.deepEqual(readAddress('?view=nonsense', '#%E0%A4'), { view: 'repertoire', id: null });
  assert.deepEqual(readAddress('?repair', ''), { view: 'repair', id: null });
  assert.deepEqual(readAddress('?repair=black-italian-game&from=plan', ''), { view: 'repair', id: 'black-italian-game' });
  assert.deepEqual(readAddress('?view=prepare', ''), { view: 'prepare', id: null, fen: null });
  assert.deepEqual(readAddress('?view=lessons&step=5', '#caro-kann'), { view: 'lessons', id: 'caro-kann', step: 4 });
  assert.deepEqual(readAddress('?view=lessons&step=x', '#nope'), { view: 'lessons', id: null, step: 0 });
});

test('an address written is the address read, and drops what belongs to another view', () => {
  const from = '?theme=dark&repair=x&step=3&fen=y&from=plan&item=2';
  for (const view of VIEWS) {
    for (const id of [null, view === 'lessons' ? 'italian-game' : 'white-italian-game']) {
      if (view === 'prepare' && id) continue; // it has no opening in its address
      const [search, hash = ''] = addressOf(from, { view, id }).split('#');
      const got = readAddress(search, hash && `#${hash}`);
      assert.equal(got.view, view);
      assert.equal(got.id, id);
      assert.equal(new URLSearchParams(search).get('theme'), 'dark');
      for (const k of ['step', 'fen', 'from', 'item']) assert.ok(!new URLSearchParams(search).has(k), k);
    }
  }
});

test('every lesson is found from its opening, and from a variation of it', () => {
  for (const l of LESSONS) {
    assert.equal(lessonFor(l.openingId), l.id);
    assert.equal(lessonFor(`${l.openingId}--some-variation`), l.id);
    assert.equal(readAddress('', `#${l.id}`).view, 'lessons', 'a bare lesson address opens it');
  }
  assert.equal(lessonFor('white-ruy-lopez'), null);
});
