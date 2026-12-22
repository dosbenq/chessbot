// Plain words for how a position stood and how a move changed it (#368, GF-14). Pure.
//
// One set of thresholds, on the expected score (0 to 1) of the side the sentence is about: winning from WON,
// better from NOT_WON, level from WAS_FINE (as ../gaps/diagnose.js), worse below that, and losing from LOSING
// down, the mirror of winning, so one side's "losing" is always the other's "winning". The numbers themselves
// belong behind a "?" (chanceNote).

import { WON, NOT_WON, WAS_FINE } from '../gaps/diagnose.js';
import { expected } from '../gaps/analyse.js';

/** WON seen from the other side (written out: 1 - 0.8 is not quite 0.2). */
const LOSING = 0.2;

/** 'winning' | 'better' | 'level' | 'worse' | 'losing'. */
export function standing(e) {
  if (e >= WON) return 'winning';
  if (e >= NOT_WON) return 'better';
  if (e >= WAS_FINE) return 'level';
  if (e > LOSING) return 'worse';
  return 'losing';
}

export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const LESS = {
  winning: 'still winning, but less so',
  better: 'still better, but less so',
  level: 'still level, but less comfortable',
  worse: 'already worse, now worse still',
  losing: 'already losing, now more so',
};
/** A smaller fall than this is not called one (half a point of a hundred). */
const SAME = 0.005;

/** The change within one word: "still winning, but less so", or "still level" when nothing was lost. */
const within = (before, after) => (before - after < SAME ? `still ${standing(after)}` : LESS[standing(after)]);

/** The word a change ends on: "from winning to better" would sound like a gain. */
const landed = (a, b) => (a === 'winning' && b === 'better' ? 'only better' : b);

/** A fall inside "worse" or "losing", as something the move did to a position that was already bad. */
const DEEPER = { worse: 'a worse position worse still', losing: 'a losing position worse' };
const deeper = (before, after) => (before - after < SAME ? null : DEEPER[standing(after)] ?? null);

/** "From level to losing", or "Still winning, but less so" when both sides fall in the same word. */
export function changeWords(before, after) {
  const [a, b] = [standing(before), standing(after)];
  return a === b ? capital(within(before, after)) : `From ${a} to ${landed(a, b)}`;
}

/** The same after a move: "took you from level to losing", "made a losing position worse". */
export function tookYou(before, after) {
  const [a, b] = [standing(before), standing(after)];
  if (a !== b) return `took you from ${a} to ${landed(a, b)}`;
  return deeper(before, after) ? `made ${deeper(before, after)}` : `left you ${within(before, after)}`;
}

/** The same told about "you": "you went from level to losing", "your losing position got worse". */
function youWent(before, after) {
  const [a, b] = [standing(before), standing(after)];
  if (a !== b) return `you went from ${a} to ${landed(a, b)}`;
  if (!deeper(before, after)) return `you were ${within(before, after)}`;
  return b === 'losing' ? 'your losing position got worse' : 'your worse position got worse still';
}

/** Two moves that leave the player in the same word: what is still true of the choice between them. */
export function bothWords(word, better) {
  if (word === 'winning') return `Both win, but ${better} is stronger.`;
  if (word === 'better' || word === 'level') return `Both leave you ${word}, but ${better} is stronger.`;
  return `You are ${word} either way, but ${better} is the better try.`;
}

/**
 * The better move against the usual one when their two words would not tell them apart: ``played`` and ``best``
 * are the mover's expected scores. '' when they are the same move; null when the words differ, for the caller to say.
 */
export function compareMoves({ played, best, same = false, weak = false }, better) {
  if (same) return '';
  if (weak) return 'There is little between them.';
  return standing(played) === standing(best) ? bothWords(standing(best), better) : null;
}

/** The numbers behind the words, for a "?" note. */
export const chanceNote = (before, after) => `Your chance to score went from ${Math.round(before * 100)}% to ${Math.round(after * 100)}%.`;

/** Did the move turn a level or better position into a worse one? */
export const turnedWorse = (r) => r.expected_before >= WAS_FINE && r.expected_after < WAS_FINE;
/** Did the move give up a winning position? */
export const lostWin = (r) => r.expected_before >= WON && r.expected_after < WON;

/**
 * The expected score of an engine score {cp, mate} or {winner}, for the side the number favours when positive
 * (White for White's numbers; the mover for the mover's).
 */
export function chanceOf({ cp = null, mate = null, winner = null }) {
  if (winner) return winner === 'white' ? 1 : 0;
  if (mate !== null) return mate > 0 ? 1 : 0;
  return expected(cp ?? 0);
}

/** White's score {cp, mate} or {winner} in words: "Level", "White better", "Black winning", "Mate in 3 for Black". */
export function sideWords(score) {
  if (score.winner) return `${capital(score.winner)} has won`;
  if (score.mate !== null && score.mate !== undefined && score.mate !== 0) return `Mate in ${Math.abs(score.mate)} for ${score.mate > 0 ? 'White' : 'Black'}`;
  const e = chanceOf(score);
  const word = standing(e);
  if (word === 'level') return 'Level';
  return e > 0.5 ? `White ${word}` : `Black ${standing(1 - e)}`;
}

/**
 * A stored reason of ../gaps with its numbers put into words. ``record`` ({expected_before, expected_after}) says
 * how the move changed the position where the sentence has no numbers of its own.
 */
export function plainReason(text, record = null) {
  if (!text) return text;
  const has = Number.isFinite(record?.expected_before) && Number.isFinite(record?.expected_after);
  const took = has ? tookYou(record.expected_before, record.expected_after) : 'made your position worse';
  // The record is exact; the numbers written in the sentence are rounded, and can fall on the other side of an edge.
  const exact = (a, b) => (has ? [record.expected_before, record.expected_after] : [a, b]);
  return String(text)
    // classify.js
    .replace(/took the expected score from (\d+(?:\.\d+)?)(?: \(winning\))? to (\d+(?:\.\d+)?)/g, (_, a, b) => tookYou(...exact(Number(a), Number(b))))
    .replace(/cost \d+(?:\.\d+)? of the expected score; no gap was verified/g, `${took}; no clear reason was found`)
    .replace(/cost \d+(?:\.\d+)? of the expected score/g, took)
    // themes.js
    .replace(/; the engine's score shows no compensation \(\d+ points of expected score lost\)/g, ', with nothing to show for it')
    .replace(/and the expected score fell by \d+ points/g, `and ${took}`)
    // diagnose.js
    .replace(/the score fell from (\d+) to (\d+) points/g, (_, a, b) => youWent(...exact(a / 100, b / 100)))
    // "an ending that the engine scores as lost" says it: a word for the numbers beside it could say "worse".
    .replace(/ \(\d+ points before, \d+ points after\)/g, '')
    .replace(/; the trade cost \d+ points/g, has ? `; the trade ${took}` : '')
    .replace(/cost \d+ points; the board/g, `${took}; the board`)
    .replace(/expected score/g, 'chance to score');
}
