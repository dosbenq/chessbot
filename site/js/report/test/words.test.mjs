// Plain words (#368, GF-14): every threshold at its edge, and everything the pages render from the sample
// games has no engine term in it. words-pages.test.mjs reads the running pages the same way.

import test from 'node:test';
import assert from 'node:assert/strict';

import { standing, capital, changeWords, tookYou, chanceNote, turnedWorse, lostWin, chanceOf, sideWords, plainReason, compareMoves } from '../words.js';
import { parseEval } from '../../openings/coachwords.js';
import { evalText } from '../../analysis/depth.js';
import { scoreWords } from '../../analysis/helpers.js';
import { scriptOf } from '../../analysis/scripts.js';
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
    [0.3999, 'worse'], [0.25, 'worse'], [0.2001, 'worse'], [0.2, 'losing'], [0, 'losing']]) assert.equal(standing(e), word, String(e));
});

test('what changed, between two words and within one', () => {
  assert.equal(changeWords(0.5, 0.2), 'From level to losing');
  assert.equal(changeWords(0.97, 0.81), 'Still winning, but less so');
  assert.equal(changeWords(0.79, 0.6), 'Still better, but less so');
  assert.equal(changeWords(0.59, 0.41), 'Still level, but less comfortable');
  assert.equal(changeWords(0.39, 0.26), 'Already worse, now worse still');
  assert.equal(changeWords(0.19, 0.02), 'Already losing, now more so');
  assert.equal(changeWords(0.9, 0.7), 'From winning to only better');
  assert.equal(tookYou(0.9, 0.7), 'took you from winning to only better');
  assert.equal(tookYou(0.39, 0.26), 'made a worse position worse still');
  assert.equal(tookYou(0.19, 0.02), 'made a losing position worse');
  assert.equal(tookYou(0.1, 0.1), 'left you still losing');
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
    ['Qg4 took the expected score from 0.97 (winning) to 0.69.', 'Qg4 took you from level to losing.'],
    ['a6 let a win slip: the quiet h6 kept it, and the score fell from 92 to 55 points.', 'a6 let a win slip: the quiet h6 kept it, and you went from level to losing.'],
    ['x trade into an ending that the engine scores as lost (45 points before, 23 points after).', 'x trade into an ending that the engine scores as lost.'],
    ['Nxd6 traded the knight. The engine plays Ne7+ instead; the trade cost 15 points.', 'Nxd6 traded the knight. The engine plays Ne7+ instead; the trade took you from level to losing.'],
    ['Kh1 cost 20 points; the board does not show one clear reason.', 'Kh1 took you from level to losing; the board does not show one clear reason.'],
    ["The line leaves 2 pawns of material lost; the engine's score shows no compensation (30 points of expected score lost).", 'The line leaves 2 pawns of material lost, with nothing to show for it.'],
    ['The attack won no material and the expected score fell by 20 points.', 'The attack won no material and took you from level to losing.'],
  ];
  for (const [from, to] of cases) assert.equal(plainReason(from, record), to);
  // The record wins over the rounded number in the sentence (0.596 is written "0.60"); without one the sentence does.
  const edge = { expected_before: 0.92, expected_after: 0.596 };
  assert.equal(plainReason('Qg4 took the expected score from 0.92 (winning) to 0.60.', edge), 'Qg4 took you from winning to level.');
  assert.equal(plainReason('Qg4 took the expected score from 0.97 (winning) to 0.69.'), 'Qg4 took you from winning to only better.');
  assert.equal(plainReason('the score fell from 92 to 70 points'), 'you went from winning to only better');
  const lost = { expected_before: 0.19, expected_after: 0.02 };
  assert.equal(plainReason('Nd1 cost 0.17 of the expected score.', lost), 'Nd1 made a losing position worse.');
  assert.equal(plainReason('it kept it, and the score fell from 19 to 2 points', lost), 'it kept it, and your losing position got worse');
});

const MIRROR = { winning: 'losing', better: 'worse', level: 'level', worse: 'better', losing: 'winning' };

test('for every centipawn, one side\u2019s word mirrors the other\u2019s, and matches the bar and the chips', () => {
  for (let cp = -1000; cp <= 1000; cp += 1) {
    const white = standing(chanceOf({ cp }));
    const black = standing(chanceOf({ cp: -cp }));
    assert.equal(black, MIRROR[white], `${cp}: White ${white}, Black ${black}`);
    // A side is named for the one ahead; said of the other side, it is the mirror word.
    const named = white === 'level' ? 'Level' : chanceOf({ cp }) > 0.5 ? `White ${white}` : `Black ${black}`;
    assert.equal(sideWords({ cp, mate: null }), named, String(cp));
  }
});

