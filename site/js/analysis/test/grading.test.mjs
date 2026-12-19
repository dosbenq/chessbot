// The analysis board's "why" grades the move played by the shared rule (#347): the engine's suggestion is never
// graded below best, whatever a separate search of the position after it says.
//   NODE_PATH="$(npm root -g)" node --test site/js/analysis/test/grading.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAnalysis, CachedEngine, MULTIPV } from '../analysis.js';
import { START_FEN } from '../helpers.js';
import { createGrader, GRADE_DEPTH } from '../../engine/grade.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { walk } from '../../review/analyse.js';
import { Position, moveFromUci } from '../../gaps/board.js';

const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const childFen = (fen, uci) => Position.fromFen(fen).pushed(moveFromUci(uci)).fen();

test('CachedEngine passes depth and searchmoves on, keys them apart, and never keeps an adaptive (until) search', async () => {
  const calls = [];
  const inner = { async analyse(r) { calls.push(r); return { bestmove: 'e2e4', score: 10, mate: null, depth: r.depth ?? 1, pv: ['e2e4'], lines: [{ score: 10, mate: null, depth: r.depth ?? 1, pv: ['e2e4'] }] }; } };
  const e = new CachedEngine(inner);
  await e.analyse({ fen: START_FEN, depth: 18, multipv: 2 });
  await e.analyse({ fen: START_FEN, depth: 18, multipv: 2 });
  await e.analyse({ fen: START_FEN, nodes: 1000, multipv: 2 });
  await e.analyse({ fen: START_FEN, depth: 18, multipv: 2, searchmoves: ['e2e4', 'd2d4'] });
  const until = () => true;
  await e.analyse({ fen: START_FEN, depth: 22, multipv: 2, until });
  await e.analyse({ fen: START_FEN, depth: 22, multipv: 2, until });
  assert.equal(calls.length, 5, 'the same depth request once; nodes, searchmoves and until each searched');
  assert.deepEqual([calls[0].depth, calls[0].nodes], [18, undefined]);
  assert.deepEqual(calls[2].searchmoves, ['e2e4', 'd2d4']);
  assert.equal(calls[3].until, until);
});

/**
 * A scripted engine with the #347 mismatch: the search of the position before e4 shows e4 first (depth 20), but the
 * search of the position after e4 sees White 0.90 worse, which the old cross-search rule called a mistake.
 */
function mismatch(log) {
  const lines = (r, rows) => rows.slice(0, r.multipv ?? 1).map(([uci, score], i) => ({ multipv: i + 1, score, mate: null, depth: r.depth ?? 20, pv: [uci] }));
  return {
    async analyse(r) {
      log.push(r);
      let rows;
      if (r.fen === START_FEN) rows = r.searchmoves ? [['e2e4', 30], ...r.searchmoves.filter((m) => m !== 'e2e4').map((m) => [m, -200])] : [['e2e4', 30], ['d2d4', 26], ['g1f3', 20]];
      else rows = [['e7e5', 60], ['c7c5', 55]]; // after e4, for Black: White is "worse" by 0.90 in this search
      const ls = lines(r, rows);
      return { bestmove: ls[0].pv[0], score: ls[0].score, mate: null, depth: ls[0].depth, nodes: r.nodes ?? 0, pv: ls[0].pv, lines: ls };
    },
  };
}

test('the engine\'s first line, played, is its first choice; a line level with it is excellent, never an inaccuracy', async () => {
  const log = [];
  const engine = new CachedEngine(mismatch(log));
  const grader = createGrader((r) => engine.analyse(r), { multipv: MULTIPV });
  // the page shows the start position's lines first (and offers them to the grader)
  await runAnalysis({ engine, fen: START_FEN, steps: [2000000], grader, onUpdate: () => {} });
  const searched = log.length;
  const play = async (uci) => {
    const updates = [];
    await runAnalysis({ engine, fen: childFen(START_FEN, uci), previous: { fen: START_FEN, move: uci }, steps: [2000000], grader, onUpdate: (u) => updates.push(u) });
    return updates.find((u) => u.type === 'why');
  };
  const e4 = await play('e2e4');
  assert.equal(e4.firstChoice, true);
  assert.equal(e4.grade.class, 'best');
  assert.equal(e4.grade.depth, 20);
  const d4 = await play('d2d4');
  assert.equal(d4.firstChoice, false);
  assert.equal(d4.grade.class, 'excellent');
  assert.ok(d4.expectedBefore - d4.expectedAfter < 0.02, 'the numbers agree with the class');
  assert.ok(!log.slice(searched).some((r) => r.fen === START_FEN), 'both graded by the lines the page showed: no new search of the start');
  const h4 = await play('h2h4');
  assert.equal(h4.grade.how, 'pair', 'a move outside the lines: the best move and it, in one search of the same position');
  assert.equal(h4.grade.class, 'blunder');
  assert.ok(log.some((r) => r.fen === START_FEN && r.searchmoves?.join() === 'e2e4,h2h4' && r.depth >= GRADE_DEPTH));
});

