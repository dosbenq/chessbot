import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../vendor/chess.js/chess.js';
import { buildRepertoire, gamesFromStored } from '../repertoire.js';
import { ACCEPT_CP, isAsGood, loss } from '../repair.js';
import { plainReason } from '../repair-engine.js';
import { findRepairs, spotFor, pathTo, acceptableMoves, walkOf, deviations, prepareSteps, pathText, isLeak, fenKey, sameMove } from '../repair.js';
import { lookAt, analyseSpot, judgeMove, lineLabels, povText } from '../repair-engine.js';
import { sampleGames } from '../sample.js';

// A stored game from SAN moves; ``leaks`` maps a ply to the move the engine would rather have seen.
function game(index, color, moves, result, leaks = {}) {
  const chess = new Chess();
  const records = [];
  moves.split(' ').forEach((san, ply) => {
    const fen = chess.fen();
    const m = chess.move(san);
    const uci = m.from + m.to + (m.promotion || '');
    const mine = (ply % 2 === 0) === (color === 'white');
    if (!mine) return;
    const bad = ply in leaks;
    records.push({
      ply, move_number: Math.floor(ply / 2) + 1, color, fen, move: uci, san, best: bad ? leaks[ply] : uci, best_line: [], reply_line: [],
      expected_before: 0.55, expected_after: bad ? 0.38 : 0.55, drop: bad ? 0.17 : 0, severity: bad ? 'mistake' : null,
    });
  });
  return { index, color, headers: { Result: result }, pgn: `[Result "${result}"]\n\n${moves} ${result}`, records };
}

