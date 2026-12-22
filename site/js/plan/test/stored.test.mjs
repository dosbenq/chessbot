// Unit tests for the stored results and what the practice pages build from them (#232).
//   node --test site/js/plan/test/stored.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storedResults, storedText } from './fixture.mjs';
import { RESULTS_KEY, parseStored, readResults, problemWith, sourceNote } from '../stored.js';
import { buildPlan } from '../build.js';
import { GAPS, UNITS } from '../../report/copy.js';
import { gamesFromStored } from '../../replay/stored.js';
import { chooseFromQuery, createSession, playOut, listMoments } from '../../replay/session.js';
import { ownFromStored } from '../../puzzles/own.js';
import { SAMPLE } from '../../report/sample.js';

const memory = (text) => ({ getItem: (k) => (k === RESULTS_KEY ? text : null) });

test('the contract key', () => assert.equal(RESULTS_KEY, 'gapfinder.results.v1'));

test('valid results are read', () => {
  const r = readResults(memory(storedText()));
  assert.equal(r.state, 'real');
  assert.equal(r.results.report.player.username, 'hana_chess');
  assert.equal(problemWith(storedResults()), null);
});

test('nothing stored, or storage that throws, is missing', () => {
  assert.equal(readResults(memory(null)).state, 'missing');
  assert.equal(readResults(memory('')).state, 'missing');
  assert.equal(readResults({ getItem() { throw new Error('blocked'); } }).state, 'missing');
  assert.equal(readResults(null).state, 'missing');
});

test('corrupt results are reported, never thrown', () => {
  const bad = [
    '{not json', '[]', '42', 'null', '{}',
    JSON.stringify({ ...storedResults(), version: 2 }),
    JSON.stringify({ ...storedResults(), report: null }),
    JSON.stringify({ ...storedResults(), games: 'x' }),
  ];
  const noGaps = storedResults(); delete noGaps.report.gaps;
  const badRecord = storedResults(); badRecord.report.positions[0].record.fen = 7;
  const badGame = storedResults(); delete badGame.games[0].pgn;
  const badUci = storedResults(); badUci.report.positions[0].record.best = 'zz';
  bad.push(JSON.stringify(noGaps), JSON.stringify(badRecord), JSON.stringify(badGame), JSON.stringify(badUci));
  for (const text of bad) {
    const r = parseStored(text);
    assert.equal(r.state, 'corrupt', text.slice(0, 40));
    assert.ok(r.why);
  }
});

test('each state says whose games these are', () => {
  const sampleNote = 'Sample thing.';
  assert.match(sourceNote(readResults(memory(storedText())), { sampleNote }), /^From your games, hana_chess:/);
  assert.match(sourceNote({ state: 'missing' }, { sampleNote }), /^Sample thing\./);
  assert.match(sourceNote({ state: 'corrupt' }, { sampleNote }), /could not be read/);
  assert.match(sourceNote({ state: 'corrupt', why: 'shut' }, { sampleNote }), /^Your saved analysis could not be opened just now\. It has not been deleted\. Until it opens, this shows sample data\./);
});

test('the plan is built from the stored report, linking to stored game indexes', () => {
  const { report } = parseStored(storedText()).results;
  const plan = buildPlan(report, { start: '2026-12-17', gameBase: 1 });
  assert.equal(plan.gaps.length, 3);
  assert.deepEqual(plan.gaps.map((g) => g.type).sort(), ['hung_piece', 'missed_tactic', 'pawn_play']);
  const replays = plan.sessions.filter((s) => s.kind === 'replay');
  assert.ok(replays.length >= 3);
  for (const s of replays) {
    const m = /^replay\.html\?gap=(\w+)&game=(\d+)&ply=(\d+)$/.exec(s.href);
    assert.ok(m, s.href);
    assert.ok(report.positions.some((p) => p.gap.label === m[1] && p.game.index === +m[2] && p.record.ply === +m[3]));
    assert.match(s.detail, /^Move \d+, (white|black) to move\.$/);
    assert.doesNotMatch(s.detail, /game/i);
  }
  // A replay carries the position to draw, from the report.
  assert.match(replays[0].position.fen, / [wb] /);
});

