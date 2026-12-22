// The mistake-type classifier (#326): each type on a position that shows it and on one that does not.
//
//   node --test site/js/report/test/mistakes.test.mjs
//
// The lines and scores are written by hand (no engine is needed), so they are inputs, not claims about best play.

import { MIN_FAMILY_GAMES } from '../../openings/repair.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sample } from '../results.js';
import { gapOf } from '../causes.js';
import {
  classifyMistake, groupMistakes, groupPhases, actionsFor, openingToRepair, REPAIR_GAMES, endgameTheme, TYPES, TYPE_IDS, THEMES_TAB, pointsOf,
} from '../mistakes.js';

const SAMPLE = sample();
const rec = (fen, move, extra = {}) => ({
  fen, ply: 40, move_number: 30, color: fen.split(' ')[1] === 'w' ? 'white' : 'black', move, san: 'x', best: 'a1a1',
  best_line: [], reply_line: [], expected_before: 0.5, expected_after: 0.3, drop: 0.2, ...extra,
});
const typeOf = (r) => classifyMistake(r).type;

const BACK = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 30';
const BACK_ALLOWED = 'r5k1/5ppp/8/8/8/5N2/5PPP/6K1 w - - 0 30';
const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 5 3';
const FORK = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 30';
const QUEENS = '3q1rk1/5ppp/8/8/8/8/5PPP/3Q1RK1 w - - 0 25';
const PAWNS = '8/5k2/8/8/3K4/4P3/8/8 w - - 0 50';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('missed mate: the better line mates; not when the mating move was played', () => {
  const r = rec(BACK, 'h2h3', { best_line: ['a1a8'], reply_line: ['g8h7'], expected_before: 0.99, expected_after: 0.6, drop: 0.39 });
  assert.equal(typeOf(r), 'missed_mate');
  assert.equal(classifyMistake(r).theme, 'mateIn1');
  assert.notEqual(typeOf({ ...r, move: 'a1a8', reply_line: [] }), 'missed_mate');
});

test('back-rank mate allowed: a rook mates along the home rank; a queen mate on another rank is "allowed mate"', () => {
  const back = rec(BACK_ALLOWED, 'f3d4', { reply_line: ['a8a1'], expected_before: 0.5, expected_after: 0, drop: 0.5 });
  assert.equal(typeOf(back), 'back_rank');
  assert.equal(classifyMistake(back).theme, 'backRankMate');
  const queen = rec(SCHOLAR, 'a7a6', { reply_line: ['h5f7'], expected_before: 0.5, expected_after: 0, drop: 0.5, move_number: 3 });
  assert.equal(typeOf(queen), 'allowed_mate');
  // The same move with a reply that does not mate is not claimed as a mate.
  assert.notEqual(typeOf({ ...queen, reply_line: ['h5f3'] }), 'allowed_mate');
});

test('missed fork: the better move forks and wins material; "other" when the better move wins nothing checked', () => {
  const r = rec(FORK, 'e1d1', { best_line: ['d5c7', 'e8d7', 'c7a8'], reply_line: ['a8a7'], expected_before: 0.85, expected_after: 0.5, drop: 0.35 });
  assert.equal(typeOf(r), 'missed_fork');
  assert.equal(classifyMistake(r).theme, 'fork');
  assert.notEqual(typeOf({ ...r, best_line: ['e1d1'] }), 'missed_fork');
});

// Positions for the tactic types. ``w`` is a middlegame-sized score swing so the engine's score agrees with the material.
const swing = { expected_before: 0.75, expected_after: 0.05, drop: 0.7 };
const PIN = '4k3/3n4/8/8/B7/8/8/4K3 w - - 0 30';
const SKEWER = '8/8/8/3k2q1/8/8/8/R3K3 w - - 0 30';
const DISC = '3r2k1/7n/8/8/3N4/8/8/3RK3 w - - 0 30';
const ALLOW_PIN = '4k3/8/1b6/8/3P4/2N5/1R5P/4K3 w - - 0 30';
const ALLOW_SKEWER = '3r4/8/8/8/8/8/3Q4/3K3k w - - 0 30';

