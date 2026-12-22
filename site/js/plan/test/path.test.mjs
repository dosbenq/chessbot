// Node checks for the learning path (#244). No browser.
//
//   node --test site/js/plan/test/path.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sample } from '../../report/results.js';
import { withCauses } from '../../report/causes.js';
import { storedResults as raw } from './fixture.mjs';
import {
  buildPath, loadSummaries, cleanSummary, lossesByPhase, orderCourses, resultFor, phaseOf,
  normalizePace, doneSet, todayOf, count, newerResults, externallyDone, DEFAULT_PACE,
} from '../path.js';
import { createPathStore, parse } from '../pathstore.js';
import { memoryStorage } from '../progress.js';

const SAMPLE = sample();
const storedResults = () => withCauses(raw());

// Stub course summaries, shaped like the contract in issue #244.
const stub = (stage, n, minutes = 10) => ({
  stage, title: `Your ${stage}`, headline: `Headline for ${stage}`,
  steps: Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, title: `${stage} step ${i + 1}`, why: 'Because.', href: `${stage}.html#s${i + 1}`, minutes, priority: n - i })),
});
const ALL = { openings: cleanSummary(stub('openings', 3), 'openings'), middlegame: cleanSummary(stub('middlegame', 2), 'middlegame'), endgames: cleanSummary(stub('endgames', 2), 'endgames') };
const lostGames = (r, idx) => { for (const i of idx) r.games[i].headers.Result = '0-1'; return r; };

test('five stages: gaps first, progress last, the courses between', () => {
  const p = buildPath({ report: SAMPLE, summaries: ALL });
  assert.deepEqual(p.stages.map((s) => s.n), [1, 2, 3, 4, 5]);
  assert.equal(p.stages[0].id, 'gaps');
  assert.equal(p.stages[4].id, 'progress');
  assert.deepEqual(p.stages.slice(1, 4).map((s) => s.id).sort(), ['endgames', 'middlegame', 'openings']);
  assert.equal(p.stages[0].steps.length, 11);
  assert.equal(new Set(p.steps.map((s) => s.id)).size, p.steps.length, 'ids are unique');
});

test('steps inside a course go by priority, 1 first; ids are namespaced by stage', () => {
  const p = buildPath({ report: SAMPLE, summaries: ALL });
  const o = p.stages.find((s) => s.id === 'openings');
  assert.deepEqual(o.steps.map((s) => s.id), ['openings:s3', 'openings:s2', 'openings:s1']);
});

test('a missing, broken or empty summary is a stage that is coming soon, not an error', async () => {
  const sums = await loadSummaries(null, {
    openings: async () => { throw new Error('404'); },
    middlegame: async () => ({ courseSummary: () => { throw new Error('boom'); } }),
    endgames: async () => ({ courseSummary: () => ({ steps: [] }) }),
  });
  assert.deepEqual(sums, { openings: null, middlegame: null, endgames: null });
  const p = buildPath({ report: SAMPLE, summaries: sums });
  assert.equal(p.stages.length, 5);
  for (const id of ['openings', 'middlegame', 'endgames']) {
    const st = p.stages.find((s) => s.id === id);
    assert.equal(st.state, 'soon');
    assert.deepEqual(st.steps, []);
  }
  assert.ok(p.sessions.length > 0);
});

test('loadSummaries passes the results and keeps a good module next to a missing one', async () => {
  let seen;
  const sums = await loadSummaries({ x: 1 }, {
    openings: async () => ({ courseSummary: (r) => { seen = r; return stub('openings', 2); } }),
    middlegame: async () => ({}),
    endgames: async () => { throw new Error('missing'); },
  });
  assert.deepEqual(seen, { x: 1 });
  assert.equal(sums.openings.steps.length, 2);
  assert.equal(sums.middlegame, null);
  assert.equal(sums.endgames, null);
});

test('cleanSummary drops steps without id, title or page, and repeated ids', () => {
  const s = cleanSummary({ steps: [{ id: 'a', title: 'A', href: 'a.html' }, { id: 'a', title: 'again', href: 'x' }, { id: 'b', title: '', href: 'x' }, null, { id: 'c', title: 'C', href: 'c.html', minutes: 5, priority: 1 }] }, 'endgames');
  assert.deepEqual(s.steps.map((x) => x.id), ['a', 'c']);
  assert.equal(s.steps[0].minutes, 10);
  assert.equal(s.title, 'Endgames');
  assert.equal(cleanSummary({ steps: 'no' }, 'openings'), null);
  assert.equal(cleanSummary(null, 'openings'), null);
});

