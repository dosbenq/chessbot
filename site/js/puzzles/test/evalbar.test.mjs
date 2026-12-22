// The evaluation bar's pure parts and the live search behind it (#318).
//
//   node --test site/js/puzzles/test/evalbar.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { whiteScore, terminalScore, barView } from '../evalbar.js';
import { LiveEval, LIVE_NODES, LIVE_FROM } from '../live.js';

const W = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

test('the engine scores for the side to move; the bar is always White\'s', () => {
  assert.deepEqual(whiteScore({ score: 120, mate: null }, W), { cp: 120, mate: null });
  assert.deepEqual(whiteScore({ score: 120, mate: null }, B), { cp: -120, mate: null });
  assert.deepEqual(whiteScore({ score: 0, mate: 3 }, B), { cp: null, mate: -3 });
});

test('finished positions are read from the rules, not searched', () => {
  assert.deepEqual(terminalScore('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'), { winner: 'black' });
  assert.deepEqual(terminalScore('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), { cp: 0, mate: null }, 'stalemate');
  assert.equal(terminalScore(W), null);
});

test('the number, its side and its colour', () => {
  const up = barView({ cp: 123, mate: null }, 'white');
  assert.equal(up.text, '+1.2');
  assert.equal(up.share > 50, true);
  assert.equal(up.side, 'bottom');
  assert.equal(up.ahead, 'white');
  const flipped = barView({ cp: 123, mate: null }, 'black');
  assert.equal(flipped.side, 'top', 'White is at the top when the board is flipped');
  assert.equal(flipped.ahead, 'white');
  const down = barView({ cp: -300, mate: null }, 'black');
  assert.equal(down.side, 'bottom');
  assert.equal(down.ahead, 'black');
  assert.equal(barView({ cp: null, mate: 3 }).text, 'M3');
  assert.equal(barView({ cp: null, mate: -2 }).text, '-M2');
  assert.equal(barView({ winner: 'white' }).text, '1-0');
  assert.equal(barView({ cp: 0, mate: null }).text, '0.0');
});

test('a big number loses its decimal so it fits the bar', () => {
  assert.equal(barView({ cp: 1250, mate: null }).text, '+13');
  assert.equal(barView({ cp: -980, mate: null }).text, '-9.8');
  for (const cp of [-5000, -1000, 999, 1000, 4000]) assert.ok(barView({ cp, mate: null }).text.length <= 4);
});

// ------------------------------------------------------------------ the live search

const engineOf = (log, answer = () => ({ score: 50, mate: null, depth: 9 })) => ({
  analyse({ fen, nodes, signal, until }) {
    log.push(`${nodes}:${fen}`);
    for (let depth = LIVE_FROM - 2; depth < LIVE_FROM + 2; depth += 1) assert.equal(until({ depth, lines: [{ score: depth, mate: null }] }), false, 'it only watches');
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(answer(fen, nodes)), 5);
      signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    });
  },
});

test('one search of a million nodes, told depth by depth from the first one worth showing', async () => {
  assert.equal(LIVE_NODES, 1000000);
  const log = [], got = [], started = [];
  const live = new LiveEval({ getEngine: async () => engineOf(log), onStart: (f) => started.push(f), onScore: (u) => got.push(u) });
  const first = await live.evaluate(B);
  assert.deepEqual(first, { cp: -LIVE_FROM, mate: null }, 'the first score resolves the promise, in White\'s view');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(log, [`1000000:${B}`]);
  assert.deepEqual(got.map((u) => [u.score.cp, u.final]), [[-LIVE_FROM, false], [-LIVE_FROM - 1, false], [-50, true]]);
  assert.deepEqual(started, [B]);
});

test('a new position stops the old search: only the newest is reported', async () => {
  const log = [], got = [];
  const live = new LiveEval({ getEngine: async () => engineOf(log), onScore: (u) => got.push(u.fen) });
  const a = live.evaluate(W);
  const b = live.evaluate(B);
  assert.equal(await a, null, 'the stopped search gives nothing');
  assert.ok(await b);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(got.every((f) => f === B));
});

test('a position that is over is scored without the engine', async () => {
  let asked = 0;
  const got = [];
  const live = new LiveEval({ getEngine: async () => { asked += 1; return engineOf([]); }, onScore: (u) => got.push(u) });
  await live.evaluate('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(asked, 0);
  assert.equal(got.length, 1);
  assert.equal(got[0].final, true);
});

test('with no engine the caller is told once and the answer is null', async () => {
  let told = 0;
  const live = new LiveEval({ getEngine: async () => { throw new Error('no engine'); }, onUnavailable: () => { told += 1; } });
  assert.equal(await live.evaluate(W), null);
  assert.equal(told, 1);
});
