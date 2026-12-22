// The causes kept in the browser (#366): used only when they fit the results, worked out again otherwise, never in the way.
//
//   node --test site/js/report/test/causes.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildResults, saveResults } from '../../app/results.js';
import { memoryStorage } from '../../plan/progress.js';
import { readResults, readResultsSoon } from '../../plan/stored.js';
import { diagnose } from '../../gaps/diagnose.js';
import { CAUSES_KEY, RULES, clearCauseMemory, countedByCause, keepCauses, prepareCauses, withCauses } from '../causes.js';
import { repairFor } from '../mistakes.js';
import { loadResults, loadResultsSoon, parseResults, RESULTS_KEY } from '../results.js';
import { sinceLast } from '../since.js';
import { KNOWN, recordOf } from './records.mjs';
import { fixture } from './fixture.mjs';

const PGN = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Nc3 Nxe4 8. O-O Bxc3 *';
/** An import of ``n`` games, one flagged move in each at ply 10. */
function imported(n, savedAt = '2026-12-01T00:00:00.000Z') {
  const games = Array.from({ length: n }, (_, index) => {
    const record = recordOf(KNOWN[index % KNOWN.length], { ply: 10, color: 'white', clock: 900 + index, initial_clock: 1200 });
    const headers = { White: 'me', Black: 'them', Result: '0-1', Date: '2026.11.01', Link: `https://www.chess.com/game/live/${100000 + index}` };
    return { index, headers, color: 'white', gaps: [{ record, previous: null, gap: { label: 'other', reason: '', also: [], facts: [] } }], moves: [record] };
  });
  const positions = games.flatMap((g) => g.gaps.map((x) => ({ ...x, game: { index: g.index } })));
  return buildResults({ username: 'me', site: 'chesscom', pgns: games.map(() => PGN), analysis: { nodes: 1, games, positions }, savedAt });
}
const kept = (s) => JSON.parse(s.getItem(CAUSES_KEY));
const reasons = (s) => loadResults(s).report.positions.map((p) => p.gap.reason);

beforeEach(clearCauseMemory);

test('an import keeps the causes beside the results, and every reader on a new page uses them', () => {
  const s = memoryStorage();
  const results = imported(40);
  saveResults(results, s);
  const truth = withCauses(results).report;
  assert.deepEqual([kept(s).rules, kept(s).savedAt, Object.keys(kept(s).moves).length], [RULES, results.savedAt, 40]);
  clearCauseMemory();
  assert.deepEqual(loadResults(s).report.positions, truth.positions);
  assert.deepEqual(readResults(s).results.report.gaps, truth.gaps);
  // A mark in the kept answer shows where the page took it from.
  const marked = kept(s);
  marked.moves['3:10'][4] = 'Marked.';
  s.setItem(CAUSES_KEY, JSON.stringify(marked));
  clearCauseMemory();
  assert.equal(reasons(s)[3], 'Marked.');
});

test('answers of other results, other rules or another record, and damaged ones, are worked out again and replaced', () => {
  const s = memoryStorage();
  saveResults(imported(12), s);
  const good = s.getItem(CAUSES_KEY);
  clearCauseMemory();
  const truth = reasons(s);
  const change = (edit) => { const k = JSON.parse(good); for (const m of Object.values(k.moves)) m[4] = 'Stale.'; edit(k); return JSON.stringify(k); };
  const cases = {
    'saved for another analysis': change((k) => { k.savedAt = '2020-01-01T00:00:00.000Z'; }),
    'made by other rules': change((k) => { k.rules = RULES + 1; }),
    'of another record': change((k) => { for (const m of Object.values(k.moves)) m[0] = 'zzz'; }),
    'with an unknown cause': change((k) => { for (const m of Object.values(k.moves)) m[2] = 'toString'; }),
    'with broken entries': change((k) => { for (const id of Object.keys(k.moves)) k.moves[id] = null; }),
    'with no moves': change((k) => { k.moves = null; }),
    'cut short': good.slice(0, -20),
    'not an object': '7',
  };
  for (const [why, text] of Object.entries(cases)) {
    s.setItem(CAUSES_KEY, text);
    clearCauseMemory();
    const fresh = { getItem: (k) => s.getItem(k), setItem: (k, v) => s.setItem(k, v), removeItem: (k) => s.removeItem(k) }; // a new page
    assert.deepEqual(reasons(fresh), truth, why);
    assert.equal(s.getItem(CAUSES_KEY), good, `${why}: replaced`);
  }
});

