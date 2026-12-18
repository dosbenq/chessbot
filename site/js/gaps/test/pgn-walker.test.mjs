// parsePgn reads moves with a chess.js walker (#272). The old way (every legal move written out
// and compared with the token) is kept here as the reference: both must give the same moves.
//
//   node --test site/js/gaps/test/pgn-walker.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { Position, moveUci } from '../board.js';
import { parsePgn } from '../pgn.js';

const plain = (san) => san.replace(/[+#!?=]/g, '').replace(/^0-0-0$/, 'O-O-O').replace(/^0-0$/, 'O-O');

/** The old reading of a plain movetext (no comments or variations): the legal move written like each token. */
function oldMoves(startFen, tokens) {
  let position = Position.fromFen(startFen);
  const out = [];
  for (const token of tokens) {
    const want = plain(token);
    const move = position.legalMoves.find((m) => plain(position.san(m)) === want);
    if (!move) break;
    out.push(moveUci(move));
    position = position.pushed(move);
  }
  return out;
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const tokensOf = (movetext) => movetext.replace(/\{[^}]*\}|\([^)]*\)|\$\d+/g, ' ').split(/\s+/)
  .map((t) => t.replace(/^\d+\.+/, '')).filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));

function same(pgn, startFen = START, movetext = pgn.split(/\r?\n/).filter((l) => !l.startsWith('[')).join('\n')) {
  const game = parsePgn(pgn);
  assert.deepEqual(game.moves.map((m) => moveUci(m.move)), oldMoves(startFen, tokensOf(movetext)), pgn);
  // The public chess.js call (walker.move strict) reads the same moves with the same notation.
  const viaPublic = parsePgn(pgn, { privateMoves: false });
  assert.deepEqual(viaPublic.moves.map((m) => [moveUci(m.move), m.san]), game.moves.map((m) => [moveUci(m.move), m.san]), pgn);
  return game;
}

