// Which lessons are done, saved in the browser (#290, story CB-25).
//
// Stored under PROGRESS_KEY as {v: 1, done: {<lesson id>: <ISO date>}}. A lesson is done when the player
// has reached its last step, which they can only do by answering every question on the way. Safe when
// localStorage is missing, full, blocked or holds something odd: reading then gives nothing done, writing
// is skipped, and `saved` says whether the ticks will still be there next time.

export const PROGRESS_KEY = 'gapfinder.lessons.v1';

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

/** What was stored, keeping only lessons that exist: {lesson id: date}. */
export function parse(raw, validIds) {
  let o;
  try { o = JSON.parse(raw); } catch { return {}; }
  if (!o || typeof o !== 'object' || o.v !== 1 || !o.done || typeof o.done !== 'object') return {};
  const ids = new Set(validIds);
  const out = {};
  for (const [id, at] of Object.entries(o.done)) if (ids.has(id) && typeof at === 'string') out[id] = at;
  return out;
}

export class Progress {
  /** @param storage a Storage, or null (kept in memory only) @param validIds the lesson ids that exist now */
  constructor(storage, validIds) {
    this.storage = storage;
    this.ids = validIds;
    this.saved = !!storage;
    let raw = null;
    try { raw = storage ? storage.getItem(PROGRESS_KEY) : null; } catch { this.saved = false; }
    this.done = parse(raw, validIds);
  }

  isDone(id) { return id in this.done; }

  /** Mark a lesson done; returns true when this was the first time. */
  complete(id, now = new Date().toISOString()) {
    if (!this.ids.includes(id) || this.isDone(id)) return false;
    this.done[id] = now;
    this._write();
    return true;
  }

  count() { return this.ids.filter((id) => this.isDone(id)).length; }

  reset() { this.done = {}; this._write(); }

  _write() {
    if (!this.storage) { this.saved = false; return; }
    try {
      this.storage.setItem(PROGRESS_KEY, JSON.stringify({ v: 1, done: this.done }));
      this.saved = true;
    } catch {
      this.saved = false;
    }
  }
}