test('missed pin: only when the line takes the pinned piece; not when the pin is incidental', () => {
  const r = rec(PIN, 'e1d1', { ...swing, best_line: ['a4b5', 'e8f8', 'b5d7'] });
  assert.equal(typeOf(r), 'missed_pin');
  assert.equal(classifyMistake(r).theme, 'pin');
  // False: the line stops before the pinned knight is taken.
  assert.notEqual(typeOf({ ...r, best_line: ['a4b5', 'e8f8'] }), 'missed_pin');
  // False (review item 1): Bxd5 wins a free queen; it also pins Ne6, but the pin wins nothing.
  const free = rec('6k1/8/4n3/3q4/2B5/8/7P/6K1 w - - 0 30', 'h2h3', { ...swing, best_line: ['c4d5'] });
  assert.notEqual(typeOf(free), 'missed_pin');
});

test('missed skewer: the line takes the piece behind; not when it stops at the check', () => {
  const r = rec(SKEWER, 'e1d1', { ...swing, best_line: ['a1a5', 'd5d6', 'a5g5'] });
  assert.equal(typeOf(r), 'missed_skewer');
  assert.equal(classifyMistake(r).theme, 'skewer');
  assert.notEqual(typeOf({ ...r, best_line: ['a1a5', 'd5d6'] }), 'missed_skewer');
});

test('missed discovered attack: the line takes the uncovered piece; not when it takes nothing', () => {
  const r = rec(DISC, 'e1f1', { expected_before: 0.85, expected_after: 0.7, drop: 0.15, best_line: ['d4b5', 'g8g7', 'd1d8'] });
  assert.equal(typeOf(r), 'missed_discovered');
  assert.match(classifyMistake(r).reason, /a discovered attack/);
  assert.equal(classifyMistake(r).theme, 'discoveredAttack');
  assert.notEqual(typeOf({ ...r, best_line: ['d4b5'] }), 'missed_discovered');
});

test('walked into a pin: the pin must win the pinned piece; a plain hanging rook is "hanging_piece" (review item 2)', () => {
  const r = rec(ALLOW_PIN, 'h2h3', { ...swing, reply_line: ['b6d4', 'h3h4', 'd4c3'] });
  assert.equal(typeOf(r), 'allowed_pin');
  // False: the same reply, but the line never takes the pinned knight (or the rook behind it).
  assert.notEqual(typeOf({ ...r, reply_line: ['b6d4', 'h3h4'] }), 'allowed_pin');
  const hung = rec('6k1/8/8/8/3R4/4N3/5K1P/b7 w - - 0 30', 'h2h3', { ...swing, reply_line: ['a1d4'] });
  assert.equal(typeOf(hung), 'hanging_piece');
});

test('walked into a skewer: the reply checks, the king steps aside and the queen behind it falls; not when the line stops', () => {
  const r = rec('6k1/8/8/8/4K2Q/8/7P/r7 w - - 0 30', 'h2h3', { ...swing, reply_line: ['a1a4', 'e4d3', 'a4h4'] });
  assert.equal(typeOf(r), 'allowed_skewer');
  assert.equal(classifyMistake(r).theme, 'skewer');
  assert.notEqual(typeOf({ ...r, reply_line: ['a1a4', 'e4d3'] }), 'allowed_skewer');
});

test('hanging piece: a piece left to be taken for nothing; not when the move defends it', () => {
  const hung = rec('6k1/8/8/8/3R4/4N3/5K1P/b7 w - - 0 30', 'h2h3', { ...swing, reply_line: ['a1d4'] });
  assert.equal(typeOf(hung), 'hanging_piece');
  assert.equal(classifyMistake(hung).theme, 'hangingPiece');
  assert.notEqual(typeOf({ ...hung, reply_line: [] }), 'hanging_piece');
});

test('back-rank mate needs the king boxed in by its own pieces; a queen mate with flight squares empty is "allowed mate" (review item 3)', () => {
  const r = rec('7k/p7/6Q1/8/8/8/8/6RK b - - 0 30', 'a7a6', { reply_line: ['g6g8'], ...swing });
  assert.equal(typeOf(r), 'allowed_mate');
  assert.equal(classifyMistake(r).theme, 'mateIn1');
});

