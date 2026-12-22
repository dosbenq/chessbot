// The shared grading rule (#347): like with like inside one search, depth 18 and deeper where it is close.
//   node --test site/js/engine/test/grade.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gradeFromLines, gradeFromPair, settled, settledPair, nearBoundary, createGrader, compactGrade, depthLabel,
  GRADE_DEPTH, MAX_DEPTH, NOISE, FAR_OFF,
} from '../grade.js';
import { classifyMove } from '../score.js';
import { StockfishEngine } from '../stockfish.js';
import { nodeWorker, SKIP } from './node-worker.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { walk } from '../../review/analyse.js';
import { classifyGame } from '../../review/classify.js';
import { classifySide, retryVerdict } from '../../review/sideline.js';
import { createAnalysis } from '../../replay/analysis.js';
import { createCoachEngine } from '../../coach/engine.js';
import { moveComment } from '../../coach/comment.js';
import { Position, moveFromUci } from '../../gaps/board.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const line = (uci, score, depth = GRADE_DEPTH, mate = null) => ({ score: mate === null ? score : null, mate, depth, pv: [uci, 'e7e5'] });

test('from one search: the first line is best, a line within the noise is excellent, the rest by their loss', () => {
  const lines = [line('e2e4', 30), line('d2d4', 26), line('a2a3', -60)];
  assert.equal(gradeFromLines(lines, 'e2e4').class, 'best');
  assert.equal(gradeFromLines(lines, 'e2e4').loss, 0);
  const d4 = gradeFromLines(lines, 'd2d4');
  assert.ok(d4.loss <= NOISE);
  assert.equal(d4.class, 'excellent');
  assert.equal(gradeFromLines(lines, 'a2a3').class, 'inaccuracy');
  assert.equal(gradeFromLines(lines, 'h2h4'), null, 'a move outside the lines needs another search');
  assert.deepEqual([d4.best, d4.depth, d4.how, d4.line[0], d4.eval.score], ['e2e4', GRADE_DEPTH, 'lines', 'd2d4', 26]);
});

test('the bug of #347: the engine\'s suggestion was graded against a separate search of the position after it', () => {
  // The review used to grade a side-line move with the evaluation of the position before it (one search) and of the
  // position after it (another search, the opponent to move, one ply deeper). The two disagree by a little, often:
  // here the search after e4 sees White's edge as 0.30 lower than the search before it did.
  const before = { score: 30, mate: null, bestmove: 'g1f3', lines: [line('g1f3', 30), line('e2e4', 25)] };
  const after = { score: 60, mate: null }; // Black to move, from Black's side: White's "+0.30" is now "-0.60"
  const old = classifyMove({ played: 'e2e4', bestmove: before.bestmove, before, after });
  assert.equal(old.class, 'inaccuracy', 'the old rule: the second line, as good as the first, comes out an inaccuracy');
  // the rule now: inside the one search, e4 is 5 cp from the best, a tie
  assert.equal(gradeFromLines(before.lines, 'e2e4').class, 'excellent');
  assert.equal(gradeFromLines(before.lines, 'g1f3').class, 'best');
});

test('a pair search compares the best move and the move inside one search; a better score there is still not "best"', () => {
  const pair = [line('e2e4', 30), line('h2h4', -40)];
  const g = gradeFromPair(pair, 'e2e4', 'h2h4');
  assert.equal(g.how, 'pair');
  assert.equal(g.class, 'inaccuracy');
  const turned = gradeFromPair([line('h2h4', 35), line('e2e4', 30)], 'e2e4', 'h2h4');
  assert.deepEqual([turned.class, turned.loss], ['excellent', 0]);
  assert.equal(gradeFromPair([line('e2e4', 30)], 'e2e4', 'h2h4'), null);
});