test('the coach\u2019s clause about a move says what its reply chip says', () => {
  const scores = [{ cp: null, mate: 3 }, { cp: null, mate: -2 }, { winner: 'white' }, { winner: 'black' }];
  for (let cp = -1000; cp <= 1000; cp += 1) scores.push({ cp, mate: null });
  for (const score of scores) {
    const token = evalText(score);
    const chip = score.winner ? null : sideWords(parseEval(token));
    const words = scoreWords(score).replace(/\.$/, '');
    const said = coachText(`After it the engine rates the position ${token}: ${words === 'Level' ? 'the position is level' : words}.`);
    let want;
    if (score.winner) want = `After it, ${capital(score.winner)} has won.`;
    else if (chip.startsWith('Mate')) want = `After it, ${chip.split(' ').at(-1)} has a forced mate in ${Math.abs(score.mate)}.`;
    else want = chip === 'Level' ? 'After it, the position is level.' : `After it, ${chip.replace(' ', ' is ')}.`;
    assert.equal(said, want, token);
  }
  assert.equal(coachText('The engine rates the position +0.5 at depth 18: White is slightly better.'), 'The position is level.');
  assert.equal(coachText('Black to move. The engine rates the position -3.0: Black is clearly better. Next.'), 'Black to move. Black is winning. Next.');
});

test('the engine\u2019s first choice is said once', () => {
  const step = (lead) => scriptOf({ key: 'e2e4', kind: 'reply', title: '1.e4', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', marks: [],
    paras: [{ text: lead }, { label: 'The good', text: 'The engine rates it highest of the moves it looked at.' }] });
  const all = (s) => [...s.lines, ...s.deeper].map((l) => l.text);
  assert.deepEqual(all(coachTopic(step('1.e4 is the engine\u2019s choice here.'))).at(-1), 'It is the engine\u2019s first choice.');
  assert.deepEqual(all(coachTopic(step("1.e4 is the engine's first choice."))), ["1.e4 is the engine's first choice."]);
});

test('two moves compared, when their words would not tell them apart', () => {
  const c = (cp) => chanceOf({ cp });
  const compare = (played, best, more) => compareMoves({ played, best, ...more }, 'Nf6');
  assert.equal(compare(c(-600), c(-250)), 'You are losing either way, but Nf6 is the better try.');
  assert.equal(compare(c(-150), c(-120)), 'You are worse either way, but Nf6 is the better try.');
  assert.equal(compare(c(0), c(20)), 'Both leave you level, but Nf6 is stronger.');
  assert.equal(compare(c(120), c(200)), 'Both leave you better, but Nf6 is stronger.');
  assert.equal(compare(c(500), c(900)), 'Both win, but Nf6 is stronger.');
  assert.equal(compare(c(500), chanceOf({ mate: 3 })), 'Both win, but Nf6 is stronger.');
  assert.equal(compare(chanceOf({ mate: -3 }), c(-500)), 'You are losing either way, but Nf6 is the better try.');
  assert.equal(compare(c(0), c(0), { same: true }), '');
  assert.equal(compare(c(0), c(20), { weak: true }), 'There is little between them.');
  assert.equal(compare(c(0), c(400)), null);
});

test('the repair walk on the same move, a weak difference and two moves in one word', () => {
  const rep = buildRepertoire(sampleGames());
  const [spot] = findRepairs(rep);
  const family = rep[spot.color].families.find((f) => f.id === spot.id);
  const fix = (more) => prepareSteps(spot, family, { best: spot.best, line: [spot.best], ...more }).find((s) => s.kind === 'fix').say;
  const start = `Play ${spot.bestSan} instead.`;
  assert.equal(fix({ playedPawns: -6, bestPawns: -2.5 }), `${start} You are still losing, but it is the better try.`);
  assert.equal(fix({ playedPawns: -1.5, bestPawns: -1.2 }), `${start} You are still worse, but it is the better try.`);
  assert.equal(fix({ playedPawns: 0, bestPawns: 0.2 }), `${start} You are still level, and better placed.`);
  assert.equal(fix({ playedPawns: 4, bestPawns: 9 }), `${start} You are still winning, and better placed.`);
  assert.equal(fix({ playedPawns: -3, bestPawns: 0 }), `${start} With it you are level.`);
  assert.equal(fix({ playedPawns: 0, bestPawns: 0.2, weak: true }), `${start} There is little between them.`);
  const same = prepareSteps(spot, family, { best: spot.played, line: [spot.played], same: true, playedPawns: 0, bestPawns: 0 });
  assert.equal(same.find((s) => s.kind === 'fix').say, `The engine agrees with ${spot.playedSan} on a second look, so keep playing it.`);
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
  const all = steps.flatMap((s) => s.paras.map((p) => p.text)).join(' ');
  assert.match(all, /After it, (the position is level|(White|Black) is (winning|better))\./);
  assert.doesNotMatch(all, /engine rates the position|view of the position/);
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
