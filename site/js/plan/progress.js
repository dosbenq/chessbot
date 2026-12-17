// Progress ticks for the plan (#216, story CB-19), saved in the browser.
//
// Safe when localStorage is missing, full, blocked, or holds something odd:
// reading then gives an empty list, writing is skipped, and ``saved`` says
// whether the ticks will still be there next time so the page can say so.

import { isIsoDate } from './build.js';

const VERSION = 1;

/** Storage that is only in memory, for tests and for browsers that block localStorage. */
export function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}

/** localStorage if it works, else null. Touching it can throw before any call is made. */
export function browserStorage() {
  try {
    const s = globalThis.localStorage;
    const probe = '__gf_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

/** Parse what was stored, keeping only what is valid: {start|null, done: [ids]}. */
export function parse(raw, validIds) {
  const empty = { start: null, done: [] };
  if (typeof raw !== 'string') return empty;
  let o;
  try { o = JSON.parse(raw); } catch { return empty; }
  if (!o || typeof o !== 'object' || o.v !== VERSION) return empty;
  const ids = new Set(validIds);
  const done = Array.isArray(o.done) ? [...new Set(o.done.filter((x) => typeof x === 'string' && ids.has(x)))] : [];
  return { start: isIsoDate(o.start) ? o.start : null, done };
}

/**
 * @param storage  anything with getItem, setItem, removeItem, or null
 * @param key      one key per player
 * @param validIds the session ids of the current plan; stored ids not in it are dropped
 */
export function createProgress(storage, key, validIds) {
  let state = { start: null, done: [] };
  let saved = !!storage;
  try { if (storage) state = parse(storage.getItem(key), validIds); } catch { saved = false; }
  const write = () => {
    if (!storage) { saved = false; return; }
    try { storage.setItem(key, JSON.stringify({ v: VERSION, start: state.start, done: state.done })); saved = true; } catch { saved = false; }
  };
  return {
    get saved() { return saved; },
    get start() { return state.start; },
    setStart(iso) { if (state.start) return state.start; state.start = iso; write(); return iso; },
    done() { return new Set(state.done); },
    isDone(id) { return state.done.includes(id); },
    set(id, on) {
      const has = state.done.includes(id);
      if (on && !has && validIds.includes(id)) state.done = [...state.done, id];
      else if (!on && has) state.done = state.done.filter((x) => x !== id);
      else return;
      write();
    },
    clear() {
      state = { start: state.start, done: [] };
      write();
    },
  };
}
