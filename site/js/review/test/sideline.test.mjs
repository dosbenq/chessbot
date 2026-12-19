import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySide, explainSide, retryVerdict, SIDE_CLASSES } from '../sideline.js';
import { SideEvals, fenKey, terminalOf, bestFirst, DeepestLines } from '../sideengine.js';
import { MULTIPV } from '../analyse.js';
import { GRADE_DEPTH } from '../../engine/grade.js';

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

test('the better move is not said to save a piece that the move played also moved away', () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 4.Nc3 Bb4 5.d3 d5 6.Bb5 Bg4 7.h3: Bd7 saves the bishop, so do Bh5 and Bxf3
  const fen = 'r2qk2r/ppp2ppp/2n2n2/1B1pp3/1b2P1b1/2NP1N1P/PPP2PP1/R1BQK2R b KQkq - 0 7';
  const before = { score: -20, mate: null, bestmove: 'g4d7', pv: ['g4d7', 'e4d5'], lines: [] };
  const after = { score: 40, mate: null, bestmove: 'e4d5', pv: ['e4d5', 'f6d5'], lines: [] };
  for (const uci of ['g4h5', 'g4f3']) {
    const mark = classifySide({ fen, uci, before, after });
    assert.equal(mark.bestSan, 'Bd7');
    assert.doesNotMatch(explainSide({ fen, uci, before, after, mark }), /out of danger/, uci);
  }
});

test('a retry: the best move or an equal second line is found at once, the game move is never right', () => {
  const before = { score: 20, mate: null, bestmove: 'e2e4', pv: ['e2e4'], lines: [{ score: 20, mate: null, pv: ['e2e4'] }, { score: 18, mate: null, pv: ['d2d4'] }] };
  assert.equal(retryVerdict({ uci: 'e2e4', gameUci: 'g2g4', before }), 'found');
  assert.equal(retryVerdict({ uci: 'd2d4', gameUci: 'g2g4', before }), 'found');
  assert.equal(retryVerdict({ uci: 'g2g4', gameUci: 'g2g4', before }), 'wrong');
  assert.equal(retryVerdict({ uci: 'c2c4', gameUci: 'g2g4', before }), null, 'another move waits for its grade');
  assert.equal(retryVerdict({ uci: 'c2c4', gameUci: 'g2g4', before, grade: { class: 'excellent' } }), 'found');
  assert.equal(retryVerdict({ uci: 'f2f3', gameUci: 'g2g4', before, grade: { class: 'inaccuracy' } }), 'wrong');
  assert.equal(retryVerdict({ uci: 'g2g4', gameUci: 'g2g4', before, grade: { class: 'best' } }), 'wrong', 'the game move again is never right');
});

test('with a grade, a side-line move carries the grade: its class, best move, depth and lines (#347)', () => {
  const before = ev(30, 'e2e4', ['e2e4']);
  const grade = { class: 'best', loss: 0, depth: 20, quick: false, best: 'd2d4', bestLine: ['d2d4', 'd7d5'], line: ['d2d4', 'd7d5'] };
  // the evaluations around the move would call it a blunder: the grade (one search, like with like) decides
  const mark = classifySide({ fen: START, uci: 'd2d4', before, after: ev(400), grade });
  assert.equal(mark.class, 'best');
  assert.equal(mark.depth, 20);
  assert.equal(mark.bestSan, null);
  const tie = classifySide({ fen: START, uci: 'g1f3', before, after: ev(400), grade: { ...grade, class: 'excellent', loss: 0.01, line: ['g1f3', 'g8f6'] } });
  assert.deepEqual([tie.class, tie.bestSan, tie.replyLine], ['excellent', 'd4', ['g8f6']]);
});

test('side-line searches run one at a time at the grading depth (never nodes), the board position first, never twice', async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const engine = { analyse: async ({ fen, nodes, depth, multipv }) => { calls.push({ fen, nodes, depth, multipv }); await gate; return { score: 10, mate: null, bestmove: 'e2e4', pv: ['e2e4'], lines: [] }; } };
  const seen = [];
  const results = [];
  const evals = new SideEvals({ engine: async () => engine, onEval: (fen) => seen.push(fen), onResult: (fen, r) => results.push([fen, r.lines]) });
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
  assert.ok(calls.every((c) => c.depth === GRADE_DEPTH && c.nodes === undefined && c.multipv === MULTIPV));
  assert.equal(seen.length, 3);
  assert.deepEqual(results.map(([fen, lines]) => [fen, Array.isArray(lines)]), [[A, true], [C, true], [B, true]], 'the whole answer goes to onResult (the grader)');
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

test('engine lines are shown best first for the side to move, mates first', () => {
  const W = START;
  const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const l = (cp, mate = null) => ({ score: { cp, mate } });
  const lines = [l(-530), l(-510), l(180), l(null, -3), l(null, 2)];
  assert.deepEqual(bestFirst(lines, B).map((x) => x.score), [{ cp: null, mate: -3 }, { cp: -530, mate: null }, { cp: -510, mate: null }, { cp: 180, mate: null }, { cp: null, mate: 2 }]);
  assert.deepEqual(bestFirst(lines, W).map((x) => x.score), [{ cp: null, mate: 2 }, { cp: 180, mate: null }, { cp: -510, mate: null }, { cp: -530, mate: null }, { cp: null, mate: -3 }]);
  assert.deepEqual(bestFirst([l(null, 5), l(null, 1)], W).map((x) => x.score.mate), [1, 5], 'the quicker mate first');
});

test('one result per position: the deepest is kept, a search no deeper never replaces it', () => {
  const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const keep = new DeepestLines();
  const u = (depth, final, scores) => ({ fen: B, depth, final, over: false, score: { cp: scores[0], mate: null }, lines: scores.map((cp) => ({ score: { cp, mate: null } })) });
  keep.offer(u(12, false, [-500, -520]));
  const deepest = keep.offer(u(18, true, [-510, -600, 230]));
  assert.equal(deepest.depth, 18);
  assert.deepEqual(deepest.lines.map((l) => l.score.cp), [-600, -510, 230], 'sorted best first for Black');
  assert.deepEqual(deepest.score, { cp: -600, mate: null }, 'the bar reads the best line');
  // coming back: a fresh quick search does not replace the deep one, nor does a second deep one
  assert.equal(keep.offer(u(13, false, [-530, -510])), deepest);
  assert.equal(keep.offer(u(19, true, [-100])), deepest);
  assert.equal(keep.get(B.replace(' 0 1', ' 3 9')), deepest, 'the move counters do not make another position');
});
