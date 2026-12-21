// Node tests for the pure logic of the play page: node --test site/js/play/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import {
  nodesForRating, scoreOf, toMine, parseParams, formatScore, standing, judge, endNote,
  describeEnd, resultScore, parseUci, toUci, gameOver, playerMoves, SAMPLE_FEN, SCORE_CAP,
  MIN_NODES, MAX_NODES, legalFen, DEFAULT_MOVES, goalFor, NODE_TABLE, pairMoves, ownMistake,
} from '../logic.js';
import { storedResults } from '../../plan/test/fixture.mjs';

test('node budget rises with rating, never decreases, and has a default', () => {
  let last = 0;
  for (let r = 400; r <= 2800; r += 50) {
    const n = nodesForRating(r);
    assert.ok(n >= last, `rating ${r}`);
    last = n;
  }
  assert.equal(nodesForRating(500), 100);
  assert.equal(nodesForRating(1500), 3000);
  assert.equal(nodesForRating(2600), 250000);
  assert.equal(nodesForRating(NaN), nodesForRating(1500));
  assert.equal(nodesForRating(undefined), 3000);
  for (const [, n] of NODE_TABLE) assert.ok(n >= MIN_NODES && n <= MAX_NODES);
});

test('engine scores: clamped, mate becomes the cap, flipped for the other side', () => {
  assert.equal(scoreOf({ score: 35, mate: null }), 35);
  assert.equal(scoreOf({ score: 9000, mate: null }), SCORE_CAP);
  assert.equal(scoreOf({ score: null, mate: 3 }), SCORE_CAP);
  assert.equal(scoreOf({ score: null, mate: -2 }), -SCORE_CAP);
  assert.equal(toMine(120, 'white', 'white'), 120);
  assert.equal(toMine(120, 'black', 'white'), -120);
});

test('parameters: defaults, side from the FEN, ignored values explained', () => {
  const d = parseParams('');
  assert.equal(d.fen, SAMPLE_FEN);
  assert.ok(d.sample);
  assert.equal(d.goal, 'keep');
  assert.equal(d.moves, DEFAULT_MOVES);
  assert.equal(d.nodes, 3000);
  assert.equal(d.before, null);

  const black = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
  const p = parseParams(`?fen=${encodeURIComponent(black)}&goal=hold&rating=1100&before=-80&moves=8`);
  assert.equal(p.fen, black);
  assert.equal(p.side, 'black');
  assert.equal(p.goal, 'hold');
  assert.equal(p.nodes, 600);
  assert.equal(p.before, -80);
  assert.equal(p.moves, 8);
  assert.equal(p.sample, false);

  // plus signs for spaces, as a hand-written link would have
  const plus = parseParams(`?fen=${black.replace(/ /g, '+')}`);
  assert.equal(plus.fen, black);

  const forced = parseParams(`?side=white&fen=${encodeURIComponent(black)}`);
  assert.equal(forced.side, 'white');

  const bad = parseParams('?fen=nonsense&goal=win-it&nodes=5&rating=abc&before=999999');
  assert.equal(bad.fen, SAMPLE_FEN);
  assert.equal(bad.goal, 'keep');
  assert.equal(bad.nodes, 3000);
  assert.equal(bad.notes.length, 2);
  assert.equal(parseParams('?before=999999').before, SCORE_CAP);
  assert.equal(parseParams('?nodes=20000').nodes, 20000);
  assert.equal(parseParams('?nodes=20000').nodesFromLink, true);
  assert.equal(goalFor('try'), 'try');
  assert.equal(goalFor('__proto__'), 'keep');
});

test('score format: one decimal, real minus, no negative zero', () => {
  assert.equal(formatScore(140), '+1.4');
  assert.equal(formatScore(-35), '\u22120.4');
  assert.equal(formatScore(0), '0.0');
  assert.equal(formatScore(-3), '0.0');
  assert.equal(formatScore(1000), '+10.0');
});

test('standing words cover the range in order', () => {
  assert.deepEqual([500, 200, 60, 0, -60, -200, -500].map(standing), [
    'winning', 'clearly better', 'slightly better', 'about equal', 'slightly worse', 'clearly worse', 'losing',
  ]);
});

