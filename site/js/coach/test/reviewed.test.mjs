// The positions the review of #336 found the coach saying something false or giving the answer away,
// with the engine's real views (reviewed.mjs). Each test pins down that it no longer does.
//   node --test site/js/coach/test/reviewed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinkStep, planStep, moveStep } from '../guide.js';
import { moveComment } from '../comment.js';
import { isPassed } from '../../gaps/facts.js';
import { Position, moveFromUci, parseSquare } from '../../gaps/board.js';
import { REVIEWED } from './reviewed.mjs';

const at = (prefix) => {
  const r = REVIEWED.find((x) => x.fen.startsWith(prefix));
  assert.ok(r, prefix);
  return r;
};
const texts = (step) => step.items.map((i) => i.text);
const all = (r, extra = {}) => {
  const a = { fen: r.fen, view: r.view, threat: r.threat, ...extra };
  return [...texts(thinkStep(a)), ...texts(planStep(a)), ...texts(moveStep(a))];
};

test('a pawn is called passed only when it is: the pawn on c5 is not, and a pawn taken back at once is not either', () => {
  // cxd4 is answered by Nxd4: no passed pawn is said at all.
  const a = at('rnbq1rk1/p4pbp/1p1ppnp1/2p3B1');
  for (const t of [...all(a), ...all(a, { solving: true })]) assert.doesNotMatch(t, /passed/, t);
  assert.deepEqual(texts(planStep({ fen: a.fen, view: a.view, threat: a.threat })), ['Your pawn on c5 takes on d4.']);
  // cxb4: the pawn on c5 is not passed (the b4 pawn stands in front of it), the one on b4 afterwards is.
  const b = at('3rr3/p4pk1/8/2pbNnPp');
  const plan = texts(planStep({ fen: b.fen, view: b.view, threat: b.threat }));
  assert.equal(plan[0], 'Your pawn on c5 can take on b4 and be a passed pawn there.');
  const board = Position.fromFen(b.fen);
  assert.equal(isPassed(board, parseSquare('c5')), false);
  assert.equal(isPassed(board.pushed(moveFromUci('c5b4')), parseSquare('b4')), true);
  for (const t of [...all(b), ...all(b, { solving: true })]) assert.doesNotMatch(t, /passed pawn on c5/);
});

test('a retreat, a quiet move or castling is never called a threat', () => {
  for (const prefix of [
    'r1b1kb1r/ppp2ppp/2n2n2/3qp3', // ...Qd6, the attacked queen going home
    '4k3/8/8/8/8/3q4/3R4/4K3', // ...Qg3+, the first sample puzzle
    'r2qkb1r/1b1npp1p/2p2Pp1', // O-O
    'r7/p1r1kppp/2b1p3', // ...Rac8
    'rnbqkbnr/pppp1ppp/8/4p3/4PP2', // Nc3 after 1.e4 e5 2.f4
    'rnbq1rk1/p4pbp/1p1ppnp1/2p3B1', // e5
  ]) {
    const r = at(prefix);
    for (const solving of [false, true]) {
      const t = texts(thinkStep({ fen: r.fen, view: r.view, threat: r.threat, solving }));
      assert.ok(!t.some((x) => /threat/.test(x)), `${prefix}: ${t.join(' | ')}`);
    }
  }
});

test('while solving, levels 1 and 2 never give the answer: no mate or material count, no from and to, nothing "won"', () => {
  for (const r of REVIEWED.filter((x) => !x.uci)) {
    const a = { fen: r.fen, view: r.view, threat: r.threat, solving: true, showEval: false };
    const best = moveFromUci(r.view.lines[0].ucis[0]);
    const [from, to] = [r.view.lines[0].ucis[0].slice(0, 2), r.view.lines[0].ucis[0].slice(2, 4)];
    const one = texts(thinkStep(a));
    for (const t of one) assert.doesNotMatch(t, /checkmate in one|forced mate|material to win|wins? (a|an|the|\d)/, `${r.fen}: ${t}`);
    for (const t of texts(planStep(a))) {
      assert.ok(!(t.includes(from) && t.includes(to)), `${r.fen}: ${t}`);
      assert.doesNotMatch(t, /can be won|wins/, `${r.fen}: ${t}`);
    }
    assert.ok(Position.fromFen(r.fen).isLegal(best));
  }
  // The first sample puzzle: level 2 names the piece only.
  const p = at('4k3/8/8/8/8/3q4/3R4/4K3');
  assert.deepEqual(texts(planStep({ fen: p.fen, view: p.view, threat: p.threat, solving: true })), ['There is something to win. Look at what your rook on d2 can do.']);
});

