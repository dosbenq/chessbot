// One cause for one flagged move (#355): diagnose() on moves from generated games and on small positions made by hand.
//
//   node --test site/js/gaps/test/diagnose.test.mjs
//
// fixtures/diagnose-cases.json holds records from games Stockfish played at limited strength (lines and scores at 12,000
// nodes): one checked example for each cause those games contain, a few "other" moves, and the moves an earlier version
// labelled wrongly. No engine runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAUSES, PARENTS, diagnose, quietBalance } from '../diagnose.js';
import { Position, WHITE, BLACK } from '../board.js';
import * as gaps from '../index.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/diagnose-cases.json', import.meta.url), 'utf8'));

const rec = (fen, move, best, reply, before, after, extra = {}) => ({
  fen, move, best_line: best, reply_line: reply, expected_before: before, expected_after: after, drop: before - after,
  move_number: Number(fen.split(' ')[5]), clock: null, initial_clock: null, result: 'loss', ...extra,
});

/** Small positions for the causes the generated games did not contain. */
const HAND = {
  back_rank_mate: rec('6k1/5ppp/8/8/8/7P/r4PP1/1R4K1 b - - 0 30', 'a2a3', ['h7h6', 'b1b8', 'g8h7'], ['b1b8'], 0.5, 0),
  allowed_promotion: rec('8/1P4k1/8/7K/8/8/8/1r6 b - - 0 60', 'b1a1', ['b1b7', 'h5g5'], ['b7b8q', 'a1a5', 'h5g4'], 0.98, 0.02),
  missed_promotion: rec('8/1P4k1/8/7K/8/8/8/r7 w - - 0 60', 'h5g5', ['b7b8q', 'a1a5', 'h5g4'], ['a1b1', 'g5f5', 'b1b7'], 0.98, 0.02),
  missed_skewer: rec('4k2q/8/8/8/8/8/8/R3K3 w - - 0 40', 'a1a2', ['a1a8', 'e8e7', 'a8h8'], ['h8h1', 'e1d2'], 0.95, 0.05),
  allowed_skewer: rec('4k2q/8/8/8/8/8/8/R3K3 b - - 0 40', 'e8d8', ['h8a1', 'e1d2'], ['a1a8', 'd8c7', 'a8h8'], 0.98, 0.05),
  missed_pin: rec('4k3/p7/8/4n3/8/8/3P4/R5K1 w - - 0 40', 'g1h1', ['a1e1', 'a7a6', 'e1e5'], ['e5c6', 'h1g1'], 0.95, 0.7),
  lost_ending: rec('r2qk3/pp3ppp/8/8/8/8/5PPP/R2QK3 w - - 0 25', 'd1d8', ['d1e2', 'd8e7'], ['a8d8', 'a1a7'], 0.45, 0.2),
  trapped_piece: rec('6k1/1pp2ppp/p7/8/B7/1P6/5PPP/6K1 w - - 0 30', 'h2h3', ['b3b4', 'b7b5', 'a4b3'], ['b7b5', 'g1f1', 'b5a4', 'b3a4'], 0.75, 0.3),
  passive_piece: rec('4k3/pppp1ppp/8/8/8/2N5/PPPP1PPP/4K3 w - - 0 14', 'c3a4', ['c3d5', 'e8d8'], ['d7d6', 'a4c3'], 0.6, 0.42),
  missed_ending_win: rec('8/8/8/4k3/8/4K3/4P3/7R w - - 0 50', 'h1g1', ['h1h5', 'e5d6'], ['e5d5'], 0.95, 0.5),
};

test('every cause has a group, and index.js exports the function', () => {
  for (const [cause, parent] of Object.entries(CAUSES)) assert.ok(PARENTS.includes(parent), cause);
  assert.equal(gaps.diagnose, diagnose);
  assert.ok(gaps.GAP_TYPES.every((t) => PARENTS.includes(t)));
});

test('each cause on a move from a generated game', () => {
  assert.ok(new Set(cases.causes.map((c) => c.cause)).size >= 24);
  for (const c of cases.causes) {
    const d = diagnose(c.record);
    assert.equal(d.cause, c.cause, `${c.record.fen} ${c.record.san}: ${d.reason}`);
    assert.equal(d.phase, c.phase);
    assert.equal(d.parent, CAUSES[d.cause]);
  }
});

