// The memory of finished searches (#385): a remembered answer is the answer a fresh search gives.
//   node --test site/js/engine/test/memory.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answerFrom, memoryKey, SearchMemory, browserStore, STORE_NODES } from '../memory.js';
import { StockfishEngine, iterationsOf } from '../stockfish.js';
import { STOCKFISHJS_VERSION } from '../credit.js';
import { createGrader } from '../grade.js';
import { nodeWorker, SKIP } from './node-worker.mjs';

const line = (depth, uci, score, nodes, multipv = 1) => ({ multipv, score, mate: null, depth, nodes, pv: [uci] });
const its = (n) => Array.from({ length: n }, (_, i) => ({ depth: i + 1, lines: [line(i + 1, i % 2 ? 'd2d4' : 'e2e4', 10 + i, 100 * (i + 1))] }));
const info = (depth, multipv, uci, score, nodes = depth * 100, bound = null) => ({ depth, multipv, score, mate: null, bound, nodes, pv: [uci] });

test('the stored answers belong to the engine that scripts/fetch_stockfish.sh fetches', () => {
  const script = readFileSync(new URL('../../../../scripts/fetch_stockfish.sh', import.meta.url), 'utf8');
  assert.equal(/^VERSION=(.+)$/m.exec(script)[1], STOCKFISHJS_VERSION);
  assert.ok(memoryKey({ fen: 'f' }).startsWith(`${STOCKFISHJS_VERSION}|`));
});

test('the key holds all that decides an answer', () => {
  const keys = [{ fen: 'a' }, { fen: 'b' }, { fen: 'a', multipv: 2 }, { fen: 'a', moves: ['e2e4'] }, { fen: 'a', searchmoves: ['e2e4'] }].map(memoryKey);
  assert.equal(new Set(keys).size, 5);
});

test('a depth is answered when it is known, and never guessed', () => {
  assert.equal(answerFrom(its(5), { depth: 3 }).view.depth, 3);
  assert.deepEqual(answerFrom(its(5), { depth: 3 }).view.tops.map((t) => t.move), ['e2e4', 'd2d4', 'e2e4']);
  assert.equal(answerFrom(its(5), { depth: 6 }).view, null);
  assert.equal(answerFrom([], { depth: 1 }).view, null);
});

test('until is asked about the known iterations in order, once each, and may end there', () => {
  const heard = [];
  const until = (v) => { heard.push(v.depth); return v.depth >= 4; };
  assert.equal(answerFrom(its(6), { depth: 22, until }).view.depth, 4);
  assert.deepEqual(heard, [1, 2, 3, 4]);
  heard.length = 0;
  const short = answerFrom(its(3), { depth: 22, until });
  assert.deepEqual([short.view, short.asked], [null, 3]);
  answerFrom(its(3), { depth: 22, until }, short.asked);
  assert.deepEqual(heard, [1, 2, 3], 'what was heard is not told again');
});

test('iterations: only finished ones, as they stood when the next began, and not the last of a search cut short', () => {
  const infos = [info(1, 1, 'a2a3', 1), info(1, 2, 'b2b3', 0), info(2, 1, 'c2c3', 5, 150, 'lower'), info(2, 1, 'a2a3', 2), info(2, 2, 'b2b3', 1),
    info(3, 1, 'b2b3', 4), info(2, 2, 'a2a3', 2), info(3, 2, 'a2a3', 3)];
  assert.deepEqual(iterationsOf(infos, 2).map((i) => i.lines.map((l) => l.pv[0])), [['a2a3', 'b2b3'], ['a2a3', 'b2b3'], ['b2b3', 'a2a3']]);
  assert.equal(iterationsOf(infos, 2, { cutShort: true }).length, 2);
  assert.equal(iterationsOf(infos, 2, { to: 1 }).length, 1);
  assert.equal(iterationsOf(infos.slice(0, -1), 2).length, 2, 'depth 3 has one line of two');
  assert.deepEqual(iterationsOf(infos.slice(2), 2), [], 'the first depth is missing');
});

test('a node limit is answered only by a search with the same limit', () => {
  const m = new SearchMemory();
  m.save('k', its(5), 500);
  assert.equal(m.recall('k', { nodes: 300 }).view, null);
  m.saveNodes('k', { nodes: 300 }, { depth: 3, lines: [line(3, 'a2a4', 7, 290)], tops: [] });
  assert.equal(m.recall('k', { nodes: 300 }).view.lines[0].pv[0], 'a2a4');
  assert.equal(m.recall('k', { nodes: 400 }).view, null);
  const heard = [];
  m.recall('k', { nodes: 300, until: (v) => { heard.push(v.depth); return false; } });
  assert.deepEqual(heard, [1, 2, 3]);
});

