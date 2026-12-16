// The JavaScript port against the Python reference, without Python (#207, story CB-15).
//
//   node --test site/js/gaps/test/*.test.mjs
//
// fixtures/parity-cases.json holds scripted inputs and the Python's answers
// (tests/gaps/test_js_parity.py writes it and checks it against the Python today).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { run } from './parity-runner.mjs';

const golden = JSON.parse(readFileSync(new URL('./fixtures/parity-cases.json', import.meta.url), 'utf8'));
const got = await run(golden.inputs);

/** Differences between two JSON values: numbers within 1e-9, everything else exact. */
function diff(a, b, path = '') {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 ? [] : [`${path}: ${a} != ${b}`];
  if (Array.isArray(a) && Array.isArray(b)) {
    const out = a.length === b.length ? [] : [`${path}: length ${a.length} != ${b.length}`];
    a.forEach((x, i) => out.push(...diff(x, b[i], `${path}[${i}]`)));
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => (k in a && k in b ? diff(a[k], b[k], `${path}.${k}`) : [`${path}: key ${k} on one side only`]));
  }
  return a === b ? [] : [`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`];
}

test('the records are classified as the Python classifies them (labels, also, reasons, facts)', () => {
  assert.ok(golden.inputs.classify.length >= 40);
  assert.deepEqual(diff(golden.expected.classify, got.classify, 'classify').slice(0, 10), []);
  const labels = new Set(got.classify.map((g) => g.label));
  for (const label of ['time_trouble', 'hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'other']) {
    assert.ok(labels.has(label), `no record is labelled ${label}`);
  }
});

test('games are analysed as the Python analyses them (flags, drops, lines, labels), asking the same questions', () => {
  for (const g of got.games) assert.equal(g.unasked, 0);
  const strip = (games) => games.map(({ unasked, ...rest }) => rest);
  assert.deepEqual(diff(golden.expected.games, strip(got.games), 'games').slice(0, 10), []);
  const moves = got.games.flatMap((g) => g.games.flatMap((x) => x.moves));
  assert.ok(moves.some((m) => m.endgame_guard), 'the endgame guard is covered');
  assert.ok(moves.some((m) => m.severity === null && m.drop > 0.15), 'a big drop that is not flagged is covered');
  assert.ok(moves.some((m) => m.move === 'e5d6'), 'en passant is covered');
  assert.ok(moves.some((m) => m.move.length === 5), 'a promotion is covered');
  assert.ok(moves.some((m) => m.move === 'e1g1'), 'castling is covered');
  assert.ok(moves.some((m) => m.expected_after === 0 && m.san === 'g4'), 'a game that ends in mate is covered');
});

test('the thresholds are the Python\'s (a changed constant fails here, whatever else is tested)', () => {
  assert.deepEqual(got.constants, golden.expected.constants);
  assert.ok(Object.keys(golden.expected.constants).length >= 14);
});

test('positions are taken apart as the Python takes them apart (FEN, legality, exchanges, threats, motifs)', () => {
  assert.deepEqual(diff(golden.expected.primitives, got.primitives, 'primitives').slice(0, 10), []);
});
