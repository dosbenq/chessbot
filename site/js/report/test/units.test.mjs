// Node checks for the report's data and arithmetic (#201 stage 1). No browser.
//
//   node --test site/js/report/test/units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { SAMPLE } from '../sample.js';
import { GAPS, EARLY_GAMES } from '../copy.js';
import { rankGaps, scaleMax, per100, nowLabel, gamesSpan } from '../data.js';

test('ranks gaps by distance to the next band', () => {
  const rows = rankGaps(SAMPLE);
  assert.deepEqual(rows.map((r) => r.type).slice(0, 3), ['hung_piece', 'missed_tactic', 'threw_away_win']);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].distance >= rows[i].distance);
  const hung = rows[0];
  assert.equal(hung.you, 41);
  assert.equal(hung.next, 24);
  assert.equal(per100(9, 21), 43);
  assert.equal(scaleMax(rows), 50);
});

test('the sample is shaped like the classifier output, for every gap type', () => {
  for (const type of Object.keys(GAPS)) {
    assert.ok(SAMPLE.gaps[type], type);
    for (const band of [SAMPLE.player.band, SAMPLE.player.nextBand]) assert.equal(typeof SAMPLE.norms[band][type], 'number');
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
  // Norms missing for the player's band.
  const noNorms = JSON.parse(stored());
  delete noNorms.report.norms[1450];
  assert.match(parseResults(JSON.stringify(noNorms)).error, /norms/);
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
  assert.equal(gamesSpan({ analysed: 3, from: '2 October', to: '15 December 2026' }, 'Lichess'), 'Your last 3 games on Lichess, from 2 October to 15 December 2026,');
  assert.equal(gamesSpan({ analysed: 3, from: '', to: '' }, 'Lichess'), 'Your last 3 games on Lichess');
});
