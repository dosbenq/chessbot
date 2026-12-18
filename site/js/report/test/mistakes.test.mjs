// The mistake-type classifier (#326): each type on a position that shows it and on one that does not.
//
//   node --test site/js/report/test/mistakes.test.mjs
//
// The lines and scores are written by hand (no engine is needed), so they are inputs, not claims about best play.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE } from '../sample.js';
import {
  classifyMistake, groupMistakes, actionsFor, openingRepairId, isEnding, TYPES, TYPE_IDS, pointsOf,
} from '../mistakes.js';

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

test('pieces hanging, a missed pin and walked-into tactics on the report sample', () => {
  const got = SAMPLE.positions.map((p) => classifyMistake(p.record).type);
  assert.equal(got.filter((t) => t === 'hanging_piece').length, 2);
  assert.ok(got.includes('missed_pin'));
  assert.ok(got.includes('allowed_fork'));
  assert.ok(got.includes('allowed_discovered'));
  // A sample position where no pattern is proven stays "other", whatever its gap label says.
  assert.ok(got.includes('other'));
});

test('endings: a trade into a lost ending; a win let slip in an ending; not outside an ending', () => {
  assert.equal(isEnding(require0(QUEENS)), false);
  const trade = rec(QUEENS, 'd1d8', { best_line: ['d1e1'], reply_line: ['f8d8'], expected_before: 0.5, expected_after: 0.2, drop: 0.3, move_number: 25 });
  assert.equal(typeOf(trade), 'lost_ending');
  assert.notEqual(typeOf({ ...trade, expected_after: 0.45, drop: 0.05 }), 'lost_ending');
  const slip = rec(PAWNS, 'd4c4', { best_line: ['d4e4'], reply_line: ['f7e6'], expected_before: 0.95, expected_after: 0.4, drop: 0.55, move_number: 50 });
  assert.equal(typeOf(slip), 'missed_ending_win');
  assert.notEqual(typeOf({ ...slip, expected_before: 0.6 }), 'missed_ending_win');
  assert.notEqual(typeOf({ ...slip, fen: QUEENS, move: 'd1d2', reply_line: [] }), 'missed_ending_win');
});

test('opening mistake: before move 13 with nothing more specific; the same move later is "other"', () => {
  const r = rec(START, 'a2a4', { best_line: ['e2e4'], reply_line: ['e7e5'], move_number: 1, ply: 0, drop: 0.2 });
  assert.equal(typeOf(r), 'opening');
  assert.equal(typeOf({ ...r, move_number: 13 }), 'other');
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
    assert.ok(t.theme === null || /^[a-zA-Z0-9]+$/.test(t.theme), id);
  }
});

test('groups sort by points, "other" last, and the typical position is the median cost', () => {
  const p = (type, drop, ply) => ({ game: { index: ply }, gap: { label: 'missed_tactic' }, record: { ...rec(START, 'a2a4'), drop, ply }, _type: type });
  const rows = groupMistakes(SAMPLE.positions);
  assert.deepEqual(rows.map((r) => r.type), ['hanging_piece', 'missed_pin', 'allowed_discovered', 'allowed_fork', 'other']);
  assert.equal(rows[0].points, SAMPLE.positions.filter((x) => rows[0].positions.some((y) => y.record.ply === x.record.ply && y.game.index === x.game.index)).reduce((s, x) => s + pointsOf(x.record), 0));
  assert.equal(rows.at(-1).type, 'other');
  const three = groupMistakes([p('', 0.1, 1), p('', 0.5, 2), p('', 0.3, 3)]);
  assert.equal(three[0].typical.record.drop, 0.3);
});

test('actions fit the type: positions always; puzzles by theme; repair for openings; endgames for endings', () => {
  const row = (type, theme) => ({ type, theme, typical: { gap: { label: 'hung_piece' } } });
  const ids = (r, o) => actionsFor(r, o).map((a) => a.id);
  assert.deepEqual(ids(row('missed_fork', 'fork')), ['positions', 'puzzles']);
  assert.equal(actionsFor(row('missed_fork', 'fork'))[1].href, 'puzzles.html?theme=fork');
  assert.equal(actionsFor(row('missed_fork', 'fork'))[0].href, 'replay.html?type=missed_fork&gap=hung_piece');
  assert.deepEqual(ids(row('opening', null), { repair: 'white-italian-game' }), ['positions', 'repair']);
  assert.equal(actionsFor(row('opening', null), { repair: 'white-italian-game' })[1].href, 'openings.html?repair=white-italian-game');
  assert.deepEqual(ids(row('lost_ending', 'endgame')), ['positions', 'puzzles', 'endgames']);
  assert.deepEqual(ids(row('other', null)), ['positions']);
  assert.equal(actionsFor(row('other', null))[0].href, 'replay.html?gap=hung_piece');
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
  assert.equal(openingRepairId([at(0), at(1), at(2)], games, namer, tools), 'white-king-s-pawn-game');
  assert.equal(openingRepairId([at(7)], games, namer, tools), null);
  assert.equal(openingRepairId([at(2)], [], namer, tools), null);
});

import { Position } from '../../gaps/board.js';
function require0(fen) { return Position.fromFen(fen); }
