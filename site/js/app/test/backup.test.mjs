// Backup and restore (#362): everything the site keeps goes out and comes back, and a bad file or a
// browser that will not store it changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BYTES, OWNED_PREFIXES, RESULTS_KEY, makeBackup, parseBackup, readAll, describe, restore } from '../backup.js';
import { RESULTS_KEY as STORED_KEY } from '../results.js';
import { DERIVED_PREFIX } from '../derived.js';
import { GAP_LABELS, MOVE_CLASSES, entryIsSafe } from '../../settings/check.js';
import { REPORT_TYPES } from '../results.js';
import { CLASSES } from '../../review/classify.js';

function fake(entries = {}, capacity = Infinity) {
  const m = new Map(Object.entries(entries));
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    m,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, v) {
      const before = m.has(k) ? k.length + m.get(k).length : 0;
      if (used() - before + k.length + String(v).length > capacity) throw new Error('QuotaExceededError');
      m.set(k, String(v));
    },
    removeItem: (k) => { m.delete(k); },
  };
}

const RESULTS = JSON.stringify({ version: 1, savedAt: '2026-12-01T10:00:00Z', report: { player: { username: 'testplayer' } }, games: [{}, {}] });
const MINE = {
  [RESULTS_KEY]: RESULTS,
  'gf-path-pgn-testplayer': JSON.stringify({ v: 2, pace: {}, done: ['a', 'b'] }),
  'gf-theme-done-fork': JSON.stringify(['p1', 'p2', 'p3']),
  'gf-puzzle-best': '7',
  'gf-puzzle-log': '[]',
  'gf-theme': 'dark',
  'gapfinder.lessons.v1': JSON.stringify({ v: 1, done: { x: '2026-12-01T10:00:00.000Z' } }),
  'gapfinder.review.v3.sf.d18.1l.g1': '{}',
  'gapfinder.review.lines.v1.g1': '{}',
  'analysis.prep.v1': JSON.stringify({ version: 1, lines: [{}] }),
  'analysis.coach.hidden': '1',
  'bd-board': 'tide',
  'lv-theme': 'dark',
  'sg-theme': 'dark',
};
const wrap = (keys, more = {}) => JSON.stringify({ app: 'gapfinder', kind: 'backup', version: 1, savedAt: '2026-12-21T09:00:00Z', keys, ...more });

test('the analysis key is the one results.js writes', () => assert.equal(RESULTS_KEY, STORED_KEY));

test('export, clear, restore gives back every entry, and only the site\'s', () => {
  const storage = fake({ ...MINE, 'someone-else': 'x' });
  const made = makeBackup(storage, new Date(2026, 11, 21, 12));
  assert.equal(made.name, 'gapfinder-backup-2026-12-21.json');
  assert.equal(made.count, Object.keys(MINE).length);
  const cleared = fake({ 'someone-else': 'x', 'gf-puzzle-streak': '2' });
  const read = parseBackup(made.text);
  assert.equal(read.ok, true);
  assert.deepEqual(restore(read.keys, cleared), { ok: true });
  assert.deepEqual(Object.fromEntries(cleared.m), { ...MINE, 'someone-else': 'x' }, 'old entries not in the file are gone, others stay');
});

test('a key added later under an owned prefix is carried', () => {
  for (const p of OWNED_PREFIXES) {
    const made = makeBackup(fake({ [`${p}new-thing`]: 'v' }));
    assert.equal(parseBackup(made.text).keys.get(`${p}new-thing`), 'v');
  }
});

test('nothing stored makes an empty backup, and a damaged analysis is left out', () => {
  assert.equal(makeBackup(fake({ other: '1' })).count, 0);
  const made = makeBackup(fake({ [RESULTS_KEY]: '{"version":1,', 'gf-theme': 'dark' }));
  assert.equal(made.count, 1);
  assert.equal(parseBackup(made.text).ok, true);
});