test('a move shown first only by a shallow step, then graded lower at depth, says so', async () => {
  // Shallow lines (depth 12, under the grading depth) show h4 first; the grading search at depth 18+ prefers e4.
  const engine = {
    async analyse(r) {
      const shallow = r.nodes !== undefined;
      const rows = r.fen === START_FEN ? (shallow ? [['h2h4', 40], ['e2e4', 30]] : r.searchmoves ? [['e2e4', 30], ['h2h4', -150]] : [['e2e4', 30], ['d2d4', 26]]) : [['e7e5', 20]];
      const ls = rows.slice(0, r.multipv ?? 1).map(([uci, score]) => ({ score, mate: null, depth: shallow ? 12 : r.depth, pv: [uci] }));
      return { bestmove: ls[0].pv[0], score: ls[0].score, mate: null, depth: ls[0].depth, pv: ls[0].pv, lines: ls };
    },
  };
  const grader = createGrader((r) => engine.analyse(r), { multipv: MULTIPV });
  const shown = [];
  await runAnalysis({ engine, fen: START_FEN, steps: [100000], grader, onUpdate: (u) => { if (u.type === 'best') shown.push(...u.verdict.moves.map((m) => ({ uci: m.uci, depth: u.depth }))); } });
  const updates = [];
  await runAnalysis({ engine, fen: childFen(START_FEN, 'h2h4'), previous: { fen: START_FEN, move: 'h2h4' }, steps: [100000], grader, shown: () => shown, onUpdate: (u) => updates.push(u) });
  const why = updates.find((u) => u.type === 'why');
  assert.equal(why.grade.class, 'mistake');
  assert.equal(why.shownAt, 12, 'the card says it was the first choice at depth 12');
  assert.ok(why.grade.depth >= GRADE_DEPTH);
});

// ---------------------------------------------------------------- with Stockfish: the page's own flow

const POSITIONS = (() => {
  const out = [];
  for (const g of SAMPLE_GAMES) for (const p of walk(g.moves).slice(1, -1)) if (!p.terminal) out.push(p.fen);
  return out.filter((f, i) => i % 4 === 1).slice(0, 32);
})();
// Small limits keep it quick: the page's steps here reach about depth 10 to 13, and the grader's own searches go
// from depth 9 to 11. The rule does not depend on the depth (the PR reports a run at the page's real limits).
const STEPS_SMALL = [20000, 60000];
const SMALL = { depth: 9, maxDepth: 11 };

test('Stockfish: on the analysis board, the engine\'s first line played is never graded below best, a line level with it never below excellent',
  { skip: SKIP, timeout: 600000 }, async () => {
    assert.ok(POSITIONS.length >= 30, `${POSITIONS.length} positions`);
    const sf = new StockfishEngine({ createWorker: nodeWorker });
    await sf.ready;
    try {
      const engine = new CachedEngine(sf);
      const grader = createGrader((r) => engine.analyse(r), { multipv: MULTIPV, limit: SMALL });
      const problems = [];
      let checked = 0;
      for (const fen of POSITIONS) {
        const bests = [];
        await runAnalysis({ engine, fen, steps: STEPS_SMALL, grader, onUpdate: (u) => { if (u.type === 'best') bests.push(u); } });
        const last = bests[bests.length - 1];
        const top = last.moves[0];
        // the first line, and every line within 2 centipawns of it, as the Engine card shows them
        const level = last.moves.slice(1).filter((m) => top.score.mate === null && m.score.mate === null && Math.abs(top.score.cp - m.score.cp) <= 2);
        for (const m of [top, ...level]) {
          const updates = [];
          await runAnalysis({ engine, fen: childFen(fen, m.uci), previous: { fen, move: m.uci }, steps: STEPS_SMALL, grader, onUpdate: (u) => updates.push(u) });
          const why = updates.find((u) => u.type === 'why');
          checked += 1;
          if (m === top && !(why.firstChoice && why.grade.class === 'best')) problems.push([fen, m.uci, 'first line', why.grade?.class]);
          if (m !== top && !['best', 'excellent'].includes(why.grade?.class)) problems.push([fen, m.uci, 'level line', why.grade?.class]);
        }
      }
      assert.ok(checked >= 30);
      assert.deepEqual(problems, []);
    } finally {
      sf.terminate();
    }
  });
