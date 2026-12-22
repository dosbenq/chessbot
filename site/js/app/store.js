// Where the site keeps its data in this browser (GF-16, #370).
//
// Three things are too big for localStorage, which holds about 5 million characters for the whole site: the analysis, the
// causes worked out from it, and the game reviews. They are kept in IndexedDB. Settings, progress and history are small and
// stay in localStorage.
//
//   database gapfinder.data, version 1
//     texts     key -> the text, exactly what localStorage held under the same key, so a backup file did not change
//     stamps    key -> a random mark, new with every write: tells whether a text changed without reading it
//     journal   'restore' -> the localStorage half of a restore under way (see swap)
//
// The pages read their results without waiting (readResults() and others), so ``browser`` looks like localStorage. A page first
// awaits load() for the keys it needs (plan/stored.js does so as it loads), then getItem() answers from the copy in memory.
// setItem() of one of those keys changes that copy and writes behind it: right for what can be worked out again. The analysis
// itself is written with save(), which is done only when the browser has finished the transaction. Any other key goes
// straight to localStorage.
//
// The three also turn up in localStorage: from before there was a database, written while the database did not answer, or by
// an older version of the site. Reading takes the better of the two copies (better()), and load() starts moving the others:
// copy, read it back, and only then remove the old one. Whatever stops that leaves the old one, which is read as before.
//
// Without a database (none, blocked, or one that does not answer) everything is in localStorage as it used to be. The waits
// below decide only that; no engine search depends on them. No DOM, so Node can test it with a small stand-in.

export const DB_NAME = 'gapfinder.data';
export const RESULTS_KEY = 'gapfinder.results.v1';
export const CAUSES_KEY = 'gapfinder.causes.v1';
const HISTORY_KEY = 'gapfinder.history.v1'; // history.js: in localStorage whenever a report was ever saved

/** Is this key kept in the database? The reviews of v2 are not: review/analyse.js throws them away. */
export const isMoved = (key) => key === RESULTS_KEY || key === CAUSES_KEY || /^gapfinder\.review\.v(?!2\.)\d+\./.test(key);

/** The longest wait for the database to open or to answer (ms), and for it to have written an analysis. */
const PATIENCE = 3000;
const SAVE_PATIENCE = 20000;

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const graded = (review) => (Array.isArray(review?.grades) ? review.grades.filter(Boolean).length : 0);

/** Of two copies of ``key`` that differ: is ``text`` the one to keep, and not ``than``? */
export function better(key, text, than) {
  if (than === undefined || than === null) return true;
  if (text === than || key === CAUSES_KEY) return false; // causes that do not fit are worked out again
  const a = parse(text);
  const b = parse(than);
  if (!a || !b) return !!a;
  if (key === RESULTS_KEY) return typeof a.savedAt === 'string' && a.version === 1 && !(typeof b.savedAt === 'string' && b.savedAt >= a.savedAt);
  return a.moves !== b.moves || graded(a) > graded(b); // the numbers of the games start again with every import
}

const LATE = Symbol('late');

/** ``promise``, or LATE when it takes longer than ``ms``. A page that was itself busy gets its answer: it is in the queue already. */
function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => { timer = setTimeout(resolve, 50, LATE); }, ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const answer = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
/** Resolves when the transaction is complete: everything in it is kept. */
const complete = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error || new Error('aborted'));
});
const newStamp = () => `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`;
const rangeOf = (prefix) => globalThis.IDBKeyRange.bound(prefix, `${prefix}\uffff`);
const ALL = ['texts', 'stamps', 'journal'];

/**
 * A store over a database and localStorage. ``idb`` and ``local`` are functions giving them (each may throw or give nothing).
 * The one of the page is ``browser``, below.
 */
