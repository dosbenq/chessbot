// Unit checks for the gap analysis port (#207, story CB-15). No engine: scripted answers only.
//
//   node --test site/js/gaps/test/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Position, moveFromUci, moveUci, WHITE, BLACK, UciError } from '../board.js';
import { fixed, round } from '../format.js';
import { parsePgn, clockOf } from '../pgn.js';
import {
  expected, expectedFor, severity, endgameGuard, initialSeconds, playerColor, playerResult, makeEvaluation,
  analyseGame, EngineAnalyzer, spellLine, MISTAKE, BLUNDER, GUARDED_MISTAKE, GUARDED_BLUNDER,
} from '../analyse.js';
import { analyseGames } from '../index.js';
import { classifyMove, GAP_TYPES } from '../classify.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('Python-style number formatting: halves go to the even digit', () => {
  assert.equal(fixed(2.5, 0), '2');
  assert.equal(fixed(3.5, 0), '4');
  assert.equal(fixed(0.125, 2), '0.12');
  assert.equal(fixed(0.375, 2), '0.38');
  assert.equal(fixed(0.5714, 2), '0.57');
  assert.equal(fixed(12, 0), '12');
  assert.equal(fixed(0, 2), '0.00');
  assert.equal(fixed(299.99, 0), '300');
  assert.equal(round(0.5, 0), 0);
  assert.equal(round(0.4321875, 4), 0.4322);
  assert.equal(round(0.43219, 4), 0.4322);
});

test('the expected score curve and thresholds are the Python constants', () => {
  assert.ok(Math.abs(expected(0) - 0.5) < 1e-12);
  assert.ok(Math.abs(expected(400) - 10 / 11) < 1e-12);
  assert.ok(Math.abs(expected(-400) - 1 / 11) < 1e-12);
  assert.equal(expectedFor(makeEvaluation({ mate: 3 }), WHITE), 1);
  assert.equal(expectedFor(makeEvaluation({ mate: 3 }), BLACK), 0);
  assert.equal(expectedFor(makeEvaluation({ winner: 'black' }), BLACK), 1);
  assert.equal(severity(MISTAKE - 0.001, false), null);
  assert.equal(severity(MISTAKE, false), 'mistake');
  assert.equal(severity(BLUNDER, false), 'blunder');
  assert.equal(severity(BLUNDER, true), 'mistake');
  assert.equal(severity(GUARDED_MISTAKE - 0.001, true), null);
  assert.equal(severity(GUARDED_BLUNDER, true), 'blunder');
  assert.equal(GAP_TYPES.length, 7);
});

test('the endgame guard: kings and pawns, at most one knight or bishop a side', () => {
  assert.ok(endgameGuard(Position.fromFen('8/8/4k3/8/P7/8/1B6/4K3 w - - 0 50')));
  assert.ok(endgameGuard(Position.fromFen('8/5pk1/8/8/8/8/5PK1/8 w - - 0 50')));
  assert.ok(!endgameGuard(Position.fromFen('8/5pk1/8/8/8/8/5PK1/R7 w - - 0 50')));
  assert.ok(!endgameGuard(Position.fromFen('8/5pk1/8/8/8/8/2BB1PK1/8 w - - 0 50')));
});

test('time control, player colour and result', () => {
  assert.equal(initialSeconds('600+5'), 600);
  assert.equal(initialSeconds('180'), 180);
  assert.equal(initialSeconds('1/86400'), null);
  assert.equal(initialSeconds('-'), null);
  assert.equal(initialSeconds(undefined), null);
  const game = parsePgn('[White "Ann"]\n[Black "Bo"]\n[Result "0-1"]\n\n1. e4 e5 0-1\n');
  assert.equal(playerColor(game, 'ann'), WHITE);
  assert.equal(playerColor(game, ' BO '), BLACK);
  assert.equal(playerColor(game, 'Cy'), null);
  assert.equal(playerResult(game, WHITE), 'loss');
  assert.equal(playerResult(game, BLACK), 'win');
});

