import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewGame, readCache, cacheKey, walk, NODES, MULTIPV } from '../analyse.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };
const fake = () => {
  const e = { calls: [], engine: 'Fake 1', analyse: async ({ fen, nodes, multipv }) => { e.calls.push({ fen, nodes, multipv }); return { score: fen.length, mate: null, bestmove: 'e2e4', pv: ['e2e4'], lines: [{ score: fen.length, mate: null, pv: ['e2e4'] }] }; } };
  return e;
};
const MOVES = ['e2e4', 'e7e5', 'g1f3'];

test('every position is searched once, at a node limit, with two lines', async () => {
  const e = fake();
  const r = await reviewGame({ gameId: 'g1', moves: MOVES, engines: [e, fake()], storage: memory() });
  assert.equal(r.positions.length, MOVES.length + 1);
  assert.equal(r.cached, false);
  assert.ok(e.calls.every((c) => c.nodes === NODES && c.multipv === MULTIPV));
});

test('the answers are kept under the engine, limit and game and reused', async () => {
  const store = memory();
  const a = fake();
  const first = await reviewGame({ gameId: 'g7', moves: MOVES, engines: a, storage: store });
  assert.ok(store.m.has(cacheKey('g7')));
  assert.match(cacheKey('g7'), /^gapfinder\.review\.v2\.stockfish-19\.0\.2-lite\.40000n\.2l\.g7$/);
  assert.equal(readCache('g7', MOVES, { getItem: () => store.m.get(cacheKey('g7')).replace('"nodes":40000', '"nodes":1000') }), null); // another limit
  const b = fake();
  const second = await reviewGame({ gameId: 'g7', moves: MOVES, engines: b, storage: store });
  assert.equal(b.calls.length, 0);
  assert.equal(second.cached, true);
  assert.deepEqual(second.positions, first.positions);
  assert.equal(readCache('g7', ['e2e4'], store), null); // another game under the same id is not reused
});

test('a mated position is not searched', async () => {
  const mated = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
  const e = fake();
  const r = await reviewGame({ gameId: 'm', moves: mated, engines: e, storage: memory() });
  assert.equal(e.calls.length, mated.length);
  assert.equal(r.positions[mated.length].mate, 0);
  assert.equal(walk(mated)[1].san, 'f3');
});

test('a game that could not be kept is still returned, and says it was not stored', async () => {
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const r = await reviewGame({ gameId: 'q1', moves: MOVES, engines: fake(), storage: full });
  assert.equal(r.positions.length, MOVES.length + 1);
  assert.equal(r.stored, false);
  const ok = await reviewGame({ gameId: 'q2', moves: MOVES, engines: fake(), storage: memory() });
  assert.equal(ok.stored, true);
});
