import test from 'node:test';
import assert from 'node:assert/strict';
import { playedSentence, betterSentence, sacrificeSentence, factsFor } from '../explain.js';
import { paths, plyAt } from '../graph.js';
import { badge } from '../symbols.js';
import { CLASSES } from '../classify.js';

const f = (kind, data) => ({ kind, data });

test('sentences describe the board and never address the player', () => {
  const all = [
    playedSentence([f('loses_material', { how: 'undefended', piece: 'knight', square: 'f6', by: 'Bxf6', loss: 3 })]),
    playedSentence([f('loses_material', { how: 'moved_piece', piece: 'queen', square: 'd5', by: 'exd5', loss: 9 })]),
    playedSentence([f('allows_mate', { in: 2, back_rank: true })]),
    playedSentence([f('fork', { targets: ['c1', 'e1'], check: false, by: 'Nd3' })]),
    betterSentence([f('mates', { in: 1 })], 'Qh7#'),
    betterSentence([f('wins_material', { gain: 3, takes: 'e5', taken: 'pawn' })], 'Nxe5'),
    sacrificeSentence(9),
  ];
  assert.match(all[0], /knight on f6 undefended/);
  for (const s of all) assert.ok(s && !/\b(you|your|in this game)\b/i.test(s), s);
  assert.equal(playedSentence([]), null);
});

test('facts are read from a real position', () => {
  // the knight on f6 is pinned-free and simply hangs to the bishop
  const fen = 'rnbqkb1r/pppp1ppp/5n2/4p1B1/4P3/5N2/PPPP1PPP/RN1QKB1R b KQkq - 0 1';
  const [played] = factsFor({ fen, uci: 'h7h6', best: 'f8e7', bestLine: ['f8e7'], replyLine: ['g5f6'], before: { score: 0, mate: null }, after: { score: 100, mate: null } });
  assert.ok(Array.isArray(played));
});

test('graph paths and picking a move', () => {
  const { line, area } = paths([50, 60, 40], 100, 100);
  assert.equal(line, 'M0.0 50.0L50.0 40.0L100.0 60.0');
  assert.ok(area.endsWith('Z'));
  assert.equal(plyAt(0, 200, 10), 0);
  assert.equal(plyAt(100, 200, 10), 5);
  assert.equal(plyAt(999, 200, 10), 10);
});

test('every class has a badge', () => {
  for (const c of CLASSES) assert.match(badge(c.id), new RegExp(`cls-${c.id}`));
});
