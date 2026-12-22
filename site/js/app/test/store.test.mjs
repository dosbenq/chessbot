// The site's store (#370): the analysis and the reviews in the database, moved there once and never lost on the way.
//
//   node --test site/js/app/test/store.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, better, isMoved, RESULTS_KEY, CAUSES_KEY, NOTE_KEY, SHUT } from '../store.js';
import { CAUSES_KEY as CAUSES } from '../../report/causes.js';
import { RESULTS_KEY as STORED } from '../../plan/stored.js';
import { RESULTS_KEY as REPORT } from '../../report/results.js';
import { HISTORY_KEY } from '../history.js';
import { buildResults, loadResults, mergeResults, prepareSave, saveResultsSoon } from '../results.js';
import { createAnalyser } from '../background.js';
import { RealAdapter } from '../real-adapter.js';
import { isOwned, makeBackup, parseBackup, readEverything, restoreEverything } from '../backup.js';
import { CACHE_PREFIX, cacheKey, readCache, writeCache, dropOld } from '../../review/analyse.js';
import { Position, moveUci } from '../../gaps/board.js';
import { fakeDisk, fakeLocal } from './fake-idb.mjs';

/** A page: a store over this disk and this localStorage. */
const page = (disk, local, more = {}) => createStore({ idb: () => disk, local: () => local, patience: 60, savePatience: 120, ...more });
const day = (n) => `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`;
const results = (n, savedAt = day(1), pad = 0) => buildResults({
  username: 'me', site: 'pgn', pgns: Array.from({ length: n }, (_, i) => `[White "me"]\n\n1. e4 e5 {${i}${'x'.repeat(pad)}} *`), savedAt,
  analysis: { nodes: 1, positions: [], games: Array.from({ length: n }, (_, index) => ({ index, color: 'white', headers: { White: 'me', Date: '2026.12.01' }, gaps: [], moves: [] })) },
});
const text = (...a) => JSON.stringify(results(...a));
const REVIEW = `${CACHE_PREFIX}0`;
const review = (graded, moves = 'e2e4 e7e5') => JSON.stringify({ v: 3, moves, grades: [graded > 0 || null, graded > 1 || null] });
const loaded = async (disk, local, ...more) => { const s = page(disk, local, ...more); await s.load(RESULTS_KEY, CAUSES_KEY, CACHE_PREFIX); return s; };

test('the keys are the ones the rest of the site uses, and only the large ones move', () => {
  assert.deepEqual([CAUSES, STORED, REPORT], [CAUSES_KEY, RESULTS_KEY, RESULTS_KEY]);
  for (const k of [RESULTS_KEY, CAUSES_KEY, REVIEW]) assert.equal(isMoved(k), true, k);
  for (const k of ['gf-theme', HISTORY_KEY, 'gapfinder.more.v1', 'gapfinder.stars.v1', 'gapfinder.review.lines.v1.0', 'gapfinder.review.v2.x.0']) assert.equal(isMoved(k), false, k);
});

test('what localStorage held is read at once, moved, and read again from the database', async () => {
  const mine = { [RESULTS_KEY]: text(3), [CAUSES_KEY]: '{"rules":1}', [REVIEW]: review(2), 'gf-theme': 'dark', 'gapfinder.review.lines.v1.0': '{}' };
  const disk = fakeDisk();
  const local = fakeLocal(mine);
  const first = await loaded(disk, local);
  assert.equal(first.getItem(RESULTS_KEY), mine[RESULTS_KEY], 'the page does not wait for the move');
  await first.moved();
  assert.deepEqual([...local.m.keys()].sort(), [NOTE_KEY, 'gapfinder.review.lines.v1.0', 'gf-theme']);
  const next = await loaded(disk, local);
  for (const [k, v] of Object.entries(mine)) assert.equal(next.getItem(k), v, k);
  assert.deepEqual(Object.fromEntries(await next.all()), mine);
});

