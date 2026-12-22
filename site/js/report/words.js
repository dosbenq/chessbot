// Plain words for how a position stood and how a move changed it (#368, GF-14). Pure.
//
// One set of thresholds, on the expected score (0 to 1) of the side the sentence is about, the same ones the
// diagnosis uses (../gaps/diagnose.js): winning from WON, better from NOT_WON, level from WAS_FINE, losing
// down to LOST, worse in between. The numbers themselves belong behind a "?" (chanceNote).

import { WON, NOT_WON, WAS_FINE, LOST } from '../gaps/diagnose.js';
import { expected } from '../gaps/analyse.js';

/** 'winning' | 'better' | 'level' | 'worse' | 'losing'. */
export function standing(e) {
  if (e >= WON) return 'winning';
  if (e >= NOT_WON) return 'better';
  if (e >= WAS_FINE) return 'level';
  if (e > LOST) return 'worse';
  return 'losing';
}

export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const LESS = {
  winning: 'still winning, but less so',
  better: 'still better, but less so',
  level: 'still level, but less comfortable',
  worse: 'already worse, and now more so',
  losing: 'already losing, and now more so',
};
/** A smaller fall than this is not called one (half a point of a hundred). */
const SAME = 0.005;

/** The change within one word: "still winning, but less so", or "still level" when nothing was lost. */
const within = (before, after) => (before - after < SAME ? `still ${standing(after)}` : LESS[standing(after)]);

/** "From level to losing", or "Still winning, but less so" when both sides fall in the same word. */
export function changeWords(before, after) {
  const [a, b] = [standing(before), standing(after)];
  return a === b ? capital(within(before, after)) : `From ${a} to ${b}`;
}

/** The same after a move: "took you from level to losing", "left you still winning, but less so". */
export function tookYou(before, after) {
  const [a, b] = [standing(before), standing(after)];
  return a === b ? `left you ${within(before, after)}` : `took you from ${a} to ${b}`;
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
  const went = (a, b) => (standing(a) === standing(b) ? `you were ${within(a, b)}` : `you went from ${standing(a)} to ${standing(b)}`);
  return String(text)
    // classify.js
    .replace(/took the expected score from (\d+(?:\.\d+)?)(?: \(winning\))? to (\d+(?:\.\d+)?)/g, (_, a, b) => tookYou(Number(a), Number(b)))
    .replace(/cost \d+(?:\.\d+)? of the expected score; no gap was verified/g, `${took}; no clear reason was found`)
    .replace(/cost \d+(?:\.\d+)? of the expected score/g, took)
    // themes.js
    .replace(/; the engine's score shows no compensation \(\d+ points of expected score lost\)/g, ', with nothing to show for it')
    .replace(/and the expected score fell by \d+ points/g, `and ${took}`)
    // diagnose.js
    .replace(/the score fell from (\d+) to (\d+) points/g, (_, a, b) => went(a / 100, b / 100))
    .replace(/\((\d+) points before, (\d+) points after\)/g, (_, a, b) => `(${changeWords(a / 100, b / 100).toLowerCase()})`)
    .replace(/; the trade cost \d+ points/g, has ? `; the trade ${took}` : '')
    .replace(/cost \d+ points; the board/g, `${took}; the board`)
    .replace(/expected score/g, 'chance to score');
}
