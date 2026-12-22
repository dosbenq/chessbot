// Plain words (#368, GF-14): every threshold at its edge, and everything the pages render from the sample
// games has no engine term in it. words-pages.test.mjs reads the running pages the same way.

import test from 'node:test';
import assert from 'node:assert/strict';

import { standing, changeWords, tookYou, chanceNote, turnedWorse, lostWin, sideWords, plainReason } from '../words.js';
import { BANNED } from './banned.mjs';
import { SAMPLE } from '../sample.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { diagnose } from '../../gaps/diagnose.js';
import { coachText, coachTopic } from '../../openings/coachwords.js';
import { prepareSteps, findRepairs } from '../../openings/repair.js';
import { buildRepertoire } from '../../openings/repertoire.js';
import { sampleGames } from '../../openings/sample.js';
import { explainSteps, candidate } from '../../analysis/explain.js';
import { branchReasons } from '../../analysis/myopenings.js';
import { Position } from '../../gaps/board.js';
import { courseSummary as middlegame } from '../../middlegame/summary.js';
import { courseSummary as openings } from '../../openings/summary.js';
import { COURSE_ACTIONS } from '../../plan/copy.js';
import { GAMES_SUB, BIGGEST, SAMPLE_NOTE } from '../../middlegame/copy.js';

const plain = (text) => assert.doesNotMatch(text, BANNED, text);

test('one word at every edge of the thresholds', () => {
  for (const [e, word] of [[1, 'winning'], [0.8, 'winning'], [0.7999, 'better'], [0.6, 'better'], [0.5999, 'level'], [0.4, 'level'],
    [0.3999, 'worse'], [0.2501, 'worse'], [0.25, 'losing'], [0, 'losing']]) assert.equal(standing(e), word, String(e));
});

test('what changed, between two words and within one', () => {
  assert.equal(changeWords(0.5, 0.2), 'From level to losing');
  assert.equal(changeWords(0.97, 0.81), 'Still winning, but less so');
  assert.equal(changeWords(0.79, 0.6), 'Still better, but less so');
  assert.equal(changeWords(0.59, 0.41), 'Still level, but less comfortable');
  assert.equal(changeWords(0.39, 0.26), 'Already worse, and now more so');
  assert.equal(changeWords(0.24, 0.02), 'Already losing, and now more so');
  assert.equal(changeWords(0.5, 0.5), 'Still level');
  assert.equal(tookYou(0.62, 0.4), 'took you from better to level');
  assert.equal(tookYou(0.97, 0.81), 'left you still winning, but less so');
  assert.equal(chanceNote(0.5, 0.12), 'Your chance to score went from 50% to 12%.');
});

test('the moves a gap counts as harm', () => {
  const r = (expected_before, expected_after) => ({ expected_before, expected_after });
  assert.ok(turnedWorse(r(0.4, 0.39)) && !turnedWorse(r(0.39, 0.1)) && !turnedWorse(r(0.9, 0.4)));
  assert.ok(lostWin(r(0.8, 0.79)) && !lostWin(r(0.79, 0.1)) && !lostWin(r(0.9, 0.8)));
});

test('an evaluation in words, from either side', () => {
  assert.equal(sideWords({ cp: 0, mate: null }), 'Level');
  assert.equal(sideWords({ cp: 120, mate: null }), 'White better');
  assert.equal(sideWords({ cp: -400, mate: null }), 'Black winning');
  assert.equal(sideWords({ cp: null, mate: -3 }), 'Mate in 3 for Black');
  assert.equal(sideWords({ winner: 'white' }), 'White has won');
});

test('stored reasons are put into words', () => {
  const record = { expected_before: 0.5, expected_after: 0.1 };
  const cases = [
    ['Na4 on move 7 cost 0.17 of the expected score (knight rim).', 'Na4 on move 7 took you from level to losing (knight rim).'],
    ['h3 cost 0.40 of the expected score; no gap was verified.', 'h3 took you from level to losing; no clear reason was found.'],
    ['Qg4 took the expected score from 0.97 (winning) to 0.69.', 'Qg4 took you from winning to better.'],
    ['a6 let a win slip: the quiet h6 kept it, and the score fell from 92 to 55 points.', 'a6 let a win slip: the quiet h6 kept it, and you went from winning to level.'],
    ['x trade into an ending that the engine scores as lost (45 points before, 10 points after).', 'x trade into an ending that the engine scores as lost (from level to losing).'],
    ['Nxd6 traded the knight. The engine plays Ne7+ instead; the trade cost 15 points.', 'Nxd6 traded the knight. The engine plays Ne7+ instead; the trade took you from level to losing.'],
    ['Kh1 cost 20 points; the board does not show one clear reason.', 'Kh1 took you from level to losing; the board does not show one clear reason.'],
    ["The line leaves 2 pawns of material lost; the engine's score shows no compensation (30 points of expected score lost).", 'The line leaves 2 pawns of material lost, with nothing to show for it.'],
    ['The attack won no material and the expected score fell by 20 points.', 'The attack won no material and took you from level to losing.'],
  ];
  for (const [from, to] of cases) assert.equal(plainReason(from, record), to);
});

test('every reason of the sample games, stored and freshly diagnosed, reads plainly', () => {
  const stored = SAMPLE.positions.map((p) => [p.gap.reason, p.record]);
  const replayed = SAMPLE_GAMES.flatMap((g) => g.moments.map((m) => [m.gap.reason, m.record]));
  const fresh = [...SAMPLE.positions, ...SAMPLE_GAMES.flatMap((g) => g.moments)].map((p) => [diagnose(p.record).reason, p.record]);
  for (const [reason, record] of [...stored, ...replayed, ...fresh]) plain(plainReason(reason, record));
});

test('the coach, the repair walk and the plan read plainly', () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const board = Position.fromFen(fen);
  const moves = [['g8f6', -30], ['f8c5', -20], ['d7d5', 260]].map(([uci, score]) => candidate(board, uci, { score, mate: null, pv: [] }));
  const steps = explainSteps({ fen, moves, depth: 18 }).map(coachTopic);
  for (const s of steps) {
    assert.equal(s.score, null);
    for (const p of s.paras) if (!p.mono) for (const t of [p.text, ...(p.items ?? []).map((i) => i.text ?? i)]) plain(t);
  }
  assert.equal(coachText('Still looking deeper: depth 16 so far, and the numbers may change.'), 'Still thinking, so this may change.');
  const branch = branchReasons({ fen, played: { uci: 'd7d5', san: 'd5', pv: ['d7d5'], score: { cp: 260, mate: null } }, best: { uci: 'g8f6', san: 'Nf6', pv: ['g8f6'], score: { cp: -30, mate: null } } });
  const said = coachText(branch[0].text);
  assert.equal(said, 'The engine prefers 3...Nf6. With 3...Nf6 you are level; after your 3...d5 you are losing.');
  for (const b of branch) plain(coachText(b.text));

  const rep = buildRepertoire(sampleGames());
  const spots = findRepairs(rep);
  assert.ok(spots.length);
  for (const spot of spots) {
    const family = rep[spot.color].families.find((f) => f.id === spot.id);
    for (const step of prepareSteps(spot, family, { best: spot.best, line: [spot.best], bestPawns: 0.6, playedPawns: -3.5 })) plain(step.say);
  }
  for (const summary of [middlegame(null), openings(null)]) {
    plain(summary.headline);
    for (const s of summary.steps) plain(`${s.title}. ${s.why}`);
  }
  for (const t of [...Object.values(COURSE_ACTIONS), GAMES_SUB, BIGGEST, SAMPLE_NOTE]) plain(t);
});