test('judge: a 50 centipawn change is a change, less is not', () => {
  assert.equal(judge(150, 210).verdict, 'gained');
  assert.equal(judge(150, 100).verdict, 'lost');
  assert.equal(judge(150, 101).verdict, 'kept');
  assert.equal(judge(150, 199).verdict, 'kept');
  assert.equal(judge(-100, -100).delta, 0);
});

test('end note per goal and verdict', () => {
  const base = { over: null, mySide: 'white', plies: 20 };
  assert.equal(endNote({ ...base, goal: 'keep', before: 150, after: 140 }).headline, 'You kept it.');
  assert.equal(endNote({ ...base, goal: 'keep', before: 150, after: 300 }).headline, 'You pressed your advantage.');
  const lost = endNote({ ...base, goal: 'keep', before: 150, after: 0 });
  assert.equal(lost.headline, 'You let it slip.');
  assert.match(lost.body, /clearly better at the start and are now about equal/);
  assert.equal(endNote({ ...base, goal: 'hold', before: -200, after: -190 }).headline, 'You held on.');
  assert.equal(endNote({ ...base, goal: 'hold', before: -200, after: -50 }).headline, 'You came back.');
  assert.equal(endNote({ ...base, goal: 'hold', before: -200, after: -400 }).headline, 'You lost ground.');
  assert.equal(endNote({ ...base, goal: 'try', before: 150, after: 160 }).headline, 'You found a good plan.');
  assert.equal(endNote({ ...base, goal: 'try', before: 150, after: 0 }).headline, 'Not quite yet.');
  const mate = endNote({ ...base, goal: 'keep', before: 150, after: SCORE_CAP, over: { kind: 'checkmate', winner: 'white' } });
  assert.equal(mate.headline, 'You won.');
  assert.equal(endNote({ ...base, goal: 'keep', before: 150, after: -SCORE_CAP, over: { kind: 'checkmate', winner: 'black' } }).headline, 'You were mated.');
});

test('how games end', () => {
  assert.equal(describeEnd(null, 'white'), null);
  assert.equal(describeEnd({ kind: 'checkmate', winner: 'white' }, 'white'), 'Checkmate. You won.');
  assert.equal(describeEnd({ kind: 'checkmate', winner: 'black' }, 'white'), 'Checkmate. The bot won.');
  assert.equal(describeEnd({ kind: 'stalemate' }, 'white'), 'Stalemate. A draw.');
  assert.equal(resultScore({ kind: 'stalemate' }, 'white'), 0);
  assert.equal(resultScore({ kind: 'checkmate', winner: 'black' }, 'white'), -SCORE_CAP);
  assert.equal(resultScore({ kind: 'resigned', winner: 'black' }, 'white'), null);
  assert.equal(resultScore(null, 'white'), null);
});

test('UCI moves round trip, including promotion', () => {
  assert.deepEqual(parseUci('e2e4'), { from: 'e2', to: 'e4', promotion: undefined });
  assert.deepEqual(parseUci('e7e8q'), { from: 'e7', to: 'e8', promotion: 'q' });
  assert.equal(parseUci('0000'), null);
  assert.equal(parseUci('e2e9'), null);
  assert.equal(parseUci(''), null);
  assert.equal(toUci({ from: 'a7', to: 'a8', promotion: 'n' }), 'a7a8n');
  assert.equal(toUci({ from: 'a2', to: 'a3' }), 'a2a3');
});

test('game over: mate, stalemate, repetition, insufficient material, fifty moves', () => {
  const fool = new Chess();
  for (const m of ['f3', 'e5', 'g4', 'Qh4#']) fool.move(m);
  assert.deepEqual(gameOver(fool), { kind: 'checkmate', winner: 'black' });

  assert.deepEqual(gameOver(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), { kind: 'stalemate' });
  assert.deepEqual(gameOver(new Chess('8/8/8/4k3/8/3K4/8/8 w - - 0 1')), { kind: 'insufficient' });
  assert.deepEqual(gameOver(new Chess('8/8/8/4k3/8/3K4/8/7R w - - 100 80')), { kind: 'fifty' });
  assert.equal(gameOver(new Chess()), null);

  const rep = new Chess();
  for (const m of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) rep.move(m);
  assert.deepEqual(gameOver(rep), { kind: 'repetition' });
});