test('games lost are counted by the phase of their biggest drop', () => {
  const r = lostGames(storedResults(), [0, 1, 3]);
  assert.deepEqual(lossesByPhase(r), { lost: 3, counted: 3, openings: 1, middlegame: 1, endgames: 1 });
  assert.equal(resultFor({ color: 'black', headers: { Result: '1-0' } }), 'loss');
  assert.equal(resultFor({ color: 'black', headers: { Result: '0-1' } }), 'win');
  assert.equal(resultFor({ color: 'white', headers: { Result: '1/2-1/2' } }), 'draw');
  assert.equal(resultFor({ color: 'white', headers: {} }), null);
  assert.equal(lossesByPhase(null).lost, 0);
  // The phase is the one of the shared causes: move 10 of a bare board is an ending, not an opening.
  const at = (move_number, fen, move) => phaseOf({ record: { move_number, fen, move, best: move, best_line: [], reply_line: [], expected_before: 0.5, expected_after: 0.3, drop: 0.2 } });
  assert.equal(at(10, '4k3/8/8/8/8/8/4P3/4K3 w - - 0 10', 'e2e4'), 'endgames');
  assert.equal(at(3, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'e2e4'), 'openings');
});

test('stages 2 to 4 follow the games lost; stage 1 stays first; ties keep the usual order', () => {
  const order = (r) => buildPath({ report: r.report, results: r, summaries: ALL, gameBase: 1 }).stages.map((s) => s.id);
  assert.deepEqual(order(lostGames(storedResults(), [0])), ['gaps', 'endgames', 'openings', 'middlegame', 'progress']);
  assert.deepEqual(order(lostGames(storedResults(), [1])), ['gaps', 'middlegame', 'openings', 'endgames', 'progress']);
  assert.deepEqual(order(storedResults()), ['gaps', 'openings', 'middlegame', 'endgames', 'progress'], 'no losses: usual order');
  assert.deepEqual(orderCourses({ openings: 1, middlegame: 1, endgames: 2 }), ['endgames', 'openings', 'middlegame']);
  const p = buildPath({ report: SAMPLE, summaries: ALL });
  assert.deepEqual(p.stages.map((s) => s.id), ['gaps', 'openings', 'middlegame', 'endgames', 'progress'], 'sample data: usual order');
});

test('the pace sets the length: sessions hold about the minutes asked and a week holds the sessions asked', () => {
  const slow = buildPath({ report: SAMPLE, summaries: ALL, pace: { perWeek: 3, minutes: 15 } });
  const fast = buildPath({ report: SAMPLE, summaries: ALL, pace: { perWeek: 7, minutes: 40 } });
  assert.ok(slow.sessions.length > fast.sessions.length);
  assert.ok(slow.weeks.length > fast.weeks.length);
  for (const w of slow.weeks.slice(0, -1)) assert.equal(w.sessions.length, 3);
  for (const s of fast.sessions) {
    assert.ok(s.minutes <= 40 || s.steps.length === 1, `session ${s.n} is ${s.minutes} min`);
    assert.equal(new Set(s.steps.map((x) => x.stage)).size, 1, 'a session stays inside one stage');
  }
  // Every step is in exactly one session, in path order.
  assert.deepEqual(fast.sessions.flatMap((s) => s.steps.map((x) => x.id)), fast.steps.map((x) => x.id));
  assert.deepEqual(normalizePace({ perWeek: 99, minutes: 'x' }), { perWeek: 7, minutes: DEFAULT_PACE.minutes });
  assert.deepEqual(normalizePace(undefined), DEFAULT_PACE);
});

test('today is the first session with a step not done; progress counts per stage', () => {
  const p = buildPath({ report: SAMPLE, summaries: ALL });
  assert.equal(todayOf(p, new Set()).n, 1);
  const first = p.sessions[0].steps.map((s) => s.id);
  assert.equal(todayOf(p, new Set(first)).n, 2);
  assert.equal(todayOf(p, new Set(first.slice(1))).n, 1, 'one step left keeps the session as today');
  const all = doneSet(p, new Set(p.steps.map((s) => s.id)));
  assert.equal(todayOf(p, all), null);
  assert.deepEqual(count(p.stages[0].steps, new Set(first)), { done: first.length, total: 11 });
});

