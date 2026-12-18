// Node checks for the hand-off between the plan and an exercise page (#308). No browser.
//
//   node --test site/js/plan/test/handoff.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReturn, markDone } from '../handoff.js';
import { ROUTE_KEY, readRoute, writeRoute, withPlan, parseRoute } from '../route.js';
import { createPathStore } from '../pathstore.js';
import { memoryStorage } from '../progress.js';

const KEY = 'gf-path-test-player';
const item = (step, id, title, done = false) => ({ step, id, title, href: withPlan(`${step}.html#${id}`, step, id), label: 'Open', done });
const ITEMS = [
  item('a', 'a-1', 'First'), item('a', 'a-2', 'Second'), item('b', 'b-1', 'Third'), item('b', 'b-2', 'Fourth'),
];
const setup = (items = ITEMS) => { const s = memoryStorage(); writeRoute(s, { key: KEY, items }); return s; };
const q = (o) => new URLSearchParams(o);
const from = (step, id) => q({ from: 'plan', step, item: id });

test('withPlan puts the query before a fragment and after an existing query', () => {
  assert.equal(withPlan('openings.html#s1', 'openings', 'openings:s1'), 'openings.html?from=plan&step=openings&item=openings%3As1#s1');
  assert.equal(withPlan('replay.html?gap=x&ply=3', 'x', 'g-1'), 'replay.html?gap=x&ply=3&from=plan&step=x&item=g-1');
  assert.equal(withPlan('./', 's', 'i'), './?from=plan&step=s&item=i');
});

test('a page not opened from the plan gets nothing', () => {
  const s = setup();
  assert.equal(planReturn(q({}), s), null);
  assert.equal(planReturn(q({ from: 'report', step: 'a' }), s), null);
  assert.equal(planReturn(new URLSearchParams(''), null), null);
});

test('the next exercise after this one, with its label and a link that carries on', () => {
  const s = setup();
  assert.deepEqual(planReturn(from('a', 'a-1'), s), { nextHref: ITEMS[1].href, label: 'Next: Second' });
  assert.deepEqual(planReturn(from('a', 'a-2'), s), { nextHref: ITEMS[2].href, label: 'Next: Third' });
  assert.match(planReturn(from('a', 'a-1'), s).nextHref, /from=plan&step=a&item=a-2/);
});

test('exercises that are done are skipped, whether the route or the plan progress says so', () => {
  const s = setup([ITEMS[0], ITEMS[1], { ...ITEMS[2], done: true }, ITEMS[3]]);
  assert.equal(planReturn(from('a', 'a-2'), s).label, 'Next: Fourth');
  createPathStore(s, KEY).setDone(['b-2'], true);
  assert.equal(planReturn(from('a', 'a-2'), s).label, 'Next: First', 'goes back to what is left');
});

test('nothing left, no route, or an unknown exercise: back to the plan, never a dead end', () => {
  const back = { nextHref: 'plan.html', label: 'Back to your plan' };
  assert.deepEqual(planReturn(from('b', 'b-2'), setup(ITEMS.map((x) => ({ ...x, done: true })))), back);
  assert.deepEqual(planReturn(from('a', 'a-1'), memoryStorage()), back);
  assert.deepEqual(planReturn(from('a', 'a-1'), null), back);
  const s = setup();
  assert.equal(planReturn(from('zzz', 'nope'), s).label, 'Next: First', 'an unknown exercise starts from the top');
});

test('only a step: carry on from its first open exercise', () => {
  const s = setup();
  assert.equal(planReturn(q({ from: 'plan', step: 'a' }), s).label, 'Next: Second');
  createPathStore(s, KEY).setDone(['a-1', 'a-2'], true);
  assert.equal(planReturn(q({ from: 'plan', step: 'a' }), s).label, 'Next: Third');
});

test('markDone ticks the exercise in the plan progress and in the route, and is repeatable', () => {
  const s = setup();
  assert.equal(createPathStore(s, KEY).ticked().has('a-1'), false);
  assert.equal(markDone('a', 'a-1', s), true);
  assert.equal(createPathStore(s, KEY).ticked().has('a-1'), true);
  assert.equal(readRoute(s).items[0].done, true);
  assert.equal(markDone('a', 'a-1', s), true);
  assert.deepEqual([...createPathStore(s, KEY).ticked()], ['a-1']);
  // The exercise moves on once it is marked.
  assert.equal(planReturn(from('a', 'a-2'), s).label, 'Next: Third');
});

test('markDone keeps what the plan already stored (pace, other ticks)', () => {
  const s = setup();
  const st = createPathStore(s, KEY);
  st.setPace({ perWeek: 3, minutes: 15 });
  st.setDone(['b-1'], true);
  markDone('a', 'a-2', s);
  const after = createPathStore(s, KEY);
  assert.deepEqual([...after.ticked()].sort(), ['a-2', 'b-1']);
  assert.deepEqual(after.pace, { perWeek: 3, minutes: 15 });
});

test('markDone writes nothing for an exercise the plan does not know, or for the wrong step', () => {
  const s = setup();
  assert.equal(markDone('a', 'zzz', s), false);
  assert.equal(markDone('b', 'a-1', s), false);
  assert.equal(markDone('a', 'a-1', memoryStorage()), false);
  assert.equal(markDone('a', 'a-1', null), false);
  assert.equal(s.getItem(KEY), null);
});

test('storage that throws never throws', () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); } };
  assert.deepEqual(planReturn(from('a', 'a-1'), bad), { nextHref: 'plan.html', label: 'Back to your plan' });
  assert.equal(markDone('a', 'a-1', bad), false);
  writeRoute(bad, { key: KEY, items: ITEMS });
});

test('a damaged route is ignored', () => {
  for (const raw of [null, '', '{', '[]', JSON.stringify({ v: 2, key: KEY, items: ITEMS }), JSON.stringify({ v: 1, key: KEY, items: [{ id: 1 }] }), JSON.stringify({ v: 1, items: ITEMS })]) {
    assert.equal(parseRoute(raw), null);
  }
  const s = memoryStorage();
  s.setItem(ROUTE_KEY, '{"v":1,"key":"k","items":[{"step":"a","id":"a-1","title":"T","href":"x.html"},{"bad":1}]}');
  assert.deepEqual(readRoute(s).items.map((x) => x.id), ['a-1']);
});