test('the three levels count the same line and say the same material; the score is said once, from White\'s side', () => {
  const f = at('r3k3/8/8/3N4');
  const a = { fen: f.fen, view: f.view, threat: f.threat };
  assert.ok(texts(thinkStep(a)).includes("There is material to win: the engine's line wins the exchange."));
  assert.ok(texts(planStep(a)).includes("The engine's line wins the exchange."));
  assert.equal(texts(moveStep(a))[0], 'Nc7+ wins the exchange, with check.');
  for (const r of REVIEWED.filter((x) => !x.uci)) {
    const [why, rated] = texts(moveStep({ fen: r.fen, view: r.view }));
    assert.doesNotMatch(why, /[+-]\d|for (White|Black)/, why); // no second number or side in the reason
    if (rated) assert.match(rated, /^The engine rates the line /);
  }
  const q = at('r1b1kb1r/ppp2ppp/2n2n2/3qp3');
  assert.equal(texts(moveStep({ fen: q.fen, view: q.view }))[0], 'Nxd5 wins a queen for a knight.');
});

test('a move that loses a rook or a queen is a blunder even in a lost position; a missed mate is not "close to the best"', () => {
  const comment = (prefix) => { const r = at(prefix); return moveComment({ fen: r.fen, uci: r.uci, before: r.view, after: r.after }); };
  const rc4 = comment('2r5/3bkpp1');
  assert.equal(rc4.grade, 'blunder');
  assert.equal(rc4.text, 'Rc4 is a blunder: it lets ...bxc4 win the rook on c4.');
  const qe6 = comment('r4rk1/pb2ppbp');
  assert.equal(qe6.grade, 'blunder');
  assert.equal(qe6.text, 'Qe6 is a blunder: it lets ...Qxe6 win the queen on e6.');
  const ra7 = comment('6k1/5ppp/8/8/8/8/5PPP/R5K1');
  assert.equal(ra7.grade, 'mistake');
  assert.equal(ra7.text, 'Ra7 is a mistake: it misses mate in 1.');
  assert.ok(!ra7.why.some((w) => /close to the best/.test(w)));
});

test('no blame for a capture the engine\'s own move allows too, and a pin is named only when the line uses it', () => {
  const r = at('r6r/p1qbkppp');
  const h4 = moveComment({ fen: r.fen, uci: r.uci, before: r.view, after: r.after });
  assert.doesNotMatch(h4.text, /Qxe5/);
  assert.ok(!h4.why.some((w) => /lets .*Qxe5/.test(w)));
  const p = at('r2q3r/1b2bk1N');
  const qe8 = moveComment({ fen: p.fen, uci: p.uci, before: p.view, after: p.after });
  assert.equal(qe8.grade, 'blunder');
  assert.ok(![qe8.text, ...qe8.why].some((w) => /pin/.test(w)), qe8.text);
});

test('a side still clearly winning after the move gets at most an inaccuracy from the floors', () => {
  // Black is 20 pawns up; ...Qf6 leaves 13: weaker, still winning, not a blunder.
  const r = at('7r/1P2bk2/1q4p1');
  const c = moveComment({ fen: r.fen, uci: r.uci, before: r.view, after: r.after });
  assert.equal(c.grade, 'inaccuracy');
  assert.equal(c.takeBack, false);
});
