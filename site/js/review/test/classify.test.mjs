import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';
import { classifyGame, sacrifice, evalText, terminalEvaluation, turningPoints, GREAT_GAP } from '../classify.js';
import { Position, moveFromUci } from '../../gaps/board.js';

const none = { lookup: () => null };
const ev = (score, bestmove = null, lines = null) => ({ score, mate: null, bestmove, pv: bestmove ? [bestmove] : [], lines: lines || [{ score, mate: null, pv: [] }] });
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('opening moves of a named line are book', () => {
  const g = classifyGame({ moves: ['e2e4', 'e7e5'], positions: [ev(20, 'e2e4'), ev(-20, 'e7e5'), ev(20, 'g1f3')] });
  assert.deepEqual(g.moves.map((m) => m.class), ['book', 'book']);
  assert.ok(g.opening.name);
});

test('great: the best move when every other move loses at least 0.10', () => {
  const lines = [{ score: 300, mate: null, pv: ['a2a3'] }, { score: 100, mate: null, pv: ['b2b3'] }];
  const g = classifyGame({ moves: ['a2a3'], positions: [ev(300, 'a2a3', lines), ev(-300, 'a7a6')], namer: none });
  assert.equal(g.moves[0].class, 'great');
  assert.ok(g.moves[0].gap >= GREAT_GAP);
  const close = [{ score: 300, mate: null, pv: [] }, { score: 280, mate: null, pv: [] }];
  assert.equal(classifyGame({ moves: ['a2a3'], positions: [ev(300, 'a2a3', close), ev(-300)], namer: none }).moves[0].class, 'best');
});

test('brilliant: a best move that leaves a queen to be taken, unless the mover was already winning', () => {
  const fen = '4k3/8/8/4p3/8/8/8/3QK3 w - - 0 1';
  const lines = (a, b) => [{ score: a, mate: null, pv: [] }, { score: b, mate: null, pv: [] }];
  const run = (before, lns) => classifyGame({ moves: ['d1d4'], startFen: fen, namer: none, positions: [{ ...ev(before, 'd1d4', lns), }, ev(-100)] }).moves[0];
  const m = run(100, lines(100, -300));
  assert.equal(m.class, 'brilliant');
  assert.ok(m.sacrifice >= 2);
  const board = Position.fromFen(fen);
  assert.equal(sacrifice(board, moveFromUci('d1d4')), 9);
  assert.equal(sacrifice(board, moveFromUci('d1d2')), 0);
  const won = classifyGame({ moves: ['d1d4'], startFen: fen, namer: none, positions: [{ score: null, mate: 3, bestmove: 'd1d4', pv: [], lines: [{ score: null, mate: 3, pv: [] }, { score: 0, mate: null, pv: [] }] }, ev(-100)] }).moves[0];
  assert.notEqual(won.class, 'brilliant'); // already completely winning
});

test('miss: the opponent slipped, and this move lets the win go while staying level', () => {
  const fen = '4k3/8/8/8/8/8/8/R3K3 w - - 0 1';
  const g = classifyGame({
    moves: ['a1a2', 'e8d8', 'a2a3'], startFen: fen, namer: none,
    positions: [ev(0, 'a1a2'), ev(0, 'e8e7'), ev(600, 'a2a8'), ev(50, 'd8e7')],
  });
  assert.deepEqual(g.moves.map((m) => m.class), ['best', 'blunder', 'miss']);
  // the same move after a sound reply is only a mistake or a blunder
  const sound = classifyGame({ moves: ['a1a2', 'e8d8', 'a2a3'], startFen: fen, namer: none, positions: [ev(0, 'a1a2'), ev(0, 'e8e7'), ev(0, 'a2a8'), ev(300, 'd8e7')] });
  assert.notEqual(sound.moves[2].class, 'miss');
});

test('accuracy, counts and turning points come with the classes', () => {
  const g = classifyGame({ moves: ['a2a3', 'a7a6', 'b2b3'], namer: none, positions: [ev(0, 'a2a3'), ev(0, 'a7a6'), ev(0, 'b2b3'), ev(0)] });
  assert.ok(g.accuracy.white > 90 && g.accuracy.black > 90);
  assert.equal(Object.values(g.counts.white).reduce((a, b) => a + b, 0), 2);
  assert.equal(Object.values(g.counts.black).reduce((a, b) => a + b, 0), 1);
  assert.deepEqual(turningPoints([]), []);
  assert.throws(() => classifyGame({ moves: ['a2a3'], positions: [ev(0)], namer: none }));
});

test('terminal positions and the evaluation text', () => {
  const mate = Position.fromFen('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(terminalEvaluation(mate).mate, 0);
  assert.equal(terminalEvaluation(Position.fromFen(START_FEN)), null);
  assert.equal(evalText({ score: 35, mate: null }), '+0.3');
  assert.equal(evalText({ score: 35, mate: null }, false), '-0.3');
  assert.equal(evalText({ score: null, mate: 3 }), 'M3');
  assert.equal(evalText({ score: null, mate: -2 }), '-M2');
});

// A real brilliancy: 17...Be6!! in Byrne v Fischer, 1956 (the queen is left to Bxb6). Needs the fetched engine.
test('Byrne v Fischer 1956: 17...Be6 is brilliant', { skip: SKIP, timeout: 120000 }, async () => {
  const san = 'Nf3 Nf6 c4 g6 Nc3 Bg7 d4 O-O Bf4 d5 Qb3 dxc4 Qxc4 c6 e4 Nbd7 Rd1 Nb6 Qc5 Bg4 Bg5 Na4 Qa3 Nxc3 bxc3 Nxe4 Bxe7 Qb6 Bc4 Nxc3 Bc5 Rfe8+ Kf1 Be6'.split(' ');
  const chess = new Chess();
  const moves = san.map((s) => { const m = chess.move(s); return m.from + m.to + (m.promotion || ''); });
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  const replay = new Chess();
  const positions = [];
  for (let i = 0; i <= moves.length; i += 1) {
    const r = await engine.analyse({ fen: replay.fen(), nodes: 40000, multipv: 2 });
    positions.push({ score: r.score, mate: r.mate, bestmove: r.bestmove, pv: r.pv.slice(0, 8), lines: r.lines.map((l) => ({ score: l.score, mate: l.mate, pv: l.pv.slice(0, 8) })) });
    if (i < moves.length) replay.move({ from: moves[i].slice(0, 2), to: moves[i].slice(2, 4), promotion: moves[i][4] });
  }
  engine.terminate();
  const g = classifyGame({ moves, positions });
  assert.equal(g.moves[33].san, 'Be6');
  assert.equal(g.moves[33].class, 'brilliant');
});
