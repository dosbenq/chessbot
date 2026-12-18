// The engine queue lets the position being looked at go before a prefetch (#311).
//   node --test site/js/replay/test/queue.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../queue.js';

test('one search at a time; the high lane goes first; each lane keeps its order', async () => {
  const order = [];
  let running = 0;
  let overlap = false;
  const q = createQueue(async (req) => {
    running += 1;
    if (running > 1) overlap = true;
    await new Promise((r) => setTimeout(r, 2));
    order.push(req.id);
    running -= 1;
    return req.id * 10;
  });
  const results = await Promise.all([
    q.run({ id: 1 }, 'low'), q.run({ id: 2 }, 'low'), q.run({ id: 3 }), q.run({ id: 4 }, 'low'), q.run({ id: 5 }),
  ]);
  assert.deepEqual(results, [10, 20, 30, 40, 50]);
  // 1 was already running when the others arrived; then the high lane, then the rest of the low lane
  assert.deepEqual(order, [1, 3, 5, 2, 4]);
  assert.equal(overlap, false);
  assert.equal(q.pending, 0);
});

test('a failed search rejects its own caller and the queue carries on', async () => {
  const q = createQueue(async (req) => { if (req.bad) throw new Error('boom'); return 'ok'; });
  const [a, b] = await Promise.allSettled([q.run({ bad: true }), q.run({})]);
  assert.equal(a.status, 'rejected');
  assert.equal(b.value, 'ok');
});
