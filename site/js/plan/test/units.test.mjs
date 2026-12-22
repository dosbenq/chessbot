// Node checks for the plan builder and the saved progress (#216). No browser.
//
//   node --test site/js/plan/test/units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { sample } from '../../report/results.js';
import { rankByImpact } from '../../report/data.js';
import { buildPlan, todaySession, tally, goalFor, isIsoDate, addDays, replayHref, puzzlesHref, playHref, sessionsForGap } from '../build.js';
import { KINDS, RESCAN } from '../copy.js';
import { GAPS, UNITS } from '../../report/copy.js';
import { createProgress, memoryStorage, parse } from '../progress.js';

const SAMPLE = sample();
const START = '2026-12-17';
const plan = () => buildPlan(SAMPLE, { start: START });

test('the plan is built from the report top three gaps, in the report order', () => {
  const p = plan();
  assert.deepEqual(p.gaps.map((g) => g.type), rankByImpact(SAMPLE).slice(0, 3).map((r) => r.type));
  assert.deepEqual(p.gaps.map((g) => g.type), ['hung_piece', 'missed_tactic', 'bad_trade']);
  assert.deepEqual(p.gaps.map((g) => g.you), [41, 26, 22]);
});

test('the plan is deterministic: the same report gives the same plan, byte for byte', () => {
  const a = JSON.stringify(plan());
  const b = JSON.stringify(buildPlan(structuredClone(SAMPLE), { start: START }));
  assert.equal(a, b);
  // Position order in the report does not change it either.
  const flipped = structuredClone(SAMPLE);
  flipped.positions.reverse();
  assert.equal(JSON.stringify(buildPlan(flipped, { start: START })), a);
});

test('every gap mixes the three exercise types, easiest first', () => {
  for (const g of plan().gaps) {
    const kinds = g.sessions.map((s) => s.kind);
    assert.deepEqual(new Set(kinds), new Set(['replay', 'puzzles', 'play']), g.type);
    const levels = kinds.map((k) => KINDS[k].level);
    assert.deepEqual(levels, [...levels].sort((x, y) => x - y), `${g.type} is not easiest first`);
    assert.equal(kinds.at(-1), 'play');
    assert.equal(kinds[0], 'replay');
  }
});

test('ids and numbering are unique and in order; one session a day inside the window', () => {
  const p = plan();
  assert.equal(p.sessions.length, 11);
  assert.equal(new Set(p.sessions.map((s) => s.id)).size, 11);
  p.sessions.forEach((s, i) => { assert.equal(s.seq, i + 1); assert.equal(s.day, i + 1); });
  assert.ok(p.sessions.at(-1).day <= p.days);
  for (const g of p.gaps) g.sessions.forEach((s, i) => { assert.equal(s.n, i + 1); assert.equal(s.of, g.sessions.length); assert.equal(s.rank, g.rank); });
});

test('sessions link to the three practice pages with the agreed parameters', () => {
  for (const s of plan().sessions) {
    const [file, qs] = s.href.split('?');
    assert.equal(file, KINDS[s.kind].page);
    const q = new URLSearchParams(qs);
    if (s.kind === 'replay') {
      assert.deepEqual([...q.keys()], ['gap', 'game', 'ply']);
      assert.equal(q.get('gap'), s.gap);
      const pos = SAMPLE.positions.find((p) => p.gap.label === s.gap && String(p.game.index) === q.get('game') && p.record.ply === +q.get('ply'));
      assert.ok(pos, `replay target exists in the report: ${s.href}`);
    } else if (s.kind === 'puzzles') {
      assert.deepEqual([...q.keys()], ['gap']);
      assert.equal(q.get('gap'), s.gap);
    } else {
      assert.deepEqual([...q.keys()], ['fen', 'goal']);
      assert.ok(['keep', 'win', 'draw'].includes(q.get('goal')));
      assert.ok(SAMPLE.positions.some((p) => p.gap.label === s.gap && p.record.fen === q.get('fen')), 'fen is one of the gap positions');
    }
  }
});

test('play links carry a legal FEN that survives encoding', () => {
  for (const s of plan().sessions.filter((x) => x.kind === 'play')) {
    const fen = new URLSearchParams(s.href.split('?')[1]).get('fen');
    assert.doesNotThrow(() => new Chess(fen));
    assert.ok(!s.href.includes('+') && !s.href.includes(' '));
  }
  assert.equal(playHref('8/8/8/8/8/8/8/K6k w - - 0 1', 'keep'), 'play.html?fen=8%2F8%2F8%2F8%2F8%2F8%2F8%2FK6k%20w%20-%20-%200%201&goal=keep');
  assert.equal(replayHref('hung_piece', '83', 32), 'replay.html?gap=hung_piece&game=83&ply=32');
  assert.equal(puzzlesHref('missed_tactic'), 'puzzles.html?gap=missed_tactic');
});

test('the goal follows how the position stood before the mistake', () => {
  assert.equal(goalFor('threw_away_win', 0.9), 'win');
  assert.equal(goalFor('threw_away_win', 0.4), 'win');
  assert.equal(goalFor('hung_piece', 0.7), 'win');
  assert.equal(goalFor('hung_piece', 0.5), 'keep');
  assert.equal(goalFor('hung_piece', 0.24), 'draw');
});

test('the easiest position is the one with the biggest drop; fewer positions give a shorter series', () => {
  const missed = SAMPLE.positions.filter((p) => p.gap.label === 'missed_tactic');
  const best = [...missed].sort((a, b) => b.record.drop - a.record.drop)[0];
  const first = plan().gaps[1].sessions[0];
  assert.equal(first.position.game, String(best.game.index));
  assert.equal(sessionsForGap('missed_tactic', missed.slice(0, 1)).map((s) => s.kind).join(), 'replay,puzzles,play');
  assert.equal(sessionsForGap('missed_tactic', []).map((s) => s.kind).join(), 'puzzles');
  assert.equal(sessionsForGap('missed_tactic', missed.slice(0, 2)).length, 4);
});

