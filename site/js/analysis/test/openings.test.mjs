// Tests for the Your openings and Prepare views of the openings page (#341, #369): the openings list, the branch walk, the
// reasons Pip gives at the branch (each one checked again on the board here), the opponents' replies, the
// saved repertoire and the drill, "Show me", the step-to-script conversion and the bar's number. The real-engine test
// runs when Stockfish has been fetched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  openingRows, fensOf, findBranch, bestLineOf, branchReasons, outnumbered, positionIndex, opponentReplies, makeJudge, numbered,
} from '../myopenings.js';
import { previewSteps, sameSpot } from '../preview.js';
import { checkUsualLine, ownMoves, scriptOfBranch, usualCount } from '../openings-ui.js';
import { PREP_KEY, loadLines, saveLine, removeLine, drillCheck, playersTurn, lineName } from '../prep.js';
import { scriptOf, scriptFrom } from '../scripts.js';
import { barText } from '../depth.js';
import { candidate, explainSteps } from '../explain.js';
import { playSans } from '../book.js';
import { START_FEN } from '../helpers.js';
import { buildRepertoire, gamesFromStored } from '../../openings/repertoire.js';
import { storedGames, FOUND } from '../../openings/test/usual-lines.mjs';
import { Position, moveFromUci, parseSquare } from '../../gaps/board.js';
import { StockfishEngine } from '../../engine/stockfish.js';
import { nodeWorker, SKIP } from '../../engine/test/node-worker.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const game = (color, sans, score = 1, index = 0) => ({ index, color, sans: sans.split(' '), ucis: playSans(sans.split(' ')), score, records: [] });
/** A candidate from a scripted search of the position after the move: `cp` for the side to move there. */
const cand = (fen, uci, cp, pv = []) => candidate(Position.fromFen(fen), uci, { score: cp, mate: null, pv });

test('openings list: families with their variations, games and score', () => {
  const games = [
    game('white', 'e4 e5 Nf3 Nc6 Bc4 Bc5', 1), game('white', 'e4 e5 Nf3 Nc6 Bc4 Nf6', 0), game('white', 'e4 e5 Nf3 Nc6 Bc4 Bc5', 1),
    game('white', 'd4 d5 c4 e6', 0.5), game('black', 'e4 c5 Nf3 d6', 0),
  ];
  const rep = buildRepertoire(games);
  const rows = openingRows(rep, 'white');
  assert.equal(rows[0].name, 'Italian Game');
  assert.equal(rows[0].games, 3);
  assert.equal(rows[0].score, 67);
  assert.ok(rows.some((r) => r.level === 1), 'a variation with two or more games is listed under its family');
  assert.equal(openingRows(rep, 'black')[0].name, 'Sicilian Defense');
  assert.equal(openingRows(rep, 'black')[0].score, 0);
});

test('fensOf and numbered: positions along a line, stopping at an illegal move', () => {
  const { fens, sans, length } = fensOf(['e2e4', 'e7e5', 'e1e3']);
  assert.equal(length, 2);
  assert.deepEqual(sans, ['e4', 'e5']);
  assert.equal(fens.length, 3);
  assert.equal(numbered(Position.fromFen(fens[1]), ['e7e5', 'g1f3']), '1...e5 2.Nf3');
});

test('findBranch: the first of the player\'s own moves the engine rates clearly lower', async () => {
  const ucis = playSans('e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7'.split(' '));
  const asked = [];
  // A scripted judge: only 4.Bxf7+ is worse (by 3.5 pawns); every other move of White is the engine's own.
  const judge = async (fen, uci) => {
    asked.push(uci);
    if (uci === 'c4f7') return { played: cand(fen, uci, 340, ['e8f7']), best: cand(fen, 'd2d3', -20, ['g8f6']) };
    const c = cand(fen, uci, -20);
    return { played: c, best: c };
  };
  const branch = await findBranch({ ucis, color: 'white', judge });
  assert.equal(branch.ply, 6);
  assert.equal(branch.played.san, 'Bxf7+');
  assert.equal(branch.best.san, 'd3');
  assert.deepEqual(asked, ['e2e4', 'g1f3', 'f1c4', 'c4f7'], 'only White\'s moves are judged, and the walk stops at the branch');
  assert.deepEqual(bestLineOf(ucis, branch).slice(0, 7), [...ucis.slice(0, 6), 'd2d3']);
  // As Black the same line has no branch (the judge agrees with every black move).
  const none = await findBranch({ ucis, color: 'black', judge: async (fen, uci) => { const c = cand(fen, uci, 0); return { played: c, best: c }; } });
  assert.equal(none.ply, null);
  assert.equal(none.checked, 4);
  // A small difference is not a branch.
  const close = await findBranch({ ucis: ucis.slice(0, 2), color: 'white', judge: async (fen, uci) => ({ played: cand(fen, uci, -10), best: cand(fen, 'd2d4', -30) }) });
  assert.equal(close.ply, null);
});

