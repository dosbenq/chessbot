// The explorer of the find-the-move page (#325).
//   node --test site/js/replay/test/explore.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FreeLine } from '../../puzzles/free.js';
import { linesFromResult, numberLine, seedLine, playEngineLine, ExploreSearch, EXPLORE_LINES } from '../explore.js';
import { spellLine } from '../session.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';

const result = (pairs) => ({ depth: 12, lines: pairs.map(([pv, score, mate = null], i) => ({ multipv: i + 1, score, mate, pv })) });

test('lines are scored from White\'s side, whoever is to move', () => {
  const w = linesFromResult(result([[['e2e4', 'e7e5'], 30], [['d2d4'], 20], [['g1f3'], 10], [['c2c4'], 0]]), START);
  assert.equal(w.length, EXPLORE_LINES);
  assert.deepEqual(w[0].score, { cp: 30, mate: null });
  assert.equal(w[0].text, '+0.3');
  assert.deepEqual(w[0].steps.map((s) => s.san), ['e4', 'e5']);
  const b = linesFromResult(result([[['e7e5'], 30]]), AFTER_E4); // Black to move and ahead by 30: White sees -0.3
  assert.deepEqual(b[0].score, { cp: -30, mate: null });
  assert.equal(b[0].text, '-0.3');
});

test('a mate is shown as a mate, for the right side', () => {
  const fen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  const [l] = linesFromResult(result([[['a1a8'], null, 1]]), fen);
  assert.deepEqual(l.score, { cp: null, mate: 1 });
  assert.equal(l.text, 'M1');
  const [m] = linesFromResult(result([[['a8a1'], null, 2]]), 'r5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1');
  assert.equal(m.score.mate, -2);
});

test('a line stops at the first move that is not legal, and an empty line is dropped', () => {
  const l = linesFromResult(result([[['e2e4', 'e2e4', 'd7d5'], 10], [[], 0]]), START);
  assert.equal(l.length, 1);
  assert.deepEqual(l[0].ucis, ['e2e4']);
});

test('numbering: White first, Black first, and the number comes back after each Black move', () => {
  const steps = spellLine(START, ['e2e4', 'e7e5', 'g1f3']);
  assert.deepEqual(numberLine(START, steps).map((x) => x.label), ['1.e4', 'e5', '2.Nf3']);
  const b = spellLine(AFTER_E4, ['e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(numberLine(AFTER_E4, b).map((x) => x.label), ['1...e5', '2.Nf3', 'Nc6']);
});

test('seeding a line, then stepping, branching and playing an engine line', () => {
  const line = new FreeLine({ fen: START });
  const steps = spellLine(START, ['e2e4', 'e7e5', 'g1f3']);
  seedLine(line, steps, 2);
  assert.equal(line.index, 2);
  assert.equal(line.fen, steps[1].fen);
  assert.equal(line.canForward, true);
  // clicking the second move of an engine line from here plays two moves
  const here = spellLine(line.fen, ['g1f3', 'b8c6', 'f1b5']);
  const idx = playEngineLine(line, { steps: here }, 1);
  assert.equal(idx, 4);
  assert.deepEqual(line.moves.map((m) => m.san), ['e4', 'e5', 'Nf3', 'Nc6']);
  // the same first move again does not branch
  line.goTo(2);
  playEngineLine(line, { steps: here }, 0);
  assert.equal(line.length, 4);
  // another move replaces what was ahead
  line.goTo(2);
  const other = spellLine(line.fen, ['f1c4']);
  playEngineLine(line, { steps: other }, 0);
  assert.deepEqual(line.moves.map((m) => m.san), ['e4', 'e5', 'Bc4']);
});

test('ExploreSearch: node steps, quick look then deeper, reports each, and a new position stops the old one', async () => {
  const seen = [];
  const calls = [];
  const analyse = async ({ fen, nodes, multipv, signal }) => {
    calls.push({ fen, nodes, multipv });
    await new Promise((r) => setTimeout(r, 3));
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return fen === START ? result([[['e2e4'], nodes / 10000], [['d2d4'], 1], [['g1f3'], 0]]) : result([[['e7e5'], 5]]);
  };
  const s = new ExploreSearch({ analyse, steps: [100000, 1000000], onUpdate: (u) => seen.push(u) });
  await s.explore(START);
  assert.deepEqual(calls.map((c) => c.nodes), [100000, 1000000]);
  assert.ok(calls.every((c) => c.multipv === 3));
  assert.deepEqual(seen.map((u) => u.final), [false, true]);
  assert.equal(seen[1].score.cp, 100);
  // a second position while the first is searched: only the second reports
  seen.length = 0;
  const first = s.explore(START);
  const second = s.explore(AFTER_E4);
  await Promise.all([first, second]);
  assert.ok(seen.length > 0 && seen.every((u) => u.fen === AFTER_E4));
});

test('ExploreSearch: by default one grading search, to depth 22: shown from depth 8 on, graded from 18 on (#347, #385, #416)', async () => {
  const seen = [];
  const calls = [];
  const analyse = async (req) => {
    calls.push(req);
    for (let d = 8; d < 22; d += 1) req.until({ depth: d, lines: [{ score: d, mate: null, depth: d, pv: ['e2e4'] }] });
    return { ...result([[['e2e4'], 0.22]]), depth: 22 };
  };
  const s = new ExploreSearch({ analyse, multipv: 2, onUpdate: (u) => seen.push(u) });
  await s.explore(START);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].depth, calls[0].nodes, calls[0].multipv], [22, undefined, 2]);
  assert.deepEqual(seen.map((u) => u.depth), [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
  assert.ok(seen.every((u) => u.final === (u.depth === 22)));
  assert.ok(seen.every((u) => u.provisional === (u.depth < 18)), 'under the grading depth the lines are a first answer');
  assert.ok(seen.every((u) => !!u.result?.lines?.length === (u.depth >= 18)), 'and a grader never gets them');
});

test('ExploreSearch: a finished game is not searched, and a broken engine is reported once', async () => {
  const mate = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  let called = 0;
  const seen = [];
  const s = new ExploreSearch({ analyse: async () => { called += 1; return null; }, onUpdate: (u) => seen.push(u) });
  await s.explore(mate);
  assert.equal(called, 0);
  assert.equal(seen[0].over, true);
  assert.deepEqual(seen[0].lines, []);
  assert.equal(seen[0].score.winner, 'black');
  let broken = 0;
  const b = new ExploreSearch({ analyse: async () => { throw new Error('no engine'); }, onUnavailable: () => { broken += 1; } });
  await b.explore(START);
  assert.equal(broken, 1);
});
