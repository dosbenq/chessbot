// Tests for Pip (#341): the pure parts of the character (its moods, how long it talks, where its arm
// points), what it points at while it speaks (pointing.js), and its answers about a piece (pieceinfo.js).
// Every claim about a piece is checked again here against the board, independently of the words.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOODS, moodOf, talkMs, armAngle, REST, gazeOf } from '../character.js';
import { marksFor, moveOfSan, MAX_MARKS, focusSquare, squareSpot, orientationOf } from '../pointing.js';
import { pieceFacts, destinations, times, odds } from '../pieceinfo.js';
import { Position, parseSquare, squareName, moveUci } from '../../gaps/board.js';

const ITALIAN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

test('moods: five of its own, and the older coach\'s four map onto them', () => {
  assert.deepEqual([...MOODS], ['neutral', 'thinking', 'pleased', 'concerned', 'surprised']);
  assert.equal(moodOf('talk'), 'neutral');
  assert.equal(moodOf('ask'), 'thinking');
  assert.equal(moodOf('warn'), 'concerned');
  assert.equal(moodOf('cheer'), 'pleased');
  assert.equal(moodOf('surprised'), 'surprised');
  assert.equal(moodOf('nonsense'), 'neutral');
});

test('talking lasts about as long as the sentence, within bounds', () => {
  assert.equal(talkMs(''), 600);
  assert.equal(talkMs('x'.repeat(20)), 1400);
  assert.equal(talkMs('x'.repeat(500)), 2800);
});

test('the arm points: left is 0, up positive, down negative, clamped', () => {
  assert.equal(armAngle(100, 100, 0, 100), 0);
  assert.equal(armAngle(100, 100, 100, 0), 90);
  assert.equal(armAngle(100, 100, 100, 200), -90);
  assert.equal(armAngle(100, 100, 0, 200), -45);
  assert.equal(Math.abs(armAngle(100, 100, 300, 100)), 110, 'a target to the right is as far round as the arm goes');
  assert.equal(armAngle(100, 100, 100, 100), REST);
});

test('pointing: a named move is an arrow only where it is legal; a square is a ring', () => {
  const marks = marksFor(ITALIAN, '3.Bc4 develops the bishop and eyes f7.', { tone: 'good' });
  assert.deepEqual(marks, [{ from: 'f1', to: 'c4', color: 'green' }, { square: 'f7', color: 'green' }]);
  assert.deepEqual(marksFor(ITALIAN, 'Qxf7# is not possible here.'), [], 'an illegal move draws nothing');
  // A move further along the line is found in the position where it is legal.
  const line = ['f1c4', 'f8c5', 'c2c3'];
  const m = marksFor(ITALIAN, 'After 3.Bc4 Bc5 4.c3 White wants d4.', { line, tone: 'bad' });
  assert.deepEqual(m.slice(0, 3).map((x) => `${x.from}${x.to}`), ['f1c4', 'f8c5', 'c2c3']);
  assert.ok(m.every((x) => x.color === 'red'));
  assert.ok(marksFor(ITALIAN, 'a2 b2 c2 d2 e2 f2 g2 h2.').length <= MAX_MARKS);
  assert.equal(moveOfSan(Position.fromFen(ITALIAN), 'O-O'), null, 'castling is not legal yet');
  assert.equal(moveUci(moveOfSan(Position.fromFen(ITALIAN), 'Bc4+')), 'f1c4', 'check marks are ignored');
});

