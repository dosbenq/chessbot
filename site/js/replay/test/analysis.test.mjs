// One analysis per position (#292): consistent verdicts, every good move accepted, critical positions only.
//   node --test site/js/replay/test/analysis.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { createAnalysis, GOOD_LOSS, CRITICAL_GAP, costPoints, DEEP_LIMIT } from '../analysis.js';
import { createSession, listMoments } from '../session.js';
import { SAMPLE_GAMES } from '../sample.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';

const START = new Chess().fen();
const after = (fen, uci) => { const c = new Chess(fen); c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) }); return c.fen(); };

// centipawns for the mover, by move, at START; the root lines carry the same numbers (and the root is "deeper": +50)
function fakeEngine(cp, { noisy = false } = {}) {
  const childCp = new Map(Object.entries(cp).map(([u, v]) => [after(START, u), v]));
  const log = [];
  let n = 0;
  const analyse = async ({ fen, multipv = 1, searchmoves }) => {
    log.push(fen);
    const wobble = noisy ? (n += 1) * 7 : 0; // history-dependent answers: a cache must hide this
    if (fen === START) {
      const ranked = Object.entries(cp).filter(([u]) => !searchmoves || searchmoves.includes(u)).sort((a, b) => b[1] - a[1]);
      const lines = ranked.slice(0, multipv).map(([u, v], i) => ({ multipv: i + 1, score: v + 50, mate: null, pv: [u, 'e7e5'] }));
      return { bestmove: ranked[0][0], score: lines[0].score, mate: null, pv: lines[0].pv, lines };
    }
    return { bestmove: 'e7e5', score: -childCp.get(fen) + wobble, mate: null, pv: ['e7e5'], lines: [] };
  };
  return { analyse, log };
}
const moment = (move) => ({ record: { fen: START, move, best: 'e2e4' } });

test('the best move is always accepted; moves within 0.05 are accepted, worse ones are not', async () => {
  const { analyse } = fakeEngine({ e2e4: 30, d2d4: 25, g1f3: 10, a2a3: -80, h2h4: -300 });
  const a = createAnalysis(analyse);
  assert.deepEqual(await a.judge(START, 'e2e4', 'e2e4'), { accepted: true, best: true, loss: 0, engine: true });
  assert.equal((await a.judge(START, 'e2e4', 'd2d4')).accepted, true);
  assert.equal((await a.judge(START, 'e2e4', 'g1f3')).accepted, true); // 20 cp is about 0.03
  assert.equal((await a.judge(START, 'e2e4', 'a2a3')).accepted, false);
  const h4 = await a.judge(START, 'e2e4', 'h2h4');
  assert.ok(h4.loss > GOOD_LOSS);
  assert.deepEqual(await a.alsoGood(START, 'e2e4'), ['d2d4', 'g1f3']);
  assert.deepEqual(await a.alsoGood(START, 'e2e4', ['g1f3', 'a2a3']), ['d2d4', 'g1f3'], 'an answer is listed only when it is good');
});

test('a rejected move reports a cost the footer agrees with', async () => {
  const a = createAnalysis(fakeEngine({ e2e4: 30, d2d4: 25, a2a3: -80 }).analyse);
  const r = await a.judge(START, 'e2e4', 'a2a3');
  assert.deepEqual([r.accepted, r.engine], [false, true]);
  assert.ok(costPoints(r.loss) > 5);
  assert.equal(costPoints(0.0506), 5.1);
  assert.equal(costPoints(0.0543), 5.5);
  assert.equal(costPoints(0.06), 6);
  assert.equal(costPoints(0.0500001), 5.1);
});

test('the best move is the grading search\'s first line, with its own line, and is always accepted (#347)', async () => {
  // the search after d2d4 would value it higher than e2e4 (a different search, a different depth): that no longer
  // makes the engine's own first choice a worse move
  const { analyse } = fakeEngine({ e2e4: 30, d2d4: 30, g1f3: 0 });
  const wrap = async (req) => {
    const r = await analyse(req);
    if (req.fen === START && !req.searchmoves) return { ...r, bestmove: 'e2e4', lines: [{ ...r.lines[0], pv: ['e2e4', 'e7e5'] }, { ...r.lines[1], pv: ['d2d4', 'd7d5'] }, ...r.lines.slice(2)] };
    return r.bestmove === 'e7e5' && req.fen === after(START, 'd2d4') ? { ...r, score: r.score - 20 } : r;
  };
  const p = await createAnalysis(wrap).prepare(moment('e2e4'));
  assert.equal(p.best, 'e2e4');
  assert.deepEqual(p.line, ['e2e4', 'e7e5']);
  assert.equal((await createAnalysis(wrap).judge(START, p.best, p.best)).accepted, true);
  const d4 = await createAnalysis(wrap).judge(START, 'e2e4', 'd2d4');
  assert.deepEqual([d4.accepted, d4.loss], [true, 0], 'a tie inside the one search is a tie');
});

test('the same position and the same answer give the same verdict every time, whatever was searched between', async () => {
  const { analyse, log } = fakeEngine({ e2e4: 30, d2d4: 25, g1f3: 10, a2a3: -80 }, { noisy: true });
  const a = createAnalysis(analyse);
  const first = [];
  for (const u of ['d2d4', 'g1f3', 'a2a3', 'e2e4']) first.push(await a.judge(START, 'e2e4', u));
  const calls = log.length;
  for (let i = 0; i < 3; i += 1) {
    for (const [k, u] of ['d2d4', 'g1f3', 'a2a3', 'e2e4'].entries()) assert.deepEqual(await a.judge(START, 'e2e4', u), first[k]);
  }
  assert.equal(log.length, calls, 'nothing is searched twice');
});

