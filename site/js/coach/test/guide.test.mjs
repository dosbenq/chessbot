// "Guide me" says only what the board and the engine's line prove (#332).
//   node --test site/js/coach/test/guide.test.mjs
// The engine's views are written out by hand here, so each test pins down what is said for a given line
// and score, and that nothing is said without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  thinkStep, planStep, moveStep, stepAt, threatOf, stopsThreat, bestFacts, loosePieces, chasedPieces,
  shortOfSquares, undeveloped, kingFacts, valueFor, severalGood,
} from '../guide.js';
import { Position, parseSquare, moveFromUci } from '../../gaps/board.js';
import { passFen } from '../../analysis/helpers.js';

const texts = (step) => step.items.map((i) => i.text);
const cp = (n) => ({ cp: n, mate: null });

// 1.e4 e5 2.Qh5 Nc6 3.Bc4: Black to move, and White threatens Qxf7#.
const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
const scholarView = { lines: [{ ucis: ['g7g6', 'h5f3', 'g8f6'], score: cp(-20) }, { ucis: ['d8e7'], score: cp(-30) }] };
const scholarThreat = { lines: [{ ucis: ['h5f7'], score: { cp: null, mate: 1 } }] };

test('a threat is named only when the pass search makes it real, and its arrow is a legal move of the pass position', () => {
  const step = thinkStep({ fen: SCHOLAR, view: scholarView, threat: scholarThreat });
  assert.equal(texts(step)[0], 'White threatens Qxf7#, checkmate.');
  assert.deepEqual(step.items[0].marks, [{ from: 'h5', to: 'f7', color: 'red' }]);
  assert.ok(Position.fromFen(passFen(SCHOLAR)).isLegal(moveFromUci('h5f7')));
  assert.equal(step.mood, 'warn');
  // A pass that gains little is no threat: nothing is said about it.
  const quiet = thinkStep({ fen: SCHOLAR, view: scholarView, threat: { lines: [{ ucis: ['h5f7'], score: cp(60) }] } });
  assert.ok(!texts(quiet).some((t) => /threat/.test(t)));
  // Without the engine there is no threat to name.
  assert.ok(!texts(thinkStep({ fen: SCHOLAR })).some((t) => /threat/.test(t)));
  // A threat move that is not legal in the pass position is never named.
  assert.equal(threatOf(SCHOLAR, scholarView, { lines: [{ ucis: ['h5h8'], score: { cp: null, mate: 1 } }] }), null);
});

test('the threat says what the capture wins, counted on the board', () => {
  // White to move; the queen on c2 is attacked by the knight on d4 and has no defender.
  const fen = '4k3/8/8/8/3n4/8/2Q5/4K3 w - - 0 1';
  const t = threatOf(fen, { lines: [{ ucis: ['c2d1'], score: cp(900) }] }, { lines: [{ ucis: ['d4c2'], score: cp(-300) }] });
  assert.equal(t.text, 'Black threatens Nxc2+, winning the queen on c2.');
  assert.equal(t.gain, 9);
});

test('the plan says the engine move stops a threat only when the board shows it', () => {
  const t = threatOf(SCHOLAR, scholarView, scholarThreat);
  assert.equal(stopsThreat(SCHOLAR, 'g7g6', t), true); // g6 blocks the queen's way to f7
  assert.equal(stopsThreat(SCHOLAR, 'd8e7', t), true); // Qe7 guards f7: Qxf7 is no longer mate
  assert.equal(stopsThreat(SCHOLAR, 'a7a6', t), false);
  const plan = planStep({ fen: SCHOLAR, view: scholarView, threat: scholarThreat });
  assert.equal(texts(plan)[0], 'First, the threat: the engine\'s move stops Qxf7#.');
  assert.equal(texts(plan)[1], 'Push the pawn on g7 to g6.');
});

// Nc7+ forks the king and the rook on a8.
const FORK = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1';
const forkView = { lines: [{ ucis: ['d5c7', 'e8d7', 'c7a8'], score: cp(520) }] };

test('a fork and the material are said only when the line takes what the fork names and the score agrees', () => {
  const facts = bestFacts(FORK, forkView).map((f) => f.kind);
  assert.ok(facts.includes('fork'));
  assert.ok(facts.includes('wins_material'));
  const plan = planStep({ fen: FORK, view: forkView });
  assert.equal(texts(plan)[0], 'Your knight can attack a8 and e8 at once, from c7.');
  assert.equal(texts(plan)[1], 'The engine\'s line wins 5 pawns of material.');
  const think = thinkStep({ fen: FORK, view: forkView });
  assert.ok(texts(think).includes('There is material to win: the engine\'s line wins 5 pawns.'));
  // The same line with no score proves nothing: no fork, no material, only where the piece goes.
  const bare = { lines: [{ ucis: ['d5c7', 'e8d7', 'c7a8'], score: null }] };
  assert.deepEqual(bestFacts(FORK, bare).map((f) => f.kind).filter((k) => ['fork', 'wins_material'].includes(k)), []);
  assert.deepEqual(texts(planStep({ fen: FORK, view: bare })), ['Your knight on d5 wants c7.']);
  // A score that does not back the material (the engine sees the rook won back) says nothing about it either.
  const doubtful = { lines: [{ ucis: ['d5c7', 'e8d7', 'c7a8'], score: cp(-100) }] };
  assert.ok(!texts(planStep({ fen: FORK, view: doubtful })).some((t) => /material|fork|attack/.test(t)));
});