test('stored games replay: legal moves, moments at their plies, the player at the bottom', () => {
  const results = storedResults();
  const games = gamesFromStored(results);
  assert.equal(games.length, 4);
  for (const g of games) {
    assert.equal(g.id, String(games.indexOf(g)));
    const steps = playOut(g);
    assert.equal(steps.length, g.moves.length + 1);
    for (const m of listMoments(g)) {
      assert.equal(steps[m.ply].fen.split(' ').slice(0, 2).join(' '), m.record.fen.split(' ').slice(0, 2).join(' '));
      assert.equal(steps[m.ply + 1].uci, m.record.move);
    }
  }
  assert.equal(games[0].moments.length, 2);
  assert.equal(games[0].player, 'white');
  assert.equal(games[0].white.name, 'hana_chess');
  assert.equal(games[0].date, '3 December 2026');
  assert.equal(createSession({ game: games[0] }).moments.length, 2);
});

test('the replay picks a stored game by index and never falls back to a sample one', () => {
  const games = gamesFromStored(storedResults());
  const own = { own: true };
  const c = chooseFromQuery(games, '?gap=hung_piece&game=2&ply=22', own);
  assert.equal(c.game.id, '2');
  assert.equal(c.start, 0);
  assert.equal(c.jump, true);
  const bad = chooseFromQuery(games, '?game=99&ply=4', own);
  assert.equal(bad.game, null);
  assert.match(bad.problem, /no game 100/);
  assert.equal(chooseFromQuery(games, '', own).game.id, '0');
  assert.match(chooseFromQuery(games, '?game=0&gap=hung_piece', own).problem || '', /no flagged moment/);
});

test('own puzzles come from the stored flagged positions, biggest loss first', () => {
  const results = storedResults();
  const own = ownFromStored(results);
  assert.equal(own.hung_piece.length, 2);
  assert.equal(own.missed_tactic.length, 2);
  assert.equal(own.king_safety.length, 0);
  const drops = own.missed_tactic.map((o) => o.drop);
  assert.deepEqual(drops, [...drops].sort((a, b) => b - a));
  for (const o of Object.values(own).flat()) {
    assert.ok(o.id.startsWith('own-'));
    assert.equal(o.gameNo, o.game + 1);
    assert.ok(o.fen && o.best && o.played && o.playedSan && o.reason);
  }
});

test('a gap counts the stored games, not an invented 100', () => {
  const plan = buildPlan(storedResults().report, { start: '2026-12-17', gameBase: 1 });
  const yours = (type) => { const g = plan.gaps.find((x) => x.type === type); return UNITS[GAPS[type].unit].yours(g.games, g.measured); };
  assert.equal(yours('hung_piece'), 'Showed up in 2 of your 4 games');
  assert.match(yours('missed_tactic'), /^Showed up in 1 of your 4 games/);
  for (const g of plan.gaps) assert.doesNotMatch(UNITS[GAPS[g.type].unit].yours(g.games, g.measured), /of your 100/);
});

test('an unrated player (band and nextBand null, norms empty) is real, not corrupt (#297)', () => {
  for (const shape of [{ band: null, nextBand: null, norms: {} }, { band: 1450, nextBand: 1600, norms: {} }, { band: 1450, nextBand: null }]) {
    const r = storedResults();
    Object.assign(r.report.player, { band: shape.band, nextBand: shape.nextBand });
    if ('norms' in shape) r.report.norms = shape.norms; else delete r.report.norms;
    const read = parseStored(JSON.stringify(r));
    assert.equal(read.state, 'real', JSON.stringify(shape));
  }
  const bad = storedResults(); bad.report.player.band = 'x';
  assert.equal(parseStored(JSON.stringify(bad)).state, 'corrupt');
});

test('results with no rating, no dates, slimmed records and an empty pgn are still usable (#237)', () => {
  const r = storedResults();
  r.savedAt = '2026-12-17T03:05:00Z'; // edited results are a new analysis: derived results are kept per savedAt
  r.report.player.rating = null;
  r.report.games.from = ''; r.report.games.to = '';
  delete r.report.games.from;
  r.games[1].records = r.games[1].records.slice(0, 1);
  delete r.games[2].records;
  r.games[3].pgn = '';
  const read = parseStored(JSON.stringify(r));
  assert.equal(read.state, 'real', read.why);
  assert.match(sourceNote(read, {}), /^From your games, hana_chess:/);
  const games = gamesFromStored(read.results);
  assert.deepEqual(games.map((g) => g.id), ['0', '1', '2']); // only the empty game is dropped
  assert.equal(buildPlan(read.results.report, { start: '2026-12-17', gameBase: 1 }).gaps.length, 3);
});