test('damaged, foreign and too-large files are refused with a line', () => {
  const good = makeBackup(fake(MINE)).text;
  const cases = [
    ['', /not a Gapfinder backup/],
    ['<html></html>', /not a Gapfinder backup/],
    ['{"hello":1}', /not a Gapfinder backup/],
    ['[1,2]', /not a Gapfinder backup/],
    [JSON.stringify({ app: 'other', kind: 'backup', version: 1, keys: {} }), /not a Gapfinder backup/],
    [good.slice(0, good.length / 2), /damaged/],
    [wrap({}), /damaged/],
    [wrap(null), /damaged/],
    [wrap({ 'gf-theme': 3 }), /damaged/],
    [wrap({ 'evil-key': 'x' }), /damaged/],
    ['{"app":"gapfinder","kind":"backup","version":1,"keys":{"__proto__":"x"}}', /damaged/],
    [wrap({ [RESULTS_KEY]: '{"version":1' }), /damaged/],
    [wrap({ 'gf-plan-route': JSON.stringify({ items: [{ href: 'javascript:alert(1)' }] }) }), /damaged/],
    [wrap({ 'gf-plan-route': JSON.stringify({ items: [{ href: 'https://example.com/x.html' }] }) }), /damaged/],
    [wrap({ 'gf-theme': 'dark' }, { version: 2 }), /newer Gapfinder/],
    ['x'.repeat(MAX_BYTES + 1), /too large/],
  ];
  for (const [text, line] of cases) {
    const r = parseBackup(text);
    assert.equal(r.ok, false, text.slice(0, 80));
    assert.match(r.error, line);
  }
  assert.equal(parseBackup(wrap({ 'gf-plan-route': JSON.stringify({ items: [{ href: './?from=plan' }, { href: 'puzzles.html?theme=fork#x' }] }) })).ok, true);
});

test('a write that fails puts the old data back', () => {
  const old = { 'gf-theme': 'light', 'gapfinder.lessons.v1': 'old', other: 'kept' };
  const storage = fake(old, 120);
  const keys = new Map([['gf-a', 'small'], ['gf-b', 'x'.repeat(500)]]);
  assert.deepEqual(restore(keys, storage), { ok: false, intact: true });
  assert.deepEqual(Object.fromEntries(storage.m), old);
});

test('if the old data cannot go back either, it is handed over as a backup file', () => {
  const storage = fake({ 'gf-theme': 'light' });
  storage.setItem = () => { throw new Error('blocked'); };
  const r = restore(new Map([['gf-a', '1']]), storage);
  assert.equal(r.intact, false);
  assert.equal(parseBackup(r.old).keys.get('gf-theme'), 'light');
});

test('a restore empties what was worked out from the old analysis', () => {
  const session = fake({ [`${DERIVED_PREFIX}replay:x`]: '1', other: '2' });
  restore(new Map([['gf-theme', 'dark']]), fake(), session);
  assert.deepEqual([...session.m.keys()], ['other']);
});

test('the summary says what the file holds', () => {
  assert.deepEqual(describe(readAll(fake(MINE))), [
    'Your report: 2 games for testplayer',
    '2 plan steps ticked off',
    'Puzzle progress: 3 theme puzzles done',
    '1 lesson done',
    '1 saved opening line',
    '1 game review',
    'Your settings',
    '1 other saved item',
  ]);
  assert.deepEqual(describe(new Map([['gf-new', '{']])), ['1 saved item']);
});

test('the known gap and move classes are the site\'s own', () => {
  assert.deepEqual(GAP_LABELS, [...REPORT_TYPES, 'other']);
  assert.deepEqual(MOVE_CLASSES, CLASSES.map((c) => c.id));
});

