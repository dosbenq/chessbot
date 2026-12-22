import test from 'node:test';
import assert from 'node:assert/strict';
import { gradingOrder, engineCount, SWING, reviewGame, readCache, cacheKey, walk, MULTIPV, GRADE_DEPTH, MAX_DEPTH, QUICK_DEPTH, dropOld } from '../analyse.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, m };
};
// An engine whose best line is always the move played next in the game, so every position needs one search.
const MOVES = ['e2e4', 'e7e5', 'g1f3'];
const fake = (best = (fen) => MOVES[walk(MOVES).findIndex((p) => p.fen === fen)] ?? 'a2a3') => {
  const e = {
    calls: [], engine: 'Fake 1',
    analyse: async (req) => {
      e.calls.push(req);
      const depth = Math.min(req.depth ?? GRADE_DEPTH, GRADE_DEPTH); // the quick look stops at its own depth
      const top = best(req.fen, depth);
      const lines = [{ score: req.fen.length, mate: null, depth, pv: [top] }, { score: req.fen.length - 40, mate: null, depth, pv: ['h2h3'] }].slice(0, req.multipv);
      req.until?.({ depth, lines, tops: [] });
      return { score: lines[0].score, mate: null, bestmove: top, depth, pv: lines[0].pv, lines };
    },
  };
  return e;
};

test('every position is searched once, by depth (never nodes), with two lines, and each move is graded', async () => {
  const e = fake();
  const seen = [];
  const r = await reviewGame({ gameId: 'g1', moves: MOVES, engines: [e, fake()], storage: memory(), quick: false, onPosition: (k, p, g) => seen.push(k) });
  assert.equal(r.positions.length, MOVES.length + 1);
  assert.equal(r.grades.length, MOVES.length);
  assert.ok(r.grades.every((g) => g.class === 'best' && g.depth === GRADE_DEPTH));
  assert.equal(r.cached, false);
  assert.ok(e.calls.every((c) => c.depth === MAX_DEPTH && c.nodes === undefined && c.multipv === MULTIPV && typeof c.until === 'function'));
  assert.deepEqual(seen.sort(), [0, 1, 2, 3], 'every position is reported as it is done');
});

test('a move outside the best lines is graded against the best one inside one more search of that position', async () => {
  const e = fake(() => 'd2d4'); // the engine never likes the game's moves
  const pair = (req) => req.searchmoves;
  const wrapped = { engine: 'Fake', analyse: async (req) => {
    if (pair(req)) return { lines: [{ score: 30, mate: null, depth: GRADE_DEPTH, pv: [req.searchmoves[0]] }, { score: -60, mate: null, depth: GRADE_DEPTH, pv: [req.searchmoves[1]] }] };
    return e.analyse(req);
  } };
  const r = await reviewGame({ gameId: 'g2', moves: MOVES, engines: wrapped, storage: memory() });
  assert.equal(r.grades[0].how, 'pair');
  assert.equal(r.grades[0].best, 'd2d4');
  assert.ok(['inaccuracy', 'mistake'].includes(r.grades[0].class));
});

test('the answers are kept under the engine, depth and game and reused; old shallow reviews are dropped', async () => {
  const store = memory();
  store.setItem('gapfinder.review.v2.stockfish-19.0.2-lite.40000n.2l.g7', '{}');
  const first = await reviewGame({ gameId: 'g7', moves: MOVES, engines: fake(), storage: store });
  assert.ok(store.m.has(cacheKey('g7')));
  assert.match(cacheKey('g7'), /^gapfinder\.review\.v3\.stockfish-19\.0\.2-lite\.d18-22\.2l\.g7$/);
  assert.equal(store.m.has('gapfinder.review.v2.stockfish-19.0.2-lite.40000n.2l.g7'), false);
  assert.equal(readCache('g7', MOVES, { getItem: () => store.m.get(cacheKey('g7')).replace('"depth":18', '"depth":12') }), null); // another limit
  const b = fake();
  const second = await reviewGame({ gameId: 'g7', moves: MOVES, engines: b, storage: store });
  assert.equal(b.calls.length, 0);
  assert.equal(second.cached, true);
  assert.deepEqual(second.positions, first.positions);
  assert.deepEqual(second.grades, first.grades);
  assert.equal(readCache('g7', ['e2e4'], store), null); // another game under the same id is not reused
});

