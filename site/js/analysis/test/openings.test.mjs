// Tests for the Prepare view of the openings page and the coach it shares with the analysis board (#341, #369):
// the opponents' replies, the saved lines and the drill, "Show me", the step-to-script conversion, the bar's number.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fensOf, positionIndex, opponentReplies } from '../myopenings.js';
import { previewSteps, sameSpot } from '../preview.js';
import { PREP_KEY, loadLines, saveLine, removeLine, drillCheck, playersTurn, lineName } from '../prep.js';
import { scriptOf, scriptFrom } from '../scripts.js';
import { barText } from '../depth.js';
import { candidate, explainSteps } from '../explain.js';
import { playSans } from '../book.js';
import { START_FEN } from '../helpers.js';
import { Position, moveFromUci, parseSquare } from '../../gaps/board.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const game = (color, sans, score = 1, index = 0) => ({ index, color, sans: sans.split(' '), ucis: playSans(sans.split(' ')), score, records: [] });
/** A candidate from a scripted search of the position after the move: `cp` for the side to move there. */
const cand = (fen, uci, cp, pv = []) => candidate(Position.fromFen(fen), uci, { score: cp, mate: null, pv });

test('fensOf: positions along a line, stopping at an illegal move', () => {
  const { fens, sans, length } = fensOf(['e2e4', 'e7e5', 'e1e3']);
  assert.equal(length, 2);
  assert.deepEqual(sans, ['e4', 'e5']);
  assert.equal(fens.length, 3);
});

test('"Show me": the idea is played as far as it is legal, and only on the position it is about', () => {
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  assert.deepEqual(previewSteps(fen, ['g1f3', 'b8c6', 'f3f8', 'f1b5']).map((s) => s.label), ['2.Nf3', 'Nc6']);
  assert.equal(previewSteps(START_FEN, ['e2e4'])[0].fen.split(' ')[1], 'b');
  const black = Position.fromFen(START_FEN).pushed(moveFromUci('e2e4')).fen();
  assert.equal(previewSteps(black, ['e7e5'])[0].label, '1...e5', 'a first move by Black says so');
  assert.deepEqual(previewSteps(fen, []), []);
  assert.ok(sameSpot(fen, fen.replace(/0 2$/, '4 9')), 'the clocks do not matter');
  assert.ok(!sameSpot(fen, START_FEN));
  assert.ok(!sameSpot(null, null));
});

test('opponents\' replies: counted from the player\'s games in the position', () => {
  const games = [game('white', 'e4 e5 Nf3'), game('white', 'e4 e5 Nf3'), game('white', 'e4 c5 Nf3'), game('black', 'd4 Nf6')];
  const index = positionIndex(games.filter((g) => g.color === 'white'));
  const after = Position.fromFen(START_FEN).pushed(moveFromUci('e2e4')).fen();
  assert.deepEqual(opponentReplies(index, after).map((r) => [r.san, r.count]), [['e5', 2], ['c5', 1]]);
  assert.deepEqual(opponentReplies(index, START_FEN).map((r) => r.san), ['e4']);
});

test('prep: save once per line and colour, load, remove; the stored shape is versioned', () => {
  const storage = memory();
  assert.deepEqual(loadLines(storage), []);
  const ucis = playSans('e4 e5 Nf3 Nc6'.split(' '));
  const a = saveLine({ ucis, color: 'white', now: 't1' }, storage);
  assert.equal(a.saved, true);
  assert.equal(a.line.name, '1.e4 e5 2.Nf3 Nc6');
  saveLine({ ucis, color: 'white', now: 't2' }, storage);
  saveLine({ ucis, color: 'black', now: 't3' }, storage);
  const lines = loadLines(storage);
  assert.equal(lines.length, 2);
  assert.equal(lines.find((l) => l.color === 'white').savedAt, 't2');
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(PREP_KEY))), ['version', 'lines']);
  assert.equal(removeLine(a.line.id, storage).length, 1);
  assert.throws(() => saveLine({ ucis: ['e2e5'], color: 'white' }, storage));
  storage.setItem(PREP_KEY, '{nonsense');
  assert.deepEqual(loadLines(storage), []);
  assert.equal(lineName(playSans('e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4'.split(' '))), '1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 \u2026');
});

