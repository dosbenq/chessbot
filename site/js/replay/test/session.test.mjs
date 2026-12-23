// Tests for the replay session logic (#213). No browser:
//   node --test site/js/replay/test/session.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_GAMES } from '../sample.js';
import {
  createSession, listMoments, hintFor, chooseFromQuery, playOut, spellLine, isLegal,
} from '../session.js';

const game = SAMPLE_GAMES[0]; // two moments
const first = () => listMoments(game)[0];

test('every sample game plays out legally and its moments sit at their plies', () => {
  for (const g of SAMPLE_GAMES) {
    const steps = playOut(g);
    for (const m of listMoments(g)) {
      assert.equal(steps[m.ply].fen.split(' ').slice(0, 2).join(' '), m.record.fen.split(' ').slice(0, 2).join(' '), `${g.id} ply ${m.ply}`);
      assert.ok(isLegal(m.record.fen, m.record.best));
      assert.ok(isLegal(m.record.fen, m.record.move));
      assert.equal(steps[m.ply + 1].uci, m.record.move, 'the game continues with the flagged move');
      assert.equal(spellLine(m.record.fen, m.record.best_line).length, m.record.best_line.length);
    }
  }
});

test('moments are listed in game order and can be filtered by gap', () => {
  const all = listMoments(game);
  assert.deepEqual(all.map((m) => m.ply), [...all.map((m) => m.ply)].sort((a, b) => a - b));
  assert.equal(listMoments(game, 'hung_piece').length, 0);
  assert.equal(listMoments(game, 'missed_tactic').length, all.length);
});

test('three hints: piece, square, arrow', () => {
  const { record } = first();
  const from = record.best.slice(0, 2);
  const to = record.best.slice(2, 4);
  const h1 = hintFor(record, 1);
  const h2 = hintFor(record, 2);
  const h3 = hintFor(record, 3);
  assert.equal(h1.kind, 'piece');
  assert.match(h1.text, new RegExp(from));
  assert.deepEqual(h1.marks, [{ square: from, color: 'amber' }]);
  assert.equal(h2.kind, 'square');
  assert.match(h2.text, new RegExp(to));
  assert.equal(h3.kind, 'arrow');
  assert.deepEqual(h3.marks, [{ from, to, color: 'amber' }]);
  const s = createSession({ game });
  assert.equal(s.hint().level, 1);
  assert.equal(s.hint().level, 2);
  assert.equal(s.hint().level, 3);
  assert.equal(s.hint(), null);
});

test('without an engine only the recorded move is accepted', async () => {
  const s = createSession({ game });
  const rec = s.current.record;
  assert.equal((await s.submit('a2a3')).verdict, 'worse');
  assert.equal((await s.submit('zz')).verdict, 'illegal');
  assert.equal((await s.submit(rec.move)).verdict, 'played');
  assert.equal(s.tries, 2);
  const r = await s.submit(rec.best);
  assert.deepEqual([r.verdict, r.accepted, r.outcome], ['best', true, 'found']);
  assert.equal(s.phase, 'review');
});

test('a move the judge calls good is accepted, the game move only when it is good', async () => {
  const rec = first().record;
  const judge = async (m, uci) => ({ accepted: uci !== rec.move, engine: true, loss: 0.2 });
  const s = createSession({ game, judge });
  const played = await s.submit(rec.move);
  assert.deepEqual([played.verdict, played.accepted, played.loss], ['played', false, 0.2]);
  const r = await s.submit('a2a3');
  assert.deepEqual([r.verdict, r.accepted], ['equal', true]);
  const again = createSession({ game, judge: async () => ({ accepted: true, engine: true, loss: 0.01 }) });
  assert.equal((await again.submit(rec.move)).accepted, true);
});

test('a session can be given the moments to ask about', () => {
  const only = [listMoments(game)[1]];
  const s = createSession({ game, moments: only });
  assert.equal(s.moments.length, 1);
  assert.equal(s.moments[0].index, 0);
  assert.equal(s.current.ply, only[0].ply);
});

test('found, with hints, and missed are counted; the summary adds up', async () => {
  const s = createSession({ game });
  assert.equal(s.moments.length, 2);
  s.hint();
  await s.submit(s.current.record.best);
  assert.equal(s.next(), 'ask');
  assert.equal(s.hintLevel, 0);
  s.giveUp();
  assert.equal(s.phase, 'review');
  assert.equal(s.next(), 'done');
  const sum = s.summary();
  assert.deepEqual([sum.found, sum.hinted, sum.missed, sum.total], [0, 1, 1, 2]);
  assert.deepEqual(sum.items.map((i) => i.outcome), ['hinted', 'missed']);
  s.restart();
  assert.equal(s.phase, 'ask');
  assert.equal(s.summary().found + s.summary().hinted + s.summary().missed, 0);
});

test('a perfect session has only found', async () => {
  const s = createSession({ game });
  for (let i = 0; i < s.moments.length; i++) { await s.submit(s.current.record.best); s.next(); }
  assert.equal(s.finished, true);
  assert.equal(s.summary().found, 2);
});

test('a judge that throws falls back to the recorded answer', async () => {
  const s = createSession({ game, judge: async () => { throw new Error('engine gone'); } });
  assert.equal((await s.submit('a2a3')).accepted, false);
  assert.equal((await s.submit(s.current.record.best)).accepted, true);
});

test('submit is refused outside the asking phase', async () => {
  const s = createSession({ game });
  s.giveUp();
  assert.equal((await s.submit(s.current.record.best)).verdict, 'closed');
});

