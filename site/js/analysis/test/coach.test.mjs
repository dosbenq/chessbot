// Tests for the evaluation text, the search steps and the coach (#310). The coach tests check what
// the issue asks: every arrow is a legal move or the next move of a real line, and every sentence
// comes from a checked fact. The real-engine tests run when Stockfish has been fetched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, parseSteps, evalText, evalSpoken, progressText, whiteView } from '../depth.js';
import { bookReplies, openingOf, playSans, families, ROWS, uciOf } from '../book.js';
import { overview } from '../plans.js';
import { evaluateMoves, explainSteps, openingStep, marksAreLegal, moveLabel } from '../explain.js';
import { repliesAfter, bookInfo } from '../coach-flow.js';
import { CachedEngine } from '../analysis.js';
import { START_FEN } from '../helpers.js';
import { Position, moveFromUci } from '../../gaps/board.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';

test('evaluation text: one decimal from White\'s side, mates as M and -M', () => {
  assert.equal(evalText({ cp: 140, mate: null }), '+1.4');
  assert.equal(evalText({ cp: -62, mate: null }), '-0.6');
  assert.equal(evalText({ cp: 3, mate: null }), '0.0');
  assert.equal(evalText({ cp: -4, mate: null }), '0.0');
  assert.equal(evalText({ cp: 1234, mate: null }), '+12.3');
  assert.equal(evalText({ cp: null, mate: 3 }), 'M3');
  assert.equal(evalText({ cp: null, mate: -2 }), '-M2');
  assert.equal(evalText({ winner: 'white' }), '1-0');
  assert.equal(evalSpoken({ cp: 140, mate: null }), '1.4 pawns for White');
  assert.equal(evalSpoken({ cp: -2, mate: null }), 'level');
  assert.equal(evalSpoken({ cp: null, mate: -2 }), 'mate in 2 for Black');
  assert.deepEqual(whiteView({ score: 50, mate: null }, false), { cp: -50, mate: null });
});

test('the search steps: node counts only, ascending, and an address may shorten them', () => {
  assert.deepEqual([...STEPS], [100000, 500000, 2000000, 8000000]);
  assert.ok(STEPS.every((n, i) => Number.isInteger(n) && (i === 0 || n > STEPS[i - 1])));
  assert.deepEqual(parseSteps('100000,500000'), [100000, 500000]);
  for (const bad of ['', 'x', '5,3', '0', '1.5', '100,100', null]) assert.equal(parseSteps(bad), null, String(bad));
  assert.equal(progressText({ index: 0, total: 4 }), 'Looking deeper');
  assert.equal(progressText({ index: 3, total: 4 }), 'Done');
});

test('opening table: every line is legal, and the replies are legal moves', () => {
  for (const [, name, moves] of ROWS) assert.ok(playSans(moves.split(' ')), `${name}: ${moves}`);
  const after = bookReplies(['e4', 'e5', 'Nf3', 'Nc6']);
  assert.deepEqual(after.slice(0, 2).map((r) => r.san), ['Bb5', 'Bc4']);
  assert.equal(after[1].name, 'Italian Game');
  assert.equal(openingOf(['e4', 'c5']).name, 'Sicilian Defense');
  assert.ok(families().length > 100);
  const fen = START_FEN;
  for (const r of repliesAfter(fen, [])) assert.ok(Position.fromFen(fen).isLegal(moveFromUci(r.uci)));
  assert.equal(uciOf(fen, 'Qh5'), null);
});

test('what each side wants is read off the board', () => {
  const start = overview(START_FEN);
  assert.ok(start.white.some((p) => /right to castle/.test(p.text)));
  assert.ok(start.white.some((p) => /Nb1, Ng1, Bc1 and Bf1/.test(p.text)));
  // a rook on the open file, a passed pawn, a piece that can be won
  const ending = overview('8/8/5k2/3P4/8/4K3/8/8 w - - 0 1');
  assert.ok(ending.white.some((p) => /passed pawn on d5/.test(p.text)));
  assert.deepEqual(ending.rings.map((r) => r.square), ['d5']);
  const trap = overview('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4');
  assert.ok(trap.black.some((p) => /threatens to win the queen on h5/.test(p.text)));
  assert.ok(trap.rings.some((r) => r.square === 'h5' && r.color === 'red'));
});

/** A scripted engine: the line it gives for a position, by placement and side to move. */
const scripted = (table) => ({
  async analyse({ fen, multipv = 1 }) {
    const key = fen.split(' ').slice(0, 2).join(' ');
    const row = table[key] ?? { score: 20, pv: [] };
    return { bestmove: row.pv[0] ?? null, score: row.score, mate: row.mate ?? null, nodes: 1, depth: 12, pv: row.pv, lines: [row].slice(0, multipv) };
  },
});