export function createStore({
  idb = () => globalThis.indexedDB, local = () => globalThis.localStorage, patience = PATIENCE, savePatience = SAVE_PATIENCE,
} = {}) {
  const known = new Map(); // key -> {text, stamp}: what the database held when it was last read
  const view = new Map(); // key -> text: what getItem answers
  const pending = new Map(); // key -> text, or null to remove: still to be written
  const loading = new Map(); // names -> the load() under way
  let opening = null;
  let off = false; // no database for this page: everything is in localStorage
  let silent = false; // there is a database, but it did not answer
  let frozen = false; // restored: what this page still holds is of before
  let writing = null;
  let moving = null;

  const small = () => { // localStorage, or null; throws where touching it is refused
    const s = local();
    return s ?? null;
  };
  const inLocal = (key) => { try { return small()?.getItem(key) ?? null; } catch { return null; } };
  const namesIn = (s) => Array.from({ length: s?.length ?? 0 }, (_, i) => s.key(i)).filter((k) => typeof k === 'string');
  const movedInLocal = () => { try { return namesIn(small()).filter(isMoved); } catch { return []; } };

  function open() {
    if (off) return Promise.resolve(null);
    opening ??= (async () => {
      let request;
      try { request = idb()?.open(DB_NAME, 1); } catch { /* blocked */ }
      if (!request) return null;
      let gone = false;
      request.onupgradeneeded = () => { for (const name of ALL) request.result.createObjectStore(name); };
      const db = await within(answer(request).then((d) => { if (gone) d.close(); return d; }), patience).catch(() => null);
      if (db === LATE) { gone = true; silent = true; return null; }
      if (!db) return null;
      if (!ALL.every((name) => db.objectStoreNames.contains(name))) { db.close(); return null; }
      const forget = () => { opening = null; };
      db.onversionchange = () => { db.close(); forget(); };
      db.onclose = forget;
      return db;
    })().then((db) => { if (!db) off = true; return db; });
    return opening;
  }

  /** Run ``work(tx)`` in one transaction and give its answer when that is complete. Rejects otherwise; then nothing of it was kept. */
  async function run(mode, work, { ms = patience, strict = false, signal } = {}) {
    for (let again = false; ; again = true) {
      const db = await open();
      if (!db) throw new Error('no database');
      let tx;
      try {
        tx = db.transaction(ALL, mode, strict ? { durability: 'strict' } : undefined);
      } catch (error) { // closed under us: open it once more
        opening = null;
        if (again) throw error;
        continue;
      }
      const stop = () => { try { tx.abort(); } catch { /* over already */ } };
      const done = complete(tx);
      done.catch(() => {});
      signal?.addEventListener('abort', stop, { once: true });
      try {
        if (signal?.aborted) stop();
        const got = await within(Promise.all([work(tx), done]), ms);
        if (got === LATE) { silent = true; throw new Error('no answer'); }
        return got[0];
      } catch (error) {
        stop();
        throw error;
      } finally {
        signal?.removeEventListener('abort', stop);
      }
    }
  }

  const put = (tx, key, text) => {
    const stamp = newStamp();
    tx.objectStore('texts').put(text, key);
    tx.objectStore('stamps').put(stamp, key);
    return stamp;
  };

  /** What getItem answers for ``key``: the better of what the database held and what localStorage holds. */
  function settle(key) {
    const own = inLocal(key);
    const kept = known.get(key)?.text ?? null;
    const text = own !== null && better(key, own, kept) ? own : kept;
    if (text === null) view.delete(key); else view.set(key, text);
  }

  async function read(names) {
    await settled();
    const keys = names.filter((n) => !n.endsWith('.'));
    const prefixes = names.filter((n) => n.endsWith('.'));
    try {
      let journal;
      await run('readonly', async (tx) => {
        const texts = tx.objectStore('texts');
        const stamps = tx.objectStore('stamps');
        await Promise.all([
          answer(tx.objectStore('journal').get('restore')).then((j) => { journal = j; }),
          ...keys.map(async (key) => {
            const before = known.get(key);
            if (!before) {
              const [stamp, text] = await Promise.all([answer(stamps.get(key)), answer(texts.get(key))]);
              known.set(key, { stamp, text: text ?? null });
              return;
            }
            await new Promise((resolve, reject) => { // the text only when it is another one
              const asked = stamps.get(key);
              asked.onerror = () => reject(asked.error);
              asked.onsuccess = () => {
                if (asked.result === before.stamp) { resolve(); return; }
                answer(texts.get(key)).then((text) => { known.set(key, { stamp: asked.result, text: text ?? null }); resolve(); }, reject);
              };
            });
          }),
          ...prefixes.map(async (prefix) => {
            const range = rangeOf(prefix);
            const [ids, marks, found] = await Promise.all([answer(texts.getAllKeys(range)), answer(stamps.getAll(range)), answer(texts.getAll(range))]);
            for (const key of [...known.keys()]) if (key.startsWith(prefix)) known.delete(key);
            ids.forEach((key, i) => known.set(key, { stamp: marks[i], text: found[i] }));
          }),
        ]);
      });
      if (journal) await finishRestore(journal);
    } catch {
      off = true; // it opened but cannot be read: this page does without it
      silent = true;
    }
    if (off) return;
    const mine = movedInLocal().filter((key) => names.some((n) => key === n || (n.endsWith('.') && key.startsWith(n))));
    const seen = [...known.keys(), ...view.keys()].filter((key) => names.some((n) => key === n || (n.endsWith('.') && key.startsWith(n))));
    for (const key of new Set([...keys, ...mine, ...seen])) if (!pending.has(key)) settle(key);
    move();
  }

  /** Move what localStorage still holds into the database, one key at a time. The page does not wait for it. */
  function move() {
    moving ??= (async () => {
      for (const key of movedInLocal()) {
        const text = inLocal(key);
        if (text === null || frozen) continue;
        // Compared inside the transaction, so a save by another tab is never overwritten with this older copy.
        const stamp = await run('readwrite', (tx) => new Promise((resolve, reject) => {
          const current = tx.objectStore('texts').get(key);
          current.onerror = () => reject(current.error);
          current.onsuccess = () => resolve(inLocal(key) === text && better(key, text, current.result) ? put(tx, key, text) : null);
        }), { ms: savePatience, strict: true });
        if (stamp) known.set(key, { stamp, text });
        const back = await run('readonly', (tx) => answer(tx.objectStore('texts').get(key)));
        if (typeof back === 'string' && !better(key, text, back) && inLocal(key) === text) small().removeItem(key);
      }
    })().catch(() => { /* no room or no answer: the old copies are still there, and the next page tries again */ }).then(() => { moving = null; });
    return moving;
  }

  // ---------------------------------------------------------------- writing behind

  /** Write what setItem and removeItem changed. What does not fit is left out: it can all be worked out again. */
  function flush() {
    writing ??= (async () => {
      await null; // everything of this turn goes together
      while (pending.size && !frozen) {
        const batch = [...pending];
        let kept = [];
        try {
          kept = await run('readwrite', (tx) => Promise.all(batch.map(([key, text]) => new Promise((resolve, reject) => {
            if (text === null) {
              for (const name of ['texts', 'stamps']) tx.objectStore(name).delete(key);
              resolve([key, { stamp: undefined, text: null }]);
              return;
            }
            if (key === CAUSES_KEY) { resolve([key, { stamp: put(tx, key, text), text }]); return; }
            const current = tx.objectStore('texts').get(key);
            current.onerror = () => reject(current.error);
            current.onsuccess = () => { // a review another tab has got further with stays
              const old = current.result;
              resolve(old !== undefined && old !== text && better(key, old, text) && parse(old)?.moves === parse(text)?.moves ? null : [key, { stamp: put(tx, key, text), text }]);
            };
          }))));
        } catch { /* full, or no answer */ }
        for (const entry of kept) if (entry) known.set(...entry);
        for (const [key, text] of batch) {
          if (pending.get(key) === text) pending.delete(key);
          if (off && text !== null && key !== CAUSES_KEY) { try { small().setItem(key, text); } catch { /* no room there either */ } }
        }
      }
    })().finally(() => { writing = null; });
    return writing;
  }

  function change(key, text) {
    if (frozen) return;
    if (text === null) view.delete(key); else view.set(key, text);
    pending.set(key, text);
    flush();
  }

  /** Everything written behind so far is in the database, or was given up. */
  async function settled() { while (writing) await writing; }

  // ---------------------------------------------------------------- a restore

  /** The localStorage half of a restore that was cut off after its database half was kept. */
  async function finishRestore({ remove, set }) {
    try {
      const s = small();
      for (const key of remove) s.removeItem(key);
      for (const [key, text] of set) { try { s.setItem(key, text); } catch { /* the rest still goes in */ } }
    } catch { return; } // refused: the next page tries again
    await run('readwrite', (tx) => { tx.objectStore('journal').clear(); }).catch(() => {});
  }

  const entriesIn = async (tx) => {
    const [ids, found] = await Promise.all([answer(tx.objectStore('texts').getAllKeys()), answer(tx.objectStore('texts').getAll())]);
    return new Map(ids.map((key, i) => [key, found[i]]));
  };

  return {
    // ------------------------------------------------ as localStorage has it
    getItem(key) {
      if (!isMoved(key)) return small()?.getItem(key) ?? null;
      if (off) return small()?.getItem(key) ?? view.get(key) ?? null; // view: read before the database went away
      return view.has(key) ? view.get(key) : known.has(key) ? null : inLocal(key);
    },
    setItem(key, value) {
      if (off || !isMoved(key)) small().setItem(key, value); else change(key, String(value));
    },
    removeItem(key) {
      if (off) view.delete(key); else if (isMoved(key)) change(key, null);
      small()?.removeItem(key);
    },
    get length() { return this.names().length; },
    key(i) { return this.names()[i] ?? null; },
    /** Every key in localStorage and those loaded from the database. */
    names() { return [...new Set([...(off ? [] : view.keys()), ...namesIn(small())])]; },

    // ------------------------------------------------ what takes a moment
    /** True when there is a saved analysis that this page could not get at: nothing to show, which is not the same as nothing saved. */
    get unread() { return silent && off && inLocal(HISTORY_KEY) !== null; },

    /** Start opening the database, so that load() has less to wait for. Reads nothing. */
    warm() { open(); },

    /**
     * Bring these keys (a name ending in "." is a prefix) up to date in this page's memory. Resolves in every case, within
     * ``patience`` when the database does not answer. Asked again it is quick: only what changed is read.
     */
    load(...names) {
      const id = names.join('|');
      if (!loading.has(id)) {
        loading.set(id, (async () => { if (!frozen && await open()) await read(names); })().finally(() => loading.delete(id)));
      }
      return loading.get(id);
    },

    /**
     * Keep ``text`` under ``key``. Resolves to 'saved' only when the transaction is complete, so that nothing the player does
     * next can lose it, else to 'failed', 'changed' or 'aborted', and then what was kept before is untouched. ``ifSame``:
     * only when nobody wrote the key since this page loaded it ('changed' when somebody did).
     */
    async save(key, text, { ifSame = false, signal } = {}) {
      if (frozen) return 'aborted';
      await settled();
      let changed = false;
      let stamp;
      try {
        await run('readwrite', (tx) => new Promise((resolve, reject) => {
          const mark = tx.objectStore('stamps').get(key);
          mark.onerror = () => reject(mark.error);
          mark.onsuccess = () => {
            changed = ifSame && mark.result !== known.get(key)?.stamp;
            if (changed) { reject(new Error('changed')); return; }
            stamp = put(tx, key, text);
            resolve();
          };
        }), { ms: savePatience, strict: true, signal });
      } catch {
        return signal?.aborted ? 'aborted' : changed ? 'changed' : 'failed';
      }
      known.set(key, { stamp, text });
      view.set(key, text);
      try { small()?.removeItem(key); } catch { /* there is none */ } // an older copy
      return 'saved';
    },

    /** localStorage itself, for an analysis that the database did not take. load() then finds the newer copy there. */
    get fallback() { try { return small(); } catch { return null; } },

    settled,
    /** Is what getItem answers for ``key`` what the browser has kept? Ask after settled(). */
    isKept(key) {
      const text = this.getItem(key);
      return text !== null && text === (known.has(key) && !off ? known.get(key).text : inLocal(key));
    },
    /** The move of the old copies that is under way (tests). */
    moved: () => moving ?? Promise.resolve(),

    /** Everything kept in this browser, both places together: Map(key -> text). Throws when the database cannot be read. */
    async all() {
      await settled();
      const out = new Map();
      const s = small();
      for (const key of namesIn(s)) out.set(key, s.getItem(key));
      if (await open()) {
        for (const [key, text] of await run('readonly', entriesIn, { ms: savePatience })) if (!out.has(key) || !better(key, out.get(key), text)) out.set(key, text);
      } else if (silent) throw new Error('the database did not answer');
      return out;
    },

    /**
     * The database half of a restore: ``entries`` (a Map) replace everything in it, in one transaction, together with a note
     * of what is still to be done in localStorage: {remove: names, set: [[key, text]]}. If the page is closed before undo() or
     * finish(), the next page does that part. Resolves to {finish(), undo()}, or null where there is no database.
     * Rejects when it was not kept, and then nothing changed.
     */
    async swap(entries, note) {
      await settled();
      await moving;
      if (!(await open())) { if (silent) throw new Error('the database did not answer'); return null; }
      frozen = true; // nothing this page still holds may be written over what was restored
      const fill = (content, journal) => async (tx) => {
        for (const name of ALL) tx.objectStore(name).clear();
        for (const [key, text] of content) put(tx, key, text);
        if (journal) tx.objectStore('journal').put(journal, 'restore');
      };
      let old;
      try {
        old = await run('readonly', entriesIn, { ms: savePatience });
        await run('readwrite', fill(entries, note), { ms: savePatience, strict: true });
      } catch (error) {
        frozen = false;
        throw error;
      }
      return {
        finish: () => run('readwrite', (tx) => { tx.objectStore('journal').clear(); }).catch(() => { /* the next page does it again, to the same end */ }),
        async undo() {
          await run('readwrite', fill(old, null), { ms: savePatience, strict: true });
          frozen = false;
          known.clear(); // the marks are new
        },
      };
    },
  };
}

/** The store of this page. */
export const browser = createStore();
