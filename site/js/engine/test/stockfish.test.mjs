import test from 'node:test';
import assert from 'node:assert/strict';
import { StockfishEngine, parseInfo, parseBestmove, goCommand } from '../stockfish.js';
import { nodeWorker, SKIP } from './node-worker.mjs';

// ---------------------------------------------------------------- the protocol, with a scripted worker

/** A worker that answers UCI like Stockfish, from `script(command, send)`; records every command. */
function fakeWorker(script = () => {}) {
  const worker = {
    log: [],
    onmessage: null,
    onerror: null,
    terminated: false,
    reply: (line) => queueMicrotask(() => worker.onmessage?.({ data: line })),
    postMessage(command) {
      worker.log.push(command);
      if (command === 'uci') { worker.reply('id name Stockfish 19 (lite)'); worker.reply('uciok'); return; }
      if (command === 'isready') { worker.reply('readyok'); return; }
      script(command, worker.reply, worker);
    },
    terminate() { worker.terminated = true; },
  };
  return worker;
}
const engineOver = (worker) => new StockfishEngine({ createWorker: () => worker });

test('info lines: exact scores, bounds, mate and the pv', () => {
  assert.deepEqual(parseInfo('info depth 12 seldepth 18 multipv 2 score cp -34 nodes 9000 nps 1000 time 9 pv e7e5 g1f3'),
    { depth: 12, multipv: 2, score: -34, mate: null, bound: null, nodes: 9000, pv: ['e7e5', 'g1f3'] });
  const mate = parseInfo('info depth 9 score mate -3 nodes 10 pv a1a2');
  assert.equal(mate.mate, -3);
  assert.equal(mate.score, null);
  assert.equal(parseInfo('info depth 5 score cp 10 lowerbound nodes 1 pv e2e4').bound, 'lower');
  assert.equal(parseInfo('info depth 5 score cp 10 upperbound nodes 1 pv e2e4').bound, 'upper');
  assert.equal(parseInfo('info string NNUE evaluation using nn.nnue'), null);
  assert.equal(parseInfo('info depth 5 currmove e2e4 currmovenumber 1'), null);
  assert.equal(parseInfo('bestmove e2e4'), null);
});

test('bestmove lines', () => {
  assert.equal(parseBestmove('bestmove e2e4 ponder e7e5'), 'e2e4');
  assert.equal(parseBestmove('bestmove (none)'), null);
  assert.equal(parseBestmove('info depth 1'), undefined);
});

test('a request must carry a depth or node limit, never time', () => {
  assert.equal(goCommand({ nodes: 5000 }), 'go nodes 5000');
  assert.equal(goCommand({ depth: 12 }), 'go depth 12');
  assert.equal(goCommand({ nodes: 5000, depth: 12 }), 'go nodes 5000 depth 12');
  assert.throws(() => goCommand({}), /never limited by time/);
  assert.throws(() => goCommand({ nodes: 0 }), RangeError);
  assert.throws(() => goCommand({ nodes: 1.5 }), RangeError);
  assert.throws(() => goCommand({ depth: 0 }), RangeError);
  assert.throws(() => goCommand({ movetime: 1000 }), /never limited by time/);
});

test('analyse sends one clean search and reads the answer', async () => {
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 1 multipv 1 score cp 10 nodes 20 pv e2e4');
      reply('info depth 2 multipv 1 score cp 25 lowerbound nodes 60 pv e2e4');
      reply('info depth 2 multipv 1 score cp 31 nodes 80 pv e2e4 e7e5');
      reply('bestmove e2e4 ponder e7e5');
    }
  });
  const e = engineOver(w);
  await e.ready;
  assert.equal(e.engine, 'Stockfish 19 (lite)');
  const r = await e.analyse({ fen: 'startfen', nodes: 100 });
  assert.deepEqual(r, {
    bestmove: 'e2e4', engineBestmove: 'e2e4', score: 31, mate: null, depth: 2, nodes: 80, pv: ['e2e4', 'e7e5'], engine: 'Stockfish 19 (lite)',
    lines: [{ multipv: 1, score: 31, mate: null, depth: 2, nodes: 80, pv: ['e2e4', 'e7e5'] }],
    tops: [{ depth: 1, move: 'e2e4', score: 10, mate: null }, { depth: 2, move: 'e2e4', score: 31, mate: null }],
  });
  assert.deepEqual(w.log.slice(0, 3), ['uci', 'setoption name Threads value 1', 'setoption name Hash value 16']);
  const after = w.log.slice(w.log.indexOf('ucinewgame'));
  assert.deepEqual(after, ['ucinewgame', 'setoption name MultiPV value 1', 'position fen startfen', 'isready', 'go nodes 100']);
});