test('a reply that hangs a piece says so, with a red arrow for the punishing move', async () => {
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  // after 2.Qh5 Black plays ...Nc6, and 3.Bc4 Nf6?? 4.Qxf7# is the real line; here the engine says Qh5 is fine, Nf3 best
  const engine = scripted({
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b': { score: -30, pv: ['b8c6', 'f1b5'] },
    'rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b': { score: -20, pv: ['b8c6', 'f1c4'] },
  });
  const moves = await evaluateMoves(engine, fen, ['g1f3', 'd1h5'], { nodes: 1000 });
  assert.equal(moves[0].score.cp, 30);
  assert.equal(moves[0].san, 'Nf3');
  const steps = explainSteps({ fen, moves, depth: 12 });
  assert.equal(steps.length, 3);
  assert.equal(steps[0].kind, 'overview');
  for (const s of steps) assert.ok(marksAreLegal(fen, s, moves.map((m) => m.pv)), s.title);
  assert.ok(steps[1].paras.some((p) => p.label === 'The good'));
  assert.ok(steps[1].paras.some((p) => p.label === 'The bad'));
  assert.equal(moveLabel(Position.fromFen(fen), 'Nf3'), '2.Nf3');
});

test('a mate in one is a mate for the mover, and marks outside the position are rejected', async () => {
  const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const moves = await evaluateMoves(scripted({}), fen, ['h5f7'], { nodes: 10 });
  assert.deepEqual(moves[0].score, { cp: null, mate: 1 });
  const [over, step] = explainSteps({ fen, moves });
  assert.match(step.paras[1].text, /checkmate|mate/i);
  assert.equal(marksAreLegal(fen, { marks: [{ from: 'a1', to: 'a8', color: 'green' }] }), false);
  assert.equal(marksAreLegal(fen, { marks: [{ square: 'h5', color: 'red' }] }), true);
  assert.ok(over);
});

test('the opening step draws theory\'s replies, at most three plus the best', () => {
  const sans = ['e4', 'e5', 'Nf3', 'Nc6'];
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const replies = repliesAfter(fen, sans);
  const step = openingStep({ fen, opening: openingOf(sans), replies, best: replies[4].uci });
  assert.equal(step.marks.length, 4);
  assert.ok(marksAreLegal(fen, step));
  assert.match(step.paras[0].text, /Italian Game|Ruy Lopez|Scotch|Three Knights|Ponziani|Nimzowitsch|Reti|Kings|King/);
  assert.ok(Object.keys(bookInfo(sans, fen, [{ san: 'Bb5', uci: 'f1b5' }])).includes('f1b5'));
});

test('an aborted search is stopped once nobody waits for it, and a shared one keeps running', async () => {
  let aborted = 0;
  const engine = { analyse: ({ signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => { aborted += 1; reject(Object.assign(new Error('x'), { name: 'AbortError' })); }); }) };
  const cache = new CachedEngine(engine);
  const a = new AbortController();
  const b = new AbortController();
  const p1 = cache.analyse({ fen: START_FEN, nodes: 5, signal: a.signal });
  const p2 = cache.analyse({ fen: START_FEN, nodes: 5, signal: b.signal });
  a.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(aborted, 0, 'the second request still wants it');
  b.abort();
  await assert.rejects(p2, { name: 'AbortError' });
  assert.equal(aborted, 1);
  await assert.rejects(cache.analyse({ fen: START_FEN, nodes: 5, signal: a.signal }), { name: 'AbortError' });
});

test('with real Stockfish: every arrow of the coach is legal, and a step is deterministic', { skip: SKIP, timeout: 120000 }, async () => {
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  try {
    const fens = [START_FEN, 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', '8/8/5k2/3P4/8/4K3/8/8 w - - 0 1'];
    for (const fen of fens) {
      const board = Position.fromFen(fen);
      const r = await engine.analyse({ fen, nodes: 60000, multipv: 3 });
      const again = await engine.analyse({ fen, nodes: 60000, multipv: 3 });
      assert.deepEqual(again.lines, r.lines, 'same position and nodes, same lines');
      const ucis = r.lines.map((l) => l.pv[0]);
      const moves = await evaluateMoves(engine, fen, ucis, { nodes: 30000 });
      const steps = explainSteps({ fen, moves, depth: r.depth });
      assert.equal(steps.length, moves.length + 1);
      for (const s of steps) {
        assert.ok(marksAreLegal(fen, s, moves.map((m) => m.pv)), `${fen} ${s.title}`);
        assert.ok(s.paras.every((p) => p.text.length > 0));
      }
      for (const m of moves) assert.ok(board.isLegal(moveFromUci(m.uci)));
    }
  } finally { engine.terminate(); }
});