test('a page closed at any point of the move leaves a whole copy of everything, and the next page finishes it', async () => {
  const mine = { [RESULTS_KEY]: text(3), [CAUSES_KEY]: '{"rules":1}', [REVIEW]: review(2) };
  for (let at = 1; at <= 8; at += 1) {
    const disk = fakeDisk();
    const local = fakeLocal(mine);
    disk.die = (n) => n >= at;
    const s = page(disk, local, { patience: 15, savePatience: 15 });
    s.load(RESULTS_KEY, CAUSES_KEY, CACHE_PREFIX);
    await new Promise((r) => { setTimeout(r, 150); });
    disk.die = null;
    disk.queue = Promise.resolve(); // the closed page holds nothing open
    for (const [k, v] of Object.entries(mine)) assert.ok(local.getItem(k) === v || disk.text(k) === v, `${k}, closed at transaction ${at}`);
    const next = await loaded(disk, local);
    for (const [k, v] of Object.entries(mine)) assert.equal(next.getItem(k), v, `${k} after ${at}`);
    await next.moved();
    assert.deepEqual([...local.m.keys()], [NOTE_KEY], `finished after ${at}`);
    for (const [k, v] of Object.entries(mine)) assert.equal(disk.text(k), v, k);
  }
});

test('a database that does not take the old data leaves it in localStorage, and the page works', async () => {
  const disk = fakeDisk();
  const local = fakeLocal({ [RESULTS_KEY]: text(3), [REVIEW]: review(2) });
  disk.full = 100;
  const s = await loaded(disk, local);
  await s.moved();
  assert.equal(loadResults(s).games.length, 3);
  assert.ok(local.getItem(RESULTS_KEY) && local.getItem(REVIEW));
  disk.full = Infinity;
  await (await loaded(disk, local)).moved();
  assert.deepEqual([...local.m.keys()], [NOTE_KEY], 'the next page tries again');
});

test('of two copies the newer analysis and the fuller review are kept', async () => {
  assert.equal(better(RESULTS_KEY, text(1, day(2)), text(3, day(1))), true);
  assert.equal(better(RESULTS_KEY, text(3, day(1)), text(1, day(2))), false);
  assert.equal(better(RESULTS_KEY, text(1, day(1)), text(3, day(1))), false, 'the same analysis: the one in place stays');
  assert.equal(better(RESULTS_KEY, '{"version":1', text(1)), false);
  assert.equal(better(RESULTS_KEY, text(1), '{'), true);
  assert.equal(better(REVIEW, review(1), review(2)), false);
  assert.equal(better(REVIEW, review(2), review(1)), true);
  assert.equal(better(REVIEW, review(1, 'd2d4 d7d5'), review(2)), true, 'another game has its number now');
  const disk = fakeDisk();
  await (await loaded(disk, fakeLocal({ [RESULTS_KEY]: text(3, day(1)) }))).moved();
  // An older version of the site saved a newer report; and a leftover that is older than the database.
  for (const [n, d] of [[5, 4], [2, 2]]) {
    const local = fakeLocal({ [RESULTS_KEY]: text(n, day(d)) });
    const s = await loaded(disk, local);
    assert.equal(loadResults(s).games.length, 5);
    await s.moved();
    assert.deepEqual([...local.m.keys()], [NOTE_KEY]);
    assert.equal(JSON.parse(disk.text(RESULTS_KEY)).games.length, 5);
  }
});

test('a save counts when the transaction is complete, not before', async () => {
  const disk = fakeDisk();
  const s = await loaded(disk, fakeLocal());
  let done = false;
  const saving = saveResultsSoon(results(200, day(3), 30000), s).then((r) => { done = true; assert.ok(disk.text(RESULTS_KEY)); return r; });
  await null;
  assert.equal(done, false);
  assert.deepEqual(await saving, { ok: true, level: 0, games: 200 });
  assert.equal(loadResults(await loaded(disk, fakeLocal())).games.length, 200, 'six million characters, nothing dropped');
});

test('the page closed during a save keeps the report before it', async () => {
  const disk = fakeDisk();
  const s = await loaded(disk, fakeLocal());
  await saveResultsSoon(results(3), s);
  await s.settled();
  disk.die = (n, mode) => mode === 'readwrite';
  saveResultsSoon(results(9, day(2)), s);
  await new Promise((r) => { setTimeout(r, 30); });
  disk.die = null;
  disk.queue = Promise.resolve();
  assert.equal(loadResults(await loaded(disk, fakeLocal())).games.length, 3);
});

test('without room in the database the analysis goes to localStorage, slimmed as before, and is found there', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  const s = await loaded(disk, local);
  await saveResultsSoon(results(3), s);
  await s.settled();
  disk.full = 1000;
  local.room = 40000;
  const saved = await saveResultsSoon(results(16, day(2), 5000), s);
  assert.deepEqual(saved, { ok: true, level: 2, games: 4 });
  assert.equal(loadResults(s).games.length, 4, 'this page');
  assert.equal(loadResults(await loaded(disk, local)).games.length, 4, 'the next one');
});

