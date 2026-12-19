// Prep on the analysis board (#341): lines the player saves to their own repertoire, and drilling them. Pure,
// apart from the storage it is handed (localStorage in the page, a stand-in in the tests).
//
// Stored under PREP_KEY as {version: 1, lines: [{id, name, color: 'white'|'black', ucis: [...], savedAt}]}.
// It is this page's own key; the stored results (gapfinder.results.v1) are never written.

import { fensOf } from './myopenings.js';

export const PREP_KEY = 'analysis.prep.v1';
/** Most lines kept: the oldest goes when another is saved. */
export const MAX_LINES = 40;

export function loadLines(storage = globalThis.localStorage) {
  try {
    const data = JSON.parse(storage.getItem(PREP_KEY));
    if (data && data.version === 1 && Array.isArray(data.lines)) {
      return data.lines.filter((l) => l && typeof l.id === 'string' && Array.isArray(l.ucis) && (l.color === 'white' || l.color === 'black'));
    }
  } catch { /* nothing kept, or unreadable */ }
  return [];
}

function store(lines, storage) {
  try { storage.setItem(PREP_KEY, JSON.stringify({ version: 1, lines })); return true; } catch { return false; }
}

/** The name a line gets: its moves in short numbered form ("1.e4 e5 2.Nf3"), cut to `max` plies. */
export function lineName(ucis, max = 8) {
  const { sans } = fensOf(ucis);
  const parts = sans.slice(0, max).map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}.${san}` : san));
  return `${parts.join(' ')}${sans.length > max ? ' \u2026' : ''}`;
}

/**
 * Save a line (UCI from the starting position) for `color`. The same moves for the same colour are kept once
 * (the newer save wins). Returns {line, lines, saved}; `saved` is false when the storage refused.
 */
export function saveLine({ ucis, color, name = null, now = new Date().toISOString() }, storage = globalThis.localStorage) {
  const { length } = fensOf(ucis);
  if (!length || length !== ucis.length) throw new Error('a line must be legal moves from the starting position');
  const key = ucis.join(' ');
  const line = { id: `${color[0]}-${key.replace(/ /g, '-')}`, name: name ?? lineName(ucis), color, ucis: ucis.slice(), savedAt: now };
  const lines = [line, ...loadLines(storage).filter((l) => !(l.color === color && l.ucis.join(' ') === key))].slice(0, MAX_LINES);
  return { line, lines, saved: store(lines, storage) };
}

export function removeLine(id, storage = globalThis.localStorage) {
  const lines = loadLines(storage).filter((l) => l.id !== id);
  store(lines, storage);
  return lines;
}

/** Is it the player's turn at `ply` of a line drilled as `color`? */
export const playersTurn = (ply, color) => (ply % 2 === 0) === (color === 'white');

/**
 * One step of a drill: the player played `uci` at `ply` of `line`. {ok, expected, done}: `expected` is the
 * line's move there; `done` is true when the line has no more moves after this one (and it was right).
 */
export function drillCheck(line, ply, uci) {
  const expected = line.ucis[ply] ?? null;
  if (expected === null) return { ok: false, expected: null, done: true };
  const ok = uci === expected;
  return { ok, expected, done: ok && ply + 1 >= line.ucis.length };
}