test('URL parameters choose the game, the gap and the moment', () => {
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '').game.id, SAMPLE_GAMES[0].id);
  const hung = chooseFromQuery(SAMPLE_GAMES, '?gap=hung_piece');
  assert.ok(listMoments(hung.game, 'hung_piece').length > 0);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '?game=sample-3&gap=hung_piece').game.id, 'sample-3');
  assert.match(chooseFromQuery(SAMPLE_GAMES, '?game=nope').problem, /no game called nope/);
  assert.match(chooseFromQuery(SAMPLE_GAMES, '?game=sample-1&gap=hung_piece').problem, /no flagged moment/);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '?moment=2').start, 1);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '?moment=0').start, 0);
});

test('jump goes straight to a moment', () => {
  const s = createSession({ game });
  s.jump(1);
  assert.equal(s.index, 1);
  assert.equal(s.phase, 'ask');
});

test('the plan page link (report game number and ply) opens the sample game that has the gap (#228)', () => {
  const hung = SAMPLE_GAMES.filter((g) => g.moments.some((m) => m.gap.label === 'hung_piece'));
  const target = hung[0].moments.find((m) => m.gap.label === 'hung_piece');
  const c = chooseFromQuery(SAMPLE_GAMES, `?gap=hung_piece&game=12&ply=${target.record.ply + 1}`);
  assert.equal(c.problem, null);
  assert.ok(hung.includes(c.game));
  const ms = listMoments(c.game, 'hung_piece');
  assert.ok(ms[c.start], 'start is a moment of the filtered list');
  // The nearest moment to the ply is chosen, over every sample game that has the gap.
  const all = hung.flatMap((g) => listMoments(g, 'hung_piece').map((m) => Math.abs(m.ply - (target.record.ply + 1))));
  assert.equal(Math.abs(ms[c.start].ply - (target.record.ply + 1)), Math.min(...all));
  // Within a game, ply picks the moment nearest to it; our own ids still work.
  const g1 = SAMPLE_GAMES.find((g) => g.id === 'sample-1');
  const m1 = listMoments(g1);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, `?game=sample-1&ply=${m1[1].ply}`).start, 1);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, `?game=sample-1&ply=${m1[0].ply + 1}`).start, 0);
  // No sample game has the gap: a polite message, not "no game called 12".
  const none = chooseFromQuery(SAMPLE_GAMES, '?gap=no_such_gap&game=12&ply=10');
  assert.equal(none.game, null);
  assert.doesNotMatch(none.problem, /no game called/);
});

test('?type= keeps only the moments the classifier gives that type (#325)', () => {
  // A stub in place of classifyMistake: the ply decides the type.
  const classify = (record) => ({ type: record.ply === 52 ? 'missed_fork' : record.ply === 22 ? 'hanging_piece' : 'other' });
  const c = chooseFromQuery(SAMPLE_GAMES, '?type=missed_fork&gap=missed_tactic', { classify });
  assert.equal(c.game.id, 'sample-1');
  assert.equal(c.type, 'missed_fork');
  assert.equal(c.typeNote, null);
  assert.deepEqual(listMoments(c.game, c.gap, c.filter).map((m) => m.ply), [52]);
  // Another game that has the type is found when none is named.
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '?type=hanging_piece', { classify }).game.id, 'sample-3');
  // A named game without that type falls back to its gap set, with a note.
  const none = chooseFromQuery(SAMPLE_GAMES, '?game=sample-2&type=missed_fork&gap=hung_piece', { classify });
  assert.equal(none.type, null);
  assert.equal(none.filter, null);
  assert.match(none.typeNote, /No position of that kind/);
  assert.deepEqual(listMoments(none.game, none.gap, none.filter).map((m) => m.ply), [28]);
  // No classifier (the report module is not there): the parameter is ignored, with no note.
  const plain = chooseFromQuery(SAMPLE_GAMES, '?type=missed_fork&gap=missed_tactic');
  assert.equal(plain.type, null);
  assert.equal(plain.typeNote, null);
  assert.equal(listMoments(plain.game, plain.gap, plain.filter).length, 2);
  // A classifier that throws counts as "no match", not as a crash.
  const boom = chooseFromQuery(SAMPLE_GAMES, '?type=missed_fork', { classify: () => { throw new Error('x'); } });
  assert.equal(boom.type, null);
  assert.ok(boom.typeNote);
});

test('after a jump back only what is still open is asked, and a jump asks its moment anew', async () => {
  const game = SAMPLE_GAMES.find((g) => listMoments(g).length >= 2);
  const s = createSession({ game });
  const n = s.moments.length;
  s.jump(n - 1);
  s.giveUp();
  assert.equal(s.last, true);
  assert.equal(s.next(), 'done');
  assert.equal(s.summary().items[0].outcome, 'open');
  s.jump(0);
  for (let i = 0; i < n - 1; i += 1) {
    assert.equal(s.index, i);
    s.giveUp();
    assert.equal(s.last, i === n - 2);
    s.next();
  }
  assert.equal(s.phase, 'done', 'the last moment was answered before: it is not asked again');
  s.jump(n - 1);
  assert.equal(s.summary().items[n - 1].outcome, 'open');
});

test('with no game named, the first game that has something new is chosen', () => {
  const first = chooseFromQuery(SAMPLE_GAMES, '').game;
  const fens = new Set(listMoments(first).map((m) => m.record.fen));
  const isDone = (r) => fens.has(r.fen);
  const next = chooseFromQuery(SAMPLE_GAMES, '', { isDone }).game;
  assert.notEqual(next.id, first.id);
  assert.equal(chooseFromQuery(SAMPLE_GAMES, `?game=${first.id}`, { isDone }).game.id, first.id, 'a game that is named is opened');
  assert.equal(chooseFromQuery(SAMPLE_GAMES, '', { isDone: () => true }).game.id, first.id);
});
