// The state of the marks on a board, with no DOM (#289). arrows.js draws it.
//
// Every mark has an owner:
//   'player'  drawn by the person with the mouse or a finger. A left press on the
//             board, a move, a new position or a take-back clears these.
//   'page'    shown by the page (the engine's best move, a hint). Only the page
//             changes these; presses and moves leave them alone.
//
// Marks of different owners never replace each other: a player's arrow on the
// same squares as the page's hint lies on top of it, and goes away on its own.

export const COLORS = ['green', 'red', 'amber', 'blue', 'violet'];
export const OWNERS = ['page', 'player'];

const isSquare = (s) => typeof s === 'string' && /^[a-h][1-8]$/.test(s);

/**
 * A mark in its stored form: {key, from, to, color, owner}. A ring has to === from.
 * ``key`` is unique per owner and pair of squares.
 */
export function normalise(m, owner = 'page') {
  if (!m) throw new TypeError('mark required');
  const from = m.from || m.square;
  const to = m.to || from;
  const color = m.color || 'green';
  if (!isSquare(from) || !isSquare(to)) throw new TypeError(`bad squares in mark ${JSON.stringify(m)}`);
  if (!COLORS.includes(color)) throw new TypeError(`unknown mark colour ${color}`);
  if (!OWNERS.includes(owner)) throw new TypeError(`unknown mark owner ${owner}`);
  return { key: `${owner}:${from}${to}`, from, to, color, owner };
}

export const isRing = (m) => m.from === m.to;

/** The public form of a list of marks: arrows {from, to, color} and rings {square, color}. */
export function shape(list) {
  const arrows = [], rings = [];
  for (const m of list) {
    if (isRing(m)) rings.push({ square: m.from, color: m.color });
    else arrows.push({ from: m.from, to: m.to, color: m.color });
  }
  return { arrows, rings };
}

export function createModel() {
  const marks = new Map(); // key -> mark, in drawing order, oldest first

  return {
    get size() { return marks.size; },
    get(key) { return marks.get(key); },
    has(key) { return marks.has(key); },
    entries() { return [...marks]; },
    /** The marks of one owner (all when omitted), oldest first. */
    list(owner) { return [...marks.values()].filter((m) => !owner || m.owner === owner); },
    /** Add a mark, or replace the one on the same squares; the newest is on top. */
    put(m) {
      marks.delete(m.key);
      marks.set(m.key, m);
    },
    drop(key) { return marks.delete(key); },
    /**
     * What a player's gesture does: the same arrow in the same colour removes
     * it, another colour replaces it, a new one adds it. Returns 'add',
     * 'replace' or 'remove'.
     */
    toggle(m) {
      const had = marks.get(m.key);
      if (had && had.color === m.color) {
        marks.delete(m.key);
        return 'remove';
      }
      this.put(m);
      return had ? 'replace' : 'add';
    },
    /**
     * The marks of ``owner`` that touch ``square``: a ring on it, or an arrow that
     * starts or ends there. A right-click on such a square clears them.
     */
    touching(square, owner = 'player') {
      return [...marks.values()].filter((m) => m.owner === owner && (m.from === square || m.to === square));
    },
    /** Remove the marks of ``owner`` that touch ``square``; returns the keys removed. */
    clearAt(square, owner = 'player') {
      const gone = this.touching(square, owner).map((m) => m.key);
      gone.forEach((k) => marks.delete(k));
      return gone;
    },
    /** Remove every mark of ``owner`` (all when omitted); returns the keys removed. */
    clear(owner) {
      const gone = [];
      for (const [key, m] of marks) {
        if (!owner || m.owner === owner) { marks.delete(key); gone.push(key); }
      }
      return gone;
    },
    /**
     * Make the page's marks exactly ``wanted`` (normalised, owner 'page').
     * Unchanged marks are kept as they are. Returns {removed: keys, added: marks}.
     */
    setPage(wanted) {
      const want = new Map(wanted.map((m) => [m.key, m]));
      const removed = [];
      for (const [key, m] of marks) {
        if (m.owner !== 'page') continue;
        const w = want.get(key);
        if (!w || w.color !== m.color) { marks.delete(key); removed.push(key); }
      }
      const added = [];
      for (const m of want.values()) {
        if (!marks.has(m.key)) { this.put(m); added.push(m); }
      }
      return { removed, added };
    },
  };
}

/**
 * The clearing options of createMarks. A move clears the page's marks by default; a
 * press does not. The old names (clearOnPress, clearOnMove) are aliases.
 */
export function resolveOptions(o = {}) {
  return {
    clearPageOnPress: o.clearPageOnPress ?? o.clearOnPress ?? false,
    clearPageOnMove: o.clearPageOnMove ?? o.clearOnMove ?? true,
  };
}