test('multipv returns the lines best first and the top-level fields are the first line', async () => {
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 4 multipv 2 score cp 5 nodes 100 pv d2d4');
      reply('info depth 4 multipv 1 score mate 2 nodes 100 pv d1h5 g7g6 h5f7');
      reply('info depth 4 multipv 3 score cp -20 nodes 100 pv a2a3');
      reply('bestmove d1h5');
    }
  });
  const e = engineOver(w);
  const r = await e.analyse({ fen: 'f', depth: 4, multipv: 3, moves: ['e2e4', 'e7e5'] });
  assert.deepEqual(r.lines.map((l) => l.multipv), [1, 2, 3]);
  assert.equal(r.mate, 2);
  assert.equal(r.score, null);
  assert.equal(r.bestmove, 'd1h5');
  assert.equal(r.lines[2].score, -20);
  assert.ok(w.log.includes('setoption name MultiPV value 3'));
  assert.ok(w.log.includes('position fen f moves e2e4 e7e5'));
  assert.ok(w.log.includes('go depth 4'));
});

test('an unfinished last iteration is not mixed into the answer, and bestmove is the first line\'s move', async () => {
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 10 multipv 1 score cp 29 nodes 100 pv g1f3 d7d5');
      reply('info depth 10 multipv 2 score cp 20 nodes 110 pv e2e4 e7e5');
      reply('info depth 11 multipv 1 score cp 30 upperbound nodes 150 pv h2h4');
      reply('info depth 11 multipv 1 score cp 35 nodes 160 pv e2e4 e7e5'); // depth 11 stops before line 2
      reply('bestmove h2h4');
    }
  });
  const r = await engineOver(w).analyse({ fen: 'f', nodes: 160, multipv: 2 });
  assert.deepEqual(r.lines.map((l) => [l.depth, l.pv[0], l.score]), [[10, 'g1f3', 29], [10, 'e2e4', 20]]);
  assert.equal(r.bestmove, 'g1f3');
  assert.equal(r.engineBestmove, 'h2h4');
  assert.equal(r.score, 29);
  assert.equal(r.depth, 10);
});

test('a position with fewer moves than multipv still returns its complete block', async () => {
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 3 multipv 1 score cp 10 nodes 10 pv a1a2');
      reply('info depth 3 multipv 2 score cp -50 nodes 10 pv a1b1');
      reply('info depth 4 multipv 1 score cp 12 nodes 20 pv a1a2');
      reply('info depth 4 multipv 2 score cp -40 nodes 20 pv a1b1');
      reply('bestmove a1a2');
    }
  });
  const r = await engineOver(w).analyse({ fen: 'f', depth: 4, multipv: 5 });
  assert.deepEqual(r.lines.map((l) => [l.depth, l.pv[0]]), [[4, 'a1a2'], [4, 'a1b1']]);
});

test('a finished position gives no move and no lines', async () => {
  const w = fakeWorker((command, reply) => { if (command.startsWith('go ')) { reply('info depth 0 score mate 0'); reply('bestmove (none)'); } });
  const r = await engineOver(w).analyse({ fen: 'mated', depth: 3 });
  assert.equal(r.bestmove, null);
  assert.equal(r.mate, 0);
  assert.equal(r.lines[0].mate, 0);
  const w2 = fakeWorker((command, reply) => { if (command.startsWith('go ')) reply('bestmove (none)'); });
  const r2 = await engineOver(w2).analyse({ fen: 'stalemate', depth: 3 });
  assert.deepEqual([r2.bestmove, r2.score, r2.mate, r2.lines], [null, 0, null, []]);
});

test('requests queue: a second search starts only after the first has ended', async () => {
  let running = 0;
  let peak = 0;
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      running += 1; peak = Math.max(peak, running);
      setTimeout(() => { running -= 1; reply('info depth 1 score cp 1 nodes 1 pv a2a3'); reply('bestmove a2a3'); }, 5);
    }
  });
  const e = engineOver(w);
  const results = await Promise.all([1, 2, 3].map((n) => e.analyse({ fen: `p${n}`, nodes: n })));
  assert.equal(peak, 1);
  assert.equal(results.length, 3);
  assert.deepEqual(w.log.filter((c) => c.startsWith('position')), ['position fen p1', 'position fen p2', 'position fen p3']);
});