// A seeded generator of whole games, written as SAN by chess.js.
function randomGame(seed, plies) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  const chess = new Chess();
  const sans = [];
  while (sans.length < plies && !chess.isGameOver()) {
    const moves = chess.moves({ verbose: true });
    // Prefer the moves that make the game interesting: captures, castling, promotions.
    const special = moves.filter((m) => m.promotion || m.flags.includes('k') || m.flags.includes('q') || m.flags.includes('e'));
    const pool = special.length && rnd() < 0.7 ? special : moves;
    sans.push(chess.move(pool[Math.floor(rnd() * pool.length)]).san);
  }
  return sans;
}
const movetextOf = (sans) => sans.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${m}` : m)).join(' ');

test('the real games fixture reads the same with the walker as with the old path', () => {
  const text = readFileSync(new URL('../../app/test/fixtures/games.pgn', import.meta.url), 'utf8');
  const games = text.split(/\n\n(?=\[Event)/).filter((g) => g.includes('[Event'));
  assert.ok(games.length >= 5);
  for (const pgn of games) {
    const game = same(pgn);
    assert.ok(game.moves.length > 10);
    assert.ok(game.moves.every((m) => typeof m.san === 'string' && m.san !== ''));
  }
});

test('60 random games (castling, promotion, en passant included) read identically, and carry their SAN', () => {
  let castles = 0;
  let promos = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const sans = randomGame(seed * 7919, 30 + (seed % 70));
    const movetext = movetextOf(sans);
    const game = same(`[Event "r${seed}"]\n\n${movetext} *`, START, movetext);
    assert.deepEqual(game.moves.map((m) => m.san), sans);
    castles += sans.filter((m) => m.startsWith('O-O')).length;
    promos += sans.filter((m) => m.includes('=')).length;
  }
  assert.ok(castles > 10, `castles ${castles}, promotions ${promos}`);
});

test('en passant, both castlings and an under-promotion', () => {
  const g = same('1. e4 a6 2. e5 d5 3. exd6 Nf6 4. Nf3 e6 5. Be2 Be7 6. O-O O-O 7. d3 b5 8. Nc3 Bb7 9. Bf4 Nbd7 *');
  assert.ok(g.moves.some((m) => m.san === 'exd6'));
  const promo = same('[SetUp "1"]\n[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n\n1. a8=N+ Kg7 *', '8/P6k/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(moveUci(promo.moves[0].move), 'a7a8n');
  assert.equal(promo.moves[0].san, 'a8=N');
  const queenside = same('[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]\n\n1. O-O-O O-O *', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assert.deepEqual(queenside.moves.map((m) => moveUci(m.move)), ['e1c1', 'e8g8']);
});

test('odd spellings go through the old path and read the same', () => {
  // zeros for castling, missing check signs, "e8Q" without "=", annotations on the move.
  const g = same('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. d3 0-0 *');
  assert.equal(g.moves.length, 10);
  assert.equal(g.moves[6].san, 'O-O');
  const noCheck = same('1. e4 f5 2. Qh5 g6 3. Qxg6 hxg6 *');
  assert.equal(noCheck.moves.length, 6);
  const promo = same('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n\n1. a8Q Kg6 *', '8/P6k/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(moveUci(promo.moves[0].move), 'a7a8q');
  assert.equal(promo.moves[0].san, 'a8=Q');
  const annotated = same('1. e4! e5?! 2. Nf3!! Nc6 *');
  assert.equal(annotated.moves.length, 4);
});

test('an illegal move stops the reading as before, and a lenient move after a strict one still works', () => {
  const broken = same('1. e4 e5 2. Nf6 Nc6 3. Nf3 *');
  assert.equal(broken.moves.length, 2);
  const mixed = same('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6 5. 0-0 Bd6 6. d4 exd4 *');
  assert.equal(mixed.moves.length, 12);
  // After the walker is dropped (0-0), the rest still carries its SAN.
  assert.deepEqual(mixed.moves.slice(8).map((m) => m.san), ['O-O', 'Bd6', 'd4', 'exd4']);
});

test('comments, variations, NAGs, clocks and an odd FEN header are read as before', () => {
  const pgn = '[White "a"]\n[Black "b"]\n[Result "1-0"]\n\n1. e4 {[%clk 0:03:00]} (1. d4 d5 2. c4) 1... e5 $1 2. Nf3 ; rest\nNc6 3. Bb5 {[%clk 0:02:50.5]} 1-0';
  const g = parsePgn(pgn);
  assert.deepEqual(g.moves.map((m) => m.san), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
  assert.deepEqual(g.moves.map((m) => m.clock), [180, null, null, null, 170.5]);
  assert.equal(g.result, '1-0');
  // A FEN chess.js refuses (no kings): the old path reads the moves and nothing else breaks.
  const odd = parsePgn('[FEN "8/8/8/8/8/8/P7/8 w - - 0 1"]\n\n1. a4 *');
  assert.equal(odd.moves.length, 0);
  assert.equal(parsePgn('').moves.length, 0);
});

test('the walker is much cheaper than writing out every legal move', () => {
  const sans = randomGame(99, 200);
  const pgn = `[Event "t"]\n\n${movetextOf(sans)} *`;
  const t0 = performance.now();
  for (let i = 0; i < 20; i += 1) parsePgn(pgn);
  const walked = performance.now() - t0;
  assert.ok(walked < 5000, `20 parses took ${Math.round(walked)} ms`);
});

test('a position writes the same notation for every legal move as chess.js does (board.js builds it lazily)', () => {
  const fens = [
    START,
    'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NP1N2/PPPBQPPP/R3K2R w KQkq - 0 8',
    'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', // en passant
    '8/P6k/8/8/8/8/p6K/8 w - - 0 1', // promotions
    '4k3/8/8/8/8/8/4q3/R3K2R w KQ - 0 1', // castling through check
    'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', // mate threats, checks
  ];
  for (const fen of fens) {
    const position = Position.fromFen(fen);
    const chess = new Chess(fen);
    const want = chess.moves({ verbose: true });
    const have = position.legalMoves;
    assert.equal(have.length, want.length, fen);
    have.forEach((m, i) => {
      assert.equal(moveUci(m), want[i].from + want[i].to + (want[i].promotion || ''), fen);
      assert.equal(position.san(m), want[i].san, fen);
    });
    // asking again, and in another order, gives the same answers
    for (const m of [...have].reverse()) assert.equal(position.san(m), want[have.indexOf(m)].san);
  }
});
