import test from 'node:test';
import assert from 'node:assert/strict';
import { makeNamer, familyOf, variationOf, slug, defaultNamer } from '../names.js';
import { scoreOf, fromStoredGame, buildRepertoire, usualLine, troubleSpot, firstTrouble, pawnsOf, leaveEval, tally, findOpening, gamesFromStored } from '../repertoire.js';
import { courseSummary, chooseOpenings } from '../summary.js';
import { sampleGames } from '../sample.js';
import { bestLine, explainMove } from '../lines.js';

const PGN = (moves, result) => `[White "me"]\n[Black "them"]\n[Result "${result}"]\n\n${moves} ${result}`;
const stored = (index, color, moves, result, records = []) => ({ index, color, headers: { Result: result }, pgn: PGN(moves, result), records });
const rec = (ply, over = {}) => ({ ply, move_number: Math.floor(ply / 2) + 1, color: ply % 2 ? 'black' : 'white', fen: `fen${ply} w - - 0 1`, move: 'a2a3', best: 'a2a4', san: 'a3', best_line: [], reply_line: [], drop: 0, expected_before: 0.5, expected_after: 0.5, severity: null, ...over });

test('names: longest named prefix, family and variation, ids', () => {
  const hit = defaultNamer.lookup('e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5'.split(' '));
  assert.equal(hit.eco, 'B90');
  assert.equal(familyOf(hit.name), 'Sicilian Defense');
  assert.match(variationOf(hit.name), /^Najdorf Variation/);
  assert.equal(defaultNamer.lookup(['e4']).plies, 1);
  assert.equal(defaultNamer.lookup([]), null);
  assert.equal(slug("King's Pawn Game"), 'kings-pawn-game');
  assert.equal(variationOf('Italian Game'), '');
  const small = makeNamer([['A00', 'X', 'e4'], ['A01', 'X: Y', 'e4 e5']]);
  assert.equal(small.lookup(['e4', 'e5', 'Nf3']).eco, 'A01');
  assert.equal(small.lookup(['d4']), null);
});

