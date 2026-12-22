// Node checks for the report's data and arithmetic (#201 stage 1). No browser.
//
//   node --test site/js/report/test/units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { SAMPLE } from '../sample.js';
import { GAPS, EARLY_GAMES } from '../copy.js';
import { betterWhy, rankByImpact, bandFor, costOf, per100, nowLabel, gamesSpan } from '../data.js';

test('the band follows the rating: the hundred below, aiming two hundred higher; none without a rating', () => {
  assert.deepEqual(bandFor(1710), { band: 1700, nextBand: 1900 });
  assert.deepEqual(bandFor(650), { band: 600, nextBand: 800 });
  assert.deepEqual(bandFor(1700), { band: 1700, nextBand: 1900 });
  assert.deepEqual(bandFor(1699), { band: 1600, nextBand: 1800 });
  for (const none of [null, undefined, NaN, 0, -5, '1710']) assert.deepEqual(bandFor(none), { band: null, nextBand: null }, String(none));
});

// A report with just the numbers the ranking reads.
const pos = (label, drop) => ({ gap: { label }, record: { drop } });
const report = (gaps, positions, analysed = 100) => ({ engine: { threshold: 0.15 }, games: { analysed }, gaps, positions });

test('ranks gaps by the player\'s own rate times what each one cost', () => {
  const r = report(
    {
      hung_piece: { measured: 100, games: 30 },     // often, cheap:   0.30 x 0.20 = 0.060
      missed_tactic: { measured: 100, games: 20 },  // less, dearer:   0.20 x 0.50 = 0.100
      king_safety: { measured: 100, games: 5 },     // rare:           0.05 x 0.60 = 0.030
      opening_trouble: { measured: 100, games: 0 }, // never
    },
    [pos('hung_piece', 0.2), pos('hung_piece', 0.2), pos('missed_tactic', 0.4), pos('missed_tactic', 0.6), pos('king_safety', 0.6)],
  );
  const rows = rankByImpact(r);
  assert.deepEqual(rows.map((x) => x.type), ['missed_tactic', 'hung_piece', 'king_safety', 'opening_trouble']);
  assert.equal(rows[0].you, 20);
  assert.ok(Math.abs(rows[0].cost - 0.5) < 1e-9);
  assert.equal(rows[3].impact, 0);
  // Nothing in a row is a band figure.
  for (const x of rows) assert.deepEqual(Object.keys(x).filter((k) => ['next', 'now', 'distance'].includes(k)), []);
});

test('a gap\'s positions come biggest drop first, so the first is the clearest example', () => {
  const r = report({ hung_piece: { measured: 10, games: 3 } }, [pos('hung_piece', 0.2), pos('hung_piece', 0.7), pos('hung_piece', 0.4)]);
  assert.deepEqual(rankByImpact(r)[0].positions.map((p) => p.record.drop), [0.7, 0.4, 0.2]);
});

test('impact uses games analysed, so a wins-only count does not outrank a more frequent gap', () => {
  // 13 of 33 wins is 39% of wins but 13 in 100 games; hung pieces happen in 27 of 100.
  const r = report(
    { threw_away_win: { measured: 33, games: 13 }, hung_piece: { measured: 100, games: 27 } },
    [pos('threw_away_win', 0.27), pos('hung_piece', 0.27)],
  );
  const rows = rankByImpact(r);
  assert.deepEqual(rows.map((x) => x.type), ['hung_piece', 'threw_away_win']);
  assert.ok(Math.abs(rows[1].impact - 0.13 * 0.27) < 1e-9);
  assert.equal(rows[1].you, 39, 'the displayed per-wins figure stays');
});

test('ties keep the order of the gap list; a gap with no positions costs the threshold; rates use measured games', () => {
  const r = report({ time_trouble: { measured: 10, games: 2 }, hung_piece: { measured: 10, games: 2 } }, []);
  assert.deepEqual(rankByImpact(r).map((x) => x.type), ['hung_piece', 'time_trouble']);
  assert.equal(costOf([], 0.15), 0.15);
  // The shown rate of wins let slip is per win (9 of 21 = 43 in 100), but it ranks per game analysed.
  const w = report({ threw_away_win: { measured: 21, games: 9 }, hung_piece: { measured: 100, games: 9 } }, []);
  assert.equal(rankByImpact(w).find((x) => x.type === 'threw_away_win').you, 43);
  assert.equal(per100(9, 21), 43);
});

test('the sample ranks without any band figures, and every gap type has its words', () => {
  const rows = rankByImpact(SAMPLE);
  assert.deepEqual(rows.map((r) => r.type).slice(0, 3), ['hung_piece', 'missed_tactic', 'threw_away_win']);
  for (const t of Object.keys(GAPS)) {
    assert.ok(GAPS[t].headline.endsWith('.'), t);
    assert.ok(GAPS[t].fix.endsWith('.'), t);
    assert.ok(SAMPLE.gaps[t], t);
  }
  assert.ok(Object.values(SAMPLE.gaps).some((g) => g.measured < EARLY_GAMES), 'one figure is an early signal');
  for (const p of SAMPLE.positions) {
    for (const k of ['fen', 'move', 'san', 'best', 'best_line', 'reply_line', 'expected_before', 'expected_after', 'drop', 'severity', 'color', 'move_number', 'result']) {
      assert.ok(k in p.record, `record.${k}`);
    }
    for (const k of ['label', 'reason', 'also', 'facts']) assert.ok(k in p.gap, `gap.${k}`);
    assert.ok(GAPS[p.gap.label], p.gap.label);
  }
});