test('prep: the drill checks the player\'s moves against the line', () => {
  const line = { ucis: playSans('e4 e5 Nf3'.split(' ')), color: 'white' };
  assert.equal(playersTurn(0, 'white'), true);
  assert.equal(playersTurn(1, 'white'), false);
  assert.equal(playersTurn(1, 'black'), true);
  assert.deepEqual(drillCheck(line, 0, 'e2e4'), { ok: true, expected: 'e2e4', done: false });
  assert.deepEqual(drillCheck(line, 0, 'd2d4'), { ok: false, expected: 'e2e4', done: false });
  assert.deepEqual(drillCheck(line, 2, 'g1f3'), { ok: true, expected: 'g1f3', done: true });
});

test('scripts: a step becomes sentences, marks drawn only for legal moves, deeper words for Why?', () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const moves = [cand(fen, 'f1b5', -30, ['a7a6', 'b5a4']), cand(fen, 'f1c4', -25, ['f8c5']), cand(fen, 'd2d4', -20, ['e5d4'])];
  const steps = explainSteps({ fen, moves, depth: 18 });
  const scripts = steps.map(scriptOf);
  assert.equal(scripts[0].kind, 'overview');
  assert.ok(!/^White to move\.$/.test(scripts[0].lines[0].text), 'the bare "White to move." goes');
  const reply = scripts[1];
  assert.match(reply.lines[0].text, /^3\.Bb5 is the engine's first choice\.$/);
  assert.deepEqual(reply.lines[0].marks.slice(0, 1), [{ from: 'f1', to: 'b5', color: 'green' }]);
  assert.ok(reply.deeper.length >= 2, 'the good and the bad are for Why?');
  assert.ok(reply.deeper.some((s) => s.tone === 'good'));
  // "The bad" is red only when it names something; an empty one says "nothing against it" in green.
  for (const s of reply.deeper.filter((x) => /^Nothing the checked facts/.test(x.text))) assert.equal(s.tone, 'good');
  assert.deepEqual(reply.show.slice(0, 2), ['f1b5', 'a7a6']);
  const board = Position.fromFen(fen);
  for (const s of scripts) for (const sentence of [...s.lines, ...s.deeper]) for (const m of sentence.marks) {
    if (!m.from || m.threat) continue; // a threat arrow (ideas.js) is the other side's move, checked in ideas.test.mjs
    let b = board;
    let ok = false;
    for (const uci of [null, ...(s.show ?? [])]) {
      if (uci) { const mv = moveFromUci(uci); if (!b.isLegal(mv)) break; b = b.pushed(mv); }
      if (b.legalMoves.some((x) => x.from === parseSquare(m.from) && x.to === parseSquare(m.to))) { ok = true; break; }
    }
    assert.ok(ok, `${m.from}${m.to} is a legal move of the position or its line ("${sentence.text}")`);
  }
  const custom = scriptFrom({ key: 'k', title: 'T', fen, items: [{ text: 'Look at e5.' }, { text: 'Deeper.', deep: true }] });
  assert.deepEqual(custom.lines[0].marks, [{ square: 'e5', color: 'blue' }]);
  assert.equal(custom.deeper.length, 1);
});

test('the bar number: no sign, at most four characters', () => {
  assert.equal(barText({ cp: 140, mate: null }), '1.4');
  assert.equal(barText({ cp: -62, mate: null }), '0.6');
  assert.equal(barText({ cp: 1234, mate: null }), '12');
  assert.equal(barText({ cp: 996, mate: null }), '10');
  assert.equal(barText({ cp: null, mate: -12 }), 'M12');
  assert.equal(barText({ winner: 'black' }), '0-1');
  for (const cp of [0, 5, 99, 999, 4321, -32000]) assert.ok(barText({ cp, mate: null }).length <= 4);
});

test('"nothing against it" is good news: green, never a red mark or a worried Pip (#345 review)', () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const moves = [cand(fen, 'g7g6', 20, ['h5f3', 'g8f6', 'g1e2']), cand(fen, 'd8e7', 30, ['b1c3', 'g8f6'])];
  const [, g6] = explainSteps({ fen, moves, depth: 18 }).map(scriptOf);
  const nothing = g6.deeper.find((s) => /^Nothing the checked facts or the engine count against it\.$/.test(s.text));
  assert.ok(nothing, g6.deeper.map((s) => s.text).join(' | '));
  assert.equal(nothing.tone, 'good');
  assert.ok(nothing.marks.every((m) => m.color !== 'red'), JSON.stringify(nothing.marks));
  assert.ok(nothing.marks.some((m) => m.from === 'g7' && m.to === 'g6' && m.color === 'green'));
  const quiet = g6.deeper.find((s) => /^No board fact stands out/.test(s.text));
  if (quiet) assert.equal(quiet.tone, 'neutral');
});