test('level 3 gives the move with a legal arrow, why, and the line to play', () => {
  const step = moveStep({ fen: FORK, view: forkView });
  assert.equal(step.san, 'Nc7+');
  assert.equal(step.uci, 'd5c7');
  assert.deepEqual(step.marks, [{ from: 'd5', to: 'c7', color: 'green' }]);
  assert.equal(texts(step)[0], 'Nc7+ wins a rook, with check.');
  assert.equal(texts(step)[1], 'The engine rates the line +5.2: White is winning.');
  assert.deepEqual(step.numbered.map((n) => n.label), ['1.Nc7+', 'Kd7', '2.Nxa8']);
  assert.deepEqual(step.line.map((s) => s.uci), ['d5c7', 'e8d7', 'c7a8']);
  assert.ok(step.line.every((s) => typeof s.fen === 'string'));
  // An illegal engine line is not shown.
  assert.match(texts(moveStep({ fen: FORK, view: { lines: [{ ucis: ['a1a8'], score: cp(0) }] } }))[0], /needs the engine/);
  assert.match(texts(moveStep({ fen: FORK }))[0], /needs the engine/);
});

test('levels come in order: think, plan, move', () => {
  assert.equal(stepAt(1, { fen: FORK, view: forkView }).level, 1);
  assert.equal(stepAt(2, { fen: FORK, view: forkView }).level, 2);
  assert.equal(stepAt(3, { fen: FORK, view: forkView }).level, 3);
});

test('board facts: loose pieces, pieces chased by cheaper ones, cramped pieces, pieces at home, the king', () => {
  // White's bishop on g5 is attacked by the pawn on h6; the knight on a4 is loose.
  const fen = 'rnbqkb1r/pppppp2/5n1p/6B1/N7/8/PPPPPPPP/R2QKBNR w KQkq - 0 4';
  const b = Position.fromFen(fen);
  assert.deepEqual(chasedPieces(b, true).map((c) => [c.sq, c.type, c.byType]), [[parseSquare('g5'), 3, 1]]);
  assert.ok(loosePieces(b, true).some((l) => l.sq === parseSquare('g5') && l.attacked));
  assert.ok(loosePieces(b, true).some((l) => l.sq === parseSquare('a4') && !l.attacked));
  const step = thinkStep({ fen });
  assert.equal(texts(step)[0], 'Your bishop on g5 is attacked by a pawn.');
  assert.ok(texts(step).includes('Loose: nothing defends the knight on a4.'));
  // The rooks on their home squares are not called loose.
  assert.ok(!texts(step).some((t) => /rook on (a1|h8|a8)/.test(t)));
  // No evaluation sentence without the engine.
  assert.ok(!texts(step).some((t) => /engine/.test(t)));

  const atHome = Position.fromFen('4k3/8/8/8/8/1p6/pP6/N3K3 w - - 0 1');
  assert.deepEqual(shortOfSquares(atHome), []); // a knight on its home rank is "at home", not cramped

  const home = Position.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 12');
  assert.equal(undeveloped(home, true).length, 4);
  assert.ok(texts(thinkStep({ fen: home.fen() })).includes('Still on their starting squares: Nb1, Bc1, Bf1 and Ng1.'));

  const k = kingFacts(Position.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 10'), true);
  assert.equal(k.centre, true);
  assert.equal(k.canCastle, true);
});

test('a piece with one square to go to is named', () => {
  // The knight on a8: c7 is blocked by its own pawn, so b6 is its only square.
  const fen = 'N3k3/2P5/8/8/8/8/8/4K3 w - - 0 1';
  const s = shortOfSquares(Position.fromFen(fen));
  assert.deepEqual(s.map((x) => [x.sq, x.moves]), [[parseSquare('a8'), 1]]);
  assert.ok(texts(thinkStep({ fen })).includes('Your knight on a8 has only one square to go to.'));
});

test('several moves of about the same value are said to be so', () => {
  assert.equal(severalGood(SCHOLAR, scholarView), true);
  assert.equal(severalGood(FORK, forkView), false);
  assert.ok(texts(planStep({ fen: SCHOLAR, view: scholarView })).some((t) => /Other moves are about as good/.test(t)));
});

test('values follow the side: a mate is worth more the sooner it comes', () => {
  assert.equal(valueFor(cp(120), true), 120);
  assert.equal(valueFor(cp(120), false), -120);
  assert.equal(valueFor(cp(5000), true), 1000);
  assert.ok(valueFor({ cp: null, mate: 2 }, true) > valueFor({ cp: null, mate: 5 }, true));
  assert.equal(valueFor({ winner: 'black' }, false), 10000);
  assert.equal(valueFor(null, true), null);
});

test('a finished game has nothing to guide', () => {
  const mate = '4k3/4Q3/4K3/8/8/8/8/8 b - - 0 1';
  assert.equal(thinkStep({ fen: mate }).title, 'The game is over');
  assert.match(texts(planStep({ fen: mate }))[0], /no move/);
});

test('one legal move: the plan says so and nothing more', () => {
  const fen = '7k/5Q2/8/8/8/p7/8/7K b - - 0 1'; // the king has no square; the pawn has one push
  assert.equal(Position.fromFen(fen).legalMoves.length, 1);
  assert.deepEqual(texts(planStep({ fen, view: { lines: [{ ucis: ['a3a2'], score: cp(-900) }] } })), ['There is only one legal move: the pawn on a3 has to move.']);
});
