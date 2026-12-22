// Why a move is right or wrong, in words and never in scores (#405).
//   node --test site/js/replay/test/why.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whyGood, whyWrong, plainReason } from '../why.js';
import { moveComment } from '../../coach/comment.js';
import { stepAt } from '../../coach/guide.js';

const cp = (n) => ({ cp: n, mate: null });
/** An evaluation in a sentence: "+1.2", "-0.4", "0.0", "M3", "expected score". */
const NUMBER = /[+-]\d|\b\d+\.\d\b|\bM\d|expected score|engine rates|points/;

test('a good move is explained by what it does', () => {
  assert.equal(whyGood({ fen: '4k3/8/8/3q4/8/8/8/3QK3 w - - 0 1', line: ['d1d5'], ev: cp(900) }), 'Qxd5 wins a queen.');
  assert.equal(whyGood({ fen: 'r2q1rk1/ppp2ppp/5n2/1B2p3/P3P1b1/2B2n2/1PP2PPP/R2Q1RK1 w - - 0 12', line: ['g2f3', 'd8d1', 'f1d1', 'g4f3'], ev: cp(-43) }), 'gxf3 takes the knight on f3 and wins back material.');
  assert.equal(whyGood({ fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', line: ['a1a8'], ev: { cp: null, mate: 1 } }), 'Ra8# is checkmate.');
  assert.equal(whyGood({ fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', line: ['a1a7'], ev: { cp: null, mate: 4 } }), 'Ra7 forces mate in 4.');
  assert.equal(whyGood({ fen: 'r5k1/pp5p/3B1p2/8/1Ppn3P/8/P1P2P2/R5K1 w - - 3 27', line: ['d6c5', 'a8d8'], ev: cp(-20) }), 'Bc5 attacks the knight on d4.');
  assert.equal(whyGood({ fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', line: [] }), '');
});

test('a quiet move is explained by what follows, a capture is never called quiet', () => {
  assert.equal(whyGood({ fen: 'r1r3k1/pp5p/5p2/5R2/2p1nB1P/8/PPP2P2/R5K1 b - - 2 23', line: ['g8f7', 'g1g2', 'c8c5'], ev: cp(-90) }),
    'Kf7 is a quiet move. The point is in what follows: 23...Kf7 24.Kg2 Rc5.');
  const text = whyGood({ fen: 'r2q1rk1/ppp2ppp/5n2/3pp3/Bb1nP1b1/2NP1N2/PPPB1PPP/R2Q1RK1 b - - 7 9', line: ['d4f3', 'g2f3', 'g4h3', 'd2g5', 'h7h6'], ev: cp(400) });
  assert.match(text, /^Nxf3\+ (takes the knight on f3|wins)/);
  assert.doesNotMatch(text, /quiet/);
});

const FEN = 'r1bqk2r/ppp2ppp/2n2n2/3pp3/1bB1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 0 6';
const BEST = ['e4d5', 'f6d5', 'c4d5', 'd8d5'];
test('a wrong move is explained by what it allows', () => {
  assert.equal(whyWrong({ fen: FEN, uci: 'f3e5', line: ['f3e5', 'c6e5', 'e4d5', 'e8g8'], ev: cp(-560), bestLine: BEST, evBest: cp(15) }), 'This gives up a knight for a pawn: ...Nxe5 takes back.');
  assert.match(whyWrong({ fen: FEN, uci: 'h2h3', line: ['h2h3', 'd5c4', 'e1g1', 'c4d3', 'c2d3'], ev: cp(-618), bestLine: BEST, evBest: cp(15) }), /bishop on c4.*\.\.\.dxc4 wins it/);
  assert.equal(whyWrong({ fen: '6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1', uci: 'g1h1', line: ['g1h1', 'g8f8'], ev: { cp: null, mate: -2 }, evBest: cp(0) }), 'This allows mate in 2, starting with ...Kf8.');
});

test('a trade is called a trade', () => {
  assert.match(whyWrong({
    fen: 'r4rk1/pp1B1ppp/8/2p1B3/4n3/5b2/PPP2P1P/R3R1K1 b - - 1 16', uci: 'e4f6', line: ['e4f6', 'e5f6', 'g7f6', 'e1e3', 'f3d5'], ev: cp(50), bestLine: ['a8d8', 'd7b5'], evBest: cp(171),
  }), /^This allows a trade: Bxf6 takes the knight, and \.\.\.gxf6 takes the bishop back\./);
});

test('the line after a wrong try stops before it shows the better move', () => {
  const text = whyWrong({ fen: FEN, uci: 'c4d5', line: ['c4d5', 'e8g8', 'e4d5', 'b4c3'], ev: cp(-63), bestLine: BEST, evBest: cp(15) });
  assert.ok(text);
  assert.doesNotMatch(text, /exd5/);
  assert.doesNotMatch(text, NUMBER);
});

test('a stored reason that is only a number is not shown', () => {
  assert.equal(plainReason('c4 on move 2 cost 0.19 of the expected score.'), '');
  assert.equal(plainReason('h4 missed a fork: 18. Bd6 g6 19. Bxf8 Rxf8 wins 2 pawns of material.'), 'h4 missed a fork: 18. Bd6 g6 19. Bxf8 Rxf8 wins 2 pawns of material.');
  assert.equal(plainReason(null), '');
});

test('with scores off the coach gives reasons and no evaluation, for every grade', () => {
  const line = (ucis, n) => ({ lines: [{ ucis, score: cp(n) }] });
  const before = line(BEST, 15);
  const words = (uci, after) => { const c = moveComment({ fen: FEN, uci, before, after, scores: false }); return [c.text, ...c.why].join(' '); };
  const all = [
    words('e4d5', line(['f6d5', 'c4d5'], 15)),
    words('e1g1', line(['d5c4', 'd3c4'], 5)),
    words('c4b5', line(['e8g8', 'e1g1', 'c8g4'], -120)),
    words('f3e5', line(['c6e5', 'e4d5', 'e8g8'], -560)),
  ];
  for (const t of all) assert.doesNotMatch(t, NUMBER);
  assert.match(all[0], /^exd5 is the best move here\. exd5 /);
  assert.match(all[3], /^Nxe5 is a blunder: it lets \.\.\.Nxe5 win the knight on e5\..*Better: exd5 /);
  assert.match(moveComment({ fen: FEN, uci: 'e4d5', before, after: line(['f6d5'], 15) }).why[0], /engine rates it/, 'the other pages keep the scores');
});

test('the coach leaves the score out of the move it shows when asked to', () => {
  const view = { fen: FEN, lines: [{ ucis: BEST, score: cp(15) }] };
  const says = (showEval) => stepAt(3, { fen: FEN, view, showEval }).items.map((i) => i.text).join(' ');
  assert.doesNotMatch(says(false), NUMBER);
  assert.match(says(true), /engine rates the line/);
});

test('found in review: what is left alone, uneven trades, kings, and the better move inside a quoted line', () => {
  const knight = 'r2q1rk1/ppp2ppp/5n2/1B2p3/P3P1b1/2B2n2/1PP2PPP/R2Q1RK1 w - - 0 12';
  assert.match(whyWrong({ fen: knight, uci: 'g1h1', line: ['g1h1', 'd8d1', 'a1d1', 'f3d4', 'f2f3'], ev: cp(-558), bestLine: ['g2f3', 'd8d1', 'f1d1', 'g4f3'], evBest: cp(-43) }), /knight on f3, which could be taken/);
  const uneven = whyWrong({ fen: '2kr4/5ppp/2p5/6B1/8/8/5PPP/6K1 w - - 0 1', uci: 'g5d8', line: ['g5d8', 'c8d8'], ev: cp(150), bestLine: ['g1f1'], evBest: cp(350) });
  assert.doesNotMatch(uneven, /only trades/);
  const gives = whyWrong({ fen: '6k1/5ppp/3p4/4p3/8/5N2/5PPP/6K1 w - - 0 1', uci: 'f3e5', line: ['f3e5', 'd6e5'], ev: cp(0), bestLine: ['g1f1'], evBest: cp(200) });
  assert.match(gives, /knight/);
  assert.doesNotMatch(gives, /only trades/);
  assert.doesNotMatch(whyGood({ fen: '7k/8/8/5p2/6r1/8/4K3/8 w - - 0 1', line: ['e2f3', 'h8g8'], ev: cp(-300) }), /attacks/);
  assert.doesNotMatch(whyGood({ fen: '6k1/5ppp/8/8/8/8/r4PPP/1R4K1 b - - 0 1', line: ['g8f8', 'b1b8', 'f8e7'], ev: { cp: null, mate: -3 }, best: false }), /every move/);
  const pinned = whyWrong({ fen: 'r2qk2r/ppp2ppp/2n2n2/1B1pp3/1b2P1b1/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 2 7', uci: 'a2a3', line: ['a2a3', 'b4c3', 'b2c3', 'd5e4', 'h2h3', 'e4f3', 'h3g4', 'f3g2'], ev: cp(-250), bestLine: ['h2h3', 'g4f3', 'd1f3'], evBest: cp(20) });
  assert.ok(pinned);
  assert.doesNotMatch(pinned, /h3/);
});

test('a piece that took one of the same worth is traded, not lost', () => {
  const fen = 'r2q1rk1/ppp2ppp/5n2/1B1pp3/Pb1nP1b1/2NP1N2/1PPB1PPP/R2Q1RK1 b - - 0 9';
  const text = whyWrong({ fen, uci: 'b4c3', line: ['b4c3', 'b2c3', 'd4f3', 'g2f3', 'g4h3'], ev: cp(405), bestLine: ['c7c6', 'b5c4', 'd5c4'], evBest: cp(648) });
  assert.equal(text, 'This only trades: bxc3 takes back. Black comes out of it worse.');
});