test('a review left halfway goes on from where it stopped', async () => {
  const six = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'];
  const best = (fen) => six[walk(six).findIndex((p) => p.fen === fen)] ?? 'a2a3';
  const store = memory();
  const stop = new AbortController();
  const e = fake(best);
  const slow = { engine: 'Fake', analyse: async (req) => { if (e.calls.length >= 5) stop.abort(); return e.analyse(req); } };
  await assert.rejects(reviewGame({ gameId: 'h', moves: six, engines: slow, storage: store, signal: stop.signal, quick: false }));
  const kept = readCache('h', six, store);
  assert.equal(kept.done, false);
  const left = kept.positions.map((p, k) => (p ? null : k)).filter((k) => k !== null);
  assert.ok(left.length >= 1 && left.length <= 2, 'every finished position is kept, not only some of them');
  const b = fake(best);
  const quickSeen = [];
  const r = await reviewGame({ gameId: 'h', moves: six, engines: b, storage: store, onPosition: (k, p, g, o) => { if (o?.provisional) quickSeen.push(k); } });
  assert.ok(r.positions.every(Boolean));
  assert.equal(b.calls.filter((c) => c.depth !== QUICK_DEPTH).length, left.length, 'only the positions not kept are searched');
  assert.deepEqual(quickSeen, left, 'and only they get a quick look');
});

test('a mated position is not searched', async () => {
  const mated = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
  const e = fake((fen) => mated[walk(mated).findIndex((p) => p.fen === fen)] ?? 'a2a3');
  const r = await reviewGame({ gameId: 'm', moves: mated, engines: e, storage: memory() });
  assert.equal(e.calls.filter((c) => c.depth === QUICK_DEPTH).length, mated.length, 'not in the quick look either');
  assert.equal(e.calls.filter((c) => c.depth !== QUICK_DEPTH).length, mated.length);
  assert.equal(r.positions[mated.length].mate, 0);
  assert.equal(walk(mated)[1].san, 'f3');
});

test('a game that could not be kept is still returned, and says it was not stored', async () => {
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const r = await reviewGame({ gameId: 'q1', moves: MOVES, engines: fake(), storage: full });
  assert.equal(r.positions.length, MOVES.length + 1);
  assert.equal(r.stored, false);
  const ok = await reviewGame({ gameId: 'q2', moves: MOVES, engines: fake(), storage: memory() });
  assert.equal(ok.stored, true);
});

// ---- the quick look first (#347 follow-up)

test('a first review shows a quick look of every move first, then replaces each mark with its grade', async () => {
  const e = fake();
  const events = [];
  const store = memory();
  const r = await reviewGame({
    gameId: 'two', moves: MOVES, engines: [e, fake()], storage: store,
    onPosition: (k, p, g, o) => events.push({ k, p, g, provisional: !!o?.provisional }),
    onQuickDone: () => events.push('quick done'),
  });
  const cut = events.indexOf('quick done');
  assert.ok(cut > 0, 'the quick look ends before the grading searches report');
  const quick = events.slice(0, cut);
  const final = events.slice(cut + 1);
  assert.deepEqual(quick.map((x) => x.k).sort(), [0, 1, 2, 3], 'every position has a quick look');
  assert.ok(quick.every((x) => x.provisional && x.p.provisional && x.p.depth === QUICK_DEPTH));
  assert.ok(quick.filter((x) => x.k < MOVES.length).every((x) => x.g.provisional && x.g.depth === QUICK_DEPTH && x.g.class === 'best'));
  assert.deepEqual(final.map((x) => x.k).sort(), [0, 1, 2, 3], 'then every position gets its final grade');
  assert.ok(final.every((x) => !x.provisional && !x.p.provisional && x.p.depth === GRADE_DEPTH));
  assert.ok(r.grades.every((g) => !g.provisional && g.depth === GRADE_DEPTH));
  // depth only, both passes
  assert.ok(e.calls.every((c) => c.nodes === undefined && [QUICK_DEPTH, MAX_DEPTH].includes(c.depth)));
  // nothing of the quick look is kept
  assert.doesNotMatch(store.m.get(cacheKey('two')), /provisional/);
  assert.equal(readCache('two', MOVES, store).done, true);
});