test('the longer search is kept, and the page forgets the position it has not used for longest', () => {
  const m = new SearchMemory({ keep: 2 });
  m.save('a', its(6), 600);
  m.save('a', its(3), 300);
  assert.equal(m.recall('a', { depth: 6 }).view.depth, 6);
  m.save('b', its(2), 200);
  m.recall('a', { depth: 1 });
  m.save('c', its(2), 200);
  assert.deepEqual([...m.known.keys()], ['a', 'c']);
});

test('only searches that took a while go to the browser\'s store, which is asked once for each position', async () => {
  const kept = new Map();
  let gets = 0;
  const store = { get: async (k) => { gets += 1; return kept.get(k) ?? null; }, put: async (k, v) => { kept.set(k, structuredClone(v)); } };
  const first = new SearchMemory({ store });
  first.save('small', its(3), STORE_NODES - 1);
  first.save('long', its(18), STORE_NODES * 9);
  assert.deepEqual([...kept.keys()], ['long']);
  const next = new SearchMemory({ store }); // another page
  await next.load('long');
  await next.load('long');
  assert.equal(gets, 1);
  assert.equal(next.recall('long', { depth: 18 }).view.depth, 18);
});

test('a store that is blocked, broken or silent only means a new search', async () => {
  const blocked = browserStore({ open() { throw new Error('SecurityError'); } });
  assert.equal(await blocked.get('k'), null);
  await blocked.put('k', { its: [], byNodes: {} });
  const m = new SearchMemory({ store: { get: () => new Promise(() => {}), put() {} } });
  await m.load('k'); // comes back although the store never answers
  assert.equal(m.recall('k', { depth: 1 }).view, null);
});

const FENS = ['r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 9', '8/5pk1/3r2p1/p1p4p/P1P1R2P/5PP1/5K2/8 w - - 0 40',
  'r2q1rk1/1b2bppp/p1n1pn2/1p6/3P4/P1NB1N2/1P3PPP/R1BQR1K1 b - - 0 13', 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', '7k/8/5K2/6Q1/8/8/8/8 w - - 0 1', '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'];

test('with the real engine: every remembered answer is what a fresh search gives', { skip: SKIP, timeout: 120000 }, async () => {
  const fresh = new StockfishEngine({ createWorker: nodeWorker });
  let searches = 0;
  const memory = new SearchMemory();
  const kept = new StockfishEngine({ memory, createWorker: (u) => { const w = nodeWorker(u); const post = w.postMessage; w.postMessage = (c) => { if (c.startsWith('go')) searches += 1; post(c); }; return w; } });
  const same = (a, b, what) => { assert.deepEqual([a.bestmove, a.score, a.mate, a.depth, a.nodes, a.lines, a.tops], [b.bestmove, b.score, b.mate, b.depth, b.nodes, b.lines, b.tops], what); };
  try {
    for (const fen of FENS) {
      for (const multipv of [1, 3]) {
        // what is remembered comes from a search cut by a node limit, one that was stopped by the caller, and one by depth
        await kept.analyse({ fen, multipv, nodes: 40000 });
        const control = new AbortController();
        await kept.analyse({ fen, multipv, depth: 20, signal: control.signal, until: (v) => { if (v.depth === 11) control.abort(); return false; } }).catch(() => {});
        await kept.analyse({ fen, multipv, depth: 13 });
        const before = searches;
        for (const request of [{ depth: 13 }, { depth: 8 }, { depth: 11 }, { nodes: 40000 }, { depth: 22, until: (v) => v.depth >= 12 }]) {
          same(await kept.analyse({ fen, multipv, ...request }), await fresh.analyse({ fen, multipv, ...request }), `${fen} ${multipv} ${JSON.stringify(request)}`);
        }
        if (!fen.startsWith('7k/5Q2')) assert.equal(searches, before, 'and none of them was searched'); // stalemate: nothing to remember
      }
    }
    // grades, too: the same class, loss and lines with and without the memory
    for (const uci of ['h2h4', 'c4d5']) {
      const grade = (e) => createGrader((r) => e.analyse(r), { limit: { depth: 9, maxDepth: 11 } }).grade(FENS[0], uci);
      const [a, b, again] = [await grade(kept), await grade(fresh), await grade(kept)];
      assert.deepEqual(a, b);
      assert.deepEqual(again, b);
    }
  } finally {
    fresh.terminate();
    kept.terminate();
  }
});

test('taking the memory away while a search runs leaves that search whole', async () => {
  const w = { postMessage(c) { const say = (data) => queueMicrotask(() => w.onmessage({ data })); if (c === 'uci') say('uciok'); if (c === 'isready') say('readyok'); if (c.startsWith('go')) w.go = say; }, terminate() {} };
  const e = new StockfishEngine({ createWorker: () => w, memory: new SearchMemory() });
  const first = e.analyse({ fen: 'f', depth: 1 });
  while (!w.go) await new Promise((r) => { setTimeout(r, 1); });
  e.memory = null;
  w.go('info depth 1 multipv 1 score cp 10 nodes 10 pv e2e4');
  w.go('bestmove e2e4');
  assert.equal((await first).bestmove, 'e2e4');
});