test('adaptive depth: clear positions stop at 18; close verdicts, a recent first choice and a near tie go deeper', () => {
  const at = (depth, lines, tops = []) => ({ depth, lines, tops });
  assert.equal(settled(at(17, [line('e2e4', 30)]), 'e2e4'), false, 'never below the grading depth');
  assert.equal(settled(at(18, [line('e2e4', 300), line('d2d4', 0)]), 'e2e4'), true, 'a large gap is clear');
  assert.equal(settled(at(18, [line('e2e4', null, 18, 3), line('d2d4', 0)]), 'd2d4'), true, 'a mate is found');
  assert.equal(settled(at(18, [line('e2e4', 30)]), null), true, 'no move to grade: depth 18');
  // the move loses about 0.05 (the good | inaccuracy line): look deeper
  const close = [line('e2e4', 30), line('d2d4', -25)];
  assert.ok(nearBoundary(gradeFromLines(close, 'd2d4').loss));
  assert.equal(settled(at(18, close), 'd2d4'), false);
  assert.equal(settled(at(MAX_DEPTH, close), 'd2d4'), true, 'never past the deepest depth');
  // the move was the engine's first choice at depth 16, and is not at 18
  assert.equal(settled(at(18, [line('e2e4', 60), line('d2d4', -100)], [{ depth: 16, move: 'd2d4' }, { depth: 17, move: 'e2e4' }]), 'd2d4'), false);
  assert.equal(settled(at(18, [line('e2e4', 60), line('d2d4', -100)], [{ depth: 9, move: 'd2d4' }]), 'd2d4'), true, 'long ago does not count');
  // the two best moves are 1 cp apart: which one is first is noise
  assert.equal(settled(at(18, [line('e2e4', 30), line('d2d4', 29)]), 'e2e4'), false);
  assert.equal(settled(at(20, [line('e2e4', 30), line('d2d4', 29)]), 'e2e4'), true, 'a near tie goes to 20, not 22');
  assert.equal(settledPair(at(18, [line('e2e4', 30), line('h2h4', -25)]), 'e2e4', 'h2h4'), false);
  assert.equal(settledPair(at(18, [line('e2e4', 30), line('h2h4', -300)]), 'e2e4', 'h2h4'), true);
});

/** A scripted engine: the lines it reports at each depth, and the pair searches it answers. */
function scripted(byDepth, { pair = null, honoursSearchmoves = true, after = null } = {}) {
  const calls = [];
  const analyse = async (req) => {
    calls.push(req);
    if (req.searchmoves && honoursSearchmoves) {
      const lines = pair(req);
      return { lines, depth: lines[0].depth };
    }
    if (req.fen !== START && after) return after(req);
    const depths = Object.keys(byDepth).map(Number).sort((a, b) => a - b);
    const tops = [];
    let last = null;
    for (const d of depths) {
      if (req.depth && d > req.depth) break;
      last = d;
      tops.push({ depth: d, move: byDepth[d][0].pv[0] });
      if (req.until?.({ depth: d, lines: byDepth[d], tops: tops.slice() })) break;
    }
    const lines = byDepth[last];
    return { lines, depth: last, tops, bestmove: lines[0].pv[0], score: lines[0].score, mate: lines[0].mate };
  };
  return { analyse, calls };
}

test('a grader stops at 18 when the verdict is clear, and goes on to 20 or 22 when it is not', async () => {
  const lines = (d, second) => [line('e2e4', 40, d), line('d2d4', second, d)];
  const eng = scripted({ 18: lines(18, -15), 19: lines(19, -15), 20: lines(20, 30), 21: lines(21, 30), 22: lines(22, 31) });
  const g = createGrader(eng.analyse);
  const clear = await g.grade(START, 'e2e4'); // 55 cp ahead of the second line at 18: clear
  assert.deepEqual([clear.class, clear.depth], ['best', 18]);
  const g2 = createGrader(eng.analyse);
  const close = await g2.grade(START, 'd2d4'); // 18: loss about 0.05, on the line between good and inaccuracy
  assert.equal(close.depth, 20);
  assert.equal(close.class, 'excellent');
  assert.ok(eng.calls.every((c) => c.depth === MAX_DEPTH && c.nodes === undefined));
});