test('every sample position is legal, and its moves and lines are legal in it', () => {
  const play = (c, uci) => c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  for (const p of SAMPLE.positions) {
    const r = p.record;
    const c = new Chess(r.fen);
    assert.equal(c.turn(), r.color[0], 'the player is to move');
    assert.equal(c.moveNumber(), r.move_number);
    assert.equal(new Chess(r.fen).move(r.san).lan, r.move, 'san and uci agree');
    assert.notEqual(r.best, r.move);
    const line = new Chess(r.fen);
    for (const u of r.best_line) assert.ok(play(line, u), `best line ${u}`);
    const reply = new Chess(r.fen);
    play(reply, r.move);
    for (const u of r.reply_line) assert.ok(play(reply, u), `reply line ${u}`);
    // The previous move was the opponent's and ended on a square now holding their piece.
    const piece = c.get(p.previous.slice(2, 4));
    assert.ok(piece && piece.color !== c.turn(), 'previous move arrives on an opponent piece');
  }
});

// ---- the stored-results loader (#230)
import { loadResults, parseResults, RESULTS_KEY, practiseHref, findMoveHref } from '../results.js';

const stored = (over = {}) => JSON.stringify({
  version: 1,
  savedAt: '2026-12-17T03:00:00Z',
  report: { ...structuredClone(SAMPLE), sample: undefined, sampleNote: undefined, normsSample: true, player: { ...SAMPLE.player, username: 'real_player' } },
  games: [{ index: 83, headers: { White: 'a', Black: 'b', Result: '1-0', Date: '2026.12.01', Link: '' }, color: 'white', pgn: '1. e4 *', records: [] }],
  ...over,
});
const fake = (value) => ({ getItem: (k) => (k === RESULTS_KEY ? value : null) });

test('loader: valid stored results are the player\'s own', () => {
  const r = loadResults(fake(stored()));
  assert.equal(r.real, true);
  assert.equal(r.report.player.username, 'real_player');
  assert.equal(r.report.sample, false);
  assert.equal(r.games.length, 1);
  assert.equal(r.savedAt, '2026-12-17T03:00:00Z');
  assert.equal(r.reason, null);
});

test('loader: missing results fall back to the sample', () => {
  for (const s of [fake(null), null, {}]) {
    const r = loadResults(s);
    assert.equal(r.real, false);
    assert.equal(r.report, SAMPLE);
  }
  assert.equal(loadResults(fake(null)).reason, 'missing');
});

test('loader: corrupt, wrong-version or malformed results fall back, never throw', () => {
  const bad = ['{not json', '[]', '"x"', JSON.stringify({ version: 2 }), JSON.stringify({ version: 1 }),
    JSON.stringify({ version: 1, report: { player: {} } })];
  for (const text of bad) {
    const r = loadResults(fake(text));
    assert.equal(r.real, false, text);
    assert.equal(r.report, SAMPLE);
    assert.ok(r.reason);
  }
  // A report whose positions are broken is rejected as a whole.
  const data = JSON.parse(stored());
  data.report.positions[0].record.fen = 7;
  assert.match(parseResults(JSON.stringify(data)).error, /position/);
  // No band is allowed (no rating), and no norms are needed: the report shows no band figures.
  const noBand = JSON.parse(stored());
  noBand.report.player = { ...noBand.report.player, rating: null, band: null, nextBand: null };
  delete noBand.report.norms;
  assert.equal(parseResults(JSON.stringify(noBand)).error, undefined);
  noBand.report.player.band = 'x';
  assert.match(parseResults(JSON.stringify(noBand)).error, /player/);
});

test('loader: blocked storage (getItem throws) falls back', () => {
  const r = loadResults({ getItem() { throw new Error('SecurityError'); } });
  assert.equal(r.real, false);
  assert.equal(r.reason, 'blocked');
  const none = loadResults(undefined); // no localStorage in Node
  assert.equal(none.real, false);
});

test('links: practise goes to the plan series, each position to the replay', () => {
  assert.equal(practiseHref('hung_piece'), 'plan.html#hung_piece');
  const p = SAMPLE.positions[0];
  assert.equal(findMoveHref(p), `replay.html?gap=${p.gap.label}&game=${p.game.index}&ply=${p.record.ply}`);
});

test('a missing rating and empty dates leave their clause out, never "null" or "from  to"', () => {
  assert.equal(nowLabel({ rating: 1478 }), 'now · rating 1478');
  assert.equal(nowLabel({ rating: null }), 'now');
  assert.equal(nowLabel({}), 'now');
  assert.equal(nowLabel({ rating: 1478, timeClass: 'rapid' }), 'now · rapid rating 1478');
  assert.equal(nowLabel({ rating: 1478, timeClass: null }), 'now · rating 1478');
  assert.equal(nowLabel({ rating: null, timeClass: 'blitz' }), 'now');
  assert.equal(gamesSpan({ analysed: 3, from: '2 October', to: '15 December 2026' }, 'Lichess'), 'Your last 3 games on Lichess, from 2 October to 15 December 2026,');
  assert.equal(gamesSpan({ analysed: 3, from: '', to: '' }, 'Lichess'), 'Your last 3 games on Lichess');
});

test('the better move\'s reason comes from checked facts only, and is empty without any', () => {
  
  assert.equal(betterWhy([], 'Qd5'), '');
  assert.equal(betterWhy([{ kind: 'loses_material', side: 'played', loss: 4 }], 'Qd5'), '');
  assert.equal(betterWhy([{ kind: 'wins_material', side: 'better', gain: 2 }], 'Qd5'), "Qd5 wins material (about 2 pawns' worth).");
  assert.equal(
    betterWhy([{ kind: 'wins_material', side: 'better', gain: 1, takes: 'e5', taken: 'pawn' }, { kind: 'saves_piece', side: 'better', square: 'f5', piece: 'knight', to: 'e7' }], 'Nxe5'),
    'Nxe5 wins the pawn on e5 and saves your knight on f5.',
  );
});
