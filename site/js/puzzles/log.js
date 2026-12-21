// Every database puzzle the player has finished, and what that says about each theme. Pure: the page keeps the text.
//
// An entry is [puzzle id, puzzle rating, 1 for a clean solve or 0 for a miss, themes]. A wrong move, a hint and a
// shown move are all misses, as everywhere on the page.

import { isTheme, groupOf } from './themes.js';

export const LOG_KEY = 'puzzle-log';
export const KEEP_LOG = 800;
/** A theme says something about the player from this many puzzles on. */
export const ENOUGH = 3;

const FAST_FOR = 10; // the first puzzles of a theme move its level faster
const K_FAST = 60;
const K_SLOW = 30;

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

/** The log with one finished puzzle added, keeping the newest KEEP_LOG. Only themes the page offers are kept. */
export function addLog(log, puzzle, clean) {
  const themes = (puzzle.themes || []).filter((t) => isTheme(t) && !groupOf(t));
  return [...log, [puzzle.id, puzzle.rating, clean ? 1 : 0, themes]].slice(-KEEP_LOG);
}

/**
 * The player's level overall and in each theme, starting from ``base``: {all: {level, n, clean}, themes: Map(id -> same)}.
 * Each puzzle moves a level the way a rating moves: a miss on an easy puzzle costs more than one on a hard puzzle.
 */
export function skillsFrom(log, base) {
  const fresh = () => ({ level: base, n: 0, clean: 0 });
  const step = (s, rating, clean) => {
    const expected = 1 / (1 + 10 ** ((rating - s.level) / 400));
    s.level += (s.n < FAST_FOR ? K_FAST : K_SLOW) * (clean - expected);
    s.n += 1;
    s.clean += clean;
  };
  const all = fresh();
  const themes = new Map();
  for (const [, rating, clean, ids] of log) {
    step(all, rating, clean);
    for (const id of ids) {
      if (!themes.has(id)) themes.set(id, fresh());
      step(themes.get(id), rating, clean);
    }
  }
  return { all, themes };
}