test('a grader grades by the deepest search a page offered it: the suggestion shown is the one graded', async () => {
  const eng = scripted({ 18: [line('e2e4', 40), line('d2d4', 20)] });
  const g = createGrader(eng.analyse);
  // the page's lines went to depth 22, where d4 is the first choice
  g.offer(START, { depth: 22, lines: [line('d2d4', 45, 22), line('e2e4', 44, 22)] });
  const d4 = await g.grade(START, 'd2d4');
  assert.deepEqual([d4.class, d4.depth], ['best', 22]);
  assert.equal(eng.calls.length, 0);
  g.offer(START, { depth: 12, lines: [line('a2a3', 99, 12)] }); // shallower than the grading depth: not kept
  assert.equal(g.known(START).depth, 22);
});

test('a move outside the lines: one more search of the best move and it, at the same depth', async () => {
  const eng = scripted({ 18: [line('e2e4', 40), line('d2d4', 10)] }, { pair: (req) => [line(req.searchmoves[0], 40), line(req.searchmoves[1], -100)] });
  const g = createGrader(eng.analyse);
  const h4 = await g.grade(START, 'h2h4');
  assert.equal(h4.how, 'pair');
  assert.equal(h4.class, 'mistake');
  const pairCall = eng.calls.find((c) => c.searchmoves);
  assert.deepEqual(pairCall.searchmoves, ['e2e4', 'h2h4']);
  assert.equal(pairCall.multipv, 2);
  assert.equal(await g.grade(START, 'e2e5'), null, 'an illegal move is not graded');
});

test('an engine that ignores searchmoves: the move is valued by a search after it, and the grade says so', async () => {
  const eng = scripted({ 18: [line('e2e4', 40), line('d2d4', 30)] }, {
    honoursSearchmoves: false,
    after: () => ({ score: 150, mate: null, pv: ['e7e5'], lines: [] }),
  });
  const g = await createGrader(eng.analyse).grade(START, 'h2h4');
  assert.equal(g.how, 'after');
  assert.equal(g.eval.score, -150);
  assert.equal(g.class, 'mistake');
});

test('a node-limited grader (a quick look) never deepens, and its grades are marked quick', async () => {
  const eng = scripted({ 9: [line('e2e4', 30, 9), line('d2d4', -25, 9)] });
  const g = createGrader(eng.analyse, { limit: { nodes: 12000 } });
  const d4 = await g.grade(START, 'd2d4');
  assert.equal(d4.quick, true);
  assert.equal(depthLabel(d4), 'quick look');
  assert.equal(eng.calls[0].nodes, 12000);
  assert.equal(eng.calls[0].until, undefined);
  assert.equal(depthLabel(compactGrade({ ...d4, quick: false, depth: 20 })), 'depth 20');
});

// ---------------------------------------------------------------- with Stockfish: every place that grades

const POSITIONS = (() => {
  const out = [];
  for (const g of SAMPLE_GAMES) for (const p of walk(g.moves).slice(1, -1)) if (!p.terminal) out.push(p.fen);
  return out.filter((f, i) => i % 2 === 0).slice(0, 60);
})();
// Small depths keep the check quick; the rule does not depend on the depth (the PR reports 18 to 22 timings).
const SMALL = { depth: 8, maxDepth: 10 };
const childFen = (fen, uci) => Position.fromFen(fen).pushed(moveFromUci(uci)).fen();