test('branch reasons: the engine\'s numbers first, then facts that hold on the board', () => {
  // 1.e4 e5 2.Nf3 Nf6 (Petrov), White to move. Usual: 3.Bc4 (e4 is left attacked and undefended). Best: 3.Nc3 (defends it).
  const fen = 'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const played = cand(fen, 'f1c4', 60, []);
  const best = cand(fen, 'b1c3', -40, ['b8c6']);
  const reasons = branchReasons({ fen, played, best });
  assert.equal(reasons[0].text, 'The engine prefers 3.Nc3: it rates it +0.4 for White, and your 3.Bc4 -0.6.');
  const loose = reasons.find((r) => /attacked/.test(r.text));
  assert.equal(loose.text, 'After 3.Bc4, your pawn on e4 is attacked once and not defended.');
  // Checked again: after Bc4, e4 has one black attacker and no white defender; after Nc3 (and ...Nc6) it is defended.
  const after = Position.fromFen(fen).pushed(moveFromUci('f1c4'));
  assert.equal(after.attackers(false, parseSquare('e4')).length, 1);
  assert.equal(after.attackers(true, parseSquare('e4')).length, 0);
  assert.equal(outnumbered(Position.fromFen(fen).pushed(moveFromUci('b1c3')).pushed(moveFromUci('b8c6')), true), null);
  assert.deepEqual(loose.marks[0], { square: 'e4', color: 'red' });
  assert.deepEqual(loose.marks[1], { from: 'f6', to: 'e4', color: 'red' }, 'the attacker is drawn');
  assert.ok(reasons.some((r) => r.text === '3.Nc3 brings a knight into play; Bc4 does not develop a piece.') === false, 'Bc4 develops too: no such claim');
  // Every arrow is a legal move here or in a line, or an attack ending on a ringed square.
  const board = Position.fromFen(fen);
  for (const r of reasons) {
    for (const m of r.marks) {
      if (!m.from) continue;
      const legalHere = board.legalMoves.some((x) => `${'abcdefgh'[x.from & 7]}${(x.from >> 3) + 1}${'abcdefgh'[x.to & 7]}${(x.to >> 3) + 1}` === `${m.from}${m.to}`);
      const attack = r.marks.some((x) => x.square === m.to);
      assert.ok(legalHere || attack || r.show || r.line, `${m.from}${m.to} in "${r.text}"`);
    }
  }
  assert.ok(reasons.filter((r) => !r.deep).length <= 3, 'at most the numbers and two facts before "Why?"');
});

