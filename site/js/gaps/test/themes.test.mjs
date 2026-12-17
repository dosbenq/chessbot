// Middlegame themes (#242): tagMove on real legal positions, for each theme and for non-examples.
// The positions are Italian Game middlegames and the sample games of the replay page; the lines and
// scores are written by hand (the engine is not needed), so they are inputs, not claims about best play.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tagMove, cpFromExpected, THEME_IDS, MIN_DROP } from '../themes.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';

const ITALIAN = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7';
const CASTLE_CHOICE = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 0 6';
const QUIET = 'r2q1rk1/ppp2ppp/2npbn2/2b1p3/2B1P3/2NP1N1P/PPP2PP1/R1BQ1RK1 w - - 0 8';

const rec = (fen, move, reply, extra = {}) => ({
  fen, ply: 12, move_number: 7, color: 'white', move, best: 'c1g5', san: 'x', best_line: ['c1g5'], reply_line: reply,
  expected_before: 0.5, expected_after: 0.35, drop: 0.15, ...extra,
});
const themes = (r) => tagMove(r).map((t) => t.theme);

test('the four theme ids', () => {
  assert.deepEqual(THEME_IDS, ['optimistic_attack', 'hanging_piece', 'unsound_sacrifice', 'king_safety']);
  assert.equal(cpFromExpected(0.5, true), 0);
  assert.ok(cpFromExpected(0.9, true) > 300 && cpFromExpected(0.9, false) < -300);
});

test('optimistic attack: knight to g5 against a castled king, the defence holds', () => {
  const t = tagMove(rec(ITALIAN, 'f3g5', ['h7h6', 'g5f3', 'c8g4']));
  assert.deepEqual(t.map((x) => x.theme), ['optimistic_attack']);
  assert.match(t[0].reason, /3 squares from the king on g8/);
  assert.match(t[0].reason, /7\.\.\. h6 8\. Nf3 Bg4/);
  assert.equal(t[0].line, '7... h6 8. Nf3 Bg4');
  assert.equal(t[0].square, 'g5');
});

test('optimistic attack: not for a quiet move, or a small cost', () => {
  assert.deepEqual(themes(rec(ITALIAN, 'c1e3', ['c5e3', 'f2e3'])), []);
  assert.deepEqual(themes(rec(ITALIAN, 'f3g5', ['h7h6', 'g5f3', 'c8g4'], { drop: 0.04, expected_after: 0.46 })), []);
});

test('hanging piece: the move abandons the defender of a bishop and the reply wins it', () => {
  const t = tagMove(rec(QUIET, 'd3d4', ['e6c4'], { expected_after: 0.1, drop: 0.4 }));
  assert.deepEqual(t.map((x) => x.theme), ['hanging_piece']);
  assert.match(t[0].reason, /defender of the bishop on c4/);
  assert.match(t[0].reason, /Bxc4 wins it/);
});

test('hanging piece: a rook left on c1 in a sample game', () => {
  const moment = SAMPLE_GAMES[0].moments.find((m) => m.record.san === 'Rc1');
  const t = tagMove(moment.record);
  assert.deepEqual(t.map((x) => x.theme), ['hanging_piece']);
  assert.match(t[0].reason, /rook on c1/);
});

test('unsound sacrifice: Bxf7+ into a defended square, no compensation', () => {
  const t = tagMove(rec(ITALIAN, 'c4f7', ['f8f7', 'f3e5', 'd6e5'], { expected_after: 0.15, drop: 0.35 }));
  assert.deepEqual(t.map((x) => x.theme), ['unsound_sacrifice']);
  assert.match(t[0].reason, /captured on f7 into a square the other side defends and took a pawn/);
});

test('unsound sacrifice: not when the score shows compensation', () => {
  // The same sacrifice, but the engine still rates it about equal: nothing is claimed.
  assert.deepEqual(themes(rec(ITALIAN, 'c4f7', ['f8f7', 'f3e5', 'd6e5'], { expected_after: 0.48, drop: 0.12 })).includes('unsound_sacrifice'), false);
});

test('king safety: a shelter pawn pushed and the reply checks', () => {
  const t = tagMove(rec('r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7', 'g2g4', ['c5f2', 'f1f2', 'f6g4']));
  assert.deepEqual(t.map((x) => x.theme), ['king_safety']);
  assert.match(t[0].reason, /3 shelter pawns became 2/);
  assert.match(t[0].reason, /Bxf2\+/);
});

test('king safety: the king walks out while castling was possible', () => {
  const t = tagMove(rec(CASTLE_CHOICE, 'e1e2', ['c5f2', 'e2f2']));
  assert.deepEqual(t.map((x) => x.theme), ['king_safety']);
  assert.match(t[0].reason, /moved the king from e1 to e2 and left its back rank and gave up castling/);
});

test('king safety: not when the reply does not go for the king', () => {
  assert.deepEqual(themes(rec(CASTLE_CHOICE, 'e1e2', ['d7d6'])), []);
  assert.deepEqual(themes(rec(CASTLE_CHOICE, 'e1g1', ['d7d6'])), []);
});

test('king safety: not for a king tucked into the corner, or an active king in an endgame', () => {
  assert.deepEqual(themes(rec(ITALIAN, 'g1h1', ['f6g4', 'c1e3', 'g4f2', 'f1f2'])), []);
  assert.deepEqual(themes(rec('8/5pk1/6p1/8/3r4/6P1/5PK1/4R3 w - - 0 1', 'g2f3', ['d4d3'])), []);
});

test('optimistic attack: not for an even trade or a central exchange', () => {
  const FEN = 'r2q1rk1/ppp1bppp/2np1n2/4p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1 w - - 0 8';
  assert.deepEqual(themes(rec(FEN, 'g5f6', ['e7f6'])), []);
  assert.deepEqual(themes(rec(FEN, 'c3d5', ['f6d5'])), []);
});

test('non-examples: sample moments that are other kinds of mistakes, and bad input', () => {
  const h4 = SAMPLE_GAMES[0].moments.find((m) => m.record.san === 'h4');
  assert.deepEqual(tagMove(h4.record), []);
  assert.deepEqual(tagMove(null), []);
  assert.deepEqual(tagMove({ ...rec(ITALIAN, 'a1a8', []), drop: 0.5 }), []); // illegal move
  assert.deepEqual(tagMove({ ...rec('not a fen', 'e2e4', []), drop: 0.5 }), []);
  assert.ok(MIN_DROP > 0);
});

test('tagging is deterministic and every tag has a reason, a line and a square', () => {
  for (const g of SAMPLE_GAMES) for (const m of g.moments) {
    const a = tagMove(m.record);
    assert.deepEqual(a, tagMove(m.record));
    for (const t of a) {
      assert.ok(THEME_IDS.includes(t.theme));
      assert.ok(t.reason.length > 20 && t.line && /^[a-h][1-8]$/.test(t.square));
    }
  }
});
