// Node tests for the pure parts of the analysis board (#212): input, score, sentences, and the
// analysis pipeline driven by a scripted engine (no WebAssembly needed).
//
//   node --test site/js/analysis/test/helpers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  START_FEN, looksLikeFen, readInput, withMove, moveRows, whiteScore, scoreText, barShare, scoreWords,
  passFen, describeFact, describeFacts, dropWords, buildGame, scoreFor, expectedOf,
  moveValue, bestVerdict, isRealThreat, threatText, severalWords,
} from '../helpers.js';
import { runAnalysis, CachedEngine } from '../analysis.js';

test('FEN and PGN are told apart', () => {
  assert.ok(looksLikeFen(START_FEN));
  assert.ok(looksLikeFen('8/8/8/4k3/8/8/4K3/8 w'));
  assert.ok(!looksLikeFen('1. e4 e5'));
  assert.equal(readInput('').ok, false);
  assert.equal(readInput('hello there').ok, false);
  assert.equal(readInput('8/8/8/8/8/8/8/8 w - - 0 1').ok, false, 'no kings');
  const fen = readInput('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w');
  assert.ok(fen.ok && fen.kind === 'fen');
  assert.match(fen.game.start, / w - - 0 1$/);
  const pgn = readInput('[White "A"]\n[Black "B"]\n\n1. e4 e5 2. Nf3 *');
  assert.ok(pgn.ok && pgn.kind === 'pgn');
  assert.deepEqual(pgn.game.moves, ['e2e4', 'e7e5', 'g1f3']);
  assert.deepEqual(pgn.game.sans, ['e4', 'e5', 'Nf3']);
  assert.equal(pgn.game.fens.length, 4);
});

