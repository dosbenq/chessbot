// Naming a game's opening from the Lichess table (CC0, see ../../data/openings/README.md).
// No DOM. The table maps a move sequence to an ECO code and a name; it is only used to
// say what a game was, never to choose a move.

import { OPENINGS } from '../../data/openings/names.js';

/** "Sicilian Defense: Najdorf Variation" -> "Sicilian Defense" */
export const familyOf = (name) => String(name).split(':')[0].trim();

/** "Sicilian Defense: Najdorf Variation, English Attack" -> "Najdorf Variation, English Attack" ('' for a family on its own) */
export function variationOf(name) {
  const i = String(name).indexOf(':');
  return i < 0 ? '' : name.slice(i + 1).trim();
}

/** A name as an address-safe id: "King's Pawn Game" -> "kings-pawn-game". */
export const slug = (text) => String(text).toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A namer over ``rows`` ([eco, name, "e4 e5 Nf3"]).
 * lookup(sans) gives the longest named opening that the first moves of a game follow:
 * {eco, name, plies}, or null when not even the first move is in the table.
 */
export function makeNamer(rows = OPENINGS) {
  const table = new Map();
  let longest = 0;
  for (const [eco, name, moves] of rows) {
    table.set(moves, { eco, name, plies: moves.split(' ').length });
    longest = Math.max(longest, moves.split(' ').length);
  }
  return {
    size: table.size,
    lookup(sans) {
      for (let k = Math.min(sans.length, longest); k >= 1; k -= 1) {
        const hit = table.get(sans.slice(0, k).join(' '));
        if (hit) return { ...hit };
      }
      return null;
    },
  };
}

export const defaultNamer = makeNamer();
