// The idea of a move and the threat in a position, each proved on the board (ideas.js, #345 review).
//   node --test site/js/analysis/test/ideas.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matesInOne, mateThreat, positionThreats, moveIdeas } from '../ideas.js';
import { explainSteps, candidate } from '../explain.js';
import { scriptOf } from '../scripts.js';
import { Position, moveFromUci, moveUci } from '../../gaps/board.js';

const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
const ideas = (fen, uci) => moveIdeas(Position.fromFen(fen), moveFromUci(uci)).map((i) => i.text);

test('mate in one: found move by move, and a threat is the other side\'s mate if it were its turn', () => {
  assert.deepEqual(matesInOne(Position.fromFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1')).map(moveUci), ['a1a8']);
  assert.deepEqual(mateThreat(Position.fromFen(SCHOLAR)).map((t) => t.san), ['Qxf7#']);
  assert.deepEqual(mateThreat(Position.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')), []);
  // In check there is no "threat": the side to move must answer the check.
  assert.deepEqual(mateThreat(Position.fromFen('rnb1kbnr/pppp1ppp/8/4p3/5PPq/8/PPPPP2P/RNBQKBNR w KQkq - 1 3')), []);
});

test('the position says the mate threat first, with a red arrow of the threatened move', () => {
  const [t] = positionThreats(Position.fromFen(SCHOLAR));
  assert.equal(t.text, 'White threatens Qxf7#, mate in one.');
  assert.deepEqual(t.marks, [{ from: 'h5', to: 'f7', color: 'red', threat: true }]);
  const [own] = positionThreats(Position.fromFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'));
  assert.equal(own.text, 'White can mate at once: Ra8#.');
  const b = Position.fromFen('6k1/5ppp/8/8/8/8/1q3PPP/6K1 b - - 0 1');
  assert.match(positionThreats(b)[0].text, /^Black can mate at once: \.\.\.Q[abc]1#\.$/);
  for (const m of matesInOne(b)) assert.ok(b.pushed(m).isCheckmate());
});

test('a move\'s idea: it stops the mate only when no mate in one is left', () => {
  assert.deepEqual(ideas(SCHOLAR, 'g7g6'), ['It stops Qxf7#, the mate White threatened.', 'It threatens to win the queen on h5.']);
  assert.deepEqual(ideas(SCHOLAR, 'd8e7'), ['It stops Qxf7#, the mate White threatened.']);
  // 3...Nf6?? does not stop it: nothing is claimed.
  assert.deepEqual(ideas(SCHOLAR, 'g8f6'), []);
  // 3...a6 neither.
  assert.deepEqual(ideas(SCHOLAR, 'a7a6'), []);
});

test('a move\'s idea: it threatens mate, or a piece it wins by exchange, never a defended trade', () => {
  // 3.Qh5 after 1.e4 e5 2.Bc4 Nc6: threatens Qxf7#.
  assert.deepEqual(ideas('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3', 'd1h5'), ['It threatens Qxf7#, mate in one.']);
  // 2.Nf3 hits the undefended pawn on e5.
  assert.deepEqual(ideas('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'g1f3'), ['It threatens to win the pawn on e5.']);
  // 3.Bb5 attacks the knight on c6, but Bxc6 dxc6 is a trade: no threat is claimed.
  assert.deepEqual(ideas('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'f1b5'), []);
  // A check is not called a threat.
  assert.deepEqual(ideas('rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3', 'f1b5'), []);
});

test('Pip says the threat and the idea up front, before the numbers; the first board fact when there is no idea', () => {
  const b = Position.fromFen(SCHOLAR);
  const moves = [candidate(b, 'g7g6', { score: 20, mate: null, pv: ['h5f3', 'g8f6'] }), candidate(b, 'd8e7', { score: 30, mate: null, pv: ['b1c3'] })];
  const [overview, g6] = explainSteps({ fen: SCHOLAR, moves, depth: 18 }).map(scriptOf);
  assert.equal(overview.lines[0].text, 'White threatens Qxf7#, mate in one.');
  assert.equal(overview.lines[0].tone, 'bad');
  assert.ok(overview.lines[0].marks.some((m) => m.from === 'h5' && m.to === 'f7' && m.color === 'red'));
  assert.equal(g6.lines[1].text, 'It stops Qxf7#, the mate White threatened.');
  assert.equal(g6.lines[1].tone, 'good');
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  const bc4 = explainSteps({ fen, moves: [candidate(Position.fromFen(fen), 'f1c4', { score: -20, mate: null, pv: ['b8c6'] })], depth: 18 }).map(scriptOf)[1];
  assert.equal(bc4.lines[1].text, 'It develops the bishop to c4.');
  assert.ok(![...bc4.lines.slice(2), ...bc4.deeper].some((s) => s.text === 'It develops the bishop to c4.'), 'said once');
  assert.ok(!bc4.deeper.some((s) => /^No board fact stands out/.test(s.text)), 'never "no fact" after saying one');
});
