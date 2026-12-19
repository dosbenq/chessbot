import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySide, explainSide, retryVerdict, SIDE_CLASSES } from '../sideline.js';
import { SideEvals, fenKey, terminalOf } from '../sideengine.js';
import { NODES, MULTIPV } from '../analyse.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ev = (score, bestmove = null, pv = [], lines = []) => ({ score, mate: null, bestmove, pv, lines });

test('a side-line move is marked by the same thresholds as the game moves', () => {
  const before = ev(30, 'e2e4', ['e2e4']);
  assert.equal(classifySide({ fen: START, uci: 'e2e4', before, after: ev(-30) }).class, 'best');
  assert.equal(classifySide({ fen: START, uci: 'd2d4', before, after: ev(-25) }).class, 'excellent');
  const bad = classifySide({ fen: START, uci: 'g2g4', before, after: ev(400) });
  assert.equal(bad.class, 'blunder');
  assert.equal(bad.best, 'e2e4');
  assert.equal(bad.bestSan, 'e4');
  assert.ok(SIDE_CLASSES.includes(bad.class));
  assert.equal(classifySide({ fen: START, uci: 'g2g4', before, after: null }), null, 'nothing until both positions are known');
});

test('the reason of a bad side-line move says what the board shows', () => {
  // 1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6?? 4.Qxf7#: after Nf6 the reply mates
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const before = ev(-50, 'g7g6', ['g7g6', 'h5f3'], [ev(-50, null, ['g7g6'])]);
  const after = { score: null, mate: 1, bestmove: 'h5f7', pv: ['h5f7'], lines: [] };
  const mark = classifySide({ fen, uci: 'g8f6', before, after });
  assert.equal(mark.class, 'blunder');
  const reason = explainSide({ fen, uci: 'g8f6', before, after, mark });
  assert.match(reason, /mate|Qxf7/);
  assert.equal(explainSide({ fen, uci: 'g8f6', before, after, mark: null }), '');
});

test('a retry: the best move or an equal second line is found at once, the game move is never right', () => {
  const before = { score: 20, mate: null, bestmove: 'e2e4', pv: ['e2e4'], lines: [{ score: 20, mate: null, pv: ['e2e4'] }, { score: 18, mate: null, pv: ['d2d4'] }] };
  assert.equal(retryVerdict({ uci: 'e2e4', gameUci: 'g2g4', before }), 'found');
  assert.equal(retryVerdict({ uci: 'd2d4', gameUci: 'g2g4', before }), 'found');
  assert.equal(retryVerdict({ uci: 'g2g4', gameUci: 'g2g4', before }), 'wrong');
  assert.equal(retryVerdict({ uci: 'c2c4', gameUci: 'g2g4', before }), null, 'another move waits for its evaluation');
  assert.equal(retryVerdict({ uci: 'c2c4', gameUci: 'g2g4', before, after: ev(-15) }), 'found');
  assert.equal(retryVerdict({ uci: 'f2f3', gameUci: 'g2g4', before, after: ev(120) }), 'wrong');
});

test('side-line searches run one at a time at the review limit, the board position first, never twice', async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const engine = { analyse: async ({ fen, nodes, multipv }) => { calls.push({ fen, nodes, multipv }); await gate; return { score: 10, mate: null, bestmove: 'e2e4', pv: ['e2e4'], lines: [] }; } };
  const seen = [];
  const evals = new SideEvals({ engine: async () => engine, onEval: (fen) => seen.push(fen) });
  const A = START;
  const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const C = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
  evals.want(A);
  evals.want(B);
  evals.want(C, { first: true });
  evals.want(B);
  release();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls.map((c) => c.fen), [A, C, B]);
  assert.ok(calls.every((c) => c.nodes === NODES && c.multipv === MULTIPV));
  assert.equal(seen.length, 3);
  evals.want(B.replace(' 0 1', ' 5 9'));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 3, 'the move counters do not make a new position');
  assert.equal(fenKey(B), fenKey(B.replace(' 0 1', ' 5 9')));
});

test('a finished position needs no search; a review position is seeded', () => {
  const mated = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  assert.equal(terminalOf(mated).mate, 0);
  let started = 0;
  const evals = new SideEvals({ engine: async () => { started += 1; return {}; } });
  evals.want(mated);
  evals.seed(START, ev(25));
  evals.want(START);
  assert.equal(evals.get(mated).terminal, 'checkmate');
  assert.equal(evals.get(START).score, 25);
  assert.equal(started, 0);
});

test('an engine that will not start is reported once and stops the queue', async () => {
  let failed = 0;
  const evals = new SideEvals({ engine: async () => { throw new Error('no engine'); }, onFail: () => { failed += 1; } });
  evals.want(START);
  evals.want('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(failed, 1);
  assert.ok(evals.failed);
  evals.want('rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1');
  assert.equal(evals.queue.length, 0);
});
