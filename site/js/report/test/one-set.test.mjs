// One set of gap names (GF-12, #366): the same stored results give the same counts and the same names on every page.
//
//   node --test site/js/report/test/one-set.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildResults, loadResults as loadRaw, mergeResults, saveResults, tally } from '../../app/results.js';
import { GAP_TYPES } from '../../app/adapter.js';
import { CAUSES, PARENTS } from '../../gaps/diagnose.js';
import { buildMiddlegame } from '../../middlegame/data.js';
import { OPENING_GAMES, buildPlan } from '../../plan/build.js';
import { buildPath } from '../../plan/path.js';
import { planSteps } from '../../plan/steps.js';
import { createPathStore } from '../../plan/pathstore.js';
import { memoryStorage } from '../../plan/progress.js';
import { parseRoute } from '../../plan/route.js';
import { readResults } from '../../plan/stored.js';
import { GAP_ORDER, readParams, setInfo } from '../../puzzles/data.js';
import { ownFromStored } from '../../puzzles/own.js';
import { gamesFromStored } from '../../replay/stored.js';
import { CAUSES_KEY, clearCauseMemory, countedByCause, withCauses } from '../causes.js';
import { GAPS } from '../copy.js';
import { rankByImpact } from '../data.js';
import { classifyMistake, groupMistakes, groupPhases } from '../mistakes.js';
import { GROUPS, NO_CAUSE, OPENING_SET, TYPES, UNNAMED, groupInfo, typeId } from '../names.js';
import { currentQuery } from '../oldlinks.js';
import { loadResults, RESULTS_KEY } from '../results.js';
import { KNOWN, recordOf } from './records.mjs';

const headers = (n) => ({ White: 'me', Black: 'them', Result: n % 3 ? '0-1' : '1-0', Date: `2026.11.${String(28 - (n % 28)).padStart(2, '0')}`, Link: `https://www.chess.com/game/live/${100000 + n}`, WhiteElo: '1500', BlackElo: '1500' });
const flaggedMove = (cause, over) => ({ record: recordOf(cause, over), previous: null, gap: { label: 'opening_trouble', reason: 'Old words.', also: [], facts: [] } });

/** An import of ``n`` games, two flagged moves in each: every known cause comes up, "other" most often, as in real games. */
function analysis(n, start = 0) {
  const order = KNOWN.flatMap((cause) => [cause, 'other', 'other']);
  const games = Array.from({ length: n }, (_, index) => {
    const picked = [order[(start + 2 * index) % order.length], order[(start + 2 * index + 1) % order.length]];
    const gaps = picked.map((cause, k) => flaggedMove(cause, { ply: 20 + 2 * k, color: 'white' }));
    const calm = { ...recordOf('other'), ply: 10, color: 'white', drop: 0, severity: null, clock: 100, initial_clock: 600, expected_before: index % 2 ? 0.9 : 0.5 };
    return { index, headers: headers(start + index), color: 'white', result: 'loss', gaps, moves: [calm, ...gaps.map((g) => g.record)] };
  });
  return { nodes: 12000, engine: 'x', games, positions: games.flatMap((g) => g.gaps.map((x) => ({ ...x, game: { index: g.index } }))) };
}
const LONG = `${Array.from({ length: 16 }, (_, i) => `${i + 1}. ${i % 2 ? 'Ng1 Ng8' : 'Nf3 Nf6'}`).join(' ')} *`; // long enough for the moves above
const pgns = (n) => Array.from({ length: n }, () => LONG);
const imported = (n, savedAt = '2026-12-01T00:00:00.000Z') => buildResults({ username: 'me', site: 'chesscom', pgns: pgns(n), analysis: analysis(n), savedAt });
const holding = (results) => ({ getItem: (k) => (k === RESULTS_KEY ? JSON.stringify(results) : null) });

/** The steps of the plan that are gaps, and its opening step (or null). */
function planOf(report) {
  const { gaps } = buildPlan(report, { start: '2026-12-01' });
  return { all: gaps, gaps: gaps.filter((g) => !g.phase), opening: gaps.find((g) => g.phase) ?? null };
}