test('counting the player\'s own moves', () => {
  assert.equal(playerMoves(0, 'white', 'white'), 0);
  assert.equal(playerMoves(1, 'white', 'white'), 1);
  assert.equal(playerMoves(2, 'white', 'white'), 1);
  assert.equal(playerMoves(3, 'white', 'white'), 2);
  assert.equal(playerMoves(1, 'white', 'black'), 0);
  assert.equal(playerMoves(2, 'white', 'black'), 1);
  // black to move first in the start position, player is black
  assert.equal(playerMoves(1, 'black', 'black'), 1);
  assert.equal(playerMoves(2, 'black', 'black'), 1);
  assert.equal(playerMoves(1, 'black', 'white'), 0);
});

test('move list rows, including a game that starts with Black', () => {
  assert.deepEqual(pairMoves(['e4', 'e5', 'Nf3'], 'white', 1), [
    { n: 1, white: 'e4', black: 'e5' }, { n: 2, white: 'Nf3', black: null },
  ]);
  assert.deepEqual(pairMoves(['Nc6', 'd4', 'exd4'], 'black', 12), [
    { n: 12, white: null, black: 'Nc6' }, { n: 13, white: 'd4', black: 'exd4' },
  ]);
  assert.deepEqual(pairMoves([], 'white', 1), []);
});

test('draws and resignation have their own headline', () => {
  const base = { goal: 'keep', before: 150, after: 0, mySide: 'white', plies: 8 };
  assert.equal(endNote({ ...base, over: { kind: 'stalemate' } }).headline, 'A draw.');
  assert.equal(endNote({ ...base, over: { kind: 'resigned', winner: 'black' } }).headline, 'You resigned.');
});

test('a position that looks like a FEN but is not legal falls back to the sample', () => {
  const illegal = [
    '8/8/8/8/8/8/8/8 w - - 0 1', // no kings
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'.replace('PPPPPPPP/RNBQ', 'PPPPPPPP/PNBQ'), // no white king
    '4k3/4Q3/8/8/8/8/8/4K3 w - - 0 1', // side not to move (black) is in check
  ];
  assert.equal(legalFen(illegal[0]), false);
  assert.equal(legalFen(illegal[1]), false);
  assert.equal(legalFen(illegal[2]), false);
  for (const fen of [illegal[0], illegal[1], illegal[2]]) {
    const p = parseParams(`?fen=${encodeURIComponent(fen)}`);
    assert.equal(p.fen, SAMPLE_FEN);
    assert.equal(p.sample, true);
    assert.equal(p.notes.length, 1);
  }
  assert.equal(legalFen(SAMPLE_FEN), true);
});

test('no position in the link: the costliest stored mistake, as the position before it', () => {
  const results = storedResults();
  const worst = [...results.report.positions].sort((a, b) => b.record.drop - a.record.drop)[0];
  const p = parseParams('', { state: 'real', results });
  assert.equal(p.fen, worst.record.fen);
  assert.equal(p.side, worst.record.color);
  assert.equal(p.sample, false);
  assert.equal(p.goal, 'try');
  assert.match(p.notes[0], new RegExp(`^From your game against .+, move ${worst.record.move_number}: you played `));
  assert.ok(p.notes[0].includes(worst.record.san));
  assert.equal(parseParams('?goal=hold', { state: 'real', results }).goal, 'hold');
});

test('the sample is only for visitors without a stored mistake', () => {
  for (const stored of [null, { state: 'missing' }, () => ({ state: 'missing' })]) {
    const p = parseParams('', stored);
    assert.equal(p.fen, SAMPLE_FEN);
    assert.equal(p.sample, true);
    assert.deepEqual(p.notes, []);
  }
  const corrupt = parseParams('', { state: 'corrupt', why: 'not JSON' });
  assert.equal(corrupt.fen, SAMPLE_FEN);
  assert.match(corrupt.notes[0], /could not be read/);
  const none = storedResults();
  none.report.positions = [];
  assert.equal(ownMistake(none), null);
});

test('a link that carries a position never reads the stored results', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
  const stored = () => { throw new Error('read'); };
  const p = parseParams(`?fen=${encodeURIComponent(fen)}`, stored);
  assert.equal(p.fen, fen);
  assert.equal(p.goal, 'keep');
  assert.deepEqual(p.notes, []);
  assert.equal(parseParams('?fen=nonsense', stored).fen, SAMPLE_FEN);
});