test('the quick look grades by the same rule inside its own search: its first choice is never marked down', async () => {
  // At the quick depth the engine likes the game's move; deeper it prefers d2d4 and the game's move is worse.
  const game = (fen) => MOVES[walk(MOVES).findIndex((p) => p.fen === fen)] ?? 'a2a3';
  const e = fake((fen, depth) => (depth <= QUICK_DEPTH ? game(fen) : 'd2d4'));
  const wrapped = { engine: 'Fake', analyse: async (req) => {
    if (req.searchmoves) {
      const lines = [{ score: 30, mate: null, depth: GRADE_DEPTH, pv: [req.searchmoves[0]] }, { score: -60, mate: null, depth: GRADE_DEPTH, pv: [req.searchmoves[1]] }];
      req.until?.({ depth: GRADE_DEPTH, lines });
      return { lines };
    }
    return e.analyse(req);
  } };
  const quick = new Map();
  const r = await reviewGame({ gameId: 'rule', moves: MOVES, engines: wrapped, storage: memory(), onPosition: (k, p, g, o) => { if (o?.provisional && g) quick.set(k, g); } });
  for (const [, g] of quick) assert.equal(g.class, 'best', 'the quick search\'s own first choice is best in the quick look');
  assert.ok(r.grades.every((g) => g.class !== 'best' && g.how === 'pair'), 'the deeper search grades it again, against its own best move');
});

test('a review kept whole opens at once, with no quick look', async () => {
  const store = memory();
  await reviewGame({ gameId: 'k', moves: MOVES, engines: fake(), storage: store });
  const b = fake();
  let quickDone = false;
  const marks = [];
  const r = await reviewGame({ gameId: 'k', moves: MOVES, engines: b, storage: store, onQuickDone: () => { quickDone = true; }, onPosition: (k, p, g, o) => marks.push(!!o?.provisional) });
  assert.equal(r.cached, true);
  assert.equal(b.calls.length, 0);
  assert.equal(quickDone, false);
  assert.ok(marks.every((x) => x === false));
});

// ---- the biggest swings first (#358)

test('the grading order: the biggest losses first with the positions their mark needs, then the rest in game order', () => {
  const losses = [0, 0.01, 0.06, 0, 0, 0.3, 0, SWING - 0.001];
  assert.deepEqual(gradingOrder(9, losses), [5, 6, 4, 2, 3, 1, 0, 7, 8]);
  assert.deepEqual(gradingOrder(4, [0.2, null, null]), [0, 1, 2, 3], 'nothing before the first move');
  assert.deepEqual(gradingOrder(3), [0, 1, 2], 'without a quick look: game order');
});

test('the engines: more on a machine with cores to spare, never none, never more than before on a phone', () => {
  assert.deepEqual([undefined, 1, 2, 3, 4, 6, 8, 10, 32].map((c) => engineCount(c)), [1, 1, 1, 2, 3, 4, 6, 6, 6]);
  assert.deepEqual([4, 6, 8].map((c) => engineCount(c, { touch: true })), [3, 3, 3]);
});

test('the order and the number of engines never change an answer', async () => {
  // the last move is a swing for the quick look, so it is graded first; a plain run goes in game order
  const swing = MOVES.length - 1;
  const at = (fen) => walk(MOVES).findIndex((p) => p.fen === fen);
  const make = () => ({ engine: 'Fake', analyse: async (req) => {
    const depth = Math.min(req.depth, GRADE_DEPTH);
    const k = at(req.fen);
    const moves = req.searchmoves ?? [k === swing ? 'd2d4' : MOVES[k] ?? 'a2a3', 'h2h3'];
    const lines = moves.map((m, i) => ({ score: 50 - i * 150 + k, mate: null, depth, pv: [m] }));
    req.until?.({ depth, lines, tops: [] });
    return { score: lines[0].score, mate: null, bestmove: moves[0], depth, pv: lines[0].pv, lines };
  } });
  const run = async (n, quick) => {
    const order = [];
    const r = await reviewGame({ gameId: 'o', moves: MOVES, engines: Array.from({ length: n }, make), storage: memory(), quick, onPosition: (k, p, g, o) => { if (!o.provisional) order.push(k); } });
    return { r, order };
  };
  const plain = await run(1, false);
  const swings = await run(1, true);
  const many = await run(3, true);
  assert.deepEqual(plain.order, [0, 1, 2, 3]);
  assert.deepEqual(swings.order, [swing, swing + 1, swing - 1, 0]);
  for (const x of [swings, many]) {
    assert.deepEqual(x.r.positions, plain.r.positions);
    assert.deepEqual(x.r.grades, plain.r.grades);
  }
});

test('a mated end is known at once, so the quick look covers every move', async () => {
  const mated = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
  const seen = new Set();
  let atQuickDone = null;
  await reviewGame({ gameId: 'm2', moves: mated, engines: fake((fen) => mated[walk(mated).findIndex((p) => p.fen === fen)] ?? 'a2a3'), storage: memory(), onPosition: (k) => seen.add(k), onQuickDone: () => { atQuickDone = [...seen].sort(); } });
  assert.deepEqual(atQuickDone, [0, 1, 2, 3, 4]);
});