test('Stockfish: the engine\'s first choice is never graded below best, and a tie never below excellent, on every page', { skip: SKIP, timeout: 600000 }, async () => {
  assert.ok(POSITIONS.length >= 50, `${POSITIONS.length} positions`);
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  const run = (req) => engine.analyse(req);
  try {
    const grader = createGrader(run, { limit: SMALL, multipv: 2 });
    const find = createAnalysis(run, { limit: SMALL, multipv: 4 });
    const coach = createCoachEngine(run, { depth: SMALL.depth, maxDepth: SMALL.maxDepth });
    const problems = [];
    for (const fen of POSITIONS) {
      const root = await grader.root(fen);
      const top = root.lines[0].pv[0];
      const ties = root.lines.filter((l, i) => i > 0 && l.mate === null && root.lines[0].mate === null && root.lines[0].score - l.score <= 2).map((l) => l.pv[0]);
      for (const uci of [top, ...ties]) {
        const want = uci === top ? ['best'] : ['best', 'excellent'];
        const g = await grader.grade(fen, uci);
        // the game review: a game move from this position
        const after = await grader.root(childFen(fen, uci));
        const review = classifyGame({ moves: [uci], positions: [root, after], grades: [g], startFen: fen }).moves[0];
        if (!['best', 'great', 'brilliant', ...want].includes(review.class)) problems.push(['review', fen, uci, review.class]);
        // side lines and Retry
        const side = classifySide({ fen, uci, grade: g });
        if (!want.includes(side.class)) problems.push(['side line', fen, uci, side.class]);
        if (retryVerdict({ uci, gameUci: 'a1a1', before: root, grade: g }) !== 'found') problems.push(['retry', fen, uci]);
        // find-the-move: the answer is accepted
        const p = await find.prepare({ record: { fen, move: uci } });
        if (!(await find.judge(fen, p.best, uci)).accepted) problems.push(['find the move', fen, uci]);
      }
      // the coach's word (the puzzles' free play and the replay explorer use the same coach), on what the coach shows
      const view = await coach.view(fen);
      const [first, ...rest] = view.lines;
      const close = (l) => first.score.mate === null && l.score.mate === null && Math.abs(first.score.cp - l.score.cp) <= 2;
      for (const l of [first, ...rest.filter(close)]) {
        const uci = l.ucis[0];
        const c = moveComment({ fen, uci, before: view, after: await coach.view(childFen(fen, uci)), graded: await coach.grade(fen, uci) });
        if (c && !(l === first ? ['best'] : ['best', 'good']).includes(c.grade)) problems.push(['coach', fen, uci, c.grade]);
      }
    }
    assert.deepEqual(problems, []);
  } finally {
    engine.terminate();
  }
});

test('farOff speaks up at two clear depths in a row, before the grade is finished, and never for a move that is close', async () => {
  const run = (losses) => {
    let finish;
    const analyse = async (req) => {
      const at = (depth, cp) => [{ score: 0, mate: null, depth, pv: ['e2e4'] }, { score: cp, mate: null, depth, pv: [req.searchmoves?.[1] ?? 'd2d4'] }];
      if (!req.searchmoves) return { depth: 18, lines: at(18, -10) };
      losses.forEach((cp, i) => req.until({ depth: 11 + i, lines: at(11 + i, cp) }));
      await new Promise((resolve) => { finish = resolve; });
      return { depth: 18, lines: at(18, losses.at(-1)) };
    };
    const g = createGrader(analyse);
    const grade = g.grade(START, 'a2a3');
    return { g, grade, end: () => finish(), early: () => Promise.race([g.farOff(START, 'a2a3'), new Promise((r) => { setTimeout(r, 10, null); })]) };
  };
  const clear = run([-600, -600, -600]); // depths 11, 12, 13
  const told = await clear.early();
  assert.equal(told.farOff, true);
  assert.ok(told.loss >= FAR_OFF);
  assert.deepEqual(await clear.early(), told, 'and says so again to who asks later');
  clear.end();
  assert.equal((await clear.grade).class, 'blunder');
  for (const losses of [[-600, -600], [-600, -20, -600, -20, -600], [-60, -60, -60, -60]]) {
    const r = run(losses);
    assert.equal(await r.early(), null, losses.join());
    r.end();
    await r.grade;
  }
});
