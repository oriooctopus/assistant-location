// minimal IndexedDB fake sufficient for tasks-data.js
export function makeIDB() {
  const dbs = {};
  const later = (f) => setTimeout(f, 0);
  const mkReq = (fn) => { const r = {}; later(() => { try { r.result = fn(); r.onsuccess && r.onsuccess(); } catch (e) { r.error = e; r.onerror && r.onerror(); } }); return r; };
  return { open(name, version = 1) {
    const r = {};
    later(() => {
      const data = dbs[name] || (dbs[name] = { stores: {}, keyPaths: {}, version: 0 });
      const oldVersion = data.version;
      const db = {
        createObjectStore(n, o) { data.stores[n] = new Map(); data.keyPaths[n] = o && o.keyPath; },
        transaction(names) {
          const tx = {};
          tx.objectStore = (n) => ({
            get: (k) => mkReq(() => data.stores[n].get(k)),
            getAll: () => mkReq(() => [...data.stores[n].values()]),
            put: (v, k) => { const key = data.keyPaths[n] ? v[data.keyPaths[n]] : k; data.stores[n].set(key, structuredClone(v)); },
            delete: (k) => { data.stores[n].delete(k); },
          });
          later(() => later(() => tx.oncomplete && tx.oncomplete()));
          return tx;
        } };
      r.result = db;
      if (oldVersion < version) { data.version = version; r.onupgradeneeded && r.onupgradeneeded({ oldVersion }); }
      r.onsuccess && r.onsuccess();
    });
    return r;
  } };
}
