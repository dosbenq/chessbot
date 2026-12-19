import test from 'node:test';
import assert from 'node:assert/strict';
import { walk } from '../analyse.js';
import {
  createTree, addMove, addLine, nextOf, endOf, branchPoint, lineStart, startsLine, pathTo, depthOf, removeLine,
  layoutList, layoutLine, moveText, saveLines, restoreLines, playMove,
} from '../tree.js';

const MOVES = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'];
const make = () => createTree(walk(MOVES), MOVES);

test('the game is the main line', () => {
  const t = make();
  assert.equal(t.length, 5);
  assert.equal(nextOf(t, 'm0'), 'm1');
  assert.equal(nextOf(t, 'm5'), null);
  assert.equal(t.nodes.get('m3').san, 'Nf3');
  assert.equal(endOf(t, 'm2'), 'm5');
  assert.deepEqual(pathTo(t, 'm2'), ['m0', 'm1', 'm2']);
});

test('playing the game move follows the game; another move starts a side line', () => {
  const t = make();
  assert.equal(addMove(t, 'm2', 'g1f3'), 'm3');
  const v = addMove(t, 'm2', 'f1c4');
  assert.equal(v, 'v1');
  const n = t.nodes.get(v);
  assert.equal(n.san, 'Bc4');
  assert.equal(n.ply, 3);
  assert.equal(n.main, false);
  assert.ok(startsLine(t, v));
  assert.equal(branchPoint(t, v), 'm2');
  assert.equal(nextOf(t, 'm2'), 'm3', 'the arrows keep to the game on the main line');
  assert.equal(addMove(t, 'm2', 'f1c4'), v, 'the same move again is not a second line');
  assert.equal(addMove(t, 'm2', 'e1e3'), null, 'illegal moves are refused');
});

test('a side line goes on, and a move from its middle starts a sub-variation', () => {
  const t = make();
  const [a, b, c] = addLine(t, 'm2', ['f1c4', 'g8f6', 'd2d3']);
  assert.equal(nextOf(t, a), b);
  assert.equal(endOf(t, a), c);
  assert.equal(lineStart(t, c), a);
  assert.equal(depthOf(t, c), 1);
  const s = addMove(t, a, 'f8c5');
  assert.ok(startsLine(t, s));
  assert.equal(lineStart(t, s), s);
  assert.equal(depthOf(t, s), 2);
  assert.equal(nextOf(t, a), b, 'the line keeps its own continuation');
  assert.equal(branchPoint(t, s), 'm2');
});

test('the list writes side lines under the row of the move they replace, sub-variations inline', () => {
  const t = make();
  addLine(t, 'm2', ['f1c4', 'g8f6']); // replaces 2.Nf3, row 2
  const s = addMove(t, t.nodes.get('m2').children[1], 'f8c5'); // replaces ...Nf6 inside the line
  addMove(t, 'm5', 'g8f6'); // after the last move: goes under the last row
  addMove(t, 'm1', 'd7d5'); // replaces 1...e5, row 1
  const rows = layoutList(t);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.white, r.black]), [['m1', 'm2'], ['m3', 'm4'], ['m5', null]]);
  assert.equal(rows[0].lines.length, 1);
  assert.deepEqual(rows[0].lines[0].items.map((i) => i.text), ['1...d5']);
  const line = rows[1].lines[0];
  assert.deepEqual(line.items.map((i) => (i.kind === 'move' ? i.text : `(${i.line.items.map((x) => x.text).join(' ')})`)), ['2.Bc4', 'Nf6', '(2...Bc5)']);
  assert.equal(line.items[2].line.start, s);
  assert.equal(line.items[2].line.depth, 2);
  assert.deepEqual(rows[2].lines[0].items.map((i) => i.text), ['3...Nf6']);
});

test('a move after a sub-variation is numbered again', () => {
  const t = make();
  const [a, b] = addLine(t, 'm2', ['f1c4', 'g8f6', 'd2d3']);
  addMove(t, a, 'f8c5');
  const items = layoutLine(t, a).items;
  assert.deepEqual(items.map((i) => (i.kind === 'move' ? i.text : 'line')), ['2.Bc4', 'Nf6', 'line', '3.d3']);
  assert.equal(moveText(t.nodes.get(b), true), '2...Nf6');
});

test('deleting a line removes it with all that grows from it; the game cannot be deleted', () => {
  const t = make();
  const [a, b] = addLine(t, 'm2', ['f1c4', 'g8f6']);
  const s = addMove(t, a, 'f8c5');
  assert.deepEqual(removeLine(t, s), [s]);
  assert.deepEqual(t.nodes.get(a).children, [b]);
  assert.deepEqual(removeLine(t, a).sort(), [a, b].sort());
  assert.equal(t.nodes.has(a), false);
  assert.deepEqual(t.nodes.get('m2').children, ['m3']);
  assert.deepEqual(removeLine(t, 'm3'), []);
  assert.equal(t.nodes.has('m3'), true);
});

test('side lines are saved and put back with the same ids; damaged entries are skipped', () => {
  const t = make();
  const [a] = addLine(t, 'm2', ['f1c4', 'g8f6']);
  addMove(t, a, 'f8c5');
  const saved = JSON.parse(JSON.stringify(saveLines(t)));
  const u = make();
  assert.equal(restoreLines(u, [...saved, { id: 'v9', parent: 'v42', uci: 'e2e4' }, { id: 'x', parent: 'm0', uci: 'e2e4' }, null]), 3);
  assert.deepEqual(saveLines(u), saved);
  assert.equal(addMove(u, 'm0', 'd2d4'), 'v4', 'new ids carry on after the restored ones');
  assert.equal(restoreLines(u, 'junk'), 0);
});

test('playMove spells a move and its position, promotions included', () => {
  const p = playMove('8/P7/8/8/8/8/8/k6K w - - 0 1', 'a7a8q');
  assert.equal(p.san, 'a8=Q+');
  assert.equal(p.uci, 'a7a8q');
  assert.equal(playMove('8/8/8/8/8/8/8/k6K w - - 0 1', 'a7a8q'), null);
});
