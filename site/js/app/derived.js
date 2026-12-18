// Results that are worked out from the stored analysis, kept for the rest of the visit (#272).
//
// The practice pages each read every stored game to build their view (replay's game list, the
// openings repertoire, the middlegame themes, the course summaries). That work only changes when
// the analysis does, so derived(name, results, compute) keeps the answer in sessionStorage under
// the name, the analysis' savedAt and its game count, and the next page that asks gets it back
// without reading a game. A new analysis has a new savedAt, so it is a miss; the old entry is
// dropped. Storage may be missing, full, blocked or hold something unreadable: every one of
// those falls back to computing (and to a copy in memory), never to an exception. Only what
// compute itself throws reaches the caller. The value must survive JSON.stringify.
//
// No DOM, so Node can test it.

export const DERIVED_PREFIX = 'gapfinder.derived.v1:';

const memory = new Map();

/** The cache key parts of ``results``, or null when it cannot be told apart from another (no savedAt). */
function stamp(results) {
  const savedAt = results && typeof results === 'object' ? results.savedAt : null;
  if (typeof savedAt !== 'string' || savedAt === '') return null;
  const games = Array.isArray(results.games) ? results.games.length : 0;
  return `${savedAt}|${games}`;
}

function sessionOf(storage) {
  try { return storage === undefined ? globalThis.sessionStorage ?? null : storage; } catch { return null; }
}

function dropOld(store, prefix, key) {
  try {
    const stale = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (typeof k === 'string' && k.startsWith(prefix) && k !== key) stale.push(k);
    }
    for (const k of stale) store.removeItem(k);
  } catch { /* nothing to clean */ }
}

/**
 * ``compute(results)``, remembered for as long as ``results`` is the same analysis.
 * results without a savedAt (the sample, null) are never cached. ``storage`` is for tests.
 */
export function derived(name, results, compute, storage) {
  const id = stamp(results);
  if (id === null) return compute(results);
  const prefix = `${DERIVED_PREFIX}${name}:`;
  const key = `${prefix}${id}`;
  if (memory.has(key)) return memory.get(key).value;
  const store = sessionOf(storage);
  if (store) {
    try {
      const text = store.getItem(key);
      if (typeof text === 'string' && text !== '') {
        const value = JSON.parse(text);
        memory.set(key, { value });
        return value;
      }
    } catch { /* blocked or not JSON: compute it again */ }
  }
  const value = compute(results);
  for (const k of [...memory.keys()]) if (k.startsWith(prefix) && k !== key) memory.delete(k);
  memory.set(key, { value });
  if (store) {
    try {
      const text = JSON.stringify(value);
      if (typeof text === 'string') {
        dropOld(store, prefix, key);
        store.setItem(key, text);
      }
    } catch { /* full, blocked or not JSON: the copy in memory still serves this page */ }
  }
  return value;
}

/** Forget the copies in memory (tests). */
export function clearDerivedMemory() { memory.clear(); }
