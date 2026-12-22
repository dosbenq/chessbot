// The positions the player has already practised, shared by the puzzles and find the move: what was done in one is not
// asked again in the other. A position counts however it went, solved or shown: once its answer has been seen, asking
// for it again soon is memory, not practice. Both pages offer going through them again when the player wants to.
//
// A position of a game is known by what stands on the board, whose move it is and the castling rights, so the same
// position from two games, or under two kinds of mistake, is one position. A database puzzle is known by its id.
//
//   const done = createDone(localStorage);
//   done.add(positionKey(fen));  done.has(positionKey(fen));  done.add(puzzleKey('00abc'));
//
// The list is read again each time it is asked for, so two open tabs agree.

import { STORAGE_PREFIX } from '../app/config.js';

export const DONE_KEY = `${STORAGE_PREFIX}practised`;
/** The oldest are forgotten past this many: about 200 KB if every one were a position from a game. */
export const KEEP = 3000;

/** The key of a position, from its FEN. */
export const positionKey = (fen) => fen.split(' ').slice(0, 3).join(' ');
/** The key that says a position was looked at by find the move and has nothing to ask: several moves are good in it. */
export const quietKey = (fen) => `~${positionKey(fen)}`;
/** The key of a database puzzle, from its id. */
export const puzzleKey = (id) => `#${id}`;

export function createDone(storage) {
  let text = null;
  let set = new Set();
  const read = () => {
    let now = null;
    try { now = storage.getItem(DONE_KEY); } catch { return set; } // storage is blocked: this visit only
    if (now === text) return set;
    text = now;
    try {
      const v = JSON.parse(now);
      set = new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    } catch { set = new Set(); }
    return set;
  };
  return {
    has: (key) => read().has(key),
    add(key) {
      const s = read();
      if (s.has(key)) return;
      s.add(key);
      set = new Set([...s].slice(-KEEP));
      const next = JSON.stringify([...set]);
      try { storage.setItem(DONE_KEY, next); text = next; } catch { /* full or blocked: this visit only */ }
    },
  };
}

/** The page's own store, on localStorage where there is one. */
export function pageDone() {
  let storage = { getItem: () => null, setItem: () => { throw new Error('no storage'); } };
  try { storage = localStorage; } catch { /* blocked */ }
  return createDone(storage);
}

/**
 * ``items`` with the practised ones first, each part in the order given, and one of each key only: {list, from}, where
 * ``from`` is the place of the first one still to do (the length of the list when none is). So "5 of 12" counts what
 * was done on an earlier visit, and the next one is always new.
 */
export function doneFirst(items, keyOf, isDone) {
  const seen = new Set();
  const done = [];
  const fresh = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    (isDone(key) ? done : fresh).push(item);
  }
  return { list: [...done, ...fresh], from: done.length };
}