test('every search starts from ucinewgame, which clears the hash', async () => {
  const w = fakeWorker((command, reply) => { if (command.startsWith('go ')) { reply('info depth 1 score cp 1 nodes 1 pv a2a3'); reply('bestmove a2a3'); } });
  const e = engineOver(w);
  await e.analyse({ fen: 'a', nodes: 1 });
  await e.analyse({ fen: 'a', nodes: 1 });
  assert.equal(w.log.filter((c) => c === 'ucinewgame').length, 2);
});

test('bad requests reject without touching the worker', async () => {
  const w = fakeWorker();
  const e = engineOver(w);
  await assert.rejects(e.analyse({ fen: 'x' }), /never limited by time/);
  await assert.rejects(e.analyse({ nodes: 5 }), /fen is required/);
  await assert.rejects(e.analyse({ fen: 'x', nodes: 5, multipv: 0 }), RangeError);
  await assert.rejects(e.analyse({ fen: 'x', nodes: 5, multipv: 99 }), RangeError);
  assert.equal(w.log.some((c) => c.startsWith('go')), false);
});

test('aborting a queued search drops it; aborting a running one stops the engine and rejects', async () => {
  const pending = [];
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) pending.push(reply);
    if (command === 'stop') { const r = pending.pop(); r('info depth 3 score cp 3 nodes 3 pv a2a3'); r('bestmove a2a3'); }
  });
  const e = engineOver(w);
  const first = new AbortController();
  const second = new AbortController();
  const a = e.analyse({ fen: 'a', nodes: 1e9, signal: first.signal });
  const b = e.analyse({ fen: 'b', nodes: 1e9, signal: second.signal });
  const c = e.analyse({ fen: 'c', nodes: 10 });
  await new Promise((r) => setTimeout(r, 10)); // a is running
  second.abort(); // queued
  await assert.rejects(b, { name: 'AbortError' });
  first.abort(); // running
  await assert.rejects(a, { name: 'AbortError' });
  assert.ok(w.log.includes('stop'));
  await new Promise((r) => setTimeout(r, 10));
  pending.pop()('bestmove c2c3'); // c runs next and ends
  assert.equal((await c).bestmove, 'c2c3');
  assert.equal(w.log.filter((x) => x.startsWith('position')).length, 2, 'b never reached the engine');
  await assert.rejects(e.analyse({ fen: 'd', nodes: 1, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('a worker that fails rejects the searches, and so does terminate()', async () => {
  const w = fakeWorker((command) => { if (command.startsWith('go ')) queueMicrotask(() => w.onerror({ message: 'boom' })); });
  const e = engineOver(w);
  await assert.rejects(e.analyse({ fen: 'a', nodes: 1 }), /boom/);
  await assert.rejects(e.analyse({ fen: 'b', nodes: 1 }), /boom/);

  const w2 = fakeWorker();
  const e2 = engineOver(w2);
  await e2.ready;
  e2.terminate();
  assert.ok(w2.terminated);
  await assert.rejects(e2.analyse({ fen: 'a', nodes: 1 }), /ended/);
});

test('a worker that cannot start makes `ready` reject', async () => {
  const w = { postMessage() {}, terminate() {}, onmessage: null, onerror: null };
  const e = new StockfishEngine({ createWorker: () => w });
  queueMicrotask(() => w.onerror({ message: 'could not load stockfish.js' }));
  await assert.rejects(e.ready, /could not load/);
});

// ---------------------------------------------------------------- the real engine

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MIDDLE = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 9';
const real = () => new StockfishEngine({ createWorker: () => nodeWorker() });

test('real Stockfish: the same position and limit give the same answer twice, in any order', { skip: SKIP }, async () => {
  const e = real();
  try {
    await e.ready;
    assert.match(e.engine, /^Stockfish/);
    const first = await e.analyse({ fen: MIDDLE, nodes: 20000, multipv: 3 });
    await e.analyse({ fen: START, nodes: 5000 }); // something else in between
    const again = await e.analyse({ fen: MIDDLE, nodes: 20000, multipv: 3 });
    assert.deepEqual(again, first);
    assert.equal(first.lines.length, 3);
    assert.ok(first.nodes >= 20000 && first.nodes < 30000, `nodes ${first.nodes}`);
    assert.equal(first.bestmove, first.lines[0].pv[0]);
    // a second engine process, same answer
    const other = real();
    try { assert.deepEqual(await other.analyse({ fen: MIDDLE, nodes: 20000, multipv: 3 }), first); } finally { other.terminate(); }
  } finally { e.terminate(); }
});

test('real Stockfish: with node limits the lines are one consistent iteration', { skip: SKIP }, async () => {
  const e = real();
  try {
    const fens = [
      MIDDLE, START,
      'r5nr/pp3k1p/n2p1qp1/P1p1pQ2/1Pb4P/N1b2N2/R2PPP2/2B1KB1R w K - 2 17',
      'rnbqkbnr/ppppp2p/6p1/5p2/3P4/N7/PPP1PPPP/R1BQKBNR w KQkq - 0 3',
      'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 4 5',
      '2rq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2QR1K1 w - - 0 11',
      'r4rk1/1pp2ppp/p1np1n2/2b1p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1 w - - 0 9',
      '8/5pk1/6p1/3R4/5P2/6P1/5K2/3r4 w - - 0 40',
    ];
    for (const fen of fens) {
      for (const nodes of [3000, 12000]) {
        for (const multipv of [1, 3]) {
          const r = await e.analyse({ fen, nodes, multipv });
          const tag = `${fen} nodes ${nodes} multipv ${multipv}`;
          assert.equal(r.bestmove, r.lines[0].pv[0], tag);
          assert.equal(new Set(r.lines.map((l) => l.pv[0])).size, r.lines.length, `distinct first moves, ${tag}`);
          assert.equal(new Set(r.lines.map((l) => l.depth)).size, 1, `one depth, ${tag}`);
          for (let i = 1; i < r.lines.length; i += 1) assert.ok((r.lines[i - 1].score ?? 1e5) >= (r.lines[i].score ?? 1e5), `scores not increasing, ${tag}`);
        }
      }
    }
  } finally { e.terminate(); }
});

test('real Stockfish: depth limit, multipv ordering, mate and finished positions', { skip: SKIP }, async () => {
  const e = real();
  try {
    const d = await e.analyse({ fen: START, depth: 8 });
    assert.equal(d.depth, 8);
    assert.match(d.bestmove, /^[a-h][1-8][a-h][1-8]/);
    assert.equal(d.mate, null);
    assert.ok(Math.abs(d.score) < 100);

    const m = await e.analyse({ fen: MIDDLE, depth: 6, multipv: 4 });
    assert.equal(m.lines.length, 4);
    assert.deepEqual(m.lines.map((l) => l.multipv), [1, 2, 3, 4]);
    for (let i = 1; i < m.lines.length; i += 1) assert.ok(m.lines[i - 1].score >= m.lines[i].score, 'best line first');
    assert.equal(new Set(m.lines.map((l) => l.pv[0])).size, 4, 'four different first moves');

    // back-rank mate in one: Ra8#
    const mate = await e.analyse({ fen: '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', depth: 6 });
    assert.equal(mate.mate, 1);
    assert.equal(mate.score, null);
    assert.equal(mate.bestmove, 'a1a8');
    // the same position from the loser's side: mated in one
    const mated = await e.analyse({ fen: '6k1/5ppp/8/8/8/8/8/R3K3 b - - 0 1', depth: 6 });
    assert.equal(typeof mated.score, 'number');
    // checkmate on the board: no move, mated now
    const done = await e.analyse({ fen: 'R5k1/5ppp/8/8/8/8/8/4K3 b - - 0 1', depth: 4 });
    assert.equal(done.bestmove, null);
    assert.equal(done.mate, 0);
    // fewer legal moves than multipv
    const few = await e.analyse({ fen: '7k/8/8/8/8/8/5q2/7K w - - 0 1', depth: 4, multipv: 5 });
    assert.ok(few.lines.length <= 2 && few.lines.length >= 1);
  } finally { e.terminate(); }
});

test('real Stockfish: the side to move is the point of view, and moves can follow the fen', { skip: SKIP }, async () => {
  const e = real();
  try {
    // white is a queen up, with white to move and then with black to move
    const fen = 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
    const white = await e.analyse({ fen: `${fen} w KQkq - 0 1`, depth: 6 });
    const black = await e.analyse({ fen: `${fen} b KQkq - 0 1`, depth: 6 });
    assert.ok(white.score > 300, String(white.score));
    assert.ok(black.score < -300, String(black.score));
    const viaMoves = await e.analyse({ fen: START, depth: 5, moves: ['e2e4'] });
    const direct = await e.analyse({ fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', depth: 5 });
    assert.equal(viaMoves.bestmove, direct.bestmove);
  } finally { e.terminate(); }
});

// ---------------------------------------------------------------- grading requests (#347)

test('searchmoves goes on the go command, after the limit, and is checked', () => {
  assert.equal(goCommand({ depth: 18, searchmoves: ['e2e4', 'g1f3'] }), 'go depth 18 searchmoves e2e4 g1f3');
  assert.equal(goCommand({ depth: 18, searchmoves: ['e7e8q'] }), 'go depth 18 searchmoves e7e8q');
  assert.throws(() => goCommand({ depth: 18, searchmoves: [] }), RangeError);
  assert.throws(() => goCommand({ depth: 18, searchmoves: ['e2e4; quit'] }), RangeError);
  assert.throws(() => goCommand({ searchmoves: ['e2e4'] }), /never limited by time/);
});

test('until ends the search at a finished iteration, and the answer is that iteration', async () => {
  const asked = [];
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 1 multipv 1 score cp 10 nodes 10 pv e2e4');
      reply('info depth 1 multipv 2 score cp 5 nodes 10 pv d2d4');
      reply('info depth 2 multipv 1 score cp 20 nodes 30 pv d2d4 d7d5');
      reply('info depth 2 multipv 2 score cp 12 nodes 40 pv e2e4 e7e5'); // the last line of depth 2: depth 2 is finished
      reply('info depth 3 multipv 1 score cp 25 nodes 90 pv g1f3'); // sent before the stop arrives: not used
    }
    if (command === 'stop') reply('bestmove g1f3');
  });
  const r = await engineOver(w).analyse({ fen: 'f', depth: 22, multipv: 2, until: (v) => { asked.push([v.depth, v.lines.map((l) => l.pv[0]), v.tops.map((t) => t.move)]); return v.depth >= 2; } });
  assert.deepEqual(asked, [[1, ['e2e4', 'd2d4'], ['e2e4']], [2, ['d2d4', 'e2e4'], ['e2e4', 'd2d4']]]);
  assert.ok(w.log.includes('stop'));
  assert.deepEqual(r.lines.map((l) => [l.depth, l.pv[0], l.score]), [[2, 'd2d4', 20], [2, 'e2e4', 12]]);
  assert.equal(r.bestmove, 'd2d4');
  assert.equal(r.depth, 2);
  assert.deepEqual(r.tops.map((t) => t.move), ['e2e4', 'd2d4']);
});

test('an unfinished iteration is never handed to until (a line still at the depth before)', async () => {
  const asked = [];
  const w = fakeWorker((command, reply) => {
    if (command.startsWith('go ')) {
      reply('info depth 4 multipv 1 score cp 10 nodes 10 pv e2e4');
      reply('info depth 4 multipv 2 score cp 5 nodes 10 pv d2d4');
      reply('info depth 5 multipv 1 score cp 11 nodes 20 pv e2e4'); // depth 5, line 1 done: depth 4 is finished
      reply('info depth 4 multipv 2 score cp 5 nodes 20 pv d2d4'); // line 2 not searched at depth 5 yet
      reply('info depth 5 multipv 2 score cp 3 upperbound nodes 25 pv d2d4');
      reply('info depth 5 multipv 2 score cp 2 nodes 30 pv c2c4');
      reply('bestmove e2e4');
    }
  });
  const r = await engineOver(w).analyse({ fen: 'f', depth: 5, multipv: 2, until: (v) => { asked.push(v.depth); return false; } });
  assert.deepEqual(asked, [4, 5]);
  assert.deepEqual(r.lines.map((l) => [l.depth, l.pv[0]]), [[5, 'e2e4'], [5, 'c2c4']]);
});

test('with the real engine, a search ended by until at depth d gives what a search to depth d gives', { skip: SKIP }, async () => {
  const e = new StockfishEngine({ createWorker: nodeWorker });
  try {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const plain = await e.analyse({ fen, depth: 10, multipv: 2 });
    const cut = await e.analyse({ fen, depth: 16, multipv: 2, until: (v) => v.depth >= 10 });
    assert.deepEqual(cut.lines, plain.lines);
    assert.equal(cut.depth, 10);
    const pair = await e.analyse({ fen, depth: 10, multipv: 2, searchmoves: ['a2a3', 'f1b5'] });
    assert.deepEqual(pair.lines.map((l) => l.pv[0]).sort(), ['a2a3', 'f1b5']);
  } finally {
    e.terminate();
  }
});