test('stopping a run while it is being saved keeps the report before it', async () => {
  const disk = fakeDisk();
  const s = await loaded(disk, fakeLocal());
  await saveResultsSoon(results(3), s);
  const stop = new AbortController();
  const saving = saveResultsSoon(results(9, day(2)), s, { signal: stop.signal });
  stop.abort();
  assert.equal((await saving).why, 'aborted');
  assert.equal(loadResults(s).games.length, 3);
  assert.equal(JSON.parse(disk.text(RESULTS_KEY)).games.length, 3);
});

for (const [name, idb] of [
  ['no database at all', () => undefined],
  ['a database that is refused', () => { throw new Error('SecurityError'); }],
  ['a database that never opens', () => ({ open: () => ({}) })],
]) {
  test(`${name}: everything stays in localStorage, and nothing hangs`, async () => {
    const local = fakeLocal({ [RESULTS_KEY]: text(3), [REVIEW]: review(2) }, 60000);
    const from = performance.now();
    const s = createStore({ idb, local: () => local, patience: 40 });
    await s.load(RESULTS_KEY, CAUSES_KEY);
    assert.ok(performance.now() - from < 1000);
    assert.equal(loadResults(s).games.length, 3);
    await prepareSave(results(5, day(2)), s);
    assert.deepEqual(await saveResultsSoon(results(5, day(2)), s), { ok: true, level: 0, games: 5 });
    assert.equal(JSON.parse(local.getItem(RESULTS_KEY)).games.length, 5);
    assert.equal((await saveResultsSoon(results(16, day(3), 5000), s)).level, 2);
    s.removeItem(REVIEW);
    assert.equal(local.getItem(REVIEW), null);
    assert.equal(s.unread, false, 'nothing was ever moved here');
    assert.equal(local.getItem(NOTE_KEY), null);
  });
}

test('a database that stops answering during a save: the analysis goes to localStorage', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  const s = await loaded(disk, local);
  disk.hang = 'commit';
  assert.equal((await saveResultsSoon(results(3), s)).ok, true);
  assert.equal(JSON.parse(local.getItem(RESULTS_KEY)).games.length, 3);
});

test('a page reads again only what another page changed, and a closed connection is opened again', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  const a = await loaded(disk, local);
  const b = await loaded(disk, local);
  await saveResultsSoon(results(3), a);
  assert.equal(b.getItem(RESULTS_KEY), null);
  for (const db of disk.opened) db.closed = true;
  await b.load(RESULTS_KEY);
  assert.equal(loadResults(b).games.length, 3);
});

test('a database that goes away while the page is open: the page keeps what it read, and saves beside it', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  await saveResultsSoon(results(3), await loaded(disk, local));
  const s = await loaded(disk, local);
  for (const db of disk.opened) db.closed = true;
  disk.hang = 'open';
  await s.load(RESULTS_KEY);
  assert.equal(loadResults(s).games.length, 3);
  assert.equal((await saveResultsSoon(results(4, day(2)), s)).ok, true);
  assert.equal(loadResults(s).games.length, 4);
  disk.hang = null;
  assert.equal(loadResults(await loaded(disk, local)).games.length, 4);
});

// ------------------------------------------------------------------ two tabs

const greedy = { // takes what it can and likes the side to move, so moves are flagged
  async analyse({ fen }) {
    const board = Position.fromFen(fen);
    const best = moveUci(board.legalMoves.find((m) => board.isCapture(m)) ?? board.legalMoves[0]);
    return { bestmove: best, score: 600, mate: null, pv: [best] };
  },
};
const PGN = (k) => `[White "me"]\n[Black "them${k}"]\n[Date "2026.12.0${k}"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n`;

test('two tabs that each add a game both keep theirs', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  await saveResultsSoon(results(3), await loaded(disk, local));
  const tabs = [await loaded(disk, local), await loaded(disk, local)];
  const added = await Promise.all(tabs.map((storage, k) => createAnalyser({ storage, engine: greedy }).analyse(PGN(k + 1))));
  assert.deepEqual(added.map((r) => r.index).sort(), [3, 4]);
  const { games } = loadResults(await loaded(disk, local));
  assert.equal(games.length, 5);
  for (const k of [1, 2]) assert.ok(games.some((g) => g.pgn === PGN(k)), `the game of tab ${k}`);
});

