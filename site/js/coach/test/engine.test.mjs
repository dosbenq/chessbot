// The coach's searches: views keep legal, distinct first moves, White's side; answers are remembered (#332).
//   node --test site/js/coach/test/engine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toView, createCoachEngine, GUIDE_NODES, THREAT_NODES, GUIDE_MULTIPV } from '../engine.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

test('a view keeps legal, distinct first moves and turns the score to White\'s side', () => {
  const v = toView({ depth: 12, lines: [
    { score: 30, mate: null, pv: ['e7e5', 'g1f3'] },
    { score: 20, mate: null, pv: ['e7e5'] },
    { score: 10, mate: null, pv: ['e2e4'] }, // White's move in a Black position: dropped
    { score: null, mate: -3, pv: ['c7c5'] },
  ] }, BLACK);
  assert.deepEqual(v.lines.map((l) => l.ucis[0]), ['e7e5', 'c7c5']);
  assert.deepEqual(v.lines[0].score, { cp: -30, mate: null });
  assert.deepEqual(v.lines[1].score, { cp: null, mate: 3 });
  assert.equal(v.depth, 12);
});

test('searches are node-limited, remembered by position, and the threat searches the pass position', async () => {
  const asked = [];
  const ce = createCoachEngine(async (req) => { asked.push(req); return { depth: 5, lines: [{ score: 10, mate: null, pv: [req.fen.includes(' b ') ? 'e7e5' : 'e2e4'] }] }; });
  const a = await ce.view(START);
  const b = await ce.view(START);
  assert.equal(a, b);
  assert.equal(asked.length, 1);
  assert.deepEqual({ nodes: asked[0].nodes, multipv: asked[0].multipv }, { nodes: GUIDE_NODES, multipv: GUIDE_MULTIPV });
  const t = await ce.threat(START);
  assert.equal(asked[1].nodes, THREAT_NODES);
  assert.match(asked[1].fen, / b /);
  assert.deepEqual(t.lines[0].ucis, ['e7e5']);
  // In check there is no pass, so no threat search.
  assert.equal(await ce.threat('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1'), null);
  // A finished game is not searched.
  assert.deepEqual((await ce.view('4k3/4Q3/4K3/8/8/8/8/8 b - - 0 1')).lines, []);
  assert.equal(asked.length, 2);
});

test('a failed search is forgotten, so asking again searches again', async () => {
  let n = 0;
  const ce = createCoachEngine(async () => { n += 1; if (n === 1) throw new Error('busy'); return { lines: [{ score: 0, mate: null, pv: ['e2e4'] }] }; });
  await assert.rejects(ce.view(START));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((await ce.view(START)).lines.length, 1);
});
