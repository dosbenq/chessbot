// The short search for brilliant and great moves (#408). node --test site/js/review/test/stars.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';
import { walk } from '../analyse.js';
import { findStars, readStars, writeStars, STARS_KEY } from '../stars.js';
import { entryIsSafe } from '../../settings/check.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const ucis = (sans) => { const c = new Chess(); return sans.split(' ').map((s) => { const m = c.move(s); return m.from + m.to + (m.promotion || ''); }); };
const OPERA = ucis('e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#');

test('what was found is kept per game, and only for that game', () => {
  const storage = memory();
  const game = { id: '0', moves: OPERA };
  assert.equal(readStars(game, storage), null, 'not looked through yet');
  assert.equal(writeStars(game, { moves: [{ ply: 31, class: 'brilliant' }] }, storage), true);
  assert.deepEqual(readStars(game, storage).moves.map((m) => [m.ply, m.class, m.color, m.san, m.uci]), [[31, 'brilliant', 'white', 'Qb8+', 'b3b8']]);
  assert.equal(readStars({ id: '0', moves: OPERA.slice(0, 20) }, storage), null, 'another game under the same number');
  assert.equal(readStars({ ...game, player: 'black' }, storage), null, 'the other side was not looked through');
  writeStars({ id: '1', moves: OPERA }, { moves: [] }, storage);
  assert.deepEqual(readStars({ id: '1', moves: OPERA }, storage), { moves: [] }, 'nothing found is an answer too');
  assert.equal(entryIsSafe(STARS_KEY, storage.getItem(STARS_KEY)), true, 'a backup keeps it');
  assert.equal(entryIsSafe(STARS_KEY, '{"v":1,"rule":"r","games":{"0":{"print":"p","found":[{"ply":1,"class":"<b>"}]}}}'), false);
  assert.equal(writeStars(game, { moves: [] }, { getItem: () => null, setItem: () => { throw new Error('full'); } }), false);
});

test('only moves that could earn the mark get a deep search', async () => {
  const calls = [];
  // Never the engine's choice: the quick look rules every move out.
  const engine = { analyse: async (req) => { calls.push(req); return { score: 0, mate: null, bestmove: 'a1a1', depth: 12, pv: ['a1a1'], lines: [{ score: 0, mate: null, depth: 12, pv: ['a1a1'] }] }; } };
  assert.deepEqual(await findStars({ moves: OPERA, side: 'white', engines: engine }), { moves: [] });
  assert.ok(calls.length > 0 && calls.length <= 17, 'at most one search for each of White\'s moves');
  assert.ok(calls.every((c) => c.depth === 12));
});

// An engine that sees 7.Qb3 as the only good move, and changes its mind (or not) in the position after it.
const only = (after) => {
  const K = 12;
  const where = walk(OPERA);
  const at = (score, uci) => ({ score, mate: null, depth: 18, pv: [uci] });
  return { analyse: async ({ fen, searchmoves }) => {
    const k = where.findIndex((w) => w.fen === fen);
    const legal = new Chess(fen).moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ''));
    const others = legal.filter((m) => m !== OPERA[k]);
    let lines = k === K ? [at(120, OPERA[K]), at(-150, others[0])] : k === K + 1 ? [at(after, legal[0]), at(after - 10, legal[1])]
      : [...others.slice(0, 2).map((m) => at(0, m)), at(0, OPERA[k])];
    if (searchmoves) lines = searchmoves.map((m) => lines.find((l) => l.pv[0] === m) ?? at(0, m));
    return { ...lines[0], bestmove: lines[0].pv[0], lines };
  } };
};

test('a mark is confirmed in the position after the move, as a full review does', async () => {
  const marks = async (after) => (await findStars({ moves: OPERA.slice(0, 16), side: 'white', engines: only(after) })).moves.map((m) => `${m.san} ${m.class}`);
  assert.deepEqual(await marks(-120), ['Qb3 great']);
  assert.deepEqual(await marks(200), [], 'the deeper look at the reply takes the mark away');
});

test('one engine failing stops the others too', async () => {
  let calls = 0;
  const slow = { analyse: async () => { calls += 1; await new Promise((r) => setTimeout(r, 20)); return { score: 0, mate: null, lines: [{ score: 0, mate: null, pv: ['a1a1'] }] }; } };
  const broken = { analyse: async () => { throw new Error('gone'); } };
  await assert.rejects(findStars({ moves: OPERA, side: 'white', engines: [slow, broken] }), /gone/);
  await new Promise((r) => setTimeout(r, 100)); // time for the other to go on, if it would
  assert.equal(calls, 1);
});

test('stopping rejects like an abort', async () => {
  await assert.rejects(findStars({ moves: OPERA, side: 'white', engines: { analyse: async () => ({}) }, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('Opera game: finds 16.Qb8+', { skip: SKIP, timeout: 180000 }, async () => {
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  try {
    const found = await findStars({ moves: OPERA, side: 'white', engines: engine });
    assert.ok(found.moves.some((m) => m.san === 'Qb8+' && m.class === 'brilliant'), JSON.stringify(found.moves.map((m) => m.san + m.class)));
  } finally { engine.terminate(); }
});
