// Node tests for the endgames course (#243, story CB-32): the goal rules, the course data, the
// matching of the player's own endgame mistakes, saved progress and the learning-path summary.
//
//   node --test site/js/endgames/test/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { startAttempt, judge, goalSentence, isSlip, scoreOf, tally, sideOf, SLIP_CP } from '../rules.js';
import { curriculum, allLessons, findLesson, nextLesson, positionIds } from '../curriculum.js';
import { Progress, memoryStorage, parse, PROGRESS_KEY } from '../progress.js';
import { classify, readPieces, isPassed, ownEndgames, sampleItems, itemFrom } from '../own.js';
import { courseSummary } from '../summary.js';

/** Play moves (SAN) for both sides from a position and judge after each; the player is the side to move. */
function run(fen, goal, moves, sans) {
  const chess = new Chess(fen);
  const at = startAttempt({ fen, goal, moves });
  let verdict = { state: 'playing' };
  for (const san of sans) {
    const mover = chess.turn();
    chess.move(san);
    if (mover === at.me) at.played += 1;
    verdict = judge(chess, at);
    if (verdict.state !== 'playing') break;
  }
  return verdict;
}

// ------------------------------------------------------------------ the rules

test('mate: checkmate is a success; running out of moves or stalemate is not', () => {
  assert.equal(run('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'mate', 3, ['Re8#']).state, 'success');
  const slow = run('8/8/8/3k4/8/8/2Q5/4K3 w - - 0 1', 'mate', 1, ['Qc3', 'Kd6']);
  assert.deepEqual([slow.state, slow.kind], ['fail', 'moves']);
  const stale = run('7k/5Q2/8/6K1/8/8/8/8 w - - 0 1', 'mate', 4, ['Kg6']);
  assert.deepEqual([stale.state, stale.kind], ['fail', 'drawn']);
  assert.match(stale.why, /Stalemate/);
});

test('mate: being checkmated is a failure', () => {
  const v = run('k7/8/1K6/8/8/8/8/7R b - - 0 1', 'mate', 3, ['Kb8', 'Rh8#']);
  assert.deepEqual([v.state, v.kind], ['fail', 'mated']);
});

test('promote: the new piece counts once the opponent has replied and it is still there', () => {
  const fen = '8/P7/8/8/8/8/7k/K7 w - - 0 1';
  const chess = new Chess(fen);
  const at = startAttempt({ fen, goal: 'promote', moves: 5 });
  chess.move('a8=Q');
  at.played = 1;
  assert.equal(judge(chess, at).state, 'playing'); // the opponent has not answered yet
  chess.move('Kg3');
  assert.deepEqual([judge(chess, at).state, judge(chess, at).kind], ['success', 'promoted']);
});

test('promote: a queen taken at once, or a pawn lost, ends the try; out of moves fails', () => {
  const taken = run('1k6/P7/8/8/8/8/8/7K w - - 0 1', 'promote', 5, ['a8=Q+', 'Kxa8']);
  assert.deepEqual([taken.state, taken.kind], ['fail', 'drawn']); // the queen is gone and only kings are left
  const lost = run('r7/8/8/8/8/1k6/1P6/7K w - - 0 1', 'promote', 5, ['Kg1', 'Kxb2']);
  assert.deepEqual([lost.state, lost.kind], ['fail', 'pawn-lost']);
  const slow = run('8/8/8/8/8/6k1/1P6/K7 w - - 0 1', 'promote', 1, ['Kb1', 'Kg2']);
  assert.deepEqual([slow.state, slow.kind], ['fail', 'moves']);
});

test('promote: a pawn traded for the last piece with a rook left is still a win', () => {
  const fen = '8/rP6/2K5/8/8/6k1/8/7R w - - 0 1';
  assert.equal(run(fen, 'promote', 9, ['Rh8', 'Rxb7']).state, 'playing'); // the rook can be taken at once
  const v = run(fen, 'promote', 9, ['Rh8', 'Rxb7', 'Kxb7']);
  assert.deepEqual([v.state, v.kind], ['success', 'traded']);
});

test('draw: holding for the limit, or reaching bare kings, is a success', () => {
  const held = run('4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1', 'draw', 2, ['Rb6', 'Rh1', 'Ra6', 'Rg1']);
  assert.deepEqual([held.state, held.kind], ['success', 'held']);
  assert.equal(run('4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1', 'draw', 2, ['Rb6', 'Rh1']).state, 'playing');
  const bare = run('8/Pk6/8/8/8/8/8/K7 b - - 0 1', 'draw', 5, ['Kxa7']);
  assert.deepEqual([bare.state, bare.kind], ['success', 'draw']);
});

test('draw: losing material or letting a pawn promote ends the try', () => {
  const lost = run('4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1', 'draw', 20, ['Ra1', 'Rxa1']);
  assert.deepEqual([lost.state, lost.kind], ['fail', 'material']);
  assert.match(lost.why, /lost a rook/);
  const promoted = run('8/P5k1/8/8/8/8/8/K7 b - - 0 1', 'draw', 5, ['Kf6', 'a8=Q']);
  assert.deepEqual([promoted.state, promoted.kind], ['fail', 'promoted']);
});

test('goal sentences and sides', () => {
  assert.match(goalSentence({ goal: 'mate', moves: 1 }), /within 1 move\./);
  assert.match(goalSentence({ goal: 'promote', moves: 8 }), /within 8 moves/);
  assert.match(goalSentence({ goal: 'draw', moves: 12 }), /^Draw/);
  assert.equal(sideOf('8/8/8/8/8/8/8/k1K5 b - - 0 1'), 'b');
  assert.equal(sideOf('8/8/8/8/8/8/8/k1K5 w - - 0 1'), 'w');
  const t = tally(new Chess('4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1'), 'w');
  assert.deepEqual([t.pawns, t.pieces, t.total], [1, 5, 6]);
});

test('slips: a fall of 150 centipawns or more is a wrong try; mates count as the cap', () => {
  assert.equal(isSlip(300, 100), true);
  assert.equal(isSlip(300, 300 - SLIP_CP + 1), false);
  assert.equal(scoreOf({ mate: 3, score: null }), 1000);
  assert.equal(scoreOf({ mate: -2, score: null }), -1000);
  assert.equal(scoreOf({ mate: null, score: 5000 }), 1000);
  assert.equal(scoreOf({ mate: null, score: -42 }), -42);
});

// ------------------------------------------------------------------ the course

test('the course has five stages and every position is a legal one with its side to move', () => {
  assert.ok(curriculum, 'lessons.json loads');
  assert.equal(curriculum.stages.length, 5);
  const ids = new Set();
  for (const lesson of allLessons()) {
    assert.ok(lesson.text.length >= 1 && lesson.idea && lesson.minutes > 0, lesson.id);
    assert.ok(lesson.positions.length >= 2 && lesson.positions.length <= 4, lesson.id);
    for (const p of lesson.positions) {
      assert.ok(!ids.has(p.id), `duplicate ${p.id}`);
      ids.add(p.id);
      const chess = new Chess(p.fen); // throws on an illegal FEN
      assert.ok(!chess.isGameOver(), p.id);
      assert.ok(['mate', 'promote', 'draw'].includes(p.goal), p.id);
      assert.ok(Number.isInteger(p.moves) && p.moves > 0, p.id);
      assert.ok(p.hint && p.title, p.id);
    }
  }
  assert.equal(ids.size, positionIds().length);
});

test('lookups', () => {
  assert.equal(findLesson('lucena').stage.id, 'rook-endings');
  assert.equal(findLesson('nope'), null);
  assert.equal(nextLesson('queen-mate').id, 'rook-mate');
  assert.equal(nextLesson('queen-v-pawn'), null);
});

// ------------------------------------------------------------------ progress

test('progress is saved, validated and survives blocked storage', () => {
  const ids = positionIds();
  const store = memoryStorage();
  const p = new Progress(store, ids);
  assert.equal(p.solve('qm-1', '2026-12-17T10:00:00Z'), true);
  assert.equal(p.solve('qm-1'), false);
  assert.equal(p.solve('unknown'), false);
  const again = new Progress(store, ids);
  assert.equal(again.isSolved('qm-1'), true);
  assert.equal(again.lessonDone(findLesson('queen-mate')), false);
  again.solve('qm-2'); again.solve('qm-3');
  assert.equal(again.lessonDone(findLesson('queen-mate')), true);
  assert.deepEqual(again.count(findLesson('queen-mate').positions), { done: 3, total: 3 });

  assert.deepEqual(parse('not json', ids), {});
  assert.deepEqual(parse(JSON.stringify({ v: 2, solved: { 'qm-1': 'x' } }), ids), {});
  assert.deepEqual(parse(JSON.stringify({ v: 1, solved: { 'qm-1': 'x', gone: 'x' } }), ids), { 'qm-1': 'x' });

  const full = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem() {} };
  const q = new Progress(full, ids);
  q.solve('qm-1');
  assert.equal(q.isSolved('qm-1'), true);
  assert.equal(q.saved, false);
  assert.equal(new Progress(null, ids).saved, false);
  assert.ok(PROGRESS_KEY);
});

// ------------------------------------------------------------------ own games

test('classify: what is an ending, and which lesson fits', () => {
  assert.equal(classify('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').endgame, false);
    assert.equal(classify('8/8/8/3k4/8/3K4/3P4/8 w - - 0 1').lesson, 'opposition'); // kings close
  assert.equal(classify('8/8/5k2/8/P7/8/8/6K1 w - - 0 1').lesson, 'square'); // far king, passed pawn
  assert.equal(classify('4k3/8/8/4KP2/8/8/8/8 w - - 0 1').lesson, 'key-squares');
  assert.equal(classify('8/5pp1/6k1/8/P7/5K2/5PP1/8 w - - 0 1').lesson, 'outside-pawn');
  assert.equal(classify('8/8/8/4k3/8/8/8/R3K3 w - - 0 1').lesson, 'rook-mate');
  assert.equal(classify('8/8/8/4k3/8/8/8/Q3K3 b - - 0 1').lesson, 'queen-mate');
  assert.equal(classify('1K1k4/1P6/8/8/8/8/r7/5R2 w - - 0 1').lesson, 'lucena');
  assert.equal(classify('4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1').lesson, 'philidor');
  assert.equal(classify('6rk/8/8/P7/2K5/8/7P/R7 w - - 0 1').lesson, 'rook-behind');
  assert.equal(classify('7k/8/5K1P/8/8/8/8/7B b - - 0 1').lesson, 'wrong-bishop');
  assert.equal(classify('8/8/5K2/8/8/8/1k1p4/4N3 w - - 0 1').lesson, 'knight-pawn');
  assert.equal(classify('8/8/5K2/8/5Q2/8/4p1k1/8 w - - 0 1').lesson, 'queen-v-pawn');
  const general = classify('8/5k2/4p3/3pP3/3P4/2K2B2/8/2b5 w - - 0 1');
  assert.equal(general.endgame, true);
  assert.equal(general.lesson, null);
  assert.match(general.what, /White has a bishop and 2 pawns, Black has a bishop and 2 pawns\./);
  assert.equal(classify('garbage').endgame, false);
  assert.equal(readPieces('8/8/8/8/8/8/8/8/8'), null);
});

test('passed pawns', () => {
  const pieces = readPieces('8/5pp1/6k1/8/P7/5K2/5PP1/8 w - - 0 1');
  assert.equal(isPassed(pieces.find((p) => p.type === 'p' && p.file === 0), pieces), true);
  assert.equal(isPassed(pieces.find((p) => p.type === 'p' && p.file === 5 && p.color === 'w'), pieces), false);
});

const record = (over = {}) => ({
  ply: 80, move_number: 41, color: 'white', fen: '3k4/8/3K4/3P4/8/8/8/8 w - - 4 41', move: 'd6e5', best: 'd6e6', san: 'Ke5',
  best_line: ['d6e6'], reply_line: [], drop: 0.4, expected_before: 0.9, severity: 'blunder', ...over,
});

test('own endgames: flagged endgame moves are listed, matched, ordered and deduplicated', () => {
  const results = {
    version: 1,
    report: { player: {}, positions: [{ game: { index: 2 }, gap: { label: 'threw_away_win', reason: 'x' }, record: record({ ply: 80 }) }] },
    games: [
      { index: 2, color: 'white', pgn: '', records: [record({ ply: 80 }), record({ ply: 60, severity: null }), record({ ply: 20, fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' })] },
      { index: 0, color: 'black', pgn: '', records: [record({ ply: 90, drop: 0.7, fen: '4k3/8/r7/3KP3/8/8/8/6R1 b - - 5 63', color: 'black', move: 'a6c6', best: 'e8f7', san: 'Rc6' })] },
    ],
  };
  const list = ownEndgames(results);
  assert.deepEqual(list.map((x) => x.id), ['own-0-90', 'own-2-80']);
  assert.equal(list[0].lesson, 'philidor');
  assert.equal(list[1].lesson, 'opposition');
  assert.equal(list[1].gameNo, 3);
  assert.equal(ownEndgames(results, { lessonIds: ['lucena'] })[0].lesson, null); // a lesson the course lacks
  assert.deepEqual(ownEndgames(null), []);
  assert.deepEqual(ownEndgames({ games: [{ records: [null, 5, {}] }] }), []);
  assert.equal(itemFrom({ game: { index: 0 }, record: { fen: 1 } }), null);
});

test('sample items read as items', () => {
  const sample = { items: [{ id: 's1', moveNumber: 41, color: 'white', fen: '3k4/8/3K4/3P4/8/8/8/8 w - - 4 41', best: 'd6e6', bestSan: 'Ke6', played: 'd6e5', playedSan: 'Ke5' }] };
  const [it] = sampleItems(sample);
  assert.equal(it.sample, true);
  assert.equal(it.lesson, 'opposition');
  assert.deepEqual(sampleItems(null), []);
});

// ------------------------------------------------------------------ summary

test('courseSummary follows the contract and puts matched lessons first', () => {
  const none = courseSummary(null, { storage: memoryStorage() });
  assert.equal(none.stage, 'endgames');
  assert.equal(typeof none.title, 'string');
  assert.match(none.headline, /Sample data/);
  assert.equal(none.steps.length, allLessons().length);
  assert.deepEqual(none.steps.map((s) => s.id).slice(0, 2), ['endgames-queen-mate', 'endgames-rook-mate']); // course order
  for (const s of none.steps) {
    assert.deepEqual(Object.keys(s).filter((k) => ['id', 'title', 'why', 'href', 'minutes', 'priority'].includes(k)).length, 6);
    assert.match(s.href, /^endgames\.html\?lesson=[a-z-]+$/);
    assert.ok(s.minutes > 0 && [1, 2, 3].includes(s.priority));
  }

  const results = {
    version: 1, report: { player: {}, positions: [] },
    games: [{ index: 0, color: 'black', pgn: '', records: [record({ fen: '4k3/8/r7/3KP3/8/8/8/6R1 b - - 5 63', color: 'black', move: 'a6c6', best: 'e8f7', san: 'Rc6' }), record({ ply: 82, fen: '4k3/8/r7/3KP3/8/8/8/6R1 b - - 5 64', color: 'black', move: 'a6c6', best: 'e8f7', san: 'Rc6', drop: 0.2 })] }],
  };
  const s = courseSummary(results, { storage: memoryStorage() });
  assert.equal(s.steps[0].id, 'endgames-philidor');
  assert.equal(s.steps[0].priority, 1);
  assert.match(s.steps[0].why, /2 endgame mistakes/);
  assert.match(s.headline, /2 flagged endgame moves.*Philidor/);
  assert.equal(s.steps[1].id, 'endgames-queen-mate');
});

test('courseSummary puts finished lessons last and copes with a missing course', () => {
  const store = memoryStorage();
  const p = new Progress(store, positionIds());
  for (const pos of findLesson('queen-mate').positions) p.solve(pos.id);
  const s = courseSummary(null, { storage: store });
  assert.equal(s.steps.at(-1).id, 'endgames-queen-mate');
  assert.equal(s.steps.at(-1).priority, 3);
  assert.equal(s.steps[0].id, 'endgames-rook-mate');
  const empty = courseSummary(null, { curriculum: null });
  assert.deepEqual(empty.steps, []);
  assert.equal(typeof empty.headline, 'string');
  const clean = courseSummary({ version: 1, report: { player: {}, positions: [] }, games: [] }, { storage: memoryStorage() });
  assert.match(clean.headline, /No endgame mistakes/);
});
