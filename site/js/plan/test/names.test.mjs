// Node checks for the exercise names (#360). No browser.
//
//   node --test site/js/plan/test/names.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sample } from '../../report/results.js';
import { withCauses } from '../../report/causes.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { buildPath } from '../path.js';
import { planSteps } from '../steps.js';
import { lessonFor, goalLesson, opponentOf } from '../names.js';
import { LESSONS, GOAL_LESSONS } from '../copy.js';
import { storedResults } from './fixture.mjs';

// Black's bishop on h5 is attacked by the pawn on g4; Bg6 keeps it, a6 loses it.
const FEN = 'rn1qkbnr/ppp1pppp/8/3p3b/6P1/5N1P/PPPPPP2/RNBQKB1R b KQkq - 0 4';
const record = (over) => ({ fen: FEN, move: 'a7a6', best: 'h5g6', best_line: ['h5g6', 'f3e5'], expected_before: 0.5, ...over });

// A gap as causes.js gives it.
const gap = (label, cause, facts = {}) => ({ label, cause, facts });
const lost = (square, how, piece) => ({ square, how, piece });

test('a piece the engine line saves is named with its square, never where it goes', () => {
  const ignored = lost('h5', 'ignored_threat', 'bishop');
  assert.equal(lessonFor(record(), gap('missed_defence', 'missed_defence', ignored)), 'Save the bishop on h5');
  assert.equal(lessonFor(record(), gap('hung_piece', 'hung_piece', ignored)), 'Save the bishop on h5');
});

test('a piece the engine line gives up is not called savable: the gap lesson is used', () => {
  const r = record({ best: 'e7e6', best_line: ['e7e6', 'g4h5'] });
  assert.equal(lessonFor(r, gap('hung_piece', 'hung_piece', lost('h5', 'ignored_threat', 'bishop'))), LESSONS.hung_piece);
});

test('a moved piece is named without the square it moved to', () => {
  const g = gap('hung_piece', 'hung_piece', lost('g4', 'moved_piece', 'bishop'));
  assert.equal(lessonFor(record({ move: 'h5g4' }), g), 'Keep your bishop this time');
});

test('a winning chance is named by its kind, never by the move or what it takes', () => {
  assert.equal(lessonFor(record(), gap('hung_piece', 'missed_capture', { square: 'e5' })), 'Find how to win material');
  assert.equal(lessonFor(record(), gap('missed_tactic', 'missed_fork', { square: 'c7' })), 'Find the fork');
});

test('no fact gives the gap lesson', () => {
  for (const [label, words] of Object.entries(LESSONS)) assert.equal(lessonFor(record(), gap(label, 'bad_trade')), words);
});

test('without a cause in the gap, the name comes from the cause of the record itself', () => {
  const r = record({
    san: 'a6', best_line: ['h5g6'], reply_line: ['g4h5'], color: 'black', ply: 7, move_number: 4,
    expected_after: 0.15, drop: 0.35, severity: 'blunder', clock: null, initial_clock: null, result: 'loss',
  });
  assert.equal(lessonFor(r, { label: 'opening_trouble', facts: [] }), 'Save the bishop on h5');
});

test('every position of the sample data has a short name that never spells the answer', () => {
  const moments = [...sample().positions, ...SAMPLE_GAMES.flatMap((g) => g.moments)];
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
  const r = withCauses(storedResults());
  const path = buildPath({ report: r.report, results: r, summaries: {}, gameBase: 1 });
  const items = planSteps(path, new Set(), { games: r.games, positions: r.report.positions }).filter((s) => s.kind === 'gap').flatMap((s) => s.items);
  assert.deepEqual(items.map((x) => x.id), path.stages[0].steps.map((x) => x.id));
  for (const item of items.filter((x) => x.position)) {
    assert.match(item.game, /against \S+/);
    assert.doesNotMatch(item.title, /^(Find the best move for |Play on as )?(White|Black), move \d+/);
  }
});

test('a game to play is named after the goal in its link: winning and holding a draw differ', () => {
  const plays = planSteps(buildPath({ report: sample() }), new Set(), { sampleGames: SAMPLE_GAMES })
    .flatMap((s) => s.items).filter((x) => x.id.startsWith('gaps:') && x.href.startsWith('play.html'));
  const lessonOf = (goal) => plays.find((x) => new URLSearchParams(x.href.split('?')[1]).get('goal') === goal)?.lesson;
  assert.equal(lessonOf('win'), GOAL_LESSONS.win);
  assert.equal(lessonOf('draw'), GOAL_LESSONS.draw);
  assert.notEqual(lessonOf('win'), lessonOf('draw'));
  for (const x of plays) assert.equal(x.lesson, goalLesson(new URLSearchParams(x.href.split('?')[1]).get('goal')), x.id);
});