test('a save that is only right for what was read is refused when it changed', async () => {
  const disk = fakeDisk();
  const a = await loaded(disk, fakeLocal());
  await saveResultsSoon(results(3), a);
  const b = await loaded(disk, fakeLocal());
  await saveResultsSoon(results(6, day(2)), b);
  assert.equal((await saveResultsSoon(results(4, day(3)), a, { ifSame: true })).why, 'changed');
  assert.equal(JSON.parse(disk.text(RESULTS_KEY)).games.length, 6);
});

test('an old copy that is on its way into the database does not replace a newer report', async () => {
  const disk = fakeDisk();
  const local = fakeLocal({ [RESULTS_KEY]: text(3) });
  const other = page(disk, fakeLocal());
  const s = await loaded(disk, local); // starts the move
  await Promise.all([other.save(RESULTS_KEY, text(7, day(5))), s.moved()]);
  assert.equal(JSON.parse(disk.text(RESULTS_KEY)).games.length, 7);
});

test('no room for another game: the report stays as it was', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  const s = await loaded(disk, local);
  await saveResultsSoon(results(3), s);
  await s.settled();
  disk.full = disk.text(RESULTS_KEY).length;
  local.room = 500;
  await assert.rejects(createAnalyser({ storage: s, engine: greedy }).analyse(PGN(1)), { code: 'space' });
  assert.equal(loadResults(s).games.length, 3);
  assert.equal(loadResults(await loaded(disk, local)).games.length, 3);
  assert.equal(local.getItem(RESULTS_KEY), null);
});

// ------------------------------------------------------------------ reviews

test('reviews are written behind the page; the last state wins, and a fuller one of another tab stays', async () => {
  const disk = fakeDisk();
  const s = await loaded(disk, fakeLocal());
  const moves = ['e2e4', 'e7e5'];
  for (let k = 0; k < 3; k += 1) writeCache('0', moves, [1, k > 0 || null, k > 1 || null], [k > 0 || null, k > 1 || null], 'sf', s);
  assert.equal(readCache('0', moves, s).done, true, 'at once on this page');
  await s.settled();
  assert.equal(s.isKept(cacheKey('0')), true);
  const other = await loaded(disk, fakeLocal());
  writeCache('0', moves, [1, null, null], [null, null], 'sf', other);
  await other.settled();
  assert.equal(readCache('0', moves, await loaded(disk, fakeLocal())).done, true);
  disk.full = 10;
  writeCache('1', moves, [1, 1, 1], [1, 1], 'sf', s);
  await s.settled();
  assert.equal(s.isKept(cacheKey('1')), false);
  assert.equal(readCache('1', moves, s).done, true, 'shown while the page is open');
});

test('reviews of an older kind are still thrown away', async () => {
  const local = fakeLocal({ 'gapfinder.review.v2.x.0': '{}', 'gf-theme': 'dark' });
  dropOld(await loaded(fakeDisk(), local));
  assert.deepEqual([...local.m.keys()], ['gf-theme']);
});

// ------------------------------------------------------------------ backup and restore

const REAL_REVIEW = JSON.stringify({ v: 3, moves: 'e2e4', positions: [null, null], grades: [null] });
const BACKUP = { [RESULTS_KEY]: text(4), [REVIEW]: REAL_REVIEW, 'gf-theme': 'dark', 'gf-puzzle-best': '7' };
const asFile = (keys) => JSON.stringify({ app: 'gapfinder', kind: 'backup', version: 1, savedAt: day(1), keys });
const readBack = async (disk, local) => Object.fromEntries(await (await loaded(disk, local)).all());

test('a backup holds both places in the shape it always had, and goes back into both', async () => {
  const disk = fakeDisk();
  const local = fakeLocal(BACKUP);
  const s = await loaded(disk, local);
  s.setItem(CAUSES_KEY, '{}');
  await s.moved();
  const made = makeBackup(await readEverything(s));
  assert.deepEqual([made.count, made.skipped], [4, 0]);
  assert.deepEqual(JSON.parse(made.text).keys, BACKUP);

  const there = [fakeDisk(), fakeLocal({ 'gf-puzzle-streak': '2', other: 'x' })];
  const t = await loaded(...there);
  await saveResultsSoon(results(9, day(20)), t);
  assert.deepEqual(await restoreEverything(parseBackup(made.text).keys, t), { ok: true });
  t.setItem(REVIEW, 'late'); // a page that is still open writes nothing over it
  await t.settled();
  assert.deepEqual(await readBack(...there), { ...BACKUP, other: 'x' }, 'also when what was there is newer');
  assert.deepEqual(Object.keys(Object.fromEntries(there[1].m)).sort(), [NOTE_KEY, 'gf-puzzle-best', 'gf-theme', 'other']);
});