test('the board writes the FEN python-chess writes and knows the rules chess.js knows', () => {
  const p = Position.fromFen(START);
  assert.equal(p.fen(), START);
  const e4 = p.pushed(moveFromUci('e2e4'));
  assert.equal(e4.fen(), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'); // no capture: no en passant square
  const d5 = e4.pushed(moveFromUci('d7d5')).pushed(moveFromUci('e4e5')).pushed(moveFromUci('f7f5'));
  assert.match(d5.fen(), / w KQkq f6 0 3$/); // a legal en passant capture: the square is written
  assert.ok(d5.isEnPassant(moveFromUci('e5f6')));
  assert.equal(d5.san(moveFromUci('e5f6')), 'exf6');
  assert.equal(p.legalMoves.length, 20);
  assert.throws(() => moveFromUci('e2'), UciError);
  assert.equal(moveUci(moveFromUci('a7a8q')), 'a7a8q');
  const castled = Position.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1').pushed(moveFromUci('e1g1'));
  assert.equal(castled.fen(), 'r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1');
  assert.ok(Position.fromFen('4k3/8/8/8/8/8/8/4K1N1 w - - 0 1').isInsufficientMaterial());
  assert.ok(!Position.fromFen('4k3/8/8/8/8/8/P7/4K3 w - - 0 1').isInsufficientMaterial());
});

test('a PGN is read: headers with the roster defaults, moves, clocks, variations skipped', () => {
  const game = parsePgn('[White "a"]\n[TimeControl "60+1"]\n\n1. e4 {[%clk 0:00:59.5]} (1. d4 d5) e5 2. Nf3 $1 {x} Nc6 1-0');
  assert.equal(game.headers.Event, '?');
  assert.equal(game.headers.Result, '1-0');
  assert.equal(game.headers.TimeControl, '60+1');
  assert.deepEqual(game.moves.map((m) => moveUci(m.move)), ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(game.moves.map((m) => m.clock), [59.5, null, null, null]);
  assert.equal(clockOf('x [%clk 1:02:03.25] y'), 3723.25);
  const broken = parsePgn('1. e4 e5 2. Nf6 Nc6 *');
  assert.equal(broken.moves.length, 2); // stops at the first illegal move
});

// A scripted engine: answers by FEN, defaults to the first legal move and a level score.
function scripted(answers = {}) {
  return {
    calls: [],
    async analyse({ fen, nodes }) {
      this.calls.push([fen, nodes]);
      const a = answers[`${fen}|${nodes}`];
      if (a) return { bestmove: a.bestmove, score: a.score ?? null, mate: a.mate ?? null, nodes };
      const moves = Position.fromFen(fen).legalMoves.map(moveUci).sort();
      return { bestmove: moves[0] ?? '0000', score: 0, mate: null, nodes };
    },
  };
}

test('an analysis asks the engine in the Python order and flags a drop of 0.15 or more', async () => {
  const game = parsePgn('[White "Ann"]\n[Black "Bo"]\n[Result "*"]\n\n1. e4 e5 2. Qh5 Nc6 *');
  const fens = [];
  let b = game.board();
  for (const n of game.moves) { fens.push(b.fen()); b = b.pushed(n.move); }
  fens.push(b.fen());
  const engine = scripted({
    [`${fens[0]}|1000`]: { bestmove: 'e2e4', score: 30 },
    [`${fens[2]}|1000`]: { bestmove: 'g1f3', score: 40 },
    [`${fens[3]}|1000`]: { bestmove: 'b8c6', score: 100 }, // black to move: 100 for black is -100 for white
  });
  const analyzer = new EngineAnalyzer(engine, 1000, 'scripted');
  const analysis = await analyseGame(game, WHITE, analyzer);
  assert.deepEqual(analysis.moves.map((m) => m.san), ['e4', 'Qh5']);
  const [first, second] = analysis.moves;
  assert.equal(first.severity, null); // the engine's own move
  assert.equal(second.severity, 'mistake');
  assert.ok(Math.abs(second.drop - (expected(40) - expected(-100))) < 1e-12);
  assert.equal(second.bestLine[0], 'g1f3');
  assert.equal(second.bestLine.length, 4); // the first move and three spelt out
  // positions are evaluated once each; the line questions come at a tenth of the budget
  const full = engine.calls.filter(([, n]) => n === 1000).map(([f]) => f);
  assert.equal(new Set(full).size, full.length);
  assert.ok(engine.calls.some(([, n]) => n === 100));
  assert.ok(engine.calls.every(([, n]) => n === 1000 || n === 100));
});

test('the game entry point skips games without the player and gives positions in the report shape', async () => {
  const mate = '[White "Ann"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';
  const other = '[White "X"]\n[Black "Y"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
  const out = await analyseGames({ games: [other, { pgn: mate }], username: 'bob', engine: scripted(), nodes: 500 });
  assert.equal(out.games.length, 1);
  assert.equal(out.games[0].index, 1);
  assert.equal(out.games[0].color, 'black');
  assert.equal(out.games[0].result, 'loss'); // white (Ann) won
  assert.equal(out.games[0].moves.length, 3);
  for (const p of out.positions) {
    assert.equal(p.game.index, 1);
    assert.ok('previous' in p && p.record && p.gap && GAP_TYPES.includes(p.gap.label));
  }
});

test('a record that the engine never saw is still classified from the board alone', () => {
  const rec = {
    fen: START, move: 'f2f3', san: 'f3', moveNumber: 1, ply: 0, color: WHITE, expectedBefore: 0.54, expectedAfter: 0.4, drop: 0.14,
    severity: 'mistake', clock: null, initialClock: null, result: 'unknown', bestLine: [], replyLine: [],
    before: makeEvaluation({ cp: 30 }), after: makeEvaluation({ cp: -80 }),
  };
  const gap = classifyMove(rec);
  assert.equal(gap.label, 'opening_trouble');
  assert.match(gap.reason, /^f3 on move 1 cost 0\.14 of the expected score/);
});

test('spelling a line stops at an illegal answer, a missing one and a finished game (Qh4 mates, so nothing more is asked)', async () => {
  const start = Position.fromFen(START);
  const answers = (list) => ({ async nextMove() { return list.shift() ?? null; } });
  assert.deepEqual(await spellLine(answers(['e7e5', 'g1f3', 'b8c6']), start, 'e2e4', 3, 10), ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(await spellLine(answers(['e2e4']), start, 'e2e4', 3, 10), ['e2e4']); // illegal for black
  assert.deepEqual(await spellLine(answers([]), start, 'e2e4', 3, 10), ['e2e4']);
  assert.deepEqual(await spellLine(answers(['zz']), start, 'e2e4', 3, 10), ['e2e4']); // unreadable
  assert.ok(Position.fromFen('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3').isCheckmate());
  assert.deepEqual(await spellLine(answers(['a2a3']), Position.fromFen('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2'), 'd8h4', 3, 10), ['d8h4']);
});