/** {group: [games, moves]} as each page has it. */
function everyPage(results) {
  const { real, report } = loadResults(holding(results));
  const read = readResults(holding(results));
  assert.deepEqual([real, read.state], [true, 'real']);
  const own = ownFromStored(read.results);
  const pick = (rows) => Object.fromEntries(rows.filter(([, [games]]) => games).sort(([a], [b]) => (a < b ? -1 : 1)));
  const rows = rankByImpact(report);
  const types = groupMistakes(report.positions);
  const gamesOf = (list) => new Set(list.map((p) => p.game.index)).size;
  const flagged = gamesFromStored(read.results).flatMap((g) => g.moments.map((m) => ({ game: { index: g.id }, gap: m.gap })));
  const count = (list, group) => { const mine = list.filter((p) => p.gap.label === group); return [group, [gamesOf(mine), mine.length]]; };
  return {
    report, results: read.results, own,
    counts: {
      report: pick(rows.map((r) => [r.type, [r.games, r.positions.length]])),
      types: pick(Object.keys(GROUPS).map((g) => {
        const mine = types.filter((t) => CAUSES[TYPES[t.type].cause] === g).flatMap((t) => t.positions);
        return [g, [gamesOf(mine), mine.length]];
      })),
      middlegame: pick(buildMiddlegame(read.results).themes.map((t) => [t.id, [t.games, t.moves]])),
      puzzles: pick(Object.keys(GROUPS).map((g) => [g, [new Set(own[g].map((x) => x.game)).size, own[g].length]])),
      replay: pick(Object.keys(GROUPS).map((g) => count(flagged, g))),
    },
  };
}

function allAgree(results, why) {
  const { counts, report, own } = everyPage(results);
  assert.ok(Object.keys(counts.report).length > 5, why);
  for (const [page, got] of Object.entries(counts)) assert.deepEqual(got, counts.report, `${why}: ${page}`);
  assert.equal(own[UNNAMED].length, report.unnamed.moves);
  assert.equal(groupMistakes(report.positions).reduce((n, r) => n + r.count, 0), report.unnamed.total);
  const phases = groupPhases(report.positions);
  assert.equal(phases.reduce((n, r) => n + r.count, 0), report.unnamed.total);
  // The opening is counted once, beside the gaps: the same on the report, in the plan and in the puzzles.
  const [early] = phases;
  assert.deepEqual([early.count, early.games], [report.phases.opening.moves, report.phases.opening.games]);
  assert.equal(own[OPENING_SET].length, early.count);
  assert.ok(!Object.keys(counts.report).includes(OPENING_SET), 'and it is not a gap');
  const { gaps, opening } = planOf(report);
  assert.deepEqual(gaps.map((g) => [g.type, g.games]), rankByImpact(report).slice(0, 3).map((r) => [r.type, r.games]), 'the plan takes the report\'s first three');
  if (early.games >= OPENING_GAMES) assert.deepEqual([opening.type, opening.games, opening.measured], [OPENING_SET, early.games, report.gaps.hung_piece.measured]);
  else assert.equal(opening, null);
  return { counts, report };
}

test('the same games give the same counts on the report, by type, on the Middlegame page, in the puzzles and in the replay', () => {
  const { counts, report } = allAgree(imported(60), 'a new import');
  // The start page counts the same moves before anything is stored.
  const seen = tally(analysis(60)).filter((t) => t.type !== UNNAMED);
  assert.deepEqual(Object.fromEntries(seen.map((t) => [t.type, [t.games, t.count]]).sort(([a], [b]) => (a < b ? -1 : 1))), counts.report);
});

test('they still agree when games were added later, and when the browser had no room for everything', () => {
  const merged = mergeResults(imported(50), { pgns: pgns(9), analysis: analysis(9, 50), savedAt: '2026-12-05T00:00:00.000Z' });
  assert.equal(allAgree(merged, 'games added').report.gaps.hung_piece.measured, 59);
  for (const [room, level] of [[0.95, 1], [0.6, 2]]) {
    const all = imported(60);
    const limit = JSON.stringify(all).length * room;
    let kept = null;
    const saved = saveResults(all, { getItem: () => null, setItem(k, v) { if (k !== RESULTS_KEY) return; if (v.length > limit) throw new Error('quota'); kept = v; }, removeItem() {} });
    assert.equal(saved.level, level);
    allAgree(JSON.parse(kept), `level ${level}`);
  }
});

