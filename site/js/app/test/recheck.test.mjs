// The second look at flagged moves (GF-2, #356), without a browser.
//   node --test site/js/app/test/recheck.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recheckGame, SCOUT_DEPTH, CLEAR } from '../recheck.js';
import { RECHECK_DEPTH } from '../depth.js';
import { GRADE_DEPTH } from '../../engine/grade.js';
import { analyseGames } from '../../gaps/index.js';

const PGN = '[White "me"]\n[Black "you"]\n[Result "0-1"]\n[TimeControl "600"]\n\n1. e4 { [%clk 0:09:50] } e5 2. Qh5 { [%clk 0:09:40] } Nc6 3. Qxe5+ { [%clk 0:09:30] } Nxe5 4. d4 { [%clk 0:09:20] } Ng6 0-1';
const HANG = 4; // the ply of 3. Qxe5+

/** The first pass, by an engine that answers from a script: Qxe5+ is a blunder, everything else is level. */
async function firstPass() {
  const engine = {
    engine: 'Scripted',
    async analyse({ fen }) {
      if (/ b .* 3$/.test(fen)) return { bestmove: 'c6e5', score: 900, mate: null, nodes: 5, pv: ['c6e5', 'd2d4', 'e5g6', 'g1f3'] };
      const quiet = / w /.test(fen) ? 'b1c3' : 'g8f6';
      return { bestmove: quiet, score: 0, mate: null, nodes: 5, pv: [quiet] };
    },
  };
  const one = await analyseGames({ games: [PGN], username: 'me', engine, nodes: 12000 });
  assert.deepEqual(one.games[0].gaps.map((g) => g.record.ply), [HANG], 'one move is flagged');
  return one;
}

const line = (pv, score, mate = null) => ({ multipv: 1, score: mate === null ? score : null, mate, depth: RECHECK_DEPTH, nodes: 9, pv });
/**
 * The deep engine: `best` is its line for the first pass's best move, `played` for the move played; `choice` is its own
 * first choice when it searches the whole position (`best` unless given).
 */
function deep({ best, played, choice = best }) {
  const calls = [];
  const value = (l) => (l.mate !== null ? Math.sign(l.mate) * 9999 : l.score);
  return {
    calls,
    analyse: async (req) => {
      calls.push(req);
      const lines = req.searchmoves
        ? req.searchmoves.map((m) => [best, played, choice].find((l) => l?.pv[0] === m)).filter(Boolean).sort((x, y) => value(y) - value(x))
        : [choice];
      return { ...lines[0], bestmove: lines[0].pv[0], lines };
    },
  };
}
const BEST = line(['b1c3', 'g8f6', 'h5f3', 'f8c5', 'f1c4', 'd7d6'], 30);
/** What was asked, in short: the depth and the moves searched (all of them: null). */
const asked = (eng) => eng.calls.map((c) => [c.depth, c.nodes, c.searchmoves ?? null]);
const PAIR = [18, undefined, ['b1c3', 'h5e5']];
const SCOUT = [SCOUT_DEPTH, undefined, null];

test('the depth is the grading depth of the site', () => assert.equal(RECHECK_DEPTH, GRADE_DEPTH));

test('a mistake that holds up gets the deeper scores and lines, and is labelled again', async () => {
  const one = await firstPass();
  const before = JSON.stringify(one);
  const eng = deep({ best: BEST, played: line(['h5e5', 'c6e5', 'g1f3', 'e5f3', 'g2f3'], -800) });
  const { one: out, dropped, evals } = await recheckGame(one, { analyse: eng.analyse });
  assert.equal(JSON.stringify(one), before, 'the first pass is not changed');
  assert.equal(dropped, 0);
  assert.deepEqual(asked(eng), [PAIR], 'one search: the best move of the first pass against the move played');
  const [{ record, gap }] = out.games[0].gaps;
  assert.equal(record.expected_before, 0.5431); // 30 centipawns on the report's 400-point curve
  assert.equal(record.expected_after, 0.0099); // 800 down
  assert.equal(record.drop, 0.5332);
  assert.equal(record.severity, 'blunder');
  assert.equal(record.best, 'b1c3');
  assert.deepEqual(record.best_line, ['b1c3', 'g8f6', 'h5f3', 'f8c5']);
  assert.deepEqual(record.reply_line, ['c6e5', 'g1f3', 'e5f3', 'g2f3']);
  assert.equal(gap.label, 'hung_piece');
  assert.deepEqual(evals.get(HANG), { score: -800, mate: null });
  // the same record everywhere, and nothing else touched
  assert.deepEqual(out.games[0].moves.find((m) => m.ply === HANG), record);
  assert.deepEqual(out.positions[0].record, record);
  assert.deepEqual(out.positions[0].gap, gap);
  assert.equal(out.positions[0].previous, 'b8c6');
  assert.deepEqual(out.games[0].moves.filter((m) => m.ply !== HANG), one.games[0].moves.filter((m) => m.ply !== HANG));
});