test('puzzle themes name ids the puzzle page has: mateIn1..4, the endgame by its pieces, else the themes tab (review items 4 and 5)', () => {
  const oneMove = rec(BACK, 'h2h3', { best_line: ['a1a8'], expected_before: 0.99, expected_after: 0.6, drop: 0.39 });
  assert.equal(classifyMistake(oneMove).theme, 'mateIn1');
  assert.equal(endgameTheme(require0(PAWNS)), 'pawnEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/R7 w - - 0 50')), 'rookEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/B7 w - - 0 50')), 'bishopEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/N7 w - - 0 50')), 'knightEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/Q7 w - - 0 50')), 'queenEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/QR6 w - - 0 50')), 'queenRookEndgame');
  assert.equal(endgameTheme(require0('8/5k2/8/8/3K4/4P3/8/RN6 w - - 0 50')), THEMES_TAB);
  for (const id of TYPE_IDS) assert.ok(!['mate', 'endgame'].includes(TYPES[id].theme), id);
  for (const p of SAMPLE.positions) assert.ok(!['mate', 'endgame'].includes(classifyMistake(p.record).theme));
});

test('pieces hanging and walked-into tactics on the report sample (its "pin" no longer wins what it names)', () => {
  const got = SAMPLE.positions.map((p) => classifyMistake(p.record).type);
  assert.equal(got.filter((t) => t === 'hanging_piece').length, 1);
  assert.ok(!got.includes('missed_pin'));
  assert.ok(got.includes('allowed_fork'));
  assert.ok(got.includes('allowed_discovered'));
  // A sample position where no pattern is proven stays "other", whatever its gap label says.
  assert.ok(got.includes('other'));
});

test('endings: a trade into a lost ending; a win let slip in an ending; not outside an ending', () => {
  const trade = rec(QUEENS, 'd1d8', { best_line: ['d1e1'], reply_line: ['f8d8'], expected_before: 0.5, expected_after: 0.2, drop: 0.3, move_number: 25 });
  assert.equal(typeOf(trade), 'lost_ending');
  assert.notEqual(typeOf({ ...trade, expected_after: 0.45, drop: 0.05 }), 'lost_ending');
  // A trade needs both sides to capture: the reply does not recapture here.
  assert.notEqual(typeOf({ ...trade, reply_line: ['f8e8'] }), 'lost_ending');
  const slip = rec('8/8/8/4k3/8/4K3/4P3/7R w - - 0 50', 'h1g1', { best_line: ['h1h5', 'e5d6'], reply_line: ['e5d5'], expected_before: 0.95, expected_after: 0.5, drop: 0.45, move_number: 50 });
  assert.equal(typeOf(slip), 'missed_ending_win');
  assert.notEqual(typeOf({ ...slip, expected_before: 0.6 }), 'missed_ending_win');
  assert.notEqual(typeOf({ ...slip, fen: QUEENS, move: 'd1d2', reply_line: [] }), 'missed_ending_win');
});

test('an early move with no proven cause is "other": the opening is a phase, counted on its own', () => {
  const r = rec(START, 'a2a4', { best_line: ['e2e4'], reply_line: ['e7e5'], move_number: 1, ply: 0, drop: 0.2 });
  assert.equal(typeOf(r), 'other');
  assert.equal(gapOf(r).phase, 'opening');
  assert.equal(gapOf({ ...r, move_number: 13 }).phase, 'middlegame');
  assert.equal(classifyMistake(r).theme, null);
});

test('never guesses: an unreadable or illegal record is "other"', () => {
  assert.equal(typeOf({ fen: 'nonsense' }), 'other');
  assert.equal(typeOf(rec(START, 'e2e5')), 'other');
});

test('every type has a name, an explanation and a known theme shape', () => {
  for (const id of TYPE_IDS) {
    const t = TYPES[id];
    assert.ok(t.name && t.explain.length > 40, id);
    assert.ok(t.theme === null || t.theme === THEMES_TAB || /^[a-zA-Z0-9]+$/.test(t.theme), id);
  }
});