test('they agree when the causes come from the browser\'s own store, and after damaged ones were thrown away', () => {
  const s = memoryStorage();
  saveResults(imported(60), s);
  const text = s.getItem(RESULTS_KEY);
  const worked = allAgree(JSON.parse(text), 'worked out');
  for (const causes of [s.getItem(CAUSES_KEY), '{"rules":']) {
    clearCauseMemory();
    const page = { getItem: (k) => ({ [RESULTS_KEY]: text, [CAUSES_KEY]: causes })[k] ?? null };
    assert.deepEqual(loadResults(page).report, worked.report);
    clearCauseMemory();
    assert.deepEqual(readResults(page).results.report.gaps, worked.report.gaps);
  }
});

test('the plan has an opening step from three games on: what was ticked stays ticked, and its place follows its games', () => {
  const early = (games) => {
    const r = imported(60);
    r.games.forEach((g, i) => { for (const m of g.records) if (m.severity) m.move_number = i < games ? 6 : 20; });
    r.report.positions = [];
    return withCauses(r).report;
  };
  assert.equal(planOf(early(OPENING_GAMES - 1)).opening, null);
  for (const games of [OPENING_GAMES, 11, 60]) {
    const report = early(games);
    const { all, opening } = planOf(report);
    assert.equal(opening.games, report.phases.opening.games);
    const at = all.indexOf(opening);
    assert.ok(all.slice(0, at).every((g) => g.games >= opening.games), `${games}: after the gaps of as many games`);
    assert.ok(at === all.length - 1 || all[at + 1].games < opening.games, `${games}: before the next smaller one`);
  }
  const report = early(60);
  const path = buildPath({ report, repair: { id: 'black-caro-kann-defense', name: 'Caro-Kann Defense as Black' } });
  const step = planSteps(path, new Set([`gaps:${OPENING_SET}-1`]), { positions: report.positions }).find((x) => x.id === OPENING_SET);
  assert.equal(step.title, 'Repair your openings');
  assert.deepEqual(step.items.map((x) => [x.id, x.done]), [[1, true], [2, false], [3, false], [4, false], ['repair', false]].map(([k, d]) => [`gaps:${OPENING_SET}-${k}`, d]));
  assert.deepEqual([step.items[4].title, step.items[4].href], ['Repair the Caro-Kann Defense as Black', 'openings.html?repair=black-caro-kann-defense']);
  for (const x of step.items.filter((y) => y.kind === 'replay')) assert.match(x.href, /^replay\.html\?game=\d+&ply=\d+$/, 'the replay page knows no phase');
  assert.equal(step.items[2].href, `puzzles.html?gap=${OPENING_SET}`);
  // Another step's position is not asked for again.
  const asked = path.stages[0].steps.filter((x) => x.position).map((x) => `${x.gap === OPENING_SET ? 'o' : 'g'} ${x.position.game}:${x.position.ply}`);
  assert.ok(!asked.some((x) => x[0] === 'o' && asked.includes(`g${x.slice(1)}`)));
});

test('results stored before #366 open without errors, with their labels, counts and reasons replaced', () => {
  const old = structuredClone(imported(60));
  old.report.gaps = { hung_piece: { measured: 60, games: 1 }, opening_trouble: { measured: 60, games: 59 } };
  old.report.positions = old.report.positions.slice(0, 12);
  const { report } = allAgree(old, 'an old report');
  assert.equal(report.gaps.opening_trouble, undefined);
  assert.ok(countedByCause(report.gaps));
  assert.ok(report.positions.every((p) => p.gap.reason !== 'Old words.' && (p.gap.label === UNNAMED || GROUPS[p.gap.label])));
  // Without the records of the games the stored positions are all there is.
  for (const g of old.games) delete g.records;
  assert.equal(loadResults(holding(old)).report.unnamed.total, 12);
  for (const text of ['{', 'null', '{"version":1}']) assert.equal(loadResults({ getItem: () => text }).real, false);
});

test('what is stored still has the shape a backup is checked against', () => {
  const r = imported(60);
  assert.ok(r.report.positions.every((p) => p.gap.label === 'opening_trouble'), 'the classifier\'s own label');
  assert.deepEqual(r.report.gaps, withCauses(r).report.gaps);
  const s = memoryStorage();
  saveResults(r, s);
  assert.deepEqual(loadRaw(s), JSON.parse(JSON.stringify(r)));
});

