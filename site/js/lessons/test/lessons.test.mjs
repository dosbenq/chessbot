// Node tests for the lessons (#290, story CB-25): every move legal, every arrow on a piece of the side it
// describes, the mainline of each lesson, the coach's text helpers and saved progress.
//
//   node --test site/js/lessons/test/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { LESSONS, findLesson, nextLesson } from '../catalog.js';
import { compile, lineOf, lessonProblems, markProblems, reaches, formatLine, between, withoutStep } from '../model.js';
import { green, red, ring } from '../marks.js';
import { pieces, sentences, moodFor } from '../coach.js';
import { Progress, memoryStorage, parse, PROGRESS_KEY } from '../progress.js';

// The mainline each lesson teaches: written out here so an edit to a lesson cannot change the theory unseen.
const MAINLINES = {
  'italian-game': '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5',
  'queens-gambit': '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6',
  'english-opening': '1. c4 e5 2. Nc3 Nf6 3. Nf3 Nc6 4. g3 d5 5. cxd5 Nxd5 6. Bg2 Nb6 7. O-O Be7 8. d3 O-O',
  'london-system': '1. d4 d5 2. Bf4 Nf6 3. e3 e6 4. Nf3 Bd6 5. Bg3 O-O 6. Nbd2 c5 7. c3 Nc6 8. Bd3',
  'sicilian-defense': '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O',
  'caro-kann': '1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7 8. h5 Bh7 9. Bd3 Bxd3 10. Qxd3 e6 11. Bf4 Ngf6 12. O-O-O Be7',
};

test('six lessons, both colours, 8 to 15 steps, each with a question and a page of its own', () => {
  assert.equal(LESSONS.length, 6);
  assert.equal(new Set(LESSONS.map((l) => l.id)).size, 6);
  assert.deepEqual([...new Set(LESSONS.map((l) => l.side))].sort(), ['black', 'white']);
  for (const l of LESSONS) {
    assert.ok(l.steps.length >= 8 && l.steps.length <= 15, `${l.id}: ${l.steps.length} steps`);
    assert.ok(l.steps.some((s) => s.ask), `${l.id}: no question`);
    assert.ok(l.title && l.blurb && l.openingId && l.minutes > 0, l.id);
  }
});

test('every lesson is sound: legal moves, legal answers, arrows on the right side, text everywhere', () => {
  for (const l of LESSONS) assert.deepEqual(lessonProblems(l), [], l.id);
});

test('every lesson plays its mainline', () => {
  for (const l of LESSONS) assert.equal(lineOf(l), MAINLINES[l.id], l.id);
});

test('every move of every lesson is legal in chess.js, played from the start', () => {
  for (const l of LESSONS) {
    const c = new Chess();
    const plan = compile(l);
    for (const san of plan.sans) assert.doesNotThrow(() => c.move(san), `${l.id}: ${san}`);
    assert.equal(c.history().length, plan.sans.length);
  }
});

test('the questions are for the side the lesson teaches, and every answer is legal at that point', () => {
  for (const l of LESSONS) {
    const plan = compile(l);
    plan.steps.forEach((s, i) => {
      if (!s.answers) return;
      assert.equal(s.turn, l.side === 'white' ? 'w' : 'b', `${l.id} step ${i + 1}`);
      const legal = new Chess(s.before.fen).moves();
      for (const a of s.answers) assert.ok(legal.includes(a.san), `${l.id} step ${i + 1}: ${a.san}`);
    });
  }
});

test('every arrow starts on a piece of the side it describes, in the position it is drawn on', () => {
  let arrows = 0;
  for (const l of LESSONS) {
    const plan = compile(l);
    l.steps.forEach((s, i) => {
      for (const m of s.marks || []) {
        if (m.square) continue;
        arrows += 1;
        const p = new Chess(plan.steps[i].before.fen).get(m.from);
        assert.ok(p && p.color === m.side, `${l.id} step ${i + 1}: ${m.from}-${m.to}`);
      }
      for (const m of s.ask?.marks || []) {
        if (m.square) continue;
        arrows += 1;
        const p = new Chess(plan.steps[i].after.fen).get(m.from);
        assert.ok(p && p.color === m.side, `${l.id} step ${i + 1} (answer): ${m.from}-${m.to}`);
      }
    });
  }
  assert.ok(arrows > 40, `only ${arrows} arrows`);
});