test('a move at the end extends the game, another one replaces the rest', () => {
  const game = readInput('1. e4 e5 2. Nf3 *').game;
  assert.deepEqual(withMove(game, 3, 'b8c6').game.moves, ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
  const same = withMove(game, 1, 'e7e5');
  assert.equal(same.game, game);
  assert.equal(same.ply, 2);
  const changed = withMove(game, 1, 'c7c5');
  assert.deepEqual(changed.game.moves, ['e2e4', 'c7c5']);
  assert.equal(changed.ply, 2);
});

test('move rows, also from a position with black to move', () => {
  const rows = moveRows(readInput('1. e4 e5 2. Nf3 *').game);
  assert.deepEqual(rows.map((r) => [r.number, r.white?.san, r.black?.san]), [[1, 'e4', 'e5'], [2, 'Nf3', undefined]]);
  const black = moveRows(buildGame('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', ['e7e5', 'g1f3']));
  assert.equal(black[0].white, null);
  assert.equal(black[0].black.san, 'e5');
  assert.equal(black[1].white.san, 'Nf3');
});

test('scores: side to move to white, text, bar and words', () => {
  assert.deepEqual(whiteScore({ score: 50, mate: null }, false), { cp: -50, mate: null });
  assert.deepEqual(whiteScore({ score: 0, mate: 2 }, false), { cp: null, mate: -2 });
  assert.equal(scoreText({ cp: 35, mate: null }), '+0.35');
  assert.equal(scoreText({ cp: -120, mate: null }), '-1.20');
  assert.equal(scoreText({ cp: 0, mate: null }), '0.00');
  assert.equal(scoreText({ cp: null, mate: 3 }), 'M3');
  assert.equal(scoreText({ cp: null, mate: -2 }), '-M2');
  assert.equal(barShare({ cp: 0, mate: null }), 50);
  assert.equal(barShare({ cp: null, mate: 1 }), 100);
  assert.equal(barShare({ cp: null, mate: -1 }), 0);
  assert.ok(barShare({ cp: 200, mate: null }) > 75 && barShare({ cp: 200, mate: null }) < 80);
  assert.equal(scoreWords({ cp: 10, mate: null }), 'Level.');
  assert.equal(scoreWords({ cp: -300, mate: null }), 'Black is clearly better.');
});

test('the pass position: other side to move, none in check', () => {
  assert.match(passFen(START_FEN), /^rnbqkbnr\/pppppppp\/8\/8\/8\/8\/PPPPPPPP\/RNBQKBNR b /);
  assert.equal(passFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1'), null, 'in check');
});

test('sentences come from facts only; an unknown kind has none', () => {
  assert.equal(describeFact({ kind: 'allows_mate', side: 'played', in: 1 }), 'It allows mate in 1.');
  assert.equal(describeFact({ kind: 'wins_material', side: 'better', gain: 3, takes: 'e5', taken: 'knight' }), 'It wins 3 pawns of material, taking the knight on e5.');
  assert.equal(describeFact({ kind: 'invented', side: 'x' }), null);
  assert.deepEqual(describeFacts([{ kind: 'gives_up_castling', side: 'played' }, { kind: 'gives_up_castling', side: 'played' }, { kind: 'nope' }]), ['It gives up the right to castle.']);
  assert.equal(dropWords(0.35), 'a blunder');
  assert.equal(dropWords(0.2), 'a mistake');
  assert.equal(dropWords(0.01), null);
});

// ------------------------------------------------------------------ the pipeline, with a scripted engine

/** Answers from a table of FEN prefix (placement + side) to a move; scores are for the side to move. */
function scripted(table, log = []) {
  return {
    async analyse({ fen, nodes, multipv }) {
      log.push(fen);
      const key = fen.split(' ').slice(0, 2).join(' ');
      const row = table[key];
      if (!row) return { bestmove: '0000', score: 0, mate: null, nodes: 0, pv: [] };
      // row[3]: more lines, [[uci, score], ...], for a multipv search
      const lines = [{ multipv: 1, score: row[1], mate: row[2] ?? null, pv: [row[0]] },
        ...(row[3] ?? []).map(([uci, score], i) => ({ multipv: i + 2, score, mate: null, pv: [uci] }))];
      return { bestmove: row[0], score: row[1], mate: row[2] ?? null, nodes, pv: [row[0]], lines: lines.slice(0, multipv ?? 1) };
    },
  };
}

const TRAP = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w';
test('runAnalysis: best line, threat and the why of a blunder, with checked facts', async () => {
  const table = {
    // before Nf6: Black to move, the engine prefers g6
    'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b': ['g7g6', -20],
    // after Nf6: white mates
    [TRAP]: ['h5f7', 0, 1],
    // the same position with Black to move (the pass): the knight would take the queen
    'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b': ['f6h5', 900],
  };
  const updates = [];
  const engine = new CachedEngine(scripted(table));
  await runAnalysis({ steps: [100000],
    engine, fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    previous: { fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3', move: 'g8f6' },
    onUpdate: (u) => updates.push(u),
  });
  assert.deepEqual(updates.map((u) => u.type), ['best', 'threat', 'why']);
  const [best, threat, why] = updates;
  assert.equal(best.bestSan, 'Qxf7#');
  assert.deepEqual(best.score, { cp: null, mate: 1 });
  assert.equal(threat.available, false, 'White mates in 1: what Black could do on a pass is only a defence');
  assert.equal(why.playedSan, 'Nf6');
  assert.equal(why.bestSan, 'g6');
  assert.ok(why.playedSentences.includes('It allows mate in 1.'));
  assert.ok(why.expectedBefore - why.expectedAfter > 0.3);
});

test('runAnalysis: a real threat is worded, and the pass search gets the position\'s node budget', async () => {
  const seen = [];
  const table = {
    [TRAP]: ['h5f7', 20],
    'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b': ['f6h5', 900],
  };
  const inner = scripted(table);
  const engine = { analyse: (r) => { seen.push([r.fen.split(' ')[1], r.nodes]); return inner.analyse(r); } };
  const updates = [];
  await runAnalysis({ engine, fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', nodes: 777, onUpdate: (u) => updates.push(u) });
  const threat = updates.find((u) => u.type === 'threat');
  assert.equal(threat.available, true);
  assert.equal(threat.sentence, 'Black threatens Nxh5, winning a queen.');
  assert.deepEqual(seen, [['w', 777], ['b', 777]]);
});

test('runAnalysis: the same move in two lines is listed once', async () => {
  const engine = { async analyse() { return { bestmove: 'e2e4', score: 10, mate: null, nodes: 1, lines: [
    { score: 10, mate: null, pv: ['e2e4'] }, { score: 9, mate: null, pv: ['d2d4'] }, { score: 8, mate: null, pv: ['e2e4'] }] }; } };
  const updates = [];
  await runAnalysis({ steps: [100000], engine, fen: START_FEN, onUpdate: (u) => updates.push(u) });
  assert.deepEqual(updates[0].verdict.moves.map((m) => m.uci), ['e2e4', 'd2d4']);
});

test('runAnalysis: a stale run asks the engine nothing more and reports nothing', async () => {
  const log = [];
  let stale = false;
  const engine = { async analyse(r) { log.push(r.fen); stale = true; return { bestmove: 'e2e4', score: 10, mate: null, nodes: 1, pv: ['e2e4'] }; } };
  const updates = [];
  await runAnalysis({ steps: [100000], engine, fen: START_FEN, isStale: () => stale, onUpdate: (u) => updates.push(u) });
  assert.equal(log.length, 1);
  assert.deepEqual(updates, []);
});

test('runAnalysis: in check there is no threat, a finished game has no move', async () => {
  const updates = [];
  await runAnalysis({ steps: [100000], engine: scripted({}), fen: '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1', onUpdate: (u) => updates.push(u) });
  assert.equal(updates.find((u) => u.type === 'threat').available, false);
  const mate = [];
  await runAnalysis({ steps: [100000], engine: scripted({}), fen: 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', onUpdate: (u) => mate.push(u) });
  assert.equal(mate[0].checkmate, true);
});

test('CachedEngine answers the same question once', async () => {
  const log = [];
  const engine = new CachedEngine(scripted({}, log));
  await engine.analyse({ fen: START_FEN, nodes: 10 });
  await engine.analyse({ fen: START_FEN, nodes: 10 });
  await engine.analyse({ fen: START_FEN, nodes: 20 });
  assert.equal(log.length, 2);
});

test('a checkmated position is scored as a win for the mating side', () => {
  const white = { cp: null, mate: null, winner: 'white' };
  const black = { cp: null, mate: null, winner: 'black' };
  assert.equal(barShare(white), 100);
  assert.equal(barShare(black), 0);
  assert.equal(scoreText(white), '1-0');
  assert.equal(scoreText(black), '0-1');
  assert.equal(scoreWords(white), 'White has won.');
  assert.equal(expectedOf(white, true), 1);
  assert.equal(expectedOf(white, false), 0);
  assert.equal(expectedOf(black, false), 1);
  assert.equal(scoreText(scoreFor(white, false)), '0-1');
});

test('runAnalysis: a mate that is not the first choice is not a blunder', async () => {
  // White to play Ra8#; the engine would rather play Rb8# (both mate).
  const before = '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w';
  const table = { [before]: ['b1b8', 0, 1] };
  const updates = [];
  await runAnalysis({ steps: [100000],
    engine: new CachedEngine(scripted(table)),
    fen: 'R5k1/5ppp/8/8/8/8/5PPP/1R4K1 b - - 1 1',
    previous: { fen: '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1', move: 'a1a8' },
    onUpdate: (u) => updates.push(u),
  });
  const best = updates.find((u) => u.type === 'best');
  const why = updates.find((u) => u.type === 'why');
  assert.equal(best.score.winner, 'white');
  assert.equal(barShare(best.score), 100);
  assert.equal(why.expectedBefore, why.expectedAfter, 'both mate in 1: nothing is lost');
  assert.equal(why.grade.class, 'excellent', 'another mate in 1 is level with the engine\u2019s choice');
  assert.equal(why.grade.loss, 0);
  assert.equal(scoreText(why.after), '1-0');
});

// ------------------------------------------------------------------ best move and threat only when they matter

const mv = (uci, value) => ({ uci, san: uci, value });
const START_KEY = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

test('best move: clear only when 30 centipawns ahead of the second, else several', () => {
  assert.equal(bestVerdict([]), null);
  assert.equal(bestVerdict([mv('e2e4', 20)]).kind, 'only');
  const clear = bestVerdict([mv('g1f3', 120), mv('e2e4', 60), mv('d2d4', 10)]);
  assert.equal(clear.kind, 'clear');
  assert.deepEqual(clear.moves.map((m) => m.uci), ['g1f3']);
  const several = bestVerdict([mv('e2e4', 30), mv('d2d4', 20), mv('g1f3', 0)]);
  assert.equal(several.kind, 'several');
  assert.deepEqual(several.moves.map((m) => m.uci), ['e2e4', 'd2d4'], 'the third is 30 behind: not listed');
  assert.equal(bestVerdict([mv('a', 30), mv('b', 0)]).kind, 'clear', 'exactly the gap counts as clear');
  assert.equal(bestVerdict([mv('a', 30), mv('b', 1)]).kind, 'several');
  // moves that all win are equal: past +10 pawns nothing is picked out
  assert.equal(bestVerdict([mv('a', moveValue({ score: 1500 })), mv('b', moveValue({ score: 4000 }))]).kind, 'several');
  assert.ok(moveValue({ mate: 1 }) > moveValue({ mate: 3 }));
  assert.ok(moveValue({ mate: -2 }) < -9000);
  assert.equal(bestVerdict([mv('a', moveValue({ mate: 2 })), mv('b', moveValue({ score: 800 }))]).kind, 'clear');
});

test('a threat is a mate or a swing of 1.5 pawns, not every pass', () => {
  assert.equal(isRealThreat({ hereValue: 20, thereValue: 25 }), false, 'the start position');
  assert.equal(isRealThreat({ hereValue: 0, thereValue: 149 }), false);
  assert.equal(isRealThreat({ hereValue: 0, thereValue: 150 }), true);
  assert.equal(isRealThreat({ hereValue: -300, thereValue: 500 }), true, 'already worse, and it gets much worse');
  assert.equal(isRealThreat({ hereValue: -900, thereValue: 950 }), false, 'already lost: no news');
  assert.equal(isRealThreat({ hereValue: 0, thereValue: moveValue({ mate: 2 }) }), true);
  assert.equal(isRealThreat({ hereValue: moveValue({ mate: -2 }), thereValue: moveValue({ mate: 2 }) }), false, 'the mate is already on the board');
  assert.equal(isRealThreat({ hereValue: moveValue({ mate: 1 }), thereValue: moveValue({ score: -30 }) }), false, 'the side to move mates: the other side only defends');
  assert.equal(isRealThreat({ hereValue: moveValue({ mate: 1 }), thereValue: moveValue({ mate: -3 }) }), false);
  assert.equal(isRealThreat({ hereValue: 800, thereValue: -700 }), false, 'a pass that is still bad for the other side is no threat');
});

test('threat wording says what it does', () => {
  assert.equal(threatText({ attacker: false, san: 'Nxe4', gain: 1, taken: 'pawn', swing: 1.6 }), 'Black threatens Nxe4, winning a pawn.');
  assert.equal(threatText({ attacker: true, san: 'Bxf6', gain: 3, taken: 'knight', swing: 3 }), 'White threatens Bxf6, winning a knight.');
  assert.equal(threatText({ attacker: true, san: 'Rxd5', gain: 2, taken: 'pawn', swing: 2 }), 'White threatens Rxd5, winning 2 pawns of material.');
  assert.equal(threatText({ attacker: true, san: 'Qxf7#', mateIn: 1, swing: 99 }), 'White threatens Qxf7#, checkmate.');
  assert.equal(threatText({ attacker: false, san: 'Qh4', mateIn: 2, swing: 99 }), 'Black threatens Qh4, with mate in 2.');
  assert.equal(threatText({ attacker: true, san: 'Nd5', gain: 0, swing: 2.4 }), 'White threatens Nd5, with a strong attack.');
});

test('runAnalysis: the start position and 1.e4 have no threat to show', async () => {
  const after = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b';
  const table = {
    [`${START_KEY} w`]: ['e2e4', 30, null, [['d2d4', 28], ['g1f3', 26]]],
    [`${START_KEY} b`]: ['e7e5', -30], // the pass: Black would play e5, nothing is threatened
    [after]: ['e7e5', -30, null, [['c7c5', -35], ['e7e6', -40]]],
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w': ['d2d4', 30],
  };
  for (const fen of [START_FEN, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1']) {
    const updates = [];
    await runAnalysis({ steps: [100000], engine: new CachedEngine(scripted(table)), fen, onUpdate: (u) => updates.push(u) });
    const threat = updates.find((u) => u.type === 'threat');
    assert.equal(threat.available, false, fen);
    assert.equal(threat.sentence, undefined);
    assert.equal(updates.find((u) => u.type === 'best').verdict.kind, 'several', 'the three moves are about equal');
  }
});

test('runAnalysis: a clear best move, and a real threat is worded', async () => {
  // White to move, a knight on f3 attacks nothing; the pass would let Black take a pawn on e4 with a big swing.
  const fen = 'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 0 1';
  const table = {
    'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b': ['f6e4', -10, null, [['b8c6', -80], ['d7d6', -90]]],
    'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w': ['f3e5', 250],
  };
  const updates = [];
  await runAnalysis({ steps: [100000], engine: new CachedEngine(scripted(table)), fen, onUpdate: (u) => updates.push(u) });
  const best = updates.find((u) => u.type === 'best');
  assert.equal(best.verdict.kind, 'clear');
  assert.equal(best.bestSan, 'Nxe4');
  const threat = updates.find((u) => u.type === 'threat');
  assert.equal(threat.available, true);
  assert.equal(threat.sentence, 'White threatens Nxe5, winning a pawn.');
});

test('runAnalysis asks for three lines in the position and one for the pass', async () => {
  const asked = [];
  const engine = { async analyse(r) { asked.push(r.multipv); return { bestmove: 'e2e4', score: 0, mate: null, nodes: 1, pv: ['e2e4'] }; } };
  await runAnalysis({ steps: [100000], engine, fen: START_FEN, onUpdate: () => {} });
  assert.deepEqual(asked, [3, 1]);
});

test('several equal moves are worded by what they are worth', () => {
  const m = (san, score, mate) => ({ san, value: moveValue(mate === undefined ? { score } : { mate }) });
  assert.equal(severalWords([m('e4', 20), m('d4', 10)]).intro, 'Several moves are fine here: ');
  assert.equal(severalWords([m('Kf5', -634), m('Kf6', -634)]).intro, 'Every move loses; these last longest: ');
  assert.equal(severalWords([m('Qxd4', 900), m('Qxa7', 890)]).intro, 'Several moves win equally well: ');
  const mates = severalWords([m('Ra8#', 0, 1), m('Rd8#', 0, 1)]);
  assert.deepEqual([mates.intro, mates.outro, mates.arrow], ['', ' both give checkmate.', true]);
  assert.equal(severalWords([m('Qh7', 0, 3), m('Qg7', 0, 3)]).outro, ' both force mate.');
  assert.equal(severalWords([m('a', 0)]).label, 'Moves');
});