test('a restore that fails on either side changes nothing', async () => {
  const before = { [RESULTS_KEY]: text(2), 'gf-theme': 'light' };
  const { keys } = parseBackup(asFile({ ...BACKUP, 'gf-path-x': JSON.stringify({ v: 2, done: ['x'.repeat(3000)] }) }));
  for (const [side, fault] of [['database', (disk) => { disk.full = 2500; }], ['localStorage', (disk, local) => { local.room = 300; }]]) {
    const disk = fakeDisk();
    const local = fakeLocal(before);
    const s = await loaded(disk, local);
    await s.moved();
    fault(disk, local);
    if (side === 'database') keys.set(REVIEW, JSON.stringify({ v: 3, moves: 'e2e4', note: 'x'.repeat(3000) }));
    assert.deepEqual(await restoreEverything(keys, s), { ok: false, intact: true }, side);
    assert.deepEqual(await readBack(disk, local), before, side);
    s.setItem(CAUSES_KEY, '{}');
    await s.settled();
    assert.equal(disk.text(CAUSES_KEY), '{}', 'and the page goes on writing');
  }
});

test('a page closed between the two halves of a restore: the next page does the other half', async () => {
  const disk = fakeDisk();
  const local = fakeLocal({ 'gf-theme': 'light', 'gf-sound': 'off' });
  const s = await loaded(disk, local);
  await s.swap(new Map([[RESULTS_KEY, BACKUP[RESULTS_KEY]]]), { remove: ['gf-theme', 'gf-sound'], set: [['gf-theme', 'dark']] });
  await loaded(disk, local);
  assert.deepEqual(await readBack(disk, local), { [RESULTS_KEY]: BACKUP[RESULTS_KEY], 'gf-theme': 'dark' });
  local.setItem('gf-theme', 'light');
  await loaded(disk, local);
  assert.equal(local.getItem('gf-theme'), 'light', 'only once');
});

test('without a database a backup goes in and out of localStorage; one that did not answer is not called empty', async () => {
  const local = fakeLocal({ 'gf-theme': 'light' });
  const s = createStore({ idb: () => undefined, local: () => local });
  assert.deepEqual(await restoreEverything(parseBackup(asFile(BACKUP)).keys, s), { ok: true });
  assert.deepEqual(Object.fromEntries(local.m), BACKUP);
  const silent = createStore({ idb: () => ({ open: () => ({}) }), local: () => local, patience: 20 });
  await assert.rejects(readEverything(silent));
  assert.deepEqual(await restoreEverything(parseBackup(asFile(BACKUP)).keys, silent), { ok: false, intact: true });
});

test('games added to a report from before the move are merged into it', async () => {
  const disk = fakeDisk();
  const local = fakeLocal({ [RESULTS_KEY]: text(3) });
  const s = await loaded(disk, local);
  const merged = mergeResults(loadResults(s), { pgns: [PGN(1)], analysis: { nodes: 1, games: [], positions: [] }, savedAt: day(2) });
  assert.equal((await saveResultsSoon(merged, s, { ifSame: true })).ok, true);
  await s.moved();
  assert.equal(local.getItem(RESULTS_KEY), null);
  assert.equal(JSON.parse(disk.text(RESULTS_KEY)).savedAt, day(2));
});

// ------------------------------------------------------------------ data that has moved, in a database that does not open

/** A browser whose report (3 games, of ``n``) and one review are in the database. */
async function movedIn(n = 10, more = {}) {
  const disk = fakeDisk();
  const local = fakeLocal({ [RESULTS_KEY]: text(3, day(n)), [REVIEW]: REAL_REVIEW, 'gf-theme': 'light', ...more });
  await (await loaded(disk, local)).moved();
  assert.equal(local.getItem(RESULTS_KEY), null);
  assert.equal(local.getItem(NOTE_KEY), 'yes');
  return { disk, local };
}
const heal = (disk) => { disk.refuse = null; disk.hang = null; };
const same = (local, before) => assert.deepEqual(Object.fromEntries(local.m), before);

