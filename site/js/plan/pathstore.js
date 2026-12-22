// What the learning path keeps in the browser (#244, story CB-33): the pace,
// the steps ticked off, the results the path was last built on, and a note to
// show once when newer results arrived. One key per player, not per analysis,
// so a re-plan after new games keeps every finished step.
//
// Safe when localStorage is missing, full, blocked or holds something odd: reading
// then gives the defaults, writing is skipped, and ``saved`` says whether
// anything will still be there next time.

import { OLD_THEMES } from '../report/names.js';
import { DEFAULT_PACE, normalizePace } from './path.js';

const VERSION = 2;

/**
 * Exercises whose id changed with the gap names (#366), as they were stored before: a tick on one is a tick on what took its
 * place. A step that has no successor keeps its tick in the store and is simply not shown.
 */
const MOVED = new Map(Object.entries(OLD_THEMES).map(([was, now]) => [`middlegame:middlegame-${was}`, `middlegame:middlegame-${now}`]));
export const currentId = (id) => MOVED.get(id) ?? id;
const MAX_IDS = 500;

/** What was stored, keeping only what is valid. */
export function parse(raw) {
  const empty = { pace: { ...DEFAULT_PACE }, done: [], snapshot: null, note: null };
  if (typeof raw !== 'string') return empty;
  let o;
  try { o = JSON.parse(raw); } catch { return empty; }
  if (!o || typeof o !== 'object' || o.v !== VERSION) return empty;
  const snap = o.snapshot && typeof o.snapshot.savedAt === 'string' && Number.isFinite(o.snapshot.games)
    ? { savedAt: o.snapshot.savedAt, games: o.snapshot.games } : null;
  const note = o.note && Number.isFinite(o.note.games) ? { games: o.note.games } : null;
  return {
    pace: normalizePace(o.pace),
    done: Array.isArray(o.done) ? [...new Set(o.done.filter((x) => typeof x === 'string' && x.length < 120).map(currentId))].slice(0, MAX_IDS) : [],
    snapshot: snap,
    note,
  };
}

export function createPathStore(storage, key) {
  let state = parse(null);
  let saved = !!storage;
  try { if (storage) state = parse(storage.getItem(key)); } catch { saved = false; }
  const write = () => {
    if (!storage) { saved = false; return; }
    try { storage.setItem(key, JSON.stringify({ v: VERSION, ...state })); saved = true; } catch { saved = false; }
  };
  return {
    get saved() { return saved; },
    get pace() { return state.pace; },
    get snapshot() { return state.snapshot; },
    get note() { return state.note; },
    ticked() { return new Set(state.done); },
    setPace(p) { state.pace = normalizePace(p); write(); },
    setDone(ids, on) {
      const set = new Set(state.done);
      for (const id of [].concat(ids)) { if (on) set.add(id); else set.delete(id); }
      state.done = [...set];
      write();
    },
    setSnapshot(snapshot, note = null) { state.snapshot = snapshot; state.note = note; write(); },
    dismissNote() { state.note = null; write(); },
    clear() { state.done = []; write(); },
  };
}
