// A small in-memory IndexedDB for the tests of store.js: transactions one after another, all or nothing, and faults on demand.
//
//   const disk = fakeDisk();                     what survives a page: give the same one to the next createStore()
//   disk.hang = 'open' | 'commit'                a request that is never answered, a transaction that never ends
//   disk.refuse = 'throw' | 'VersionError'       open() throws, or its request fails
//   disk.full = n                                no room for more than n characters: the transaction aborts
//   disk.die = (n, mode) => boolean              the page is closed as transaction n (from 1) commits: nothing of it is kept
//   disk.log                                     the modes of the transactions that were kept

globalThis.IDBKeyRange ??= { bound: (from, to) => ({ from, to }) };
const later = (f) => setImmediate(f);

export function fakeDisk() {
  const disk = { data: null, hang: null, refuse: null, full: Infinity, die: null, log: [], count: 0, queue: Promise.resolve(), opened: [] };

  function transaction(db, mode) {
    if (db.closed) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' });
    const tx = { error: null, oncomplete: null, onabort: null };
    let work = null; // a copy of the data, once it is this transaction's turn
    let over = false;
    let release;
    const waiting = [];
    let open = 0;
    const turn = disk.queue;
    disk.queue = new Promise((r) => { release = r; });
    const end = (ok, error = null) => {
      if (over) return;
      over = true;
      tx.error = error;
      if (ok && mode === 'readwrite') disk.data = work;
      if (ok) disk.log.push(mode);
      release();
      later(() => (ok ? tx.oncomplete : tx.onabort)?.());
    };
    const commit = () => {
      if (over || open || waiting.length) return;
      disk.count += 1;
      if (disk.die?.(disk.count, mode)) { over = true; release(); return; } // no event ever comes: the page is gone
      if (disk.hang === 'commit' && mode === 'readwrite') return;
      if (mode === 'readwrite' && [...work.get('texts').values()].reduce((n, v) => n + v.length, 0) > disk.full) {
        end(false, Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
        return;
      }
      end(true);
    };
    const step = () => {
      if (over) return;
      const next = waiting.shift();
      if (!next) { later(() => { if (!waiting.length) commit(); else step(); }); return; }
      open += 1;
      next.request.result = next.act(work.get(next.name));
      later(() => { open -= 1; if (over) return; next.request.onsuccess?.(); later(step); });
    };
    const ask = (name, act) => {
      if (over) throw Object.assign(new Error('over'), { name: 'TransactionInactiveError' });
      const request = { result: undefined, onsuccess: null, onerror: null };
      waiting.push({ name, act, request });
      return request;
    };
    const inside = (range) => ([k]) => !range || (k >= range.from && k <= range.to);
    const sorted = (m, range) => [...m].filter(inside(range)).sort(([a], [b]) => (a < b ? -1 : 1));
    tx.objectStore = (name) => ({
      get: (k) => ask(name, (m) => m.get(k)),
      put: (v, k) => ask(name, (m) => { m.set(k, structuredClone(v)); return k; }),
      delete: (k) => ask(name, (m) => { m.delete(k); }),
      clear: () => ask(name, (m) => { m.clear(); }),
      count: (r) => ask(name, (m) => (typeof r === 'string' ? Number(m.has(r)) : sorted(m, r).length)),
      getAll: (r) => ask(name, (m) => sorted(m, r).map(([, v]) => v)),
      getAllKeys: (r) => ask(name, (m) => sorted(m, r).map(([k]) => k)),
    });
    tx.abort = () => { if (over) throw new Error('over'); end(false); };
    turn.then(() => { work = new Map([...disk.data].map(([n, m]) => [n, new Map(m)])); step(); });
    return tx;
  }

  disk.open = () => {
    const request = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    if (disk.hang === 'open') return request;
    if (disk.refuse === 'throw') throw Object.assign(new Error('no'), { name: 'SecurityError' });
    if (disk.refuse) { later(() => { request.error = Object.assign(new Error('no'), { name: disk.refuse }); request.onerror?.(); }); return request; }
    later(() => {
      const db = {
        closed: false,
        close() { db.closed = true; },
        objectStoreNames: { contains: (n) => disk.data.has(n) },
        createObjectStore: (n) => { disk.data.set(n, new Map()); },
        transaction: (names, mode = 'readonly') => transaction(db, mode),
      };
      disk.opened.push(db);
      request.result = db;
      if (!disk.data) { disk.data = new Map(); request.onupgradeneeded?.(); }
      request.onsuccess?.();
    });
    return request;
  };
  disk.text = (key) => disk.data?.get('texts')?.get(key) ?? null;
  return disk;
}

/** A localStorage with room for ``room`` characters. */
export function fakeLocal(entries = {}, room = Infinity) {
  const m = new Map(Object.entries(entries));
  return {
    m,
    room,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem(k, v) {
      const used = [...m].reduce((n, [id, t]) => n + (id === k ? 0 : id.length + t.length), 0);
      if (used + k.length + String(v).length > this.room) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      m.set(k, String(v));
    },
    removeItem: (k) => { m.delete(k); },
  };
}