for (const [name, fault] of [
  ['throws', (disk) => { disk.refuse = 'throw'; }],
  ['fails', (disk) => { disk.refuse = 'UnknownError'; }],
  ['is of a higher version', (disk) => { disk.refuse = 'VersionError'; }],
  ['never answers', (disk) => { disk.hang = 'open'; }],
]) {
  test(`moved data, a database that ${name}: never "nothing saved", and nothing is written`, async () => {
    const { disk, local } = await movedIn();
    const before = Object.fromEntries(local.m);
    fault(disk);
    const s = page(disk, local);
    let told = 0;
    s.onUnread(() => { told += 1; });
    await s.load(RESULTS_KEY, CAUSES_KEY);
    assert.deepEqual([s.unread, s.shut, told], [true, true, 1]);
    s.onUnread(() => { told += 1; });
    assert.equal(told, 2, 'also who asks later');

    await assert.rejects(readEverything(s), { message: SHUT });
    assert.deepEqual(await restoreEverything(parseBackup(asFile(BACKUP)).keys, s), { ok: false, intact: true, shut: true });
    assert.deepEqual(await saveResultsSoon(results(9, day(20)), s), { ok: false, level: -1, why: 'shut' });
    let fetched = 0;
    const adapter = new RealAdapter({ storage: s, engine: greedy, fetch: async () => { fetched += 1; throw new Error('no'); } });
    await assert.rejects(adapter.run({ site: 'pgn', username: 'me', pgnText: PGN(1) }, () => {}), { code: 'shut', message: SHUT });
    await assert.rejects(createAnalyser({ storage: s, engine: greedy }).analyse(PGN(1)), { code: 'shut' });
    assert.equal(fetched, 0);
    same(local, before);

    heal(disk);
    const next = await loaded(disk, local);
    assert.equal(loadResults(next).savedAt, day(10));
    assert.equal(next.getItem(REVIEW), REAL_REVIEW);
    assert.equal(next.unread, false);
  });
}

test('the same for a browser that offers no database at all any more', async () => {
  const { local } = await movedIn();
  const s = createStore({ idb: () => undefined, local: () => local });
  await s.load(RESULTS_KEY);
  assert.equal(s.unread, true);
});

test('a database that opens but cannot be read is as good as shut', async () => {
  const { disk, local } = await movedIn();
  const s = page(disk, local);
  disk.queue = new Promise(() => {}); // another transaction that never ends
  await s.load(RESULTS_KEY, CAUSES_KEY);
  assert.equal(s.unread, true);
  assert.equal(local.getItem(NOTE_KEY), 'yes');
});

test('the note without a database: it opens empty, so the player starts afresh', async () => {
  const { local } = await movedIn();
  const disk = fakeDisk(); // the player or the browser deleted the old one
  const s = await loaded(disk, local);
  assert.deepEqual([s.unread, s.getItem(RESULTS_KEY), local.getItem(NOTE_KEY)], [false, null, null]);
  disk.refuse = 'UnknownError';
  assert.equal((await loaded(disk, local)).unread, false, 'nothing is there to be missed');
  heal(disk);
  assert.equal((await saveResultsSoon(results(4, day(2)), await loaded(disk, local))).ok, true);
  assert.equal(local.getItem(NOTE_KEY), 'yes');
});

test('data without the note: the next page that opens the database writes it', async () => {
  const { disk, local } = await movedIn();
  local.removeItem(NOTE_KEY);
  await loaded(disk, local);
  assert.equal(local.getItem(NOTE_KEY), 'yes');
  // And before that, the history says that there was a report.
  const again = fakeLocal({ [HISTORY_KEY]: '{}' });
  disk.refuse = 'UnknownError';
  assert.equal((await loaded(disk, again)).unread, true);
  assert.equal((await loaded(disk, fakeLocal({ [HISTORY_KEY]: '{}', [RESULTS_KEY]: text(3) }))).unread, false, 'the report is in localStorage');
});

test('the note is there before the data is: a page closed right after the commit leaves both', async () => {
  const disk = fakeDisk();
  const local = fakeLocal();
  const s = await loaded(disk, local);
  let noted = null;
  disk.die = (n, mode) => { if (mode === 'readwrite') noted ??= local.getItem(NOTE_KEY); return false; };
  await saveResultsSoon(results(3), s);
  assert.equal(noted, 'yes');
});