const SICILIAN = 'e4 c5 Nf3 d6 Bb5+ Bd7 Bxd7+ Qxd7 c4 Nf6';
const GAMES = [
  game(0, 'white', SICILIAN, '0-1', { 8: 'b1c3' }),
  game(1, 'white', SICILIAN, '0-1', { 8: 'b1c3' }),
  game(2, 'white', 'e4 c5 Nf3 e6 Bb5 Nc6 O-O Nge7 Re1 a6', '0-1', { 6: 'd2d4' }),
  game(3, 'white', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', '1-0'),
  game(4, 'white', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6', '1-0'),
  game(5, 'white', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6', '1-0', { 8: 'b2b4' }),
];
const rep = () => buildRepertoire(gamesFromStored({ games: GAMES }));

test('the repair position is where games repeat the same leak; one spot per opening', () => {
  const spots = findRepairs(rep());
  assert.equal(spots.length, 1, 'the Italian leaked once only, and the Sicilian games differ at ply 6 and 8');
  const s = spots[0];
  assert.equal(s.openingName, 'Sicilian Defense');
  assert.equal(s.color, 'white');
  assert.equal(s.ply, 8);
  assert.equal(s.count, 2);
  assert.ok(s.repeated);
  assert.equal(s.played, 'c2c4');
  assert.equal(s.best, 'b1c3');
  assert.equal(s.bestSan, 'Nc3');
  assert.equal(s.playedSan, 'c4');
  assert.deepEqual(s.path, ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'f1b5', 'c8d7', 'b5d7', 'd8d7']);
  assert.equal(s.key, `white|${fenKey(s.fen)}`);
  assert.equal(s.games, 4);
  assert.equal(s.saved.bestPawns, 0.3); // expected 0.55
  assert.equal(s.saved.playedPawns, -0.9); // expected 0.38
  assert.equal(new Chess(s.fen).turn(), 'w');
});

test('a single leak is used only when nothing repeats, and the family must be played often enough', () => {
  const spots = findRepairs(rep(), { minGames: 2 });
  assert.deepEqual(spots.map((x) => [x.openingName, x.repeated]), [['Sicilian Defense', true], ['Italian Game', false]]);
  assert.equal(findRepairs(rep(), { minGames: 5 }).length, 0);
  assert.equal(spotFor(spots, 'white-italian-game').openingName, 'Italian Game');
  assert.equal(spotFor(spots, 'white-sicilian-defense--najdorf-variation').openingName, 'Sicilian Defense');
  assert.equal(spotFor(spots, 'black-sicilian-defense'), null);
  assert.equal(spotFor(spots, ''), null);
});

test('the earliest repeated ply wins, small drops and engine-approved moves are not leaks', () => {
  const g = (i, leaks) => game(i, 'white', SICILIAN, '1-0', leaks);
  const spots = findRepairs(buildRepertoire(gamesFromStored({ games: [g(0, { 4: 'b5a4', 8: 'b1c3' }), g(1, { 4: 'b5a4', 8: 'b1c3' }), g(2, { 8: 'b1c3' })] })));
  assert.equal(spots[0].ply, 4);
  assert.equal(spots[0].count, 2);
  assert.equal(isLeak({ fen: 'f', move: 'a', best: 'a', drop: 0.5, severity: 'blunder' }), false);
  assert.equal(isLeak({ fen: 'f', move: 'a', best: 'b', drop: 0.02, severity: null }), false);
  assert.equal(isLeak({ fen: 'f', move: 'a', best: 'b', drop: 0.1, severity: null }), true);
  assert.equal(isLeak(null), false);
});

test('pathTo follows the most common move of the games that reached the position', () => {
  const games = [{ ucis: ['e2e4', 'e7e5', 'g1f3'] }, { ucis: ['e2e4', 'e7e5', 'g1f3'] }, { ucis: ['e2e4', 'c7c5', 'g1f3'] }, { ucis: ['d2d4'] }];
  assert.deepEqual(pathTo(games, 3), ['e2e4', 'e7e5', 'g1f3']);
  assert.deepEqual(pathTo(games, 1), ['e2e4']);
  assert.deepEqual(pathTo([], 2), []);
});

test('acceptable moves: the best and near-equal lines, never the usual bad move', () => {
  const lines = [{ uci: 'b1c3', score: 40, mate: null }, { uci: 'd2d4', score: 30, mate: null }, { uci: 'c2c4', score: 20, mate: null }];
  assert.deepEqual(acceptableMoves(lines, { played: 'c2c4' }), ['b1c3', 'd2d4']);
  assert.deepEqual(acceptableMoves(lines, { played: 'c2c4', tolerance: 5 }), ['b1c3']);
  assert.deepEqual(acceptableMoves(lines, { played: 'b1c3' }), ['b1c3', 'd2d4', 'c2c4'], 'the usual move is accepted when it is the best');
  assert.deepEqual(acceptableMoves([{ uci: 'a', score: null, mate: 3 }, { uci: 'b', score: null, mate: 5 }, { uci: 'c', score: 900, mate: null }]), ['a', 'b']);
  assert.deepEqual(acceptableMoves([]), []);
  assert.ok(sameMove('e7e8q', 'e7e8') && sameMove('e2e4', 'e2e4') && !sameMove('e2e4', 'e2e3'));
});

test('the drill walks the path with the player on their own side', () => {
  const [s] = findRepairs(rep());
  const walk = walkOf(s);
  assert.equal(walk.length, 8);
  assert.deepEqual(walk.map((x) => x.mine), [true, false, true, false, true, false, true, false]);
  assert.equal(walk.at(-1).fen.split(' ')[0], s.fen.split(' ')[0]);
  assert.equal(pathText(s), '1.e4 c5 2.Nf3 d6 3.Bb5+ Bd7 4.Bxd7+ Qxd7');
});

test('deviations: what the other side played instead, counted in the games, with your answer', () => {
  const [s] = findRepairs(rep());
  const family = rep().white.families.find((f) => f.name === 'Sicilian Defense');
  const d = deviations(s, family);
  // Game 2 went 3...e6 where the path has 3...d6; game 3 went 4.d4 d6 5.d4 (a white move: not a deviation of the other side).
  assert.ok(d.length >= 1);
  const e6 = d.find((x) => x.san === 'e6');
  assert.equal(e6.count, 1);
  assert.equal(e6.pathSan, 'd6');
  assert.equal(e6.answer.san, 'Bb5');
  assert.equal(e6.ply, 3);
  assert.equal(deviations(s, family, 0).length, 0);
});

test('prepare steps use only known facts, and say less without the engine', () => {
  const [s] = findRepairs(rep());
  const family = rep().white.families.find((f) => f.name === 'Sicilian Defense');
  const bare = prepareSteps(s, family);
  assert.deepEqual(bare.map((x) => x.kind).slice(0, 3), ['line', 'leak', 'fix']);
  assert.equal(bare.at(-1).kind, 'end');
  assert.match(bare[1].say, /you usually play c4, in 2 of your games/);
  assert.match(bare[1].say, /It leaves you worse\./);
  assert.match(bare[2].say, /Play Nc3 instead/);
  assert.equal(bare[1].arrows[0].color, 'red');
  assert.equal(bare[2].arrows[0].color, 'green');
  const full = prepareSteps(s, family, { best: 'b1c3', line: ['b1c3', 'g8f6', 'e1g1', 'g7g6', 'd2d4'], reason: 'It develops a piece.', bestPawns: 0.4, playedPawns: -0.3 });
  assert.match(full[1].say, /It develops a piece\./);
  assert.match(full[2].say, /That keeps you level, more comfortably\./);
  assert.equal(full.filter((x) => x.kind === 'engine').length, 4);
  for (const step of full) new Chess(step.fen); // every step is a real position
});

test('sample games give no repair position unless a family repeats a leak (and never throw)', () => {
  const spots = findRepairs(buildRepertoire(sampleGames()));
  for (const s of spots) {
    assert.ok(s.path.length === s.ply);
    assert.ok(new Chess(s.fen));
  }
});

// -------------------------------------------------------------- engine side, with a stand-in engine

function fakeEngine(table) {
  const calls = [];
  return {
    calls,
    async analyse({ fen, nodes, multipv }) {
      calls.push({ fen, nodes, multipv });
      const t = table(fen);
      return { bestmove: t[0].pv[0], score: t[0].score, mate: t[0].mate ?? null, pv: t[0].pv, lines: t.slice(0, multipv).map((l, i) => ({ multipv: i + 1, mate: null, ...l })) };
    },
  };
}

test('lookAt gives White-side scores; a finished game needs no search', async () => {
  const eng = fakeEngine(() => [{ pv: ['e7e5', 'g1f3'], score: 30 }, { pv: ['c7c5'], score: 10 }]);
  const black = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const r = await lookAt(eng, black, { nodes: 1000, multipv: 2 });
  assert.equal(r.lines.length, 2);
  assert.equal(r.white.cp, -30);
  assert.equal(r.lines[1].white.cp, -10);
  assert.equal(eng.calls[0].multipv, 2);
  const mated = await lookAt(eng, 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', {});
  assert.equal(mated.lines.length, 0);
  assert.equal(mated.over.winner, 'black');
  assert.equal(eng.calls.length, 1);
});

test('analyseSpot scores the usual move and lists the moves that count', async () => {
  const [s] = findRepairs(rep());
  const eng = fakeEngine((fen) => (fen === s.fen
    ? [{ pv: ['b1c3', 'g8f6', 'e1g1'], score: 60 }, { pv: ['d2d4', 'c5d4'], score: 50 }, { pv: ['a2a3'], score: 5 }]
    : [{ pv: ['g8f6'], score: 40 }]));
  const r = await analyseSpot(eng, s);
  assert.equal(r.state, 'ready');
  assert.equal(r.best, 'b1c3');
  assert.deepEqual(r.accept, ['b1c3', 'd2d4']);
  assert.equal(r.same, false);
  assert.deepEqual(r.bestScore, { cp: 60, mate: null });
  assert.deepEqual(r.playedScore, { cp: -40, mate: null }, 'the usual move is searched after it is made, and negated for the player');
  assert.equal(povText(-40, null), '\u22120.4');
  assert.equal(povText(0, null), '0.0');
  assert.equal(povText(null, 3), 'mate in 3');
  assert.equal(povText(null, -2), 'mated in 2');
});

test('lineLabels numbers a line from the position', () => {
  const l = lineLabels('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', ['e7e5', 'g1f3', 'b8c6']);
  assert.deepEqual(l.map((x) => x.label), ['1...e5', '2.Nf3', 'Nc6']);
});

test('a sound move a little behind the best is accepted; a real mistake and a lost mate are not', () => {
  assert.equal(ACCEPT_CP, 50);
  assert.ok(isAsGood({ score: 40, mate: null }, { score: 10, mate: null }), 'O-O at +0.1 against c3 at +0.4');
  assert.ok(isAsGood({ score: 40, mate: null }, { score: -5, mate: null }));
  assert.ok(!isAsGood({ score: 40, mate: null }, { score: -350, mate: null }), 'Bxf7+ at -3.5 is a miss');
  assert.ok(isAsGood({ score: null, mate: 3 }, { score: null, mate: 7 }));
  assert.ok(!isAsGood({ score: null, mate: 3 }, { score: 900, mate: null }));
  assert.equal(loss({ score: 10, mate: null }, { score: 40, mate: null }), 0);
  assert.equal(loss({ score: 40 }, { cp: -10 }), 50);
});

test('the gap finder wording about expected score becomes plain words', () => {
  assert.equal(plainReason('Nxe4 on move 4 cost 0.18 of the expected score.'), 'Nxe4 on move 4 made your position worse.');
  assert.equal(plainReason('Qh5 took the expected score from 0.62 (winning) to 0.40.'), 'Qh5 took you from better to level.');
  assert.equal(plainReason(null), null);
  assert.equal(plainReason('The bishop was left en prise.'), 'The bishop was left en prise.');
});

test('judgeMove: a move outside the top lines is searched on its own', async () => {
  const [s] = findRepairs(rep());
  const mk = (after) => fakeEngine((fen) => (fen === s.fen ? [{ pv: ['b1c3'], score: 60 }, { pv: ['d2d4'], score: 55 }] : [{ pv: ['g8f6'], score: after }]));
  const a = await analyseSpot(mk(40), s);
  const sound = new Chess(s.fen).moves({ verbose: true }).find((m) => m.san === 'a3');
  const uci = sound.from + sound.to;
  // after the move the other side is at +30 for itself: -30 for the player, 90 behind: a miss
  assert.equal((await judgeMove(mk(30), s, a, uci)).ok, false);
  // the other side at -20 for itself: +20 for the player, 40 behind: sound
  const j = await judgeMove(mk(-20), s, a, uci);
  assert.deepEqual([j.ok, j.also], [true, true]);
  assert.deepEqual(await judgeMove(mk(-20), s, a, 'b1c3'), { ok: true, also: false });
  assert.equal((await judgeMove(mk(-200), s, a, s.played)).ok, false, 'the usual move never counts');
});

test('the line and reason begin with the multipv best move', async () => {
  const [s] = findRepairs(rep());
  const r = await analyseSpot(fakeEngine((fen) => (fen === s.fen ? [{ pv: ['b1c3', 'g8f6'], score: 60 }] : [{ pv: ['g8f6'], score: 40 }])), s);
  assert.equal(r.line[0], r.best);
});
