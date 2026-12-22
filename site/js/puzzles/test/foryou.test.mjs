// Unit tests for matching puzzles to a player (foryou.js) and the puzzle log (log.js).
//   node --test site/js/puzzles/test/foryou.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storedResults } from '../../plan/test/fixture.mjs';
import { isTheme } from '../themes.js';
import { readLog, addLog, skillsFrom, KEEP_LOG } from '../log.js';
import { gameEvidence, themesFor, weakAreas, starterAreas, puzzleSignal, shares, pickSet, reasonFor, SET_SIZE, MAX_PER_AREA, MAX_AREAS, STARTER, EASE } from '../foryou.js';
import { TYPE_IDS, TYPES, THEMES_TAB } from '../../report/mistakes.js';

const positions = storedResults().report.positions;
const puzzle = (id, rating, themes = ['fork']) => ({ id, rating, themes, fen: '', moves: [] });
const many = (n, theme, clean, rating = 1500) => Array.from({ length: n }, (_, i) => [`${theme}${i}`, rating, clean, [theme]]);
const list = (theme, n = 40) => Array.from({ length: n }, (_, i) => puzzle(`${theme}-${i}`, 1000 + i * 25, [theme]));

test('the log keeps well-formed entries, only the themes on offer, and the newest ones', () => {
  assert.deepEqual(readLog('nope'), []);
  assert.deepEqual(readLog('[1,["a",1500,1,["fork"]],["b"]]'), [['a', 1500, 1, ['fork']]]);
  assert.deepEqual(addLog([], puzzle('x', 1400, ['fork', 'short', 'crushing', 'mate']), true), [['x', 1400, 1, ['fork']]]);
  let log = [];
  for (let i = 0; i < KEEP_LOG + 5; i += 1) log = addLog(log, puzzle(`p${i}`, 1500), true);
  assert.equal(log.length, KEEP_LOG);
  assert.equal(log[0][0], 'p5');
});

test('a level rises with clean solves and falls with misses, more for an easy puzzle missed', () => {
  const at = (log) => skillsFrom(log, 1500).themes.get('fork').level;
  assert.ok(at(many(5, 'fork', 1)) > 1500 && at(many(5, 'fork', 0)) < 1500);
  assert.ok(at(many(1, 'fork', 0, 1000)) < at(many(1, 'fork', 0, 2000)));
});

test('every type leads to themes the page has, sharing one whole cost; a type no theme trains leads nowhere', () => {
  const rec = { fen: '8/8/4k3/8/8/4K3/4R3/8 w - - 0 1', move: 'e3d3', reply_line: ['e6d6'] };
  for (const type of TYPE_IDS) {
    const got = themesFor({ type, theme: TYPES[type].theme }, rec);
    for (const [id] of got) assert.ok(isTheme(id), `${type}: ${id}`);
    if (type === 'other') assert.deepEqual(got, []);
    else if (got.length) assert.ok(Math.abs(got.reduce((s, [, x]) => s + x, 0) - 1) < 1e-9, type);
    else assert.ok([null, THEMES_TAB].includes(TYPES[type].theme), `${type} has a theme but leads nowhere`);
  }
});

test('games: the themes that cost most come first, with their evidence', () => {
  const ev = gameEvidence(positions);
  const areas = weakAreas({ positions, base: 1500 });
  assert.ok(areas.length > 1 && areas.length <= MAX_AREAS);
  assert.equal(areas[0].weight, 1);
  assert.equal(areas[0].games.points, Math.max(...[...ev.values()].map((e) => e.points)));
  for (const a of areas) assert.equal(a.level, 1500 - EASE);
  assert.ok(!weakAreas({ positions, base: 1500, has: (t) => t !== areas[0].theme }).some((a) => a.theme === areas[0].theme));
});

test('a move with no proven type counts at half its cost, and only for what the board shows', () => {
  const at = (fen, best, move) => ({ game: { index: 0 }, record: { fen, best, move, san: 'x', best_line: [best], reply_line: [], expected_before: 0.6, expected_after: 0.4, drop: 0.2, move_number: 30, ply: 58 } });
  const quiet = gameEvidence([at('r1bq1rk1/pppp1ppp/2n2n2/4p3/4P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 30', 'h2h3', 'a2a3')]);
  assert.deepEqual([...quiet].map(([t, e]) => [t, e.points, [...e.types.keys()]]), [['quietMove', 10, ['quiet']]]);
  const ending = gameEvidence([at('8/5k2/8/8/3K4/4P3/8/R7 w - - 0 50', 'd4d5', 'd4c4')]);
  assert.deepEqual([...ending.keys()], ['rookEndgame']);
  assert.equal(gameEvidence([at('broken', 'h2h3', 'a2a3')]).size, 0);
});

test('puzzles: a theme that lags is added, a theme that is mastered fades, two results say nothing yet', () => {
  const mixed = [...many(10, 'pin', 1), ...many(10, 'skewer', 0)];
  const areas = weakAreas({ log: mixed, base: 1500 });
  assert.deepEqual(areas.map((a) => a.theme), ['skewer']);
  assert.ok(areas[0].level < 1500 - EASE, 'and its puzzles are easier');
  assert.match(reasonFor(areas[0]), /^0 of 10 puzzles solved first try\.$/);
  assert.deepEqual(weakAreas({ log: many(2, 'pin', 0), base: 1500 }), []);
  const top = weakAreas({ positions, base: 1500 })[0].theme;
  const after = weakAreas({ positions, log: many(20, top, 1), base: 1500 }).find((a) => a.theme === top);
  assert.ok(after.weight < 0.6 && after.weight > 0.3, String(after.weight));
  assert.equal(puzzleSignal(undefined, { level: 1500 }, 1500), 0);
});