test('the causes the games did not contain, on small positions', () => {
  for (const [cause, record] of Object.entries(HAND)) assert.equal(diagnose(record).cause, cause, diagnose(record).reason);
  assert.match(diagnose(HAND.back_rank_mate).reason, /back-rank mate in 1: 31\. Rb8#/);
  assert.match(diagnose(HAND.passive_piece).reason, /reaches 2 safe squares from a4, and 6 from d5/);
});

test('moves an earlier version labelled wrongly are not labelled so again', () => {
  assert.ok(cases.once_wrong.length >= 4);
  for (const c of cases.once_wrong) assert.notEqual(diagnose(c.record).cause, c.not, c.record.san);
});

test('the six positions the review found wrong: no cause is made up for them', () => {
  const now = (san) => {
    const c = cases.once_wrong.filter((x) => x.record.san === san && x.now);
    assert.equal(c.length, 1, san);
    return diagnose(c[0].record);
  };
  assert.equal(now('Be3').cause, 'other'); // the next move forks two rooks
  assert.equal(now('a4').cause, 'other'); // the reply it named is bad for the other side
  assert.equal(now('Qxd4').cause, 'other'); // the better line is cut off in the middle of a combination
  assert.equal(now('Qg4').cause, 'other'); // the line said to win is about equal
  assert.equal(now('Ba4').cause, 'other'); // the knight that took the pawn is attacked at the end of the line
  const kd2 = now('Kd2'); // in check; only the score is claimed
  assert.equal(kd2.cause, 'missed_quiet_win');
  assert.equal(kd2.facts.proof, 'score');
  assert.ok(!kd2.also.includes('lost_castling'));
  // Found while checking the fixes: a queen that is taken straight back, and a knight that is only exchanged.
  assert.equal(now('h4').cause, 'other');
  assert.notEqual(now('g5').cause, 'trapped_piece');
});

test('a record without a drop or without scores gives a sentence without NaN', () => {
  for (const { record: r } of [...cases.causes, ...cases.once_wrong]) {
    const { drop, ...noDrop } = r;
    assert.deepEqual(diagnose(noDrop).reason, diagnose({ ...r, drop: r.expected_before - r.expected_after }).reason);
    const { expected_before: a, expected_after: b, ...bare } = noDrop;
    for (const x of [bare, { ...bare, expected_before: a }, { ...bare, expected_after: b }]) assert.doesNotMatch(diagnose(x).reason, /NaN|undefined|null/);
  }
});

test('the opening is the phase, never the cause; a hung piece on move 7 is a hung piece', () => {
  assert.ok(!('opening_trouble' in CAUSES));
  assert.ok(!Object.values(CAUSES).includes('opening_trouble'));
  const early = cases.causes.filter((c) => c.phase === 'opening' && c.cause !== 'other');
  assert.ok(early.length > 0);
  for (const c of early) assert.notEqual(diagnose(c.record).parent, 'opening_trouble');
});

test('a low clock and a slipped win stand next to the cause and do not replace it', () => {
  const hung = cases.causes.find((c) => c.cause === 'hung_piece').record;
  const d = diagnose({ ...hung, clock: 20, initial_clock: 600 });
  assert.equal(d.cause, 'hung_piece');
  assert.equal(d.lowClock, true);
  const other = cases.causes.find((c) => c.cause === 'other').record;
  assert.equal(diagnose(other).lowClock, false);
  assert.equal(diagnose({ ...other, clock: 20, initial_clock: 600 }).cause, 'low_clock');
  assert.equal(diagnose({ ...other, clock: 200, initial_clock: 600 }).cause, 'other');
  assert.equal(diagnose(HAND.missed_ending_win).threwWin, true);
});

test('the same move with a score that does not back the material is not a material cause', () => {
  const r = cases.causes.find((c) => c.cause === 'missed_capture').record;
  const flat = diagnose({ ...r, expected_before: 0.5, expected_after: 0.49, drop: 0.01 });
  assert.notEqual(flat.cause, 'missed_capture');
});

test('nothing is claimed without lines, and a bad record never throws', () => {
  const r = cases.causes.find((c) => c.cause === 'allowed_combination').record;
  assert.equal(diagnose({ ...r, best_line: [], reply_line: [], expected_before: 0.6, expected_after: 0.4 }).cause, 'other');
  for (const bad of [null, undefined, {}, { ...r, fen: 'nonsense' }, { ...r, move: 'a1a1' }, { ...r, move: 'h1h8' }]) {
    const d = diagnose(bad);
    assert.equal(d.cause, 'other');
    assert.ok(d.reason.length > 10);
  }
});

test('both record shapes give the same answer, twice, and the record is not changed', () => {
  for (const { record: r } of [...cases.causes, ...cases.once_wrong]) {
    const copy = structuredClone(r);
    const camel = {
      fen: r.fen, move: r.move, san: r.san, moveNumber: r.move_number, bestLine: r.best_line, replyLine: r.reply_line,
      expectedBefore: r.expected_before, expectedAfter: r.expected_after, drop: r.drop, result: r.result,
    };
    const d = diagnose(r);
    assert.deepEqual(diagnose(r), d);
    assert.deepEqual(diagnose(camel), d);
    assert.deepEqual(r, copy);
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d); // plain data
    assert.ok(!d.also.includes(d.cause));
    assert.doesNotMatch(d.reason, /undefined|null|NaN|\u2014/);
  }
});

test('quietBalance plays out captures anywhere on the board, not only on one square', () => {
  // Black to move takes the rook on a4; the knight that also hangs can then move, so it is not counted.
  const two = Position.fromFen('4k3/8/8/1b4q1/R6N/8/8/4K3 b - - 0 1');
  assert.equal(quietBalance(two, BLACK), 9 + 3 - 3);
  assert.equal(quietBalance(two, WHITE), -9);
  // A defended piece is not a gain for a queen.
  const guarded = Position.fromFen('4k3/8/8/6q1/7N/6P1/6K1/8 b - - 0 1');
  assert.equal(quietBalance(guarded, BLACK), 9 - 3 - 1);
});
