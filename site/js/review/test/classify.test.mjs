import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';
import { classifyGame, sacrifice, lineSacrifice, evalText, terminalEvaluation, turningPoints, GREAT_GAP } from '../classify.js';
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
  const won = classifyGame({ moves: ['d1d4'], startFen: fen, namer: none, positions: [{ score: null, mate: 3, bestmove: 'd1d4', pv: [], lines: [{ score: null, mate: 3, pv: [] }, { score: 1500, mate: null, pv: [] }] }, ev(-100)] }).moves[0];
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

// ---- the review's must-fixes (#291)

const OPERA = 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'.split(' ');
const uciOf = (sans) => { const c = new Chess(); return sans.map((s) => { const m = c.move(s); return m.from + m.to + (m.promotion || ''); }); };
const mateIn = (n, bestmove, second) => ({ score: null, mate: n, bestmove, pv: [bestmove], lines: [{ score: null, mate: n, pv: [bestmove] }, { score: second, mate: null, pv: [] }] });

test('brilliant: a queen sacrifice that mates is brilliant (the second line, not the sacrifice, says if the mover was winning)', () => {
  const moves = uciOf(OPERA);
  const i = OPERA.indexOf('Qb8+');
  const c = new Chess();
  for (const s of OPERA.slice(0, i)) c.move(s);
  const before = mateIn(2, moves[i], 259);
  const after = { score: null, mate: -2, bestmove: moves[i + 1], pv: [moves[i + 1], moves[i + 2]], lines: [{ score: null, mate: -2, pv: [moves[i + 1], moves[i + 2]] }] };
  const run = (b) => classifyGame({ moves: [moves[i]], startFen: c.fen(), namer: none, positions: [b, after] }).moves[0];
  assert.equal(run(before).class, 'brilliant');
  assert.ok(run(before).sacrificeWhat, 'names what is left to be taken');
  // when even the second best move wins everything, nothing was sacrificed to win
  assert.notEqual(run(mateIn(2, moves[i], 1500)).class, 'brilliant');
});

test('a trade is not a sacrifice: the piece left en prise is won back by the engine line', () => {
  // 1.Re3 leaves Bf5 to ...gxf5, and Rxf3 takes a knight straight back
  const fen = '6k1/8/6p1/5B2/8/5n2/8/4R2K w - - 0 1';
  const board = Position.fromFen(fen);
  assert.equal(sacrifice(board, moveFromUci('e1e3')), 0, 'the bishop left to gxf5 is paid for by Rxf3');
  assert.equal(sacrifice(Position.fromFen('4k3/8/8/4p3/8/8/8/3QK3 w - - 0 1'), moveFromUci('d1d4')), 9);
  assert.equal(lineSacrifice(board, moveFromUci('e1e3'), 'g6f5', 'e3f3', 3), 0);
  const lines = [{ score: 300, mate: null, pv: [] }, { score: 300, mate: null, pv: [] }];
  const g = classifyGame({
    moves: ['e1e3'], startFen: fen, namer: none,
    positions: [{ ...ev(300, 'e1e3', lines), pv: ['e1e3', 'g6f5', 'e3f3'] }, { score: -100, mate: null, bestmove: 'g6f5', pv: ['g6f5', 'e3f3'], lines: [] }],
  });
  assert.notEqual(g.moves[0].class, 'brilliant');
});

test('a recapture on the square of the last capture is best, not great', () => {
  const fen = '4k3/8/8/3p4/4N3/8/8/4K2Q b - - 0 1';
  const lines = [{ score: 100, mate: null, pv: [] }, { score: -300, mate: null, pv: [] }];
  const g = classifyGame({ moves: ['d5e4', 'h1e4'], startFen: fen, namer: none, positions: [ev(0, 'd5e4'), ev(100, 'h1e4', lines), ev(-100)] });
  assert.equal(g.moves[1].class, 'best');
  assert.ok(g.moves[1].gap >= GREAT_GAP);
});

test('taking what the last move left hanging is best, not great; mate in one is best', () => {
  const fen = '4k3/8/8/8/3q4/8/8/3RK3 b - - 0 1';
  const lines = [{ score: 900, mate: null, pv: [] }, { score: 0, mate: null, pv: [] }];
  const g = classifyGame({ moves: ['e8e7', 'd1d4'], startFen: fen, namer: none, positions: [ev(0, 'd4d5'), ev(900, 'd1d4', lines), ev(-900)] });
  assert.ok(['mistake', 'blunder'].includes(g.moves[0].class));
  assert.equal(g.moves[1].class, 'best');
  const mated = classifyGame({ moves: ['g6g7'], startFen: '7k/8/6QK/8/8/8/8/8 w - - 0 1', namer: none, positions: [
    { score: null, mate: 1, bestmove: 'g6g7', pv: ['g6g7'], lines: [{ score: null, mate: 1, pv: [] }, { score: 0, mate: null, pv: [] }] }, terminalEvaluation(Position.fromFen('7k/6Q1/7K/8/8/8/8/8 b - - 0 1'))] });
  assert.equal(mated.moves[0].class, 'best');
});

// A whole game with the real engine: the sample games, as the page runs them.
async function review(moves) {
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  const replay = new Chess();
  const positions = [];
  for (let i = 0; i <= moves.length; i += 1) {
    const r = replay.isGameOver() ? null : await engine.analyse({ fen: replay.fen(), nodes: 40000, multipv: 2 });
    positions.push(r ? { score: r.score, mate: r.mate, bestmove: r.bestmove, pv: r.pv.slice(0, 8), lines: r.lines.map((l) => ({ score: l.score, mate: l.mate, pv: l.pv.slice(0, 8) })) }
      : terminalEvaluation(Position.fromFen(replay.fen())));
    if (i < moves.length) replay.move({ from: moves[i].slice(0, 2), to: moves[i].slice(2, 4), promotion: moves[i][4] });
  }
  engine.terminate();
  return positions;
}

test('sample-1: 19.Re3 is not brilliant, and every turning point has a reason', { skip: SKIP, timeout: 300000 }, async () => {
  const { SAMPLE_GAMES } = await import('../../replay/sample.js');
  const { explainMove, reasonFor } = await import('../explain.js');
  const game = SAMPLE_GAMES.find((g) => g.id === 'sample-1');
  const positions = await review(game.moves);
  const g = classifyGame({ moves: game.moves, positions });
  assert.notEqual(g.moves[36].class, 'brilliant', `${g.moves[36].san}`);
  assert.ok(g.turning.length >= 2);
  for (const m of g.turning) assert.ok(reasonFor(m, explainMove(m, positions)).length > 10, `${m.san} has a reason`);
});

test('Opera game: 16.Qb8+ is brilliant, the recaptures are not great', { skip: SKIP, timeout: 300000 }, async () => {
  const moves = uciOf(OPERA);
  const g = classifyGame({ moves, positions: await review(moves) });
  const at = (san) => g.moves[OPERA.indexOf(san)];
  assert.equal(at('Qb8+').class, 'brilliant');
  assert.notEqual(at('Rd8#').class, 'great');
});