test('data holds names only: no move is a value, nothing but ECO, name, key', async () => {
  const { OPENINGS } = await import('../../../data/openings/names.js');
  assert.ok(OPENINGS.length > 3000);
  for (const row of OPENINGS) {
    assert.equal(row.length, 3);
    assert.match(row[0], /^[A-E]\d\d$/);
    assert.equal(typeof row[1], 'string');
    assert.match(row[2], /^[A-Za-z0-9=+#\- O]+$/);
  }
});

test('scoreOf and stored games', () => {
  assert.equal(scoreOf('1-0', 'white'), 1);
  assert.equal(scoreOf('1-0', 'black'), 0);
  assert.equal(scoreOf('1/2-1/2', 'black'), 0.5);
  assert.equal(scoreOf('*', 'white'), null);
  const g = fromStoredGame(stored(3, 'black', '1. e4 e5 2. Nf3 Nc6', '0-1'));
  assert.deepEqual(g.sans, ['e4', 'e5', 'Nf3', 'Nc6']);
  assert.deepEqual(g.ucis, ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
  assert.equal(g.score, 1);
  assert.equal(fromStoredGame({ index: 0, color: 'white', pgn: '' }), null);
  assert.equal(fromStoredGame({ index: 0, color: 'white', pgn: 'not a game ((' }), null);
});

const SICILIAN = '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6';
const ITALIAN = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5';

function results(list) {
  return { games: list };
}

test('repertoire: counts, score, most played and costliest, per colour', () => {
  const games = gamesFromStored(results([
    stored(0, 'white', SICILIAN, '0-1'), stored(1, 'white', SICILIAN, '0-1'), stored(2, 'white', SICILIAN, '1-0'),
    stored(3, 'white', ITALIAN, '1-0'), stored(4, 'white', ITALIAN, '1-0'), stored(5, 'white', ITALIAN, '1-0'), stored(6, 'white', ITALIAN, '1/2-1/2'),
    stored(7, 'black', SICILIAN, '1-0'),
  ]));
  const rep = buildRepertoire(games);
  assert.equal(rep.white.games, 7);
  assert.equal(rep.black.games, 1);
  const [first, second] = rep.white.families;
  assert.equal(first.name, 'Italian Game');
  assert.equal(first.games, 4);
  assert.deepEqual([first.wins, first.draws, first.losses], [3, 1, 0]);
  assert.ok(first.mostPlayed && !first.costliest);
  assert.equal(second.name, 'Sicilian Defense');
  assert.ok(second.costliest && !second.mostPlayed);
  assert.equal(second.cost, 0.5); // 3 games, 1 point: half a point under even is 3*0.5-1
  assert.equal(second.variations[0].name.startsWith('Najdorf'), true);
  assert.equal(rep.black.families[0].costliest, false); // one game is too few to call costly
  assert.equal(findOpening(rep, second.variations[0].id).id, second.variations[0].id);
  assert.equal(findOpening(rep, 'nope'), null);
});

test('an unknown line goes to Other openings and games without a result are not scored', () => {
  const games = gamesFromStored(results([stored(0, 'white', '1. a3 a6', '*')]));
  const rep = buildRepertoire(games);
  assert.equal(rep.white.families.length, 1);
  assert.equal(rep.white.families[0].scored, 0);
  assert.equal(rep.white.families[0].score, null);
  assert.equal(rep.white.families[0].cost, 0);
});

test('leave evaluation averages the last stored record inside the line, and says how many games', () => {
  const g = (records) => ({ left: 6, records });
  const e = leaveEval([g([rec(0, { expected_after: 0.6 }), rec(4, { expected_after: 0.7 })]), g([rec(2, { expected_after: 0.5 })]), g([]), g([rec(8, { expected_after: 0.9 })])]);
  assert.equal(e.from, 2);
  assert.equal(e.pawns, pawnsOf(0.6));
  assert.equal(leaveEval([g([])]).pawns, null);
  assert.equal(pawnsOf(0.5), 0);
  assert.ok(pawnsOf(0.64) > 0.9 && pawnsOf(0.64) < 1.2);
  assert.ok(pawnsOf(0.36) < 0);
});

test('usual line follows the move most games made, and stops when games stop agreeing', () => {
  const g = (...u) => ({ ucis: u });
  assert.deepEqual(usualLine([g('e2e4', 'e7e5', 'g1f3'), g('e2e4', 'e7e5', 'f1c4'), g('e2e4', 'c7c5')]), ['e2e4', 'e7e5']);
  assert.deepEqual(usualLine([g('e2e4', 'e7e5', 'g1f3')]), ['e2e4', 'e7e5', 'g1f3']);
  assert.deepEqual(usualLine([g('d2d4'), g('e2e4')]), []);
  assert.deepEqual(usualLine([]), []);
  assert.deepEqual(usualLine([g('a', 'b', 'c', 'd')], 2), ['a', 'b']);
});

test('trouble spot: first flagged move before move 15, else a big drop; the most common position wins', () => {
  assert.equal(firstTrouble({ records: [rec(30, { severity: 'mistake', drop: 0.2 })] }), null); // after move 14
  assert.equal(firstTrouble({ records: [rec(2, { drop: 0.11 }), rec(4, { severity: 'blunder', drop: 0.4 })] }).ply, 4); // flagged beats a drop
  assert.equal(firstTrouble({ records: [rec(2, { drop: 0.11 })] }).ply, 2);
  assert.equal(firstTrouble({ records: [rec(2, { drop: 0.05 })] }), null);
  assert.equal(firstTrouble({ records: [rec(2, { drop: 0.12, move: 'a2a4', best: 'a2a4' })] }), null); // played the engine's move
  const a = { records: [rec(6, { severity: 'mistake', drop: 0.2 })] };
  const b = { records: [rec(6, { severity: 'blunder', drop: 0.4 })] };
  const c = { records: [rec(8, { severity: 'blunder', drop: 0.9 })] };
  const spot = troubleSpot([a, b, c, { records: [] }]);
  assert.equal(spot.count, 2);
  assert.equal(spot.total, 4);
  assert.equal(spot.record.drop, 0.4);
  assert.equal(troubleSpot([{ records: [] }]), null);
});

test('summary: contract shape, 3 to 5 openings, most urgent first, links into the page', () => {
  const games = [];
  const names = [SICILIAN, ITALIAN, '1. d4 d5 2. c4 e6', '1. e4 e6 2. d4 d5', '1. c4 e5', '1. Nf3 d5 2. g3', '1. b3 e5'];
  names.forEach((m, i) => { for (let k = 0; k < 3; k += 1) games.push(stored(i * 3 + k, 'white', m, k === 0 && i < 3 ? '1-0' : '0-1')); });
  const s = courseSummary({ games });
  assert.equal(s.stage, 'openings');
  assert.equal(typeof s.title, 'string');
  assert.equal(typeof s.headline, 'string');
  assert.ok(s.steps.length >= 3 && s.steps.length <= 5);
  s.steps.forEach((st, i) => {
    assert.deepEqual(Object.keys(st).sort(), ['href', 'id', 'minutes', 'priority', 'title', 'why']);
    assert.equal(st.priority, i + 1);
    assert.equal(st.href, `openings.html#${st.id}`);
    assert.ok(st.minutes > 0);
  });
  assert.match(s.headline, /costs you the most points/);
  assert.ok(!/Sample/.test(s.headline));
});

test('summary: null and unreadable results give the sample, with a note in the headline', () => {
  for (const r of [null, {}, { games: [] }, { games: [{ pgn: 'garbage', index: 0, color: 'white' }] }]) {
    const s = courseSummary(r);
    assert.match(s.headline, /^Sample games/);
    assert.ok(s.steps.length >= 3);
  }
});

test('summary: why states counts and the first flagged move only', () => {
  const r = { games: [0, 1, 2].map((i) => stored(i, 'white', SICILIAN, '0-1', [rec(8, { severity: 'mistake', drop: 0.2, san: 'Nc3' })])) };
  const s = courseSummary(r);
  assert.equal(s.steps[0].why, '3 games (3 lost). 3 of 3 games first went wrong at move 5, Nc3.');
});

test('sample games build a tree', () => {
  const rep = buildRepertoire(sampleGames());
  assert.ok(rep.white.families.length >= 3 && rep.black.families.length >= 2);
  assert.ok(chooseOpenings(rep).length >= 3);
});

// ----------------------------------------------------------------- engine side, with a fake engine

const fake = (script) => ({ analyse: async ({ fen }) => script[fen.split(' ').slice(0, 2).join(' ')] || { bestmove: '0000', score: 0, mate: null, pv: [], nodes: 0 } });
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('bestLine asks for every move and spells a legal line', async () => {
  const asked = [];
  const engine = { analyse: async ({ fen, nodes }) => {
    asked.push(nodes);
    const next = { 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w': 'e2e4', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b': 'e7e5' }[fen.split(' ').slice(0, 2).join(' ')];
    return next ? { bestmove: next, score: 20, mate: null, pv: [next], nodes } : { bestmove: '0000', score: 0, mate: null, pv: [], nodes: 0 };
  } };
  const r = await bestLine(engine, START, { nodes: 777, plies: 3 });
  assert.deepEqual(r.line, ['e2e4', 'e7e5']);
  assert.equal(r.best, 'e2e4');
  assert.ok(asked.every((n) => n === 777)); // node limits only
  assert.equal(await bestLine(fake({}), START), null);
});

test('explainMove: null for the engine move, otherwise a sentence from the facts', async () => {
  // 1.f3 e5 2.g4 allows Qh4 mate.
  const afterG4 = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq g3 0 2';
  const engine = fake({
    'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b': { bestmove: 'e7e5', score: 0, mate: null, pv: ['e7e5'], nodes: 1 },
    'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w': { bestmove: 'e2e4', score: 0, mate: null, pv: ['e2e4'], nodes: 1 },
    [afterG4.split(' ').slice(0, 2).join(' ')]: { bestmove: 'd8h4', score: 0, mate: 1, pv: ['d8h4'], nodes: 1 },
  });
  const w = 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2';
  engine.analyse = ((orig) => async (req) => (req.fen.startsWith('rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w') ? { bestmove: 'e2e4', score: 30, mate: null, pv: ['e2e4'], nodes: 1 } : orig(req)))(engine.analyse);
  assert.equal(await explainMove(engine, { fen: w, played: 'e2e4', san: 'e4', ply: 2, moveNumber: 2 }), null);
  const r = await explainMove(engine, { fen: w, played: 'g2g4', san: 'g4', ply: 2, moveNumber: 2 });
  assert.equal(r.best, 'e2e4');
  assert.equal(typeof r.reason, 'string');
  assert.ok(r.reason.length > 10);
  assert.match(r.reason, /mate|mated|checkmate|g4/i);
  assert.ok(r.drop > 0.5);
  assert.equal(r.weak, false);
});

test('explainMove: a move the search barely penalises gets no forced reason', async () => {
  const w = 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2';
  const engine = { analyse: async ({ fen }) => (fen.includes(' w ')
    ? { bestmove: 'e2e4', score: 30, mate: null, pv: ['e2e4'], nodes: 1 }
    : { bestmove: 'g8f6', score: -30, mate: null, pv: ['g8f6'], nodes: 1 }) };
  const r = await explainMove(engine, { fen: w, played: 'd2d4', san: 'd4', ply: 2, moveNumber: 2 });
  assert.equal(r.reason, null);
  assert.equal(r.weak, true);
  assert.equal(r.best, 'e2e4');
  assert.ok(r.drop < 0.15);
});

import { createPractise } from '../practise.js';

test('practise: the player finds their moves, the other side is played for them', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const p = createPractise({ fen: start, line: ['e2e4', 'e7e5', 'g1f3'], color: 'white' });
  assert.equal(p.total, 2);
  assert.ok(p.isMine);
  assert.deepEqual(p.submit('d2d4'), { ok: false, step: p.pending });
  assert.equal(p.index, 0);
  assert.equal(p.hint().level, 1);
  assert.match(p.hint().text, /Move it to e4/);
  assert.equal(p.submit('e2e4').ok, true);
  assert.ok(!p.isMine);
  assert.equal(p.submit('e7e5').ok, false); // not the player's move
  assert.equal(p.reply().san, 'e5');
  assert.equal(p.submit('g1f3').ok, true);
  assert.ok(p.done);
  assert.equal(p.found, 2);
  p.restart();
  assert.equal(p.index, 0);
});

test('practise as black starts with the opponent and stops at an illegal move', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const p = createPractise({ fen: start, line: ['e2e4', 'e7e5', 'e1e5'], color: 'black' });
  assert.ok(!p.isMine);
  assert.equal(p.reply().san, 'e4');
  assert.equal(p.steps.length, 2); // the illegal third move is dropped
  assert.match(p.hint().text, /pawn on e7/);
});