test('markProblems catches an arrow from an empty square, from the other side, or one the piece cannot make', () => {
  const start = new Chess().fen();
  assert.deepEqual(markProblems(start, [green('g1', 'f3', 'w'), red('e7', 'e5', 'b'), ring('e1', 'green', 'w')]), []);
  assert.match(markProblems(start, [green('e4', 'e5', 'w')])[0], /no piece/);
  assert.match(markProblems(start, [green('e7', 'e5', 'w')])[0], /not White/);
  assert.match(markProblems(start, [green('g1', 'g3', 'w')])[0], /cannot go that way/);
  assert.match(markProblems(start, [{ from: 'e2', to: 'e4', color: 'pink', side: 'w' }])[0], /colour/);
  assert.match(markProblems(start, [ring('e8', 'red', 'w')])[0], /other side/);
});

test('reaches: how each piece may go on an empty board', () => {
  assert.ok(reaches({ type: 'n', color: 'w' }, 'g1', 'f3'));
  assert.ok(!reaches({ type: 'n', color: 'w' }, 'g1', 'g3'));
  assert.ok(reaches({ type: 'b', color: 'b' }, 'f8', 'a3'));
  assert.ok(reaches({ type: 'p', color: 'b' }, 'c7', 'c5'));
  assert.ok(!reaches({ type: 'p', color: 'b' }, 'c5', 'c6'));
  assert.ok(reaches({ type: 'k', color: 'w' }, 'e1', 'g1'));
});

test('a lesson with an illegal move or a bad answer is reported', () => {
  const bad = { id: 'x', side: 'white', steps: [{ moves: ['e4', 'e4'], say: 'hi' }] };
  assert.match(lessonProblems(bad)[0], /illegal move e4 \(x, step 1\)/);
  const bad2 = { id: 'y', side: 'white', steps: [{ moves: [], say: 'hi', ask: { answers: [{ san: 'Nf6', say: 'x' }], nudge: 'n' } }] };
  assert.match(lessonProblems(bad2)[0], /illegal answer/);
});

test('formatLine numbers the moves, also from Black', () => {
  assert.equal(formatLine(['e4', 'e5', 'Nf3']), '1. e4 e5 2. Nf3');
  assert.equal(formatLine(['e5', 'Nf3'], { first: 1, black: true }), '1... e5 2. Nf3');
});

test('the catalogue finds lessons and the one after', () => {
  assert.equal(findLesson('caro-kann').side, 'black');
  assert.equal(findLesson('nope'), null);
  assert.equal(nextLesson('italian-game').id, 'queens-gambit');
  assert.equal(nextLesson('caro-kann'), null);
});

test('coach text: moves are picked out and sentences split without cutting a move number', () => {
  assert.deepEqual(pieces('Play 1.e4, then Nf3 and O-O-O.').filter((p) => p.san).map((p) => p.text), ['1.e4', 'Nf3', 'O-O-O']);
  assert.deepEqual(sentences('Black plays 2...Nc6. Good.'), ['Black plays 2...Nc6.', 'Good.']);
  assert.equal(moodFor({ asking: true }), 'ask');
  assert.equal(moodFor({ marks: [{ color: 'red' }] }), 'warn');
  assert.equal(moodFor({ answered: true, asking: true }), 'cheer');
  assert.equal(moodFor({}), 'talk');
});

test('progress: saved under gapfinder.lessons.v1, forgets lessons that no longer exist, survives blocked storage', () => {
  assert.equal(PROGRESS_KEY, 'gapfinder.lessons.v1');
  const ids = LESSONS.map((l) => l.id);
  const mem = memoryStorage();
  const p = new Progress(mem, ids);
  assert.equal(p.count(), 0);
  assert.equal(p.complete('caro-kann', '2026-12-18T10:00:00Z'), true);
  assert.equal(p.complete('caro-kann'), false);
  assert.equal(p.complete('missing'), false);
  assert.equal(new Progress(mem, ids).isDone('caro-kann'), true);
  assert.deepEqual(parse(JSON.stringify({ v: 1, done: { 'caro-kann': 'x', gone: 'y' } }), ids), { 'caro-kann': 'x' });
  assert.deepEqual(parse('{nonsense', ids), {});
  assert.deepEqual(parse(JSON.stringify({ v: 2, done: { 'caro-kann': 'x' } }), ids), {});
  const blocked = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
  const q = new Progress(blocked, ids);
  assert.equal(q.saved, false);
  q.complete('caro-kann');
  assert.equal(q.isDone('caro-kann'), true);
  assert.equal(new Progress(null, ids).saved, false);
});

