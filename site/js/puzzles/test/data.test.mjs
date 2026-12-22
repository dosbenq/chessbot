// Run with: node --test site/js/puzzles/test/data.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readParams, buildQueue, levelOf, setInfo, FROM_THEMES, GAP_ORDER } from '../data.js';
import { UNNAMED } from '../../report/names.js';

const sample = JSON.parse(readFileSync(new URL('../../../data/puzzles-sample.json', import.meta.url)));

test('parameters are checked and defaulted', () => {
  assert.deepEqual(readParams(''), { theme: null, tab: 'you', gap: 'hung_piece', source: null, band: null, n: 1, real: true });
  const p = readParams('?gap=king_safety&source=lichess&band=1700&n=3&data=sample');
  assert.deepEqual(p, { theme: null, tab: 'gaps', gap: 'king_safety', source: 'lichess', band: 1700, n: 3, real: false });
  assert.equal(readParams('?gap=nope&source=x&band=12&n=-1').gap, 'hung_piece');
  assert.equal(readParams('?band=12').band, null);
});

test('every set has a name, and every group has puzzles behind it, in the sample file or in the files of its themes', async () => {
  const built = JSON.parse(readFileSync(new URL('../../../data/puzzles/themes.json', import.meta.url))).themes.map((t) => t.id);
  for (const gap of GAP_ORDER) {
    assert.ok(setInfo(gap).short && setInfo(gap).name, gap);
    assert.ok(gap === UNNAMED || sample.lichess[gap]?.length || (FROM_THEMES[gap].length && FROM_THEMES[gap].every((t) => built.includes(t))), gap);
  }
  assert.deepEqual(FROM_THEMES[UNNAMED], [], 'nothing says what trains a move with no clear cause');
});

test('the sample file\'s own positions match their moves', () => {
  assert.ok(sample.credit.includes('CC0'));
  for (const items of Object.values(sample.own)) for (const o of items) assert.notEqual(o.best, o.played);
});

test('lichess puzzles are ordered by distance from your band', () => {
  const q = buildQueue('lichess', sample.lichess.king_safety, 1250);
  const dist = q.map((p) => Math.abs(p.rating - 1250));
  assert.deepEqual(dist, [...dist].sort((a, b) => a - b));
  assert.equal(q[0].steps[0].who, 'opp');
});

test('own positions are ranked and labelled, each with one step', () => {
  const q = buildQueue('own', sample.own.hung_piece, 1450);
  assert.equal(q.length, sample.own.hung_piece.length);
  assert.ok(q.every((p) => p.steps.length === 1 && ['Quick check', 'Harder'].includes(p.own.label)));
  assert.deepEqual(q[0].steps, [{ who: 'me', uci: q[0].own.best }]);
});

test('level labels', () => {
  assert.deepEqual(levelOf(1437, 1450), { range: '1400 to 1599', relation: 'near your band', tone: 'accent' });
  assert.equal(levelOf(1900, 1450).relation, 'above your band');
  assert.equal(levelOf(800, 1450).relation, 'below your band');
});

test('theme parameters: a puzzle theme opens the Themes tab, light and dark stay the colour theme', () => {
  assert.deepEqual([readParams('?theme=fork').theme, readParams('?theme=fork').tab], ['fork', 'themes']);
  assert.deepEqual([readParams('?theme=mate').theme, readParams('?theme=endgame').theme, readParams('?theme=mate').tab], ['mate', 'endgame', 'themes']);
  assert.deepEqual([readParams('?tab=themes').theme, readParams('?tab=themes').tab], [null, 'themes']);
  for (const v of ['dark', 'light', 'nope', '']) assert.deepEqual([readParams(`?theme=${v}`).theme, readParams(`?theme=${v}`).tab], [null, 'you'], v);
  for (const q of ['?gap=hung_piece', '?source=own', '?tab=gaps']) assert.equal(readParams(q).tab, 'gaps', q);
  assert.equal(readParams('?theme=mateIn2&n=4').n, 4);
});

test('buildQueue can keep the given order', () => {
  const items = [{ id: 'a', fen: '', moves: ['e2e4', 'e7e5'], rating: 2000 }, { id: 'b', fen: '', moves: ['e2e4', 'e7e5'], rating: 1000 }];
  assert.deepEqual(buildQueue('lichess', items, 1000).map((p) => p.id), ['b', 'a']);
  assert.deepEqual(buildQueue('lichess', items, 1000, { keepOrder: true }).map((p) => p.id), ['a', 'b']);
});