test('a position is critical when one move stands out, or a mistake was played; quiet positions are skipped', async () => {
  const lone = createAnalysis(fakeEngine({ e2e4: 200, d2d4: -10, g1f3: -20 }).analyse);
  const p1 = await lone.prepare(moment('e2e4')); // played the best, but it is the only good move
  assert.ok(p1.gap >= CRITICAL_GAP);
  assert.deepEqual([p1.critical, p1.why, p1.best], [true, 'gap', 'e2e4']);
  const quiet = createAnalysis(fakeEngine({ e2e4: 30, d2d4: 28, g1f3: 25, c2c4: 20 }).analyse);
  assert.equal((await quiet.prepare(moment('d2d4'))).critical, false);
  assert.equal((await quiet.prepare(moment('e2e4'))).critical, false);
  const blunder = await quiet.prepare(moment('g1f3'));
  assert.equal(blunder.critical, false, 'a 5 cp slip is not a mistake');
  const bad = createAnalysis(fakeEngine({ e2e4: 30, d2d4: 28, h2h4: -300 }).analyse);
  const p3 = await bad.prepare(moment('h2h4'));
  assert.deepEqual([p3.critical, p3.why], [true, 'loss']);
});

test('a session over prepared moments judges with the engine best and lists nothing twice', async () => {
  const g = SAMPLE_GAMES[0];
  const m = listMoments(g)[0];
  const { fen } = m.record;
  const c = new Chess(fen);
  const legal = c.moves({ verbose: true }).map((x) => x.from + x.to);
  const cp = Object.fromEntries(legal.slice(0, 4).map((u, i) => [u, 40 - i * 5]));
  const best = Object.keys(cp)[0];
  const analyse = async ({ fen: f, multipv = 1 }) => {
    if (f === fen) {
      const ranked = Object.entries(cp).slice(0, multipv);
      const lines = ranked.map(([u, v], i) => ({ multipv: i + 1, score: v, mate: null, pv: [u] }));
      return { bestmove: best, score: lines[0].score, mate: null, pv: [best], lines };
    }
    const k = Object.keys(cp).find((u) => { const cc = new Chess(fen); cc.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: 'q' }); return cc.fen() === f; });
    return { bestmove: 'x', score: k ? -cp[k] : 0, mate: null, pv: [], lines: [] };
  };
  const a = createAnalysis(analyse);
  const s = createSession({ game: g, moments: [{ ...m, record: { ...m.record, best } }], judge: (mm, u) => a.judge(mm.record.fen, mm.record.best, u) });
  const r = await s.submit(Object.keys(cp)[1]);
  assert.deepEqual([r.verdict, r.accepted], ['equal', true]);
});

test('real Stockfish: the same answer gets the same verdict, in any order, and the shown best is accepted', { skip: SKIP, timeout: 120000 }, async () => {
  const engine = new StockfishEngine({ createWorker: () => nodeWorker() });
  await engine.ready;
  try {
    const m = listMoments(SAMPLE_GAMES[0])[0];
    const { fen, move } = m.record;
    const run = async (order) => {
      const a = createAnalysis((req) => engine.analyse(req), { nodes: 4000 });
      const p = await a.prepare(m);
      assert.equal((await a.judge(fen, p.best, p.best)).accepted, true);
      const out = {};
      for (const u of order) out[u] = (await a.judge(fen, p.best, u)).accepted;
      return { p, out, also: await a.alsoGood(fen, p.best, [move]) };
    };
    const c = new Chess(fen);
    const answers = c.moves({ verbose: true }).map((x) => x.from + x.to).slice(0, 6);
    const one = await run(answers);
    const two = await run([...answers].reverse());
    assert.deepEqual(two.out, one.out);
    assert.deepEqual(two.also, one.also);
    assert.equal(one.p.best, two.p.best);
  } finally { engine.terminate(); }
});

test('a deep search shows only candidates near the best, from one search, and reports its progress', async () => {
  const eng = fakeEngine({ e2e4: 30, d2d4: 25, a2a3: -250, c2c3: -300, h2h4: -400 });
  const seen = [];
  const reqs = [];
  const a = createAnalysis(async (req) => { reqs.push(req); return eng.analyse(req); }, { limit: DEEP_LIMIT, multipv: 4, prune: true });
  const ranked = await a.rank(START, 'high', (p) => seen.push(p));
  assert.deepEqual(ranked.map((c) => c.uci), ['e2e4', 'd2d4'], 'a2a3 and h4 cannot be the best move');
  assert.equal(reqs.length, 1, 'the candidates are valued inside the one search');
  assert.equal(reqs[0].nodes, undefined);
  assert.ok(reqs[0].depth >= 18);
  assert.deepEqual(seen[seen.length - 1], { done: 1, total: 1 });
  // a move outside the lines: the best move and it, in one more search at the same depth
  const g = await a.grade(START, 'h2h4');
  assert.equal(reqs.at(-1).searchmoves.join(' '), 'e2e4 h2h4');
  assert.equal(g.class, 'blunder');
  const all = createAnalysis(fakeEngine({ e2e4: 30, d2d4: 25, a2a3: -250 }).analyse, { multipv: 4 });
  assert.equal((await all.rank(START)).length, 3);
});