test('an arrow may not cross a piece, unless the mark says it does on purpose', () => {
  const start = new Chess().fen();
  assert.deepEqual(between('a1', 'a4'), ['a2', 'a3']);
  assert.deepEqual(between('c1', 'f4'), ['d2', 'e3']);
  assert.deepEqual(between('g1', 'f3'), []);
  // The queen on d8 cannot "go" to b6 through the pawn on c7, and the bishop on f8 not through e7.
  assert.match(markProblems(start, [red('d8', 'b6', 'b')])[0], /crosses the piece on c7/);
  assert.match(markProblems(start, [green('f1', 'a6', 'w')])[0], /crosses the piece on e2/);
  assert.match(markProblems(start, [green('e2', 'e4', 'w')]).length ? 'x' : 'no problem', /no problem/);
  assert.match(markProblems(start, [green('a1', 'a4', 'w')])[0], /crosses the piece on a2/);
  assert.deepEqual(markProblems(start, [green('f1', 'a6', 'w', { through: true })]), []);
  // A knight jumps; an arrow that ends on a piece is fine.
  assert.deepEqual(markProblems(start, [green('b1', 'c3', 'w'), green('d1', 'd2', 'w')]), []);
});

test('a lesson that draws an arrow across a piece is reported', () => {
  const bad = { id: 'z', side: 'white', steps: [{ moves: ['d4', 'd5'], say: 'hi', marks: [red('d8', 'b6', 'b')] }] };
  assert.match(lessonProblems(bad)[0], /crosses the piece on c7/);
});

test('side lines: legal moves, marks that fit the position they end on, and the lesson is left as it was', () => {
  let n = 0;
  for (const l of LESSONS) {
    const plan = compile(l);
    l.steps.forEach((s, i) => {
      (s.previews || []).forEach((pv, k) => {
        n += 1;
        const cp = plan.steps[i].previews[k];
        assert.equal(cp.from.fen, plan.steps[i].after.fen);
        assert.notEqual(cp.at.fen, cp.from.fen);
        assert.equal(cp.moves.length, pv.moves.length);
        assert.deepEqual(markProblems(cp.at.fen, pv.marks), [], `${l.id} step ${i + 1} preview ${k + 1}`);
      });
    });
  }
  assert.ok(n >= 8, `only ${n} side lines`);
});

test('the common replies are shown on the board: the lessons that name replies carry a side line for them', () => {
  const has = (id, step, label) => findLesson(id).steps[step - 1].previews?.some((p) => p.label.includes(label));
  assert.ok(has('italian-game', 5, '2...d6'));
  assert.ok(has('english-opening', 7, '3...d6'));
  assert.ok(has('english-opening', 7, '3...e4'));
  assert.ok(has('queens-gambit', 5, '2...dxc4'));
  assert.ok(has('queens-gambit', 5, '2...c6'));
  assert.ok(has('caro-kann', 6, '3.e5'));
  assert.ok(has('caro-kann', 6, '3.exd5'));
  assert.ok(has('london-system', 7, '3...c5'));
  assert.ok(has('london-system', 7, 'Qb6'));
  // The product owner's example: after 2...d6 the red arrow ends on the pawn that shuts the f8 bishop in.
  const d6 = findLesson('italian-game').steps[4].previews[0];
  assert.ok(d6.marks.some((m) => m.color === 'red' && m.from === 'f8' && m.to === 'd6'));
  const cp = compile(findLesson('italian-game')).steps[4].previews[0];
  assert.equal(new Chess(cp.at.fen).get('d6').type, 'p');
});

test('a side line is a legal line: an illegal one is reported', () => {
  const lesson = { id: 'q', side: 'white', steps: [{ moves: ['e4'], say: 'x', previews: [{ label: 'l', say: 's', moves: ['Qh5'], marks: [] }] }] };
  assert.throws(() => compile(lesson), /illegal preview move Qh5/);
});

test('?step= is dropped from an address, with or without other parts', () => {
  assert.equal(withoutStep('?step=13'), '');
  assert.equal(withoutStep('?theme=dark&step=13'), '?theme=dark');
  assert.equal(withoutStep('?step=13&theme=dark'), '?theme=dark');
  assert.equal(withoutStep(''), '');
});

test('the lesson text spells Defense one way', () => {
  for (const l of LESSONS) assert.ok(!JSON.stringify(l).includes('Defence'), l.id);
});
