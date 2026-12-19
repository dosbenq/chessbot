// The order in which the puzzles of a theme are offered (#323). Pure: the page keeps the solved ids.
//
// Puzzles not yet solved cleanly come first, nearest the target rating first (band.js ``choose``); puzzles the
// player has already solved cleanly come after them, in the same order, so a theme can be gone through again
// but never repeats a solved puzzle while there are fresh ones.

import { choose } from './band.js';

export const KEEP_DONE = 400; // solved ids kept per theme

/** The puzzles in order for the band state ``b``; ``done`` is a Set (or array) of ids solved cleanly. */
export function orderTheme(puzzles, b, done) {
  const seen = new Set(done);
  const fresh = puzzles.filter((p) => !seen.has(p.id));
  const again = puzzles.filter((p) => seen.has(p.id));
  return [...choose(fresh, b), ...choose(again, b)];
}

/** The stored list of solved ids (a JSON array in a string, maybe missing or damaged) as an array of strings. */
export function readDone(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The list with ``id`` added at the end (once), keeping the newest KEEP_DONE. */
export function addDone(list, id) {
  return [...list.filter((x) => x !== id), id].slice(-KEEP_DONE);
}
