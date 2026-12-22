// Node checks for the exercise names (#360). No browser.
//
//   node --test site/js/plan/test/names.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE } from '../../report/sample.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { classifyMove } from '../../gaps/classify.js';
import { buildPath } from '../path.js';
import { planSteps } from '../steps.js';
import { lessonFor, goalLesson, opponentOf } from '../names.js';
import { LESSONS, GOAL_LESSONS } from '../copy.js';
import { storedResults } from './fixture.mjs';

const lost = (square, how, piece) => ({ kind: 'loses_material', side: 'played', square, how, piece, loss: 3 });

// Black's bishop on h5 is attacked by the pawn on g4; Bg6 keeps it, a6 loses it.
const FEN = 'rn1qkbnr/ppp1pppp/8/3p3b/6P1/5N1P/PPPPPP2/RNBQKB1R b KQkq - 0 4';
const record = (over) => ({ fen: FEN, move: 'a7a6', best: 'h5g6', best_line: ['h5g6', 'f3e5'], expected_before: 0.5, ...over });

test('a piece the engine line saves is named with its square, never where it goes', () => {
  const gap = { label: 'opening_trouble', facts: [{ kind: 'saves_piece', side: 'better', square: 'h5', piece: 'bishop', to: 'g6' }] };
  assert.equal(lessonFor(record(), gap), 'Save the bishop on h5');
  const ignored = { label: 'hung_piece', facts: [lost('h5', 'ignored_threat', 'bishop')] };
  assert.equal(lessonFor(record(), ignored), 'Save the bishop on h5');
});

test('a piece the engine line gives up is not called savable: the gap lesson is used', () => {
  const gap = { label: 'hung_piece', facts: [lost('h5', 'ignored_threat', 'bishop')] };
  assert.equal(lessonFor(record({ best: 'e7e6', best_line: ['e7e6', 'g4h5'] }), gap), LESSONS.hung_piece);
});

test('a moved piece is named without the square it moved to', () => {
  const gap = { label: 'hung_piece', facts: [lost('g4', 'moved_piece', 'bishop')] };
  assert.equal(lessonFor(record({ move: 'h5g4' }), gap), 'Keep your bishop this time');
});

test('a winning chance is named by its kind, never by the move or what it takes', () => {
  const wins = { kind: 'wins_material', side: 'better', gain: 3, takes: 'e5', taken: 'knight' };
  assert.equal(lessonFor(record(), { label: 'hung_piece', facts: [wins] }), 'Find how to win material');
  assert.equal(lessonFor(record(), { label: 'missed_tactic', facts: [wins, { kind: 'fork', side: 'better', square: 'c7' }] }), 'Find the fork');
});

test('no fact gives the gap lesson', () => {
  for (const [label, words] of Object.entries(LESSONS)) assert.equal(lessonFor(record(), { label, facts: [] }), words);
});

test('the name fits the classifier: the stored facts of a real record', () => {
  const gap = classifyMove({
    fen: FEN, move: 'a7a6', san: 'a6', best: 'h5g6', bestLine: ['h5g6'], replyLine: ['g4h5'], color: 'black', moveNumber: 4,
    before: { cp: 0 }, after: { cp: 300 }, expectedBefore: 0.5, expectedAfter: 0.15, drop: 0.35, clock: null, initialClock: null, result: 'loss',
  }).public();
  assert.equal(lessonFor(record(), gap), 'Save the bishop on h5');
});

test('every position of the sample data has a short name that never spells the answer', () => {
  const moments = [...SAMPLE.positions, ...SAMPLE_GAMES.flatMap((g) => g.moments)];
  for (const { record: r, gap } of moments) {
    const name = lessonFor(r, gap);
    assert.ok(name.length <= 34, name);
    assert.ok(!name.includes(r.best.slice(2, 4)), `${name} gives away ${r.best}`);
  }
});

test('the opponent comes from stored headers or a sample game, and may be unknown', () => {
  assert.equal(opponentOf({ color: 'white', headers: { White: 'me', Black: 'opponent_2' } }), 'opponent_2');
  assert.equal(opponentOf({ color: 'black', headers: { White: '?', Black: 'me' } }), '');
  assert.equal(opponentOf(SAMPLE_GAMES[0]), 'opp_ivanov');
  assert.equal(opponentOf(undefined), '');
});

test("the player's own plan names each position by lesson and opponent, and keeps the old ids", () => {
  const r = storedResults();
  const path = buildPath({ report: r.report, results: r, summaries: {}, gameBase: 1 });
  const items = planSteps(path, new Set(), { games: r.games, positions: r.report.positions }).filter((s) => s.kind === 'gap').flatMap((s) => s.items);
  assert.deepEqual(items.map((x) => x.id), path.stages[0].steps.map((x) => x.id));
  for (const item of items.filter((x) => x.position)) {
    assert.match(item.game, /against \S+/);
    assert.doesNotMatch(item.title, /^(Find the best move for |Play on as )?(White|Black), move \d+/);
  }
});

test('a game to play is named after the goal in its link: winning and holding a draw differ', () => {
  const plays = planSteps(buildPath({ report: SAMPLE }), new Set(), { sampleGames: SAMPLE_GAMES })
    .flatMap((s) => s.items).filter((x) => x.id.startsWith('gaps:') && x.href.startsWith('play.html'));
  const lessonOf = (goal) => plays.find((x) => new URLSearchParams(x.href.split('?')[1]).get('goal') === goal)?.lesson;
  assert.equal(lessonOf('win'), GOAL_LESSONS.win);
  assert.equal(lessonOf('draw'), GOAL_LESSONS.draw);
  assert.notEqual(lessonOf('win'), lessonOf('draw'));
  for (const x of plays) assert.equal(x.lesson, goalLesson(new URLSearchParams(x.href.split('?')[1]).get('goal')), x.id);
});
