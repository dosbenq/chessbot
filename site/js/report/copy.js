// Words for the gap report (#201 stage 1, story CB-9).
//
// The names and words of every gap are in names.js, shared by all pages. The wording rules hold everywhere:
//   * only the player's own counts are shown: no "players at N do X" figures until real band data exists (#287);
//   * never promise a rating ("fix this and you will reach 1900" is out);
//   * a figure measured on fewer than EARLY_GAMES games is an "early signal".

import { GROUPS, NO_CAUSE } from './names.js';

/** Fewer games than this behind a figure, and it is labelled "early signal". */
export const EARLY_GAMES = 30;

/** Every gap the report can rank: {short, name, unit, headline, fix, means, blurb}. The moves without a proven cause are not one. */
export const GAPS = { ...GROUPS };
// The replay page looks up the name of any move's gap here. Not enumerable, so no list or ranking can pick it up.
Object.defineProperty(GAPS, 'other', { value: NO_CAUSE });

/**
 * How a figure is counted, by unit. ``yours`` says what the player's count was taken from, ``tile``
 * labels the player's figure in a stat tile, ``axis`` names the scale.
 */
export const UNITS = {
  games: {
    yours: (n, total) => `Showed up in ${n} of your ${total} games`,
    tile: 'of your games',
    axis: 'games in 100',
  },
  wins: {
    yours: (n, total) => `Showed up in ${n} of the ${total} games in which you were winning`,
    tile: 'of your winning games',
    axis: 'won positions in 100',
  },
};