test('a step is also done when its own page says so (doneKey), otherwise by tick', () => {
  const sum = cleanSummary({ steps: [{ id: 'a', title: 'A', href: 'a.html', doneKey: 'gf-a' }, { id: 'b', title: 'B', href: 'b.html' }] }, 'openings');
  const p = buildPath({ report: SAMPLE, summaries: { openings: sum } });
  const st = memoryStorage();
  assert.equal(doneSet(p, new Set(), st).has('openings:a'), false);
  st.setItem('gf-a', '["x"]');
  const d = doneSet(p, new Set(['openings:b']), st);
  assert.ok(d.has('openings:a') && d.has('openings:b'));
  st.setItem('gf-a', '[]');
  assert.equal(externallyDone(sum.steps[0], st), false);
  assert.equal(externallyDone(sum.steps[1], st), false);
});

test('a step the summary reports as done is done without a tick or a key', () => {
  const sum = cleanSummary({ steps: [{ id: 'a', title: 'A', href: 'a.html', done: true }, { id: 'b', title: 'B', href: 'b.html', done: 'yes' }, { id: 'c', title: 'C', href: 'c.html' }] }, 'endgames');
  const p = buildPath({ report: SAMPLE, summaries: { endgames: sum } });
  const d = doneSet(p, new Set(), memoryStorage());
  assert.ok(d.has('endgames:a'));
  assert.ok(!d.has('endgames:b') && !d.has('endgames:c'));
  assert.equal(count(p.steps.filter((s) => s.stage === 'endgames'), d).done, 1);
  assert.ok(doneSet(p, new Set(['endgames:c']), null).has('endgames:c'));
});

test('newer results are noticed once, with how many more games', () => {
  const r = storedResults();
  const snap = { savedAt: '2026-12-10T00:00:00Z', games: 3 };
  assert.deepEqual(newerResults(snap, r), { games: 1 });
  assert.equal(newerResults({ savedAt: r.savedAt, games: 4 }, r), null);
  assert.equal(newerResults(null, r), null);
  assert.deepEqual(newerResults({ savedAt: '2026-12-10T00:00:00Z', games: 9 }, r), { games: 0 });
});

test('a re-plan on new results keeps finished steps finished', () => {
  const store = createPathStore(memoryStorage(), 'k');
  const before = buildPath({ report: SAMPLE, summaries: ALL });
  const ids = before.sessions[0].steps.map((s) => s.id);
  store.setDone(ids, true);
  const more = storedResults();
  more.report.games.analysed += 5;
  const after = buildPath({ report: SAMPLE, results: more, summaries: ALL });
  const d = doneSet(after, store.ticked());
  for (const id of ids) assert.ok(d.has(id), id);
  assert.ok(after.sessions.some((s) => s.steps.every((x) => d.has(x.id))));
});

test('the store keeps pace, ticks and the re-plan note; odd stored data gives the defaults', () => {
  const m = memoryStorage();
  const a = createPathStore(m, 'k');
  assert.equal(a.saved, true);
  a.setPace({ perWeek: 4, minutes: 20 });
  a.setDone(['a', 'b'], true);
  a.setDone('a', false);
  a.setSnapshot({ savedAt: 'x', games: 2 }, { games: 3 });
  const b = createPathStore(m, 'k');
  assert.deepEqual(b.pace, { perWeek: 4, minutes: 20 });
  assert.deepEqual([...b.ticked()], ['b']);
  assert.deepEqual(b.note, { games: 3 });
  b.dismissNote();
  assert.equal(createPathStore(m, 'k').note, null);
  b.clear();
  assert.equal(createPathStore(m, 'k').ticked().size, 0);
  for (const raw of [null, '{', '[]', '{"v":1}', '{"v":2,"done":"x","pace":7}']) assert.deepEqual(parse(raw).done, [], String(raw));
  const blocked = createPathStore({ getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } }, 'k');
  assert.equal(blocked.saved, false);
  blocked.setDone('x', true);
  assert.ok(blocked.ticked().has('x'));
  assert.equal(createPathStore(null, 'k').saved, false);
});
