// Every database puzzle the player has finished, and what that says about each theme. Pure: the page keeps the text.
//
// An entry is [puzzle id, puzzle rating, 1 for a clean solve or 0 for a miss, themes]. A wrong move, a hint and a
// shown move are all misses, as everywhere on the page.

import { isTheme, groupOf } from './themes.js';

export const LOG_KEY = 'puzzle-log';
export const KEEP_LOG = 800;
/** A theme says something about the player from this many puzzles on. */
export const ENOUGH = 3;

/** Only the newest results count: this many in a theme, and this many overall. */
const RECENT = 30;
const RECENT_ALL = 200;
/** Results assumed at the player's rating, half of them clean, so a handful of puzzles cannot swing a level far. */
const PRIOR = 4;

/** The stored log (JSON in a string, maybe missing or damaged) as a list of well-formed entries. */
export function readLog(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v)
      ? v.filter((e) => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1]) && Array.isArray(e[3]))
      : [];
  } catch {
    return [];
  }
}

/** A stored list of puzzle ids (JSON in a string, maybe missing or damaged) as an array of strings. */
export function readIds(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The log with one finished puzzle added, keeping the newest KEEP_LOG. Only themes the page offers are kept. */
export function addLog(log, puzzle, clean) {
  const themes = (puzzle.themes || []).filter((t) => isTheme(t) && !groupOf(t));
  return [...log, [puzzle.id, puzzle.rating, clean ? 1 : 0, themes]].slice(-KEEP_LOG);
}

/** The chance that a player of ``level`` solves a puzzle of ``rating`` clean. */
export const expected = (rating, level) => 1 / (1 + 10 ** ((rating - level) / 400));

/** The level at which these results are what one would expect, pulled towards ``base`` while there are few. */
function levelOf(entries, base) {
  let lo = base - 1200;
  let hi = base + 1200;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    const over = entries.reduce((s, [, rating, clean]) => s + clean - expected(rating, mid), 0) + PRIOR * (0.5 - expected(base, mid));
    if (over > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * What the log says: {all: {level}, themes: Map(id -> {level, n, clean, entries})}, from the newest results only.
 * Every level is worked out the same way from ``base`` (the player's rating).
 */
export function skillsFrom(log, base) {
  const by = new Map();
  for (const e of log) for (const id of e[3]) by.set(id, [...(by.get(id) || []), e].slice(-RECENT));
  return {
    all: { level: levelOf(log.slice(-RECENT_ALL), base) },
    themes: new Map([...by].map(([id, entries]) => [id, {
      entries, level: levelOf(entries, base), n: entries.length, clean: entries.reduce((s, e) => s + e[2], 0),
    }])),
  };
}
