// Node tests for the pure parts of the analysis board (#212): input, score, sentences, and the
// analysis pipeline driven by a scripted engine (no WebAssembly needed).
//
//   node --test site/js/analysis/test/helpers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  START_FEN, looksLikeFen, readInput, withMove, moveRows, whiteScore, scoreText, barShare, scoreWords,
  passFen, describeFact, describeFacts, dropWords, buildGame, scoreFor, expectedOf,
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
    async analyse({ fen, nodes }) {
      log.push(fen);
      const key = fen.split(' ').slice(0, 2).join(' ');
      const row = table[key];
      if (!row) return { bestmove: '0000', score: 0, mate: null, nodes: 0, pv: [] };
      return { bestmove: row[0], score: row[1], mate: row[2] ?? null, nodes, pv: [row[0]] };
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
  await runAnalysis({
    engine, fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    previous: { fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3', move: 'g8f6' },
    onUpdate: (u) => updates.push(u),
  });
  assert.deepEqual(updates.map((u) => u.type), ['best', 'threat', 'why']);
  const [best, threat, why] = updates;
  assert.equal(best.bestSan, 'Qxf7#');
  assert.deepEqual(best.score, { cp: null, mate: 1 });
  assert.equal(threat.available, true);
  assert.equal(threat.moveSan, 'Nxh5');
  assert.ok(threat.sentences.some((t) => /wins 9 pawns/.test(t)));
  assert.equal(why.playedSan, 'Nf6');
  assert.equal(why.bestSan, 'g6');
  assert.ok(why.playedSentences.includes('It allows mate in 1.'));
  assert.ok(why.expectedBefore - why.expectedAfter > 0.3);
});

test('runAnalysis: a stale run asks the engine nothing more and reports nothing', async () => {
  const log = [];
  let stale = false;
  const engine = { async analyse(r) { log.push(r.fen); stale = true; return { bestmove: 'e2e4', score: 10, mate: null, nodes: 1, pv: ['e2e4'] }; } };
  const updates = [];
  await runAnalysis({ engine, fen: START_FEN, isStale: () => stale, onUpdate: (u) => updates.push(u) });
  assert.equal(log.length, 1);
  assert.deepEqual(updates, []);
});

test('runAnalysis: in check there is no threat, a finished game has no move', async () => {
  const updates = [];
  await runAnalysis({ engine: scripted({}), fen: '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1', onUpdate: (u) => updates.push(u) });
  assert.equal(updates.find((u) => u.type === 'threat').available, false);
  const mate = [];
  await runAnalysis({ engine: scripted({}), fen: 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', onUpdate: (u) => mate.push(u) });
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
  await runAnalysis({
    engine: new CachedEngine(scripted(table)),
    fen: 'R5k1/5ppp/8/8/8/8/5PPP/1R4K1 b - - 1 1',
    previous: { fen: '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1', move: 'a1a8' },
    onUpdate: (u) => updates.push(u),
  });
  const best = updates.find((u) => u.type === 'best');
  const why = updates.find((u) => u.type === 'why');
  assert.equal(best.score.winner, 'white');
  assert.equal(barShare(best.score), 100);
  assert.equal(why.expectedBefore, 1);
  assert.equal(why.expectedAfter, 1);
  assert.equal(dropWords(why.expectedBefore - why.expectedAfter), null);
  assert.equal(scoreText(why.after), '1-0');
});