test('groups sort by points, "other" last, and the typical position is the median cost', () => {
  const p = (type, drop, ply) => ({ game: { index: ply }, gap: { label: 'missed_tactic' }, record: { ...rec(START, 'a2a4'), drop, ply }, _type: type });
  const rows = groupMistakes(SAMPLE.positions);
  assert.deepEqual(rows.map((r) => r.type).slice(0, 2), ['missed_trap', 'missed_defence']);
  assert.equal(rows.at(-1).type, 'other');
  assert.equal(rows[0].points, SAMPLE.positions.filter((x) => rows[0].positions.some((y) => y.record.ply === x.record.ply && y.game.index === x.game.index)).reduce((s, x) => s + pointsOf(x.record), 0));
  assert.equal(rows.at(-1).type, 'other');
  const three = groupMistakes([p('', 0.1, 1), p('', 0.5, 2), p('', 0.3, 3)]);
  assert.equal(three[0].typical.record.drop, 0.3);
});

test('actions fit the type: positions always; puzzles by theme; endgames for endings', () => {
  const row = (type, theme) => ({ type, theme, typical: { gap: { label: 'hung_piece' } } });
  const ids = (r) => actionsFor(r).map((a) => a.id);
  assert.deepEqual(ids(row('missed_fork', 'fork')), ['positions', 'puzzles']);
  assert.equal(actionsFor(row('missed_fork', 'fork'))[1].href, 'puzzles.html?theme=fork');
  assert.equal(actionsFor(row('missed_fork', 'fork'))[0].href, 'replay.html?type=missed_fork&gap=hung_piece');
  assert.deepEqual(ids(row('lost_ending', 'rookEndgame')), ['positions', 'puzzles', 'endgames']);
  assert.equal(actionsFor(row('lost_ending', THEMES_TAB))[1].href, 'puzzles.html?tab=themes');
  assert.deepEqual(ids(row('other', null)), ['positions']);
  assert.equal(actionsFor(row('other', null))[0].href, 'replay.html');
});

test('the phases are counted over every move, whatever its cause, and the opening leads to its repair', () => {
  const at = (phase, label, index = 0) => ({ game: { index }, gap: { phase, label } });
  const list = [at('opening', 'hung_piece'), at('opening', 'other'), at('ending', 'other')];
  const rows = groupPhases(list, { repair: 'white-italian-game' });
  assert.deepEqual(rows.map((r) => [r.phase, r.count]), [['opening', 2], ['middlegame', 0], ['ending', 1]]);
  assert.deepEqual(rows[0].action, { label: 'Opening repair', href: 'openings.html?repair=white-italian-game' });
  assert.equal(groupPhases(list)[0].action.href, 'openings.html');
});

test('the opening to repair is the family most opening mistakes come from, by colour', () => {
  const games = [
    { index: 0, color: 'white', pgn: '1. e4 e5 2. Nf3 Nc6 *' },
    { index: 1, color: 'white', pgn: '1. e4 e5 2. Nf3 Nc6 *' },
    { index: 2, color: 'black', pgn: '1. d4 d5 *' },
  ];
  const namer = { lookup: (sans) => ({ name: sans[0] === 'e4' ? "King's Pawn Game: Open" : "Queen's Pawn Game" }) };
  const tools = { slug: (t) => t.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''), familyOf: (n) => n.split(':')[0] };
  const at = (i) => ({ game: { index: i } });
  assert.deepEqual(openingToRepair([at(0), at(1), at(2)], games, namer, tools), { id: 'white-king-s-pawn-game', name: "King's Pawn Game as White" });
  // A long game with clocks is read up to the opening's end only, and gives the same moves.
  const seen = [];
  const pgn = `[White "A 13. b"]\n\n${Array.from({ length: 20 }, (_, i) => `${i + 1}. ${i % 2 ? 'Ng1' : 'Nf3'} {[%clk 0:09:59]} ${i + 1}... ${i % 2 ? 'Ng8' : 'Nf6'}`).join(' ')} *`;
  openingToRepair([at(0)], [{ index: 0, color: 'white', pgn }], { lookup: (sans) => { seen.push(sans.length); return null; } }, tools);
  assert.deepEqual(seen, [24]);
  assert.equal(openingToRepair([at(0), at(1), at(1)], games, namer, tools, { minGames: 3 }), null, 'moves in two games are not three games');
  assert.equal(REPAIR_GAMES, MIN_FAMILY_GAMES);
  assert.equal(openingToRepair([at(7)], games, namer, tools), null);
  assert.equal(openingToRepair([at(2)], [], namer, tools), null);
});

import { Position } from '../../gaps/board.js';
function require0(fen) { return Position.fromFen(fen); }
