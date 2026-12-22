// The coach's searches: views keep legal, distinct first moves, White's side; answers are remembered (#332).
//   node --test site/js/coach/test/engine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toView, createCoachEngine, GUIDE_NODES, GUIDE_DEPTH, THREAT_NODES, GUIDE_MULTIPV } from '../engine.js';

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

test('the view is the grading search (depth), remembered by position, and the threat searches the pass position', async () => {
  const asked = [];
  const ce = createCoachEngine(async (req) => { asked.push(req); return { depth: 5, lines: [{ score: 10, mate: null, pv: [req.fen.includes(' b ') ? 'e7e5' : 'e2e4'] }] }; });
  const a = await ce.view(START);
  const b = await ce.view(START);
  assert.equal(a, b);
  assert.equal(asked.length, 1);
  assert.deepEqual({ nodes: asked[0].nodes, multipv: asked[0].multipv }, { nodes: undefined, multipv: GUIDE_MULTIPV });
  assert.ok(asked[0].depth >= GUIDE_DEPTH && GUIDE_DEPTH >= 18);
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

test('an engine wrapper that takes node limits only gets the view at GUIDE_NODES', async () => {
  const asked = [];
  const ce = createCoachEngine(async (req) => {
    asked.push(req);
    if (!req.nodes) throw new RangeError('give a nodes or depth limit: searches are never limited by time');
    return { depth: 12, lines: [{ score: 10, mate: null, pv: ['e2e4'] }] };
  });
  assert.deepEqual((await ce.view(START)).lines.map((l) => l.ucis[0]), ['e2e4']);
  assert.equal(asked.at(-1).nodes, GUIDE_NODES);
  assert.equal(asked.at(-1).depth, undefined);
});

test('the coach grades a move by the shared rule, from the same search as its view (#347)', async () => {
  const asked = [];
  const ce = createCoachEngine(async (req) => {
    asked.push(req);
    const lines = [{ score: 30, mate: null, depth: 18, pv: ['e2e4', 'e7e5'] }, { score: 22, mate: null, depth: 18, pv: ['d2d4'] }, { score: -90, mate: null, depth: 18, pv: ['g1f3'] }];
    req.until?.({ depth: 18, lines, tops: [] });
    return { depth: 18, lines };
  });
  const v = await ce.view(START);
  const top = await ce.grade(START, v.lines[0].ucis[0]);
  const second = await ce.grade(START, 'd2d4');
  assert.equal(top.class, 'best');
  assert.equal(second.class, 'excellent');
  assert.equal(asked.length, 1, 'the view\'s search grades both');
});

test('keepTo stops the searches of positions the player has left, and asking for one again searches it again', async () => {
  const asked = [];
  const ce = createCoachEngine((req) => new Promise((resolve, reject) => {
    asked.push(req.fen);
    if (asked.length > 3) { resolve({ lines: [{ score: 0, mate: null, pv: ['e2e4'] }] }); return; }
    req.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const left = ce.view(START);
  const threat = ce.threat(START);
  let settled = false;
  ce.view(BLACK).finally(() => { settled = true; }).catch(() => {});
  ce.keepTo([BLACK]);
  await assert.rejects(left, { name: 'AbortError' });
  await assert.rejects(threat, { name: 'AbortError' });
  assert.equal(settled, false, 'the one that is kept goes on');
  assert.equal((await ce.view(START)).lines.length, 1);
  assert.equal(asked.length, 4);
});
