import test from 'node:test';
import assert from 'node:assert/strict';
import { playedSentence, betterSentence, sacrificeSentence, factsFor, explainMove } from '../explain.js';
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

// ---- what a bad move allows or gives up (#359)

const cp = (score, pv = []) => ({ score, mate: null, pv });
const mate = (n, pv = []) => ({ score: null, mate: n, pv });
const say = (fen, uci, before, after, cls = 'blunder') => explainMove({ index: 0, class: cls, fenBefore: fen, uci, best: before.pv[0], bestSan: 'Best' }, [before, after]);

test('a missed queen, a missed mate and a mate allowed are said first', () => {
  const queen = say('3qk3/8/8/8/8/8/6PP/3Q2K1 w - - 0 1', 'h2h3', cp(900, ['d1d8', 'e8d8']), cp(900, ['d8d1']));
  assert.match(queen.played, /^The queen on d1 was already under attack and still is: \.\.\.Qxd1\+ wins it/);
  assert.equal(say('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', 'h2h3', mate(1, ['d1d8']), cp(-300, ['h7h6'])).played, 'This misses mate in 1.');
  assert.equal(say('3r2k1/5ppp/8/8/8/8/3R1PPP/6K1 w - - 0 1', 'd2a2', cp(0, ['d2d8']), mate(1, ['d8d1'])).played, 'This allows a back-rank mate in 1: ...Rd1#.');
});

test('a mate that was already there is not said to be allowed by the move', () => {
  const fen = '3r2k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  assert.equal(say(fen, 'a1a2', mate(-4, ['a1b1']), mate(1, ['d8d1'])).played, 'This brings the mate closer: in 1 instead of 4.');
  assert.doesNotMatch(say(fen, 'a1a2', mate(-1, ['a1b1']), mate(1, ['d8d1'])).played ?? '', /allows/);
});

test('without a cause that can be proven: the change in plain words and the reply line', () => {
  const start = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  assert.equal(say(start, 'f2f3', cp(20, ['g1f3', 'b8c6']), cp(120, ['f8c5', 'b1c3', 'g8e7'])).played,
    'White goes from level to clearly worse. The best reply line is 2... Bc5 3. Nc3 Ne7.');
  assert.match(say(start, 'f2f3', cp(-310, ['g1f3']), cp(700, ['f8c5'])).played, /^White was already losing, and this makes it worse\./);
  assert.match(say(start, 'f2f3', cp(700, ['g1f3']), cp(-310, ['f8c5'])).played, /^White is still winning, but by less\./);
});

test('stalemate is named', () => {
  assert.match(say('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1', 'f1f7', mate(1, ['f1f8']), cp(0)).played, /stalemate/);
});

test('raw facts of the facts module still make a sentence', () => {
  assert.equal(playedSentence([f('allows_mate', { in: 2 })]), 'This allows mate in 2.');
  assert.equal(playedSentence([f('fork', { targets: ['c1', 'e1'], check: false, by: 'Nd3' })]), 'Nd3 forks the pieces on c1 and e1.');
});