test('results with nothing kept are worked out in slices, give the same answer and are kept from then on', async () => {
  const results = imported(200);
  const s = memoryStorage();
  s.setItem(RESULTS_KEY, JSON.stringify(results));
  clearCauseMemory();
  let turns = 0;
  let going = true;
  const tick = () => { turns += 1; if (going) setImmediate(tick); };
  setImmediate(tick);
  const soon = await readResultsSoon(s);
  going = false;
  assert.ok(turns > 3, `the page had ${turns} turns meanwhile`);
  assert.equal(kept(s).savedAt, results.savedAt);
  assert.deepEqual(soon.results.report, readResults(s).results.report);
  assert.deepEqual((await loadResultsSoon(s)).report, loadResults(s).report);
  assert.equal(soon.results.report.positions.at(-1).previous, 'e5d4', 'read from the game: it was not stored');
  assert.equal(await prepareCauses(results, s), false, 'nothing left to do');
  assert.equal((await loadResultsSoon({ getItem: () => '{' })).real, false);
});

test('the causes never cost the results any room, and a browser that will not keep them changes nothing', () => {
  /** A browser with room for ``room`` characters. */
  const small = (room) => {
    const s = memoryStorage();
    const m = new Map();
    return { ...s, getItem: (k) => m.get(k) ?? null, removeItem: (k) => { m.delete(k); }, setItem(k, v) {
      const used = [...m].reduce((n, [id, t]) => n + (id === k ? 0 : t.length), 0);
      if (used + v.length > room) throw new Error('quota');
      m.set(k, v);
    } };
  };
  const results = imported(30);
  const size = JSON.stringify(results).length;
  const s = small(size + 5000);
  s.setItem(CAUSES_KEY, 'x'.repeat(4000)); // of the report before
  const truth = withCauses(results).report;
  assert.deepEqual(saveResults(results, s), { ok: true, level: 0, games: 30 });
  assert.equal(s.getItem(CAUSES_KEY), null, 'no room was left for them');
  clearCauseMemory();
  assert.deepEqual(loadResults(s).report.gaps, truth.gaps);
  assert.equal(keepCauses(results, { setItem() { throw new Error('blocked'); } }), null);
  assert.equal(keepCauses({ ...results, savedAt: null }, memoryStorage()), null);
});

test('RULES goes up when the rules give another answer', () => {
  const { causes } = JSON.parse(readFileSync(new URL('../../gaps/test/fixtures/diagnose-cases.json', import.meta.url), 'utf8'));
  const answers = causes.map(({ record }) => { const { cause, phase, reason, facts, also } = diagnose(record); return [cause, phase, reason, facts, also]; });
  const print = createHash('sha256').update(JSON.stringify(answers)).digest('hex').slice(0, 12);
  assert.deepEqual([RULES, print], [1, 'ee3971696eee'], 'js/gaps/ answers differently now: raise RULES in causes.js and put both values here');
});

test('a damaged game among the stored ones is left out, and the report still opens', async () => {
  const stored = fixture();
  stored.games[1] = null;
  stored.games.push('x');
  const { report, games } = parseResults(JSON.stringify(stored), memoryStorage());
  assert.equal(games.length, 63);
  assert.equal(report.gaps.hung_piece.measured, 63);
  assert.equal((await repairFor(report.positions, games)).id, 'white-kings-pawn-game');
  assert.equal(sinceLast({ report, games, savedAt: stored.savedAt }, memoryStorage()), null);
  assert.ok(countedByCause(report.gaps));
});