test('a player who solves everything has no weak theme, however unevenly the puzzles were spread', () => {
  const even = ['fork', 'pin', 'skewer', 'mateIn1', 'hangingPiece'].flatMap((t) => many(8, t, 1, 1400));
  const uneven = [...many(20, 'fork', 1, 1400), ...many(3, 'pin', 1, 1400), ...many(3, 'skewer', 1, 1400)];
  for (const log of [even, uneven]) assert.deepEqual(weakAreas({ log, base: 1500 }), []);
  const before = weakAreas({ positions, base: 1500 });
  const faded = weakAreas({ positions, log: before.flatMap((a) => many(6, a.theme, 1, 1400)), base: 1500 });
  assert.deepEqual(faded.map((a) => a.theme).sort(), before.map((a) => a.theme).sort(), 'nothing new is added');
  for (const a of faded) assert.ok(a.weight < before.find((b) => b.theme === a.theme).weight, a.theme);
});

test('a player who misses everything is behind in every theme tried', () => {
  const log = ['fork', 'pin', 'skewer'].flatMap((t) => many(4, t, 0, 1400));
  assert.deepEqual(weakAreas({ log, base: 1500 }).map((a) => a.theme).sort(), ['fork', 'pin', 'skewer']);
});

test('a strong solver: the one theme behind the others is found, though it is not under their rating', () => {
  const log = [...many(20, 'fork', 1, 1800), ...many(20, 'pin', 1, 1800), ...many(8, 'skewer', 1, 1800).map((e, i) => [e[0], 1800, i % 4 ? 0 : 1, e[3]])];
  assert.deepEqual(weakAreas({ log, base: 1400 }).map((a) => a.theme), ['skewer']);
});

test('the reason counts each kind of mistake on its own', () => {
  const games = { times: 3, points: 9, types: new Map([['missed_fork', 1], ['allowed_fork', 2]]), positions: [] };
  assert.equal(reasonFor({ theme: 'fork', games, solved: { n: 4, clean: 1 } }),
    'In your games: walked into forks twice, missed forks once. 1 of 4 puzzles solved first try.');
});

test('a trade into a lost ending is trained by what was left after the trade', () => {
  const record = { fen: '3rk1n1/8/8/3q4/3Q4/8/8/3RK1N1 w - - 0 40', move: 'd4d5', reply_line: ['d8d5'] };
  assert.deepEqual(themesFor({ type: 'lost_ending', theme: null }, record), [['rookEndgame', 1]]);
});

test('nothing known: the common ideas, which are all themes', () => {
  assert.deepEqual(weakAreas({ base: 1500 }), []);
  assert.deepEqual(starterAreas({ base: 1500 }).map((a) => a.theme), STARTER);
  for (const t of STARTER) assert.ok(isTheme(t), t);
});

test('a set is shared out by weight: everybody in, nobody over the cap, always full', () => {
  const w = (...xs) => xs.map((weight) => ({ weight }));
  assert.deepEqual(shares(w(1, 0.5, 0.2)), [4, 4, 2]);
  assert.deepEqual(shares(w(1)), [SET_SIZE]);
  assert.deepEqual(shares(w(...STARTER.map(() => 1))), STARTER.map(() => 1));
  for (const got of [shares(w(1, 0.1, 0.1, 0.1)), shares(w(1, 0.9, 0.9, 0.9, 0.9))]) {
    assert.equal(got.reduce((a, b) => a + b), SET_SIZE);
    assert.ok(Math.max(...got) <= MAX_PER_AREA && Math.min(...got) >= 1);
  }
});

test('the puzzles are near the level, new ones first, never twice, and the ideas take turns', () => {
  const areas = [{ theme: 'fork', weight: 1, level: 1400 }, { theme: 'pin', weight: 1, level: 1200 }, { theme: 'skewer', weight: 1, level: 1400 }];
  const lists = [list('fork'), list('pin'), [...list('fork').slice(0, 20), ...list('skewer')]];
  const set = pickSet(areas, lists);
  assert.equal(set.length, SET_SIZE);
  assert.equal(new Set(set.map((x) => x.puzzle.id)).size, SET_SIZE);
  assert.deepEqual(set.slice(0, 3).map((x) => x.area.theme), ['fork', 'pin', 'skewer']);
  for (const { puzzle: p, area } of set) assert.ok(Math.abs(p.rating - area.level) <= 100, `${p.id} ${p.rating}`);
  const log = set.map((x) => [x.puzzle.id, x.puzzle.rating, 1, []]);
  const next = pickSet(areas, lists, (id) => log.some((e) => e[0] === id));
  assert.ok(next.every((x) => !log.some((e) => e[0] === x.puzzle.id)), 'the next set is all new');
  const short = pickSet([areas[0]], [list('fork', 3)], (id) => id === 'fork-0');
  assert.deepEqual(short.map((x) => x.puzzle.id).sort(), ['fork-1', 'fork-2'], 'a short list gives a short set, never one done before');
  const filled = pickSet(areas.slice(0, 2), [list('fork', 3), list('pin')], (id) => id === 'fork-0');
  assert.deepEqual([filled.length, filled.filter((x) => x.area.theme === 'fork').length], [SET_SIZE, 2], 'the other idea fills the places');
});