test('pieceinfo: the knight on f3, every number counted again on the board', () => {
  const facts = pieceFacts(ITALIAN, 'f3');
  assert.equal(facts.title, 'Your knight on f3');
  const [attacks, defends, goes, safety] = facts.sentences;
  assert.equal(attacks.text, 'Your knight on f3 attacks the pawn on e5.');
  assert.equal(defends.text, 'It defends the pawn on d2 and the pawn on h2.');
  const board = Position.fromFen(ITALIAN);
  const reach = board.attacks(parseSquare('f3')).map(squareName);
  for (const word of ['e5', 'd2', 'h2']) assert.ok(reach.includes(word), `${word} is in the knight's reach`);
  const to = destinations(board, parseSquare('f3')).map(squareName);
  assert.equal(goes.text, `From here it can go to ${to.length} squares: ${to.join(', ')}.`);
  assert.deepEqual(to.sort(), ['d4', 'e5', 'g1', 'g5', 'h4']);
  assert.equal(safety.text, 'Nothing attacks it, and it is defended twice.');
  assert.equal(board.attackers(true, parseSquare('f3')).length, 2);
  // Every arrow starts or ends on the piece; every ring is a square the sentence names or the piece itself.
  for (const s of facts.sentences) for (const m of s.marks) if (m.from) assert.ok(m.from === 'f3' || m.to === 'f3');
});

test('pieceinfo: the other side\'s piece, a pinned piece, an empty square', () => {
  const e5 = pieceFacts(ITALIAN, 'e5');
  assert.equal(e5.title, 'Black\u2019s pawn on e5');
  assert.equal(e5.sentences.at(-1).text, `It is ${odds(1, 1)}.`);
  assert.equal(e5.sentences.at(-1).text, 'It is attacked once and defended once.');
  // 1.e4 e5 2.d4 Bb4+ 3.Nc3: the knight is pinned to its king.
  const pin = 'rnbqk1nr/pppp1ppp/8/4p3/1b1PP3/2N5/PPP2PPP/R1BQKBNR w KQkq - 1 4';
  const c3 = pieceFacts(pin, 'c3');
  assert.equal(c3.sentences.find((s) => /go/.test(s.text)).text, 'It has nowhere to go from here.', 'a pinned knight has no legal move');
  assert.equal(pieceFacts(ITALIAN, 'e4').sentences.at(-1).text, 'Nothing attacks it, and nothing defends it.');
  assert.equal(pieceFacts(ITALIAN, 'd4'), null);
  assert.equal(times(2), 'twice');
  assert.equal(odds(2, 0), 'attacked twice and not defended');
});

test('Pip points at the square a sentence is about, on either side of the board (#345 review)', () => {
  assert.equal(focusSquare([{ from: 'h5', to: 'f7', color: 'red' }, { square: 'e5', color: 'blue' }]), 'f7');
  assert.equal(focusSquare([{ square: 'e5', color: 'blue' }]), 'e5');
  assert.equal(focusSquare([]), null);
  // A board 800 px wide at (100, 50). Its pieces keep their square as `_sq`, placed where the board draws them.
  const piece = (sq, col) => ({ _sq: sq, classList: { contains: () => false }, getBoundingClientRect: () => ({ left: 100 + col * 100, width: 100, top: 50, height: 100 }) });
  const board = (pieces) => ({ isConnected: true, children: pieces, getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 800 }) });
  const white = board([piece('a8', 0)]);
  const black = board([piece('a8', 7)]);
  assert.equal(orientationOf(white), 'white');
  assert.equal(orientationOf(black), 'black');
  assert.deepEqual(squareSpot(white, 'f7')(), { x: 650, y: 200 });
  assert.deepEqual(squareSpot(black, 'f7')(), { x: 350, y: 700 });
  assert.deepEqual(squareSpot(white, 'a1', 'black')(), { x: 850, y: 100 });
  assert.equal(squareSpot(white, null), null);
  // From a shoulder right of the board, f7 (up and to the left) is pointed at upward, a1 downward.
  assert.ok(armAngle(1000, 400, 650, 200) > 0);
  assert.ok(armAngle(1000, 400, 150, 850) < 0);
  // The eyes look the same way, the head leans toward it, within bounds.
  const g = gazeOf(1000, 400, 650, 200);
  assert.ok(g.x < 0 && g.y < 0 && g.lean < 0 && g.lean >= -6);
  assert.deepEqual(gazeOf(10, 10, 10, 10), { x: 0, y: 0, lean: 0 });
});