test('the shape is that of the first pass, for a move kept and for one dropped', async () => {
  const one = await firstPass();
  const shape = (x) => (Array.isArray(x) ? 'array' : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).map((k) => [k, shape(x[k])])) : typeof x);
  const at = (o) => o.games[0].moves.find((m) => m.ply === HANG);
  const kept = await recheckGame(one, { analyse: deep({ best: BEST, played: line(['h5e5', 'c6e5'], -800) }).analyse });
  assert.deepEqual(shape(at(kept.one)), shape(at(one)));
  assert.deepEqual(Object.keys(at(kept.one)), Object.keys(at(one)));
  assert.deepEqual(Object.keys(kept.one.games[0]), Object.keys(one.games[0]));
  assert.deepEqual(Object.keys(kept.one.positions[0]), Object.keys(one.positions[0]));
  const gone = await recheckGame(one, { analyse: deep({ best: BEST, played: line(['h5e5', 'c6e5'], 0) }).analyse });
  assert.deepEqual(Object.keys(at(gone.one)), Object.keys(at(one)));
});

test('a mistake that costs less than the threshold at depth 18 becomes an ordinary move', async () => {
  const one = await firstPass();
  const { one: out, dropped } = await recheckGame(one, { analyse: deep({ best: BEST, played: line(['h5e5', 'c6e5'], -60) }).analyse });
  assert.equal(dropped, 1);
  assert.deepEqual([out.games[0].gaps, out.positions], [[], []]);
  const m = out.games[0].moves.find((x) => x.ply === HANG);
  assert.deepEqual([m.severity, m.best_line, m.reply_line, m.drop], [null, [], [], 0.1286]);
  assert.equal(out.games[0].moves.length, one.games[0].moves.length);
});

test('a clear mistake takes one search; a doubtful or small loss gets a look for another best move first', async () => {
  const at = async (score, choice) => {
    const eng = deep({ best: BEST, played: line(['h5e5', 'c6e5'], score), choice });
    const { one, dropped } = await recheckGame(await firstPass(), { analyse: eng.analyse });
    return { asked: asked(eng), dropped, record: one.games[0].moves.find((m) => m.ply === HANG) };
  };
  // 30 down to -102 costs 0.186, to -82 costs 0.159 (over the threshold of 0.15, by less than CLEAR), to 0 costs 0.043
  assert.equal(CLEAR, 0.03);
  assert.deepEqual(await at(-102).then((r) => [r.asked, r.dropped]), [[PAIR], 0]);
  assert.deepEqual(await at(-82).then((r) => [r.asked, r.dropped]), [[PAIR, SCOUT], 0]);
  assert.deepEqual(await at(0).then((r) => [r.asked, r.dropped]), [[PAIR, SCOUT], 1]);
  // another best move there: it is compared at depth 18 too, and that comparison decides, either way
  const second = [18, undefined, ['h5f3', 'h5e5']];
  const found = await at(0, line(['h5f3', 'g8f6'], 150));
  assert.deepEqual([found.asked, found.dropped, found.record.best], [[PAIR, SCOUT, second], 0, 'h5f3']);
  const gone = await at(-82, line(['h5f3', 'g8f6'], 10));
  assert.deepEqual([gone.asked, gone.dropped, gone.record.severity], [[PAIR, SCOUT, second], 1, null]);
});