test('the moves with no clear cause are counted in the open and are never ranked, a theme or a plan step', () => {
  const { report, results } = everyPage(imported(60));
  assert.ok(report.unnamed.moves > report.unnamed.total / 2, 'most of them, as in real games');
  assert.equal(groupMistakes(report.positions).at(-1).type, UNNAMED);
  assert.ok(!rankByImpact(report).some((r) => r.type === UNNAMED));
  assert.ok(!buildMiddlegame(results).themes.some((t) => t.id === UNNAMED));
  assert.ok(!buildPlan(report, { start: '2026-12-01' }).gaps.some((g) => g.type === UNNAMED));
  assert.equal(GAPS[UNNAMED].short, NO_CAUSE.short);
  assert.ok(!Object.keys(GAPS).includes(UNNAMED));
});

test('one name for each thing: every group and cause has one, under four words, on every page', () => {
  assert.deepEqual([...Object.keys(GROUPS), UNNAMED].sort(), PARENTS.filter((p) => p !== OPENING_SET).sort());
  assert.deepEqual(Object.values(TYPES).map((t) => t.cause).sort(), Object.keys(CAUSES).sort());
  const names = [...Object.values(GROUPS).map((g) => g.short), ...Object.values(TYPES).map((t) => t.name)];
  for (const n of names) assert.ok(n.split(' ').length <= 4, n);
  const shared = names.filter((n, i) => names.indexOf(n) !== i);
  assert.deepEqual(shared, [], 'no two things share a name');
  for (const g of Object.keys(GROUPS)) {
    assert.equal(GAP_TYPES[g].label, GROUPS[g].short);
    assert.equal(setInfo(g).short, GROUPS[g].short);
    assert.equal(GAPS[g].short, GROUPS[g].short);
  }
  assert.equal(groupInfo('opening_trouble'), null, 'the opening is a phase, not a gap');
});

test('old links to the replay page open the position they named, or one like it', () => {
  const { positions } = everyPage(imported(60)).report;
  const hung = positions.find((p) => p.gap.cause === 'hung_piece');
  const at = `game=${hung.game.index}&ply=${hung.record.ply}`;
  assert.equal(currentQuery(`?gap=opening_trouble&${at}`, positions), `?gap=hung_piece&${at}`);
  assert.equal(currentQuery(`?gap=hung_piece&${at}`, positions), null);
  assert.equal(currentQuery(`?type=hanging_piece&gap=opening_trouble`, positions), '?type=hanging_piece&gap=hung_piece');
  assert.match(currentQuery('?gap=opening_trouble', positions), /^\?game=\d+&ply=\d+$/);
  assert.match(currentQuery('?type=opening&gap=opening_trouble&from=plan', positions), /^\?from=plan&game=\d+&ply=\d+$/);
  assert.equal(currentQuery('?game=1&ply=2', positions), null);
  assert.equal(currentQuery('?gap=%3Cb%3E', positions), '?');
  // The id in a link is the one classifyMistake gives, which the replay page filters by.
  for (const cause of KNOWN) assert.equal(classifyMistake(recordOf(cause)).type, typeId(cause));
});

test('old puzzle links, plan ticks and the plan\'s route keep working', () => {
  for (const gap of ['hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'time_trouble']) {
    assert.ok(GAP_ORDER.includes(gap));
    assert.equal(readParams(`?gap=${gap}`).gap, gap);
  }
  assert.equal(ownFromStored(withCauses(imported(60)))[OPENING_SET].every((x) => x.moveNumber <= 12), true);
  const store = memoryStorage();
  store.setItem('k', JSON.stringify({ v: 2, done: ['gaps:hung_piece-1', 'gaps:opening_trouble-2', 'middlegame:middlegame-hanging_piece'] }));
  assert.deepEqual([...createPathStore(store, 'k').ticked()], ['gaps:hung_piece-1', 'gaps:opening_trouble-2', 'middlegame:middlegame-hung_piece']);
  const route = parseRoute(JSON.stringify({ v: 1, key: 'k', items: [{ step: 'middlegame', id: 'middlegame:middlegame-unsound_sacrifice', title: 'x', href: 'middlegame.html' }] }));
  assert.equal(route.items[0].id, 'middlegame:middlegame-bad_trade');
});
