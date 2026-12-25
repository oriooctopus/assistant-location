// minimal IndexedDB fake sufficient for tasks-data.js
export function makeIDB() {
  const dbs = {};
  const later = (f) => setTimeout(f, 0);
  const mkReq = (fn) => { const r = {}; later(() => { try { r.result = fn(); r.onsuccess && r.onsuccess(); } catch (e) { r.error = e; r.onerror && r.onerror(); } }); return r; };
  // failPut(storeName) -> true makes that transaction fail, as a full disk would.
  return { failPut: null, open(name, version = 1) {
    const idb = this;
    const r = {};
    later(() => {
      const data = dbs[name] || (dbs[name] = { stores: {}, keyPaths: {}, version: 0 });
      const oldVersion = data.version;
      const db = {
        createObjectStore(n, o) { data.stores[n] = new Map(); data.keyPaths[n] = o && o.keyPath; },
        transaction(names) {
          const tx = {};
          let failed = null;
          const writes = []; // applied together on commit, dropped on failure, as a real transaction
          tx.objectStore = (n) => ({
            get: (k) => mkReq(() => data.stores[n].get(k)),
            getAll: () => mkReq(() => [...data.stores[n].values()]),
            put: (v, k) => { if (idb.failPut?.(n)) { failed = new Error('QuotaExceededError: ' + n); return; } const key = data.keyPaths[n] ? v[data.keyPaths[n]] : k; const val = structuredClone(v); writes.push(() => data.stores[n].set(key, val)); },
            delete: (k) => { writes.push(() => data.stores[n].delete(k)); },
          });
          later(() => later(() => { if (failed) { tx.error = failed; tx.onerror && tx.onerror(); } else { writes.forEach((w) => w()); tx.oncomplete && tx.oncomplete(); } }));
          return tx;
        } };
      r.result = db;
      if (oldVersion < version) { data.version = version; r.onupgradeneeded && r.onupgradeneeded({ oldVersion }); }
      r.onsuccess && r.onsuccess();
    });
    return r;
  } };
}
