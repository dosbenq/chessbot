// Which puzzles suit this player (#240, story CB-29). Pure: no DOM, no storage.
//
// The band runs from the player's rating up to BAND_SPAN above it (their next
// band). Inside it the *target* starts at the bottom and moves up after each
// puzzle solved clean, and down after two misses in a row. The player can also
// nudge the whole band easier or harder; that choice is kept by the page.
//
// Nothing here is used by the engine to choose a move.

import { DEFAULT_BAND } from './data.js';

export const BAND_SPAN = 300;
export const STEP = 50;          // how far one solve or a pair of misses moves the target
export const NUDGE = 100;        // how far the easier / harder control moves the band
export const FLOOR_BELOW = 400;  // never show a puzzle further below the band than this, unless asked for easier
export const MIN_RATING = 600;
export const MAX_RATING = 2800;
export const MAX_NUDGE = 800;

const isRating = (v) => Number.isFinite(v) && v >= 400 && v <= 3200;
const num = (v) => { const n = Number.parseInt(v, 10); return isRating(n) ? n : null; };

/**
 * The player's rating from stored results: ``report.player.rating``, else the
 * average of their own side's WhiteElo/BlackElo in the stored game headers,
 * else null. ``results`` may be null (sample data).
 */
export function playerRating(results) {
  const own = num(results?.report?.player?.rating);
  if (own !== null) return own;
  const elos = [];
  for (const g of results?.games || []) {
    const h = g?.headers || {};
    const e = num(g?.color === 'black' ? h.BlackElo : g?.color === 'white' ? h.WhiteElo : null);
    if (e !== null) elos.push(e);
  }
  return elos.length ? Math.round(elos.reduce((a, b) => a + b, 0) / elos.length) : null;
}

/** Where the rating came from, in words for the page. */
export function ratingSource(results) {
  if (num(results?.report?.player?.rating) !== null) return 'your rating in the games';
  return playerRating(results) !== null ? 'the ratings in your game headers' : 'a typical player, since no rating was found';
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const roundTo = (v, n) => Math.round(v / n) * n;

/**
 * The state of the band: ``base`` (the player's rating, or the default),
 * ``nudge`` (multiple of NUDGE, saved), ``climb`` (0..BAND_SPAN, how far up
 * the band the target is) and the miss count in a row.
 */
export function newBand({ rating = null, nudge = 0, climb = 0 } = {}) {
  return {
    base: isRating(rating) ? rating : DEFAULT_BAND,
    fromPlayer: isRating(rating),
    nudge: clamp(roundTo(Number(nudge) || 0, NUDGE), -MAX_NUDGE, MAX_NUDGE),
    climb: clamp(roundTo(Number(climb) || 0, STEP), 0, BAND_SPAN),
    misses: 0,
  };
}

/** The bottom and top of the band, and the rating of puzzle to look for now. */
export function bandOf(b) {
  const low = clamp(b.base + b.nudge, MIN_RATING, MAX_RATING - BAND_SPAN);
  return { low, high: low + BAND_SPAN, target: low + b.climb };
}

/**
 * The lowest puzzle rating that may be shown. 400 below the band, but if the
 * player asked for easier the band has already moved down and the floor moves
 * with it, so an "easier" choice is honoured rather than filtered away. With
 * no rating of the player's own the band is only a default guess, so there is
 * no floor: nothing is hidden, the nearest puzzles simply come first.
 */
export function floorOf(b) {
  return b.fromPlayer ? bandOf(b).low - FLOOR_BELOW : 0;
}

/** After a puzzle: ``solved`` true for clean, false for a miss (a wrong move, hint or shown move). */
export function adapt(b, solved) {
  if (solved) return { ...b, climb: clamp(b.climb + STEP, 0, BAND_SPAN), misses: 0 };
  const misses = b.misses + 1;
  if (misses >= 2) return { ...b, climb: clamp(b.climb - STEP, 0, BAND_SPAN), misses: 0 };
  return { ...b, misses };
}

/** Easier (-1) or harder (+1). The target goes back to the bottom of the new band. */
export function nudged(b, dir) {
  return { ...b, nudge: clamp(b.nudge + dir * NUDGE, -MAX_NUDGE, MAX_NUDGE), climb: 0, misses: 0 };
}

/** Puzzles that may be shown, nearest the target first (easier first on a tie, then id). */
export function choose(puzzles, b) {
  const { target } = bandOf(b);
  const floor = floorOf(b);
  return puzzles
    .filter((p) => p.rating >= floor)
    .map((p, i) => ({ p, i }))
    .sort((x, y) => Math.abs(x.p.rating - target) - Math.abs(y.p.rating - target)
      || x.p.rating - y.p.rating || x.i - y.i)
    .map(({ p }) => p);
}