test('today is the first session not yet done; none when all are', () => {
  const p = plan();
  assert.equal(todaySession(p, []).id, p.sessions[0].id);
  assert.equal(todaySession(p, [p.sessions[0].id]).id, p.sessions[1].id);
  // Ticking a later one does not skip the earlier ones.
  assert.equal(todaySession(p, [p.sessions[5].id]).id, p.sessions[0].id);
  assert.equal(todaySession(p, p.sessions.map((s) => s.id)), null);
  const t = tally(p, [p.sessions[0].id, p.sessions[1].id, p.sessions[4].id]);
  assert.deepEqual(t.all, { done: 3, total: 11 });
  assert.deepEqual(t.byGap.hung_piece, { done: 2, total: 3 });
  assert.deepEqual(t.byGap.missed_tactic, { done: 1, total: 4 });
});

test('re-scan date is two weeks after the start, across month and year ends', () => {
  assert.equal(plan().rescan, '2026-12-31');
  assert.equal(buildPlan(SAMPLE, { start: '2026-12-25' }).rescan, '2027-01-08');
  assert.equal(addDays('2028-02-20', 14), '2028-03-05');
  assert.ok(isIsoDate('2028-02-29') && !isIsoDate('2027-02-29') && !isIsoDate('x') && !isIsoDate('2026-1-1'));
  assert.throws(() => buildPlan(SAMPLE, {}), /start/);
});

test('no wording promises a rating', () => {
  const words = JSON.stringify([plan().sessions.map((s) => [s.title, s.detail]), RESCAN.steps, RESCAN.caution, RESCAN.lead('x')]);
  assert.doesNotMatch(words, /you will (reach|gain|get to)|guarantee|promise|\+\d+ (points|rating)|reach \d{4}/i);
  assert.match(RESCAN.caution, /cannot be known/);
});

// ------------------------------------------------------------ saved progress

const IDS = plan().sessions.map((s) => s.id);

test('progress is saved and restored', () => {
  const store = memoryStorage();
  const a = createProgress(store, 'k', IDS);
  assert.equal(a.saved, true);
  a.setStart('2026-12-17');
  a.set(IDS[0], true);
  a.set(IDS[3], true);
  a.set(IDS[0], true); // twice: still once
  const b = createProgress(store, 'k', IDS);
  assert.deepEqual([...b.done()], [IDS[0], IDS[3]]);
  assert.equal(b.start, '2026-12-17');
  b.set(IDS[0], false);
  assert.deepEqual([...createProgress(store, 'k', IDS).done()], [IDS[3]]);
  b.clear();
  const c = createProgress(store, 'k', IDS);
  assert.equal(c.done().size, 0);
  assert.equal(c.start, '2026-12-17', 'clearing ticks keeps the start date');
  assert.equal(createProgress(store, 'other', IDS).done().size, 0, 'keyed per player');
});

test('the start date is set once and never moves', () => {
  const store = memoryStorage();
  const a = createProgress(store, 'k', IDS);
  a.setStart('2026-12-17');
  assert.equal(a.setStart('2027-01-01'), '2026-12-17');
});

test('progress survives bad stored data', () => {
  for (const raw of ['', '{', 'null', '[]', '"x"', '{"v":2,"done":["hung_piece-1"]}', '{"v":1,"done":"nope"}', '{"v":1,"done":[1,null,{}]}']) {
    const store = memoryStorage();
    store.setItem('k', raw);
    const p = createProgress(store, 'k', IDS);
    assert.equal(p.done().size, 0, raw);
    assert.equal(p.start, null);
  }
  const mixed = parse(JSON.stringify({ v: 1, start: 'garbage', done: ['hung_piece-1', 'hung_piece-1', 'nonsense-9', 7] }), IDS);
  assert.deepEqual(mixed, { start: null, done: ['hung_piece-1'] });
});

test('progress is safe when storage is missing, blocked or full', () => {
  const none = createProgress(null, 'k', IDS);
  none.set(IDS[0], true);
  assert.equal(none.saved, false);
  assert.equal(none.isDone(IDS[0]), true, 'still works for this visit');

  const blocked = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  const b = createProgress(blocked, 'k', IDS);
  b.set(IDS[1], true);
  assert.equal(b.saved, false);
  assert.equal(b.isDone(IDS[1]), true);

  const full = { ...memoryStorage(), setItem() { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } };
  const f = createProgress(full, 'k', IDS);
  f.set(IDS[2], true);
  assert.equal(f.saved, false);
  assert.equal(f.isDone(IDS[2]), true);
});

test('ids that are not in the plan are refused', () => {
  const p = createProgress(memoryStorage(), 'k', IDS);
  p.set('made-up-1', true);
  assert.equal(p.done().size, 0);
});

test('the plan counts each gap as the report does: wins let slip per won position, not per game', () => {
  const report = structuredClone(SAMPLE);
  report.gaps.threw_away_win.games = 20;
  for (const other of ['bad_trade', 'missed_defence']) report.gaps[other].games = 0;
  const { gaps } = buildPlan(report, { start: START });
  const [hung, threw] = ['hung_piece', 'threw_away_win'].map((type) => gaps.find((g) => g.type === type));
  assert.equal(UNITS[GAPS[threw.type].unit].yours(threw.games, threw.measured), 'Showed up in 20 of the 21 games in which you were winning');
  assert.equal(UNITS[GAPS[hung.type].unit].yours(hung.games, hung.measured), 'Showed up in 41 of your 100 games');
});