test('branch reasons: castling, development and the centre only when the other move does not', () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 6 5';
  const castle = branchReasons({ fen, played: cand(fen, 'h2h3', 50), best: cand(fen, 'e1g1', -20) });
  assert.ok(castle.some((r) => r.text === '5.O-O castles: the king leaves the centre and a rook comes in.'));
  const dev = branchReasons({ fen, played: cand(fen, 'a2a3', 50), best: cand(fen, 'b1c3', -20) });
  assert.ok(dev.some((r) => r.text === '5.Nc3 brings a knight into play; a3 does not develop a piece.'));
  const centre = branchReasons({ fen, played: cand(fen, 'a2a3', 50), best: cand(fen, 'd2d4', -20) });
  assert.ok(centre.some((r) => r.text === '5.d4 puts a pawn in the centre, on d4.'));
  const both = branchReasons({ fen, played: cand(fen, 'b1c3', 50), best: cand(fen, 'b1a3', -20) });
  assert.ok(!both.some((r) => /into play/.test(r.text)), 'both develop: neither is credited with it');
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
  assert.deepEqual(custom.lines[0].marks, [{ square: 'e5', color: 'amber' }]);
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

test('with real Stockfish: the Jerome Gambit line branches at 4.Bxf7+ and the reasons say why', { skip: SKIP, timeout: 120000 }, async () => {
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  try {
    const ucis = playSans('e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7 Nxe5+ Nxe5'.split(' '));
    const branch = await findBranch({ ucis, color: 'white', judge: makeJudge(engine) });
    assert.equal(branch.ply, 6);
    assert.equal(branch.played.san, 'Bxf7+');
    assert.ok(branch.gap >= 200, `the engine sees a big gap (${branch.gap})`);
    const again = await findBranch({ ucis, color: 'white', judge: makeJudge(engine) });
    assert.equal(again.best.uci, branch.best.uci, 'node limits only: the same answer twice');
    const reasons = branchReasons(branch);
    assert.match(reasons[0].text, /^The engine prefers 4\.\S+: it rates it [+-]\d\.\d for White, and your 4\.Bxf7\+ -\d\.\d\.$/);
    assert.ok(reasons.some((r) => /Bxf7\+ lets \.\.\.Kxf7 win the bishop/.test(r.text)), reasons.map((r) => r.text).join(' | '));
  } finally { engine.terminate(); }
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

test('reasons: one move number per move pair, and no sentence said twice in other words (#345 review)', () => {
  // White's move and Black's reply read "4.Nxe5 Qg5", not "4.Nxe5 4...Qg5".
  const w = 'r1bqkbnr/pppp1ppp/8/4p3/2BnP3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const rw = branchReasons({ fen: w, played: cand(w, 'f3e5', 50, ['d8g5', 'e5f7']), best: cand(w, 'f3d4', -20, ['e5d4']) });
  assert.ok(rw.some((r) => r.text === 'After 4.Nxe5 Qg5, your knight on e5 is attacked once and not defended.'), rw.map((r) => r.text).join(' | '));
  assert.ok(rw.every((r) => !/\d\.\.\.\S+ \d+\.\.\./.test(r.text) && !/\d\.\S+ \d+\.\.\./.test(r.text)));
  // Black's move then White's reply: "3...Nge7 4.Ng5".
  const b = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const rb = branchReasons({ fen: b, played: cand(b, 'g8e7', 50, ['f3g5', 'd7d5']), best: cand(b, 'g8f6', -20, ['d2d3', 'f8c5']) });
  assert.ok(rb.some((r) => r.text === 'After 3...Nge7 4.Ng5, your pawn on f7 is attacked twice and defended once.'), rb.map((r) => r.text).join(' | '));
  // "brings a knight into play" and "develops the knight to f6" are the same fact: said once.
  const rd = branchReasons({ fen: b, played: cand(b, 'd7d5', 50, ['c4d5', 'g8f6']), best: cand(b, 'g8f6', -20, ['d2d3', 'f8c5']) });
  assert.ok(rd.some((r) => /^3\.\.\.Nf6 brings a knight into play/.test(r.text)));
  assert.ok(!rd.some((r) => /develops the knight/.test(r.text)), rd.map((r) => r.text).join(' | '));
});

test('Pip on the weak move: one sentence, the reasons behind "Why?", the better line for "Show me"', () => {
  const games = [game('white', 'e4 e5 Nf3 Nf6 Bc4 Nxe4'), game('white', 'e4 e5 Nf3 Nf6 Bc4 Nc6'), game('white', 'e4 e5 Nf3 Nf6 Nc3 Nc6')];
  const fen = fensOf(games[0].ucis).fens[4];
  const branch = { ply: 4, fen, played: cand(fen, 'f1c4', 60), best: cand(fen, 'b1c3', -40, ['b8c6']), gap: 100, checked: 3 };
  assert.deepEqual(usualCount(games, games[0].ucis, 4), { reached: 3, played: 2 });
  const s = scriptOfBranch({ id: 'x', name: 'Petrov', games }, branch);
  assert.deepEqual(s.lines.map((l) => l.text), ['You usually play 3.Bc4 here. Better is 3.Nc3.']);
  assert.deepEqual(s.lines[0].marks, [{ from: 'f1', to: 'c4', color: 'red' }, { from: 'b1', to: 'c3', color: 'green' }]);
  assert.equal(s.deeper[0].text, 'In your games you played 3.Bc4 here in 2 of 3 games.');
  assert.match(s.deeper[1].text, /^The engine prefers 3\.Nc3/);
  assert.deepEqual(s.show, ['b1c3', 'b8c6']);
  const one = scriptOfBranch({ id: 'x', name: 'Petrov', games: games.slice(0, 1) }, branch);
  assert.equal(one.lines[0].text, 'In your game you played 3.Bc4 here. Better is 3.Nc3.', 'one game is not "usually"');
  assert.deepEqual([ownMoves(['a', 'b', 'c'], 'white'), ownMoves(['a', 'b', 'c'], 'black')], [2, 1]);
});

test('with real Stockfish: the same weak moves as the old My openings tab on the 24 test games', { skip: SKIP, timeout: 300000 }, async () => {
  const rep = buildRepertoire(gamesFromStored(storedGames()));
  const engine = new StockfishEngine({ createWorker: nodeWorker });
  await engine.ready;
  try {
    const found = [];
    for (const color of ['white', 'black']) {
      for (const f of rep[color].families) {
        const b = await checkUsualLine({ games: f.games_list, color, engine });
        found.push(b.ply === null ? [f.id, null] : [f.id, b.ply, b.played.san, b.best.san]);
      }
    }
    const order = (list) => [...list].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    assert.deepEqual(order(found), order(FOUND));
  } finally { engine.terminate(); }
});