const RUNS = '<img src=x onerror=alert(1)>';
const RECORD = {
  ply: 8, move_number: 5, color: 'white', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', move: 'e2e4', san: 'e4',
  best: 'd2d4', best_line: ['d2d4'], reply_line: [], expected_before: 0.5, expected_after: 0.4, drop: 0.1, severity: null,
  endgame_guard: false, clock: null, initial_clock: null, result: 'loss',
};
const analysis = (record, player = 'testplayer', headers = {}) => JSON.stringify({
  version: 1, savedAt: '2026-12-01T10:00:00.000Z', report: { player: { username: player, site: 'pgn' }, positions: [] },
  games: [{ index: 0, color: 'white', pgn: `[White "${player}"]\n\n1. e4 *`, headers: { White: player, ...headers }, records: [record] }],
});
const REVIEW = 'gapfinder.review.v3.stockfish-19.0.2-lite.d18-22.3l.0';
const reviewOf = (cls) => JSON.stringify({ v: 3, moves: 'e2e4', positions: [null, null], grades: [{ class: cls, loss: 0, depth: 18 }] });

test('the three crafted files of the review are refused', () => {
  const badNumber = analysis({ ...RECORD, move_number: RUNS }); // ran on middlegame.html and openings.html
  const badClass = reviewOf(`"><img src=x onerror=alert(1)>`); // ran on review.html
  assert.equal(parseBackup(wrap({ [RESULTS_KEY]: analysis(RECORD), [REVIEW]: reviewOf('blunder') })).ok, true);
  assert.equal(parseBackup(wrap({ [RESULTS_KEY]: badNumber })).ok, false);
  assert.equal(parseBackup(wrap({ [RESULTS_KEY]: analysis({ ...RECORD, ply: '8' }) })).ok, false);
  assert.equal(parseBackup(wrap({ [REVIEW]: badClass })).ok, false);
});

test('markup and prototype keys are refused in every stored value', () => {
  const cases = {
    'gf-theme': RUNS,
    'gf-new': RUNS,
    'gapfinder.new': JSON.stringify({ a: [{ b: RUNS }] }),
    'gapfinder.lessons.v1': JSON.stringify({ v: 1, done: { x: RUNS } }),
    'gapfinder.openings.repair.v1': JSON.stringify({ v: 1, items: { k: { box: RUNS } } }),
    'analysis.prep.v1': JSON.stringify({ version: 1, lines: [{ name: RUNS }] }),
    'gf-puzzle-log': JSON.stringify([['a', RUNS, 1, []]]),
    'gf-theme-done-fork': JSON.stringify([RUNS]),
    'gapfinder.review.lines.v1.0': JSON.stringify({ lines: [{ id: RUNS }] }),
    'gf-path-pgn-x': '{"v":2,"done":[],"__proto__":{"a":1}}',
    'gapfinder.more.v1': '{"version":1,"pgns":[],"constructor":{}}',
    'gf-new-deep': `${'['.repeat(100000)}${']'.repeat(100000)}`,
  };
  for (const [k, v] of Object.entries(cases)) assert.equal(entryIsSafe(k, v), false, k);
  const report = { ...RECORD, fen: RUNS };
  assert.equal(entryIsSafe(RESULTS_KEY, analysis(report)), false);
});

test('names from the player\'s own games may hold anything', () => {
  const odd = '<b>"O\'Neil" & co</b>';
  const keys = {
    [RESULTS_KEY]: analysis(RECORD, odd, { Black: odd }),
    'gf-last': JSON.stringify({ site: 'pgn', username: odd }),
    'gapfinder.more.v1': JSON.stringify({ version: 1, site: 'lichess', username: odd, fetchedAt: 1, pgns: [`[Black "${odd}"]`] }),
  };
  const made = makeBackup(fake(keys));
  assert.equal(made.skipped, 0);
  assert.deepEqual(Object.fromEntries(parseBackup(made.text).keys), keys);
});

test('a damaged entry is left out of the download and counted', () => {
  const made = makeBackup(fake({ 'gf-theme': 'dark', 'gf-puzzle-log': '[[1]]' }));
  assert.deepEqual([made.count, made.skipped], [1, 1]);
});
