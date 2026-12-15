// Node checks for the report's data and arithmetic (#201 stage 1). No browser.
//
//   node --test site/js/report/test/units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { SAMPLE } from '../sample.js';
import { GAPS, EARLY_GAMES } from '../copy.js';
import { rankGaps, scaleMax, per100 } from '../data.js';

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
