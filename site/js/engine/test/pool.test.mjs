// Several engines behind one analyse() (#385): what somebody waits for goes first.
//   node --test site/js/engine/test/pool.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPool, poolSize } from '../pool.js';

const tick = () => new Promise((r) => setTimeout(r, 1));

/** Engines whose searches end when the test says so. */
function fakes() {
  const f = { started: 0, running: new Map(), order: [], stopped: [] };
  f.start = async () => {
    f.started += 1;
    let busy = false;
    return {
      name: 'Fake',
      analyse(req) {
        assert.equal(busy, false, 'one search at a time on each engine');
        busy = true;
        f.order.push(req.id);
        return new Promise((resolve, reject) => {
          f.running.set(req.id, (v = `answer ${req.id}`) => { busy = false; f.running.delete(req.id); if (v instanceof Error) reject(v); else resolve(v); });
          req.signal.addEventListener('abort', () => { f.stopped.push(req.id); f.running.get(req.id)?.(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
        });
      },
      terminate() { f.ended = (f.ended ?? 0) + 1; },
    };
  };
  f.end = async (id, v) => { f.running.get(id)(v); await tick(); };
  return f;
}

test('how many engines: a core for the page, at most three, never fewer than two', () => {
  assert.deepEqual([undefined, NaN, 1, 2, 3, 4, 8, 32].map((c) => poolSize(c ?? NaN)), [2, 2, 2, 2, 2, 3, 3, 3]);
});

test('engines start when there is work for them, and searches run side by side', async () => {
  const f = fakes();
  const pool = await createPool({ size: 3, start: f.start }).ready;
  assert.equal(f.started, 1);
  const all = [1, 2, 3, 4].map((id) => pool.analyse({ id }));
  await tick();
  assert.equal(f.started, 3);
  assert.deepEqual([...f.running.keys()], [1, 2, 3]);
  await f.end(2);
  assert.ok(f.running.has(4));
  for (const id of [1, 3, 4]) await f.end(id);
  assert.deepEqual(await Promise.all(all), ['answer 1', 'answer 2', 'answer 3', 'answer 4']);
});

test('searches ahead of time leave an engine free, and make room when all are busy', async () => {
  const f = fakes();
  const pool = await createPool({ size: 2, start: f.start }).ready;
  const low = [1, 2].map((id) => pool.analyse({ id, priority: 'low' }));
  await tick();
  assert.deepEqual([...f.running.keys()], [1], 'the second engine is for the player');
  const a = pool.analyse({ id: 'a' });
  await tick();
  assert.deepEqual([...f.running.keys()], [1, 'a']);
  const b = pool.analyse({ id: 'b' });
  await tick();
  assert.deepEqual(f.stopped, [1], 'one search ahead of time makes room');
  assert.deepEqual([...f.running.keys()], ['a', 'b']);
  await f.end('a'); await f.end('b');
  assert.deepEqual([await a, await b], ['answer a', 'answer b']);
  await f.end(1); await f.end(2);
  assert.deepEqual(await Promise.all(low), ['answer 1', 'answer 2'], 'and is searched again after');
});

test('a priority given as a function is asked when it matters: a search moves up when the player arrives', async () => {
  const f = fakes();
  const pool = await createPool({ size: 1, start: f.start }).ready;
  let level = 'low';
  const mine = pool.analyse({ id: 'mine', priority: () => level });
  const p1 = pool.analyse({ id: 'later', priority: 'low' });
  level = 'high';
  pool.wake();
  const p2 = pool.analyse({ id: 'now' });
  await tick();
  assert.deepEqual(f.stopped, [], 'it is no longer ahead of time, so it is not stopped');
  await f.end('mine'); await f.end('now'); await f.end('later');
  await Promise.all([mine, p1, p2]);
  assert.deepEqual(f.order, ['mine', 'now', 'later']);
});

test('the caller can stop a search that waits or runs; one that made room and was then stopped does not come back', async () => {
  const f = fakes();
  const pool = await createPool({ size: 1, start: f.start }).ready;
  const stop = Array.from({ length: 3 }, () => new AbortController());
  const ps = stop.map((c, id) => pool.analyse({ id, priority: 'low', signal: c.signal }).catch((e) => e.name));
  await tick();
  stop[1].abort(); // waiting
  stop[0].abort(); // running
  await tick();
  assert.deepEqual([...f.running.keys()], [2]);
  const now = pool.analyse({ id: 'now' });
  stop[2].abort();
  await tick();
  await f.end('now');
  assert.deepEqual(await Promise.all(ps), ['AbortError', 'AbortError', 'AbortError']);
  assert.equal(await now, 'answer now');
  assert.equal(f.running.size, 0);
});

test('a failed search rejects its own caller only; fewer engines than asked for is fine; none is an error', async () => {
  const f = fakes();
  let n = 0;
  const pool = await createPool({ size: 3, start: () => (n++ ? Promise.reject(new Error('no memory')) : f.start()) }).ready;
  const bad = pool.analyse({ id: 'bad' }).catch((e) => e.message);
  const good = pool.analyse({ id: 'good' });
  await tick();
  await f.end('bad', new Error('boom'));
  assert.equal(await bad, 'boom');
  await f.end('good');
  assert.equal(await good, 'answer good');
  const none = createPool({ start: async () => { throw Object.assign(new Error('not here'), { code: 'no-engine' }); } });
  await assert.rejects(none.ready, { code: 'no-engine' });
});

test('an answer the page already has takes no engine; ending the pool ends everything', async () => {
  const f = fakes();
  const pool = await createPool({ size: 2, start: async () => ({ ...(await f.start()), recall: (r) => (r.id === 'known' ? 'kept' : null) }) }).ready;
  assert.equal(await pool.analyse({ id: 'known' }), 'kept');
  assert.equal(f.order.length, 0);
  pool.terminate();
  await assert.rejects(pool.analyse({ id: 1 }), { code: 'terminated' });
  assert.equal(f.ended, 1);
});

test('a crashed engine is replaced, and its search is run again once', async () => {
  let n = 0;
  const pool = await createPool({ size: 2, start: async () => {
    n += 1;
    const e = { bad: n === 1, dead: null, async analyse(r) { if (e.bad || r.id === 'poison') { e.dead = new Error('crashed'); throw e.dead; } return r.id; }, terminate() {} };
    return e;
  } }).ready;
  assert.deepEqual(await Promise.all([1, 2, 3].map((id) => pool.analyse({ id }))), [1, 2, 3]);
  await assert.rejects(pool.analyse({ id: 'poison' }), /crashed/);
  assert.equal(await pool.analyse({ id: 4 }), 4);
});

test('the board\'s own search goes before everything: it passes the queue and stops a less urgent one, not one of its kind', async () => {
  const f = fakes();
  const pool = await createPool({ size: 2, start: f.start }).ready;
  const words = ['w1', 'w2', 'w3'].map((id) => pool.analyse({ id }));
  await tick();
  assert.deepEqual([...f.running.keys()], ['w1', 'w2']);
  const one = pool.analyse({ id: 'one', priority: 'first' });
  await tick();
  assert.deepEqual([...f.running.keys()], ['w1', 'one'], 'the later of the two made room, and the queue is passed');
  const two = pool.analyse({ id: 'two', priority: 'first' });
  await tick();
  assert.deepEqual([...f.running.keys()], ['one', 'two']);
  const three = pool.analyse({ id: 'three', priority: 'first' });
  await tick();
  assert.deepEqual([...f.running.keys()], ['one', 'two'], 'equals wait for each other');
  for (const id of ['one', 'two', 'three']) { await f.end(id); }
  assert.deepEqual(await Promise.all([one, two, three]), ['answer one', 'answer two', 'answer three']);
  for (let i = 0; i < 3; i += 1) await f.end([...f.running.keys()][0]);
  assert.deepEqual(await Promise.all(words), ['answer w1', 'answer w2', 'answer w3'], 'what made room is answered later');
});

test('a search its caller has just stopped is room enough: nothing else is stopped for the next one', async () => {
  const f = fakes();
  const pool = await createPool({ size: 2, start: f.start }).ready;
  const ctrl = new AbortController();
  const old = pool.analyse({ id: 'old', priority: 'first', signal: ctrl.signal });
  const words = pool.analyse({ id: 'words' });
  await tick();
  ctrl.abort();
  const next = pool.analyse({ id: 'next', priority: 'first' });
  await assert.rejects(old, { name: 'AbortError' });
  await tick();
  assert.deepEqual([...f.running.keys()].sort(), ['next', 'words']);
  assert.deepEqual(f.stopped, ['old']);
  await f.end('next'); await f.end('words');
  assert.deepEqual(await Promise.all([next, words]), ['answer next', 'answer words']);
});
