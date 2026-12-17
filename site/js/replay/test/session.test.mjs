// Tests for the replay session logic (#213). No browser:
//   node --test site/js/replay/test/session.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_GAMES } from '../sample.js';
import {
  createSession, listMoments, hintFor, chooseFromQuery, playOut, spellLine, isLegal, expected, expectedOf, MARGIN,
} from '../session.js';
import { makeJudge } from '../engine.js';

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
  assert.deepEqual(h1.marks, [{ square: from, color: 'blue' }]);
  assert.equal(h2.kind, 'square');
  assert.match(h2.text, new RegExp(to));
  assert.equal(h3.kind, 'arrow');
  assert.deepEqual(h3.marks, [{ from, to, color: 'blue' }]);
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

test('a move the judge calls equal is accepted; the played move never is', async () => {
  const rec = first().record;
  const other = 'a2a3';
  const judge = async (m, uci) => ({ accepted: true, engine: true, uci });
  const s = createSession({ game, judge });
  assert.equal((await s.submit(rec.move)).verdict, 'played');
  const r = await s.submit(other);
  assert.deepEqual([r.verdict, r.accepted], ['equal', true]);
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

test('the engine judge accepts moves within the margin of the best, and only those', async () => {
  const { Chess } = await import('../../../vendor/chess.js/chess.js');
  const rec = first().record;
  const legal = new Chess(rec.fen).moves({ verbose: true }).map((m) => m.from + m.to).filter((u) => u !== rec.move && u !== rec.best);
  const [close, far] = legal;
  // The root is +100 cp for the mover. After an answer the opponent's score is the negative of the answer's.
  const after = new Map();
  for (const [u, cp] of [[close, 95], [far, 40]]) {
    const c = new Chess(rec.fen);
    c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: 'q' });
    after.set(c.fen(), cp);
  }
  const search = async (fen) => (fen === rec.fen ? { score: 100, mate: null, bestmove: rec.best } : { score: -after.get(fen), mate: null });
  const judge = makeJudge(search);
  assert.equal((await judge({ record: rec }, close)).accepted, true);
  assert.equal((await judge({ record: rec }, far)).accepted, false);
  assert.ok(expected(100) - expected(95) <= MARGIN && expected(100) - expected(40) > MARGIN);
  assert.equal(expectedOf({ score: 0, mate: 3 }), 1);
  assert.equal(expectedOf({ score: 0, mate: -2 }), 0);
});