test('a full localStorage makes room for the note', async () => {
  const mine = { [RESULTS_KEY]: text(3), 'gapfinder.more.v1': 'x'.repeat(50) };
  const local = fakeLocal(mine, Object.entries(mine).reduce((n, [k, v]) => n + k.length + v.length, 0));
  await (await loaded(fakeDisk(), local)).moved();
  assert.deepEqual([...local.m.keys()], [NOTE_KEY]);
});

test('the note is not in a backup, and no restore removes it', async () => {
  assert.equal(isOwned(NOTE_KEY), false);
  const { disk, local } = await movedIn();
  const s = await loaded(disk, local);
  assert.equal(makeBackup(await readEverything(s)).text.includes(NOTE_KEY), false);
  assert.deepEqual(await restoreEverything(parseBackup(asFile(BACKUP)).keys, s), { ok: true });
  assert.equal(local.getItem(NOTE_KEY), 'yes');
  assert.equal(parseBackup(asFile({ ...BACKUP, [NOTE_KEY]: 'yes' })).ok, false, 'nor can a file bring one');
});

test('an import that began while the database was open is kept beside it, and replaces the old report as any import does', async () => {
  const { disk, local } = await movedIn();
  const s = await loaded(disk, local);
  for (const db of disk.opened) db.closed = true;
  disk.refuse = 'UnknownError';
  assert.equal((await saveResultsSoon(results(9, day(20)), s)).ok, true);
  assert.equal((await saveResultsSoon(results(4, day(21)), s, { ifSame: true })).why, 'shut', 'but a game is not added unseen');
  heal(disk);
  assert.equal(loadResults(await loaded(disk, local)).games.length, 9);
});

// Going on without it, which only the player decides (store.leave()).

async function gone(more) {
  const { disk, local } = await movedIn(10, more);
  disk.refuse = 'UnknownError';
  (await loaded(disk, local)).leave();
  const s = await loaded(disk, local);
  assert.deepEqual([s.unread, s.shut], [false, false]);
  return { disk, local, s };
}

test('gone on without it, nothing new made: the stored analysis is back when it opens', async () => {
  const { disk, local } = await gone();
  heal(disk);
  const s = await loaded(disk, local);
  await s.moved();
  assert.equal(loadResults(s).savedAt, day(10));
  assert.equal(local.getItem(NOTE_KEY), 'yes');
});

test('gone on without it, then a new analysis or an older backup: that is what the player has when it opens', async () => {
  for (const [what, act, games, when] of [
    ['analysis', async (s) => assert.equal((await saveResultsSoon(results(9, day(20)), s)).ok, true), 9, day(20)],
    ['backup', async (s) => assert.deepEqual(await restoreEverything(parseBackup(asFile({ ...BACKUP, [RESULTS_KEY]: text(4, day(1)) })).keys, s), { ok: true }), 4, day(1)],
  ]) {
    const { disk, local, s } = await gone();
    await act(s);
    assert.equal(loadResults(await loaded(disk, local)).games.length, games, what);
    assert.equal(JSON.parse(Object.fromEntries(await readEverything(await loaded(disk, local)))[RESULTS_KEY]).games.length, games, 'a backup works again');
    heal(disk);
    const next = await loaded(disk, local);
    assert.equal(loadResults(next).savedAt, when, what);
    await next.moved();
    assert.equal(JSON.parse(disk.text(RESULTS_KEY)).savedAt, when, what);
    assert.deepEqual([local.getItem(RESULTS_KEY), local.getItem(NOTE_KEY)], [null, 'yes']);
    // From then on the newer of two counts again.
    local.setItem(RESULTS_KEY, text(1, '2026-11-01T10:00:00.000Z'));
    assert.equal(loadResults(await loaded(disk, local)).savedAt, when, what);
  }
});

test('gone on without it with an old copy lying in localStorage: that one does not replace the newer stored analysis', async () => {
  const { disk, local } = await movedIn();
  local.setItem(RESULTS_KEY, text(1, day(2))); // put there by an older version of the site
  disk.refuse = 'UnknownError';
  const s = await loaded(disk, local);
  assert.equal(loadResults(s).games.length, 1, 'shown, because it is the player\'s');
  assert.equal(s.unread, true, 'and marked');
  s.leave();
  heal(disk);
  assert.equal(loadResults(await loaded(disk, local)).savedAt, day(10));
});
