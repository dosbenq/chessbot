// Progress through the endgame course, saved in the browser (#243, story CB-32).
//
// Stored under PROGRESS_KEY as {v: 1, solved: {<position id>: <ISO date>}}. A position is solved the
// first time its goal is reached on the board. A lesson is done when all of its positions are solved.
// Safe when localStorage is missing, full, blocked or holds something odd: reading then gives nothing
// solved, writing is skipped, and `saved` says whether the ticks will still be there next time.

export const PROGRESS_KEY = 'gapfinder.endgames.v1';

export function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}

/** localStorage if it works, else null. Touching it can throw before any call is made. */
export function browserStorage() {
  try {
    const s = globalThis.localStorage;
    s.setItem('__gf_probe__', '1');
    s.removeItem('__gf_probe__');
    return s;
  } catch {
    return null;
  }
}

/** What was stored, keeping only valid position ids: {position id: date}. */
export function parse(raw, validIds) {
  let o;
  try { o = JSON.parse(raw); } catch { return {}; }
  if (!o || typeof o !== 'object' || o.v !== 1 || !o.solved || typeof o.solved !== 'object') return {};
  const ids = new Set(validIds);
  const out = {};
  for (const [id, at] of Object.entries(o.solved)) if (ids.has(id) && typeof at === 'string') out[id] = at;
  return out;
}

export class Progress {
  /** @param storage a Storage, or null (kept in memory only) @param validIds the ids that exist now */
  constructor(storage, validIds) {
    this.storage = storage;
    this.ids = validIds;
    this.saved = !!storage;
    let raw = null;
    try { raw = storage ? storage.getItem(PROGRESS_KEY) : null; } catch { this.saved = false; }
    this.solved = parse(raw, validIds);
  }

  isSolved(id) { return id in this.solved; }

  /** Mark one position solved; returns true when this was the first time. */
  solve(id, now = new Date().toISOString()) {
    if (!this.ids.includes(id) || this.isSolved(id)) return false;
    this.solved[id] = now;
    this._write();
    return true;
  }

  /** {done, total} for a list of positions. */
  count(positions) { return { done: positions.filter((p) => this.isSolved(p.id)).length, total: positions.length }; }

  lessonDone(lesson) { const c = this.count(lesson.positions); return c.total > 0 && c.done === c.total; }

  reset() { this.solved = {}; this._write(); }

  _write() {
    if (!this.storage) { this.saved = false; return; }
    try {
      this.storage.setItem(PROGRESS_KEY, JSON.stringify({ v: 1, solved: this.solved }));
      this.saved = true;
    } catch {
      this.saved = false;
    }
  }
}
