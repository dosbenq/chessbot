// Opening theory as the coach uses it (#310): which moves follow a position in the Lichess opening
// table (CC0, site/data/openings/). No DOM, no engine. The table says what a move sequence is
// called and which named lines continue it; it never chooses a move for the engine, it only
// tells the person what the common continuations are called.

import { Chess } from '../../vendor/chess.js/chess.js';
import { OPENINGS } from '../../data/openings/names.js';
import { familyOf, variationOf, makeNamer } from '../openings/names.js';

/** The ECO table as rows [eco, name, "e4 e5 Nf3"]. */
export const ROWS = OPENINGS;
const namer = makeNamer(ROWS);

/** Index of next moves: "e4 e5" -> Map(san -> {rows: how many named lines go through it, name: the line that ends exactly there or null}). */
let index = null;
function build() {
  index = new Map();
  const exact = new Map();
  for (const [eco, name, moves] of ROWS) exact.set(moves, { eco, name });
  for (const [, , moves] of ROWS) {
    const sans = moves.split(' ');
    for (let k = 0; k < sans.length; k += 1) {
      const prefix = sans.slice(0, k).join(' ');
      if (!index.has(prefix)) index.set(prefix, new Map());
      const next = index.get(prefix);
      const san = sans[k];
      const entry = next.get(san) ?? { san, rows: 0, exact: null };
      entry.rows += 1;
      next.set(san, entry);
    }
  }
  for (const [moves, hit] of exact) {
    const sans = moves.split(' ');
    const entry = index.get(sans.slice(0, -1).join(' '))?.get(sans[sans.length - 1]);
    if (entry) entry.exact = hit;
  }
}

/** The opening a move sequence is in: {eco, name, plies} (the longest named line it follows), or null. */
export const openingOf = (sans) => namer.lookup(sans);

/**
 * The moves theory continues with after `sans` (SAN from the start position), most-used lines first:
 * [{san, rows, name, eco}]. `rows` is how many named lines go through the move (a measure of how much
 * theory there is behind it, not of how often it is played); `name`/`eco` are those of the line that ends
 * exactly on it (null when the table has none); `within` is the opening the sequence is in after the move.
 */
export function bookReplies(sans) {
  if (!index) build();
  const next = index.get(sans.join(' '));
  if (!next) return [];
  const out = [];
  for (const entry of next.values()) {
    const within = namer.lookup([...sans, entry.san]);
    out.push({
      san: entry.san, rows: entry.rows,
      name: entry.exact?.name ?? null, eco: entry.exact?.eco ?? within?.eco ?? null, // the line that ends exactly on this move, if the table has one
      within: within?.name ?? null, // the opening the sequence is in after it
    });
  }
  return out.sort((a, b) => b.rows - a.rows || (a.san < b.san ? -1 : 1));
}

/** The families, alphabetically: [{family, lines: [{name, variation, eco, moves: [san...]}]}]; the first line of a family is the family itself when the table has it. */
export function families() {
  const map = new Map();
  for (const [eco, name, moves] of ROWS) {
    const family = familyOf(name);
    if (!map.has(family)) map.set(family, []);
    map.get(family).push({ name, variation: variationOf(name), eco, moves: moves.split(' ') });
  }
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([family, lines]) => ({ family, lines }));
}

/** The moves of a SAN line as UCI, played from the start position, or null when one is not legal. */
export function playSans(sans) {
  const chess = new Chess();
  const out = [];
  for (const san of sans) {
    let m = null;
    try { m = chess.move(san); } catch { m = null; }
    if (!m) return null;
    out.push(m.from + m.to + (m.promotion || ''));
  }
  return out;
}

/** UCI for a SAN move from a position, or null when it is not legal there. */
export function uciOf(fen, san) {
  try {
    const chess = new Chess(fen);
    const m = chess.move(san);
    return m ? m.from + m.to + (m.promotion || '') : null;
  } catch { return null; }
}