test('the move is not a mistake when nothing beats it at depth 18', async () => {
  const eng = deep({ best: BEST, played: line(['h5e5', 'c6e5'], 90) });
  assert.equal((await recheckGame(await firstPass(), { analyse: eng.analyse })).dropped, 1);
  const own = line(['h5e5', 'c6e5'], 90);
  const chosen = deep({ best: BEST, played: own, choice: own });
  assert.equal((await recheckGame(await firstPass(), { analyse: chosen.analyse })).dropped, 1);
  assert.equal(chosen.calls.length, 2, 'its own choice needs no comparison with itself');
});

test('mates count as won and lost; the endgame guard of the first pass is kept', async () => {
  const lost = await recheckGame(await firstPass(), { analyse: deep({ best: BEST, played: line(['h5e5', 'c6e5'], null, -3) }).analyse });
  const r = lost.one.games[0].gaps[0].record;
  assert.deepEqual([r.expected_after, r.severity], [0, 'blunder']);
  assert.deepEqual(lost.evals.get(HANG), { score: null, mate: -3 });

  const guarded = await firstPass();
  for (const m of [guarded.games[0].gaps[0].record, guarded.games[0].moves.find((x) => x.ply === HANG)]) m.endgame_guard = true;
  const played = line(['h5e5', 'c6e5'], -150); // a drop of 0.25: a mistake, but not under the guard
  assert.equal((await recheckGame(await firstPass(), { analyse: deep({ best: BEST, played }).analyse })).dropped, 0);
  assert.equal((await recheckGame(guarded, { analyse: deep({ best: BEST, played }).analyse })).dropped, 1);
});

test('a mistake the engine cannot confirm is not reported', async () => {
  const { one, dropped } = await recheckGame(await firstPass(), { analyse: async () => ({ bestmove: null, lines: [] }) });
  assert.equal(dropped, 1);
  assert.equal(one.games[0].moves.find((x) => x.ply === HANG).severity, null);
});

test('steps only go forward and end at the total; an abort stops before the next move', async () => {
  const steps = [];
  const eng = deep({ best: BEST, played: line(['h5e5', 'c6e5'], -800) });
  const analyse = async (req) => { for (const depth of [1, 6, 12, 18]) req.until?.({ depth, lines: [BEST], tops: [] }); return eng.analyse(req); };
  await recheckGame(await firstPass(), { analyse, onStep: (s) => steps.push(s) });
  const done = steps.map((s) => s.done);
  assert.deepEqual(done, [...done].sort((a, b) => a - b));
  assert.deepEqual([done[0], done.at(-1)], [0, 1]);
  assert.ok(done.length >= 6 && steps.every((s) => s.total === 1 && s.ply === HANG));
  const ctl = new AbortController();
  ctl.abort();
  const calls = eng.calls.length;
  await assert.rejects(firstPass().then((one) => recheckGame(one, { analyse: eng.analyse, signal: ctl.signal })), { name: 'AbortError' });
  assert.equal(eng.calls.length, calls);
});

test('the moves of a game are asked for together; an engine without searchmoves is still understood', async () => {
  const one = await firstPass();
  const twice = { ...one, games: [{ ...one.games[0], gaps: [one.games[0].gaps[0], one.games[0].gaps[0]] }] };
  let open = 0;
  let most = 0;
  const eng = deep({ best: BEST, played: line(['h5e5', 'c6e5'], -800) });
  await recheckGame(twice, { analyse: async (req) => { open += 1; most = Math.max(most, open); await null; open -= 1; return eng.analyse(req); } });
  assert.equal(most, 2);
  // one that only ever answers with its own first choice: the position after the move is searched instead
  const plain = async (req) => (/ b /.test(req.fen) ? { bestmove: 'c6e5', score: 700, mate: null, pv: ['c6e5'] } : { bestmove: 'b1c3', score: 30, mate: null, pv: ['b1c3'] });
  const { dropped, evals } = await recheckGame(one, { analyse: plain });
  assert.deepEqual([dropped, evals.get(HANG).score], [0, -700]);
});

test('a game with nothing flagged is handed back as it is, with no search', async () => {
  const one = await firstPass();
  const clean = { ...one, games: [{ ...one.games[0], gaps: [] }], positions: [] };
  const eng = deep({ best: BEST, played: null });
  assert.equal((await recheckGame(clean, { analyse: eng.analyse })).one, clean);
  assert.equal(eng.calls.length, 0);
});
