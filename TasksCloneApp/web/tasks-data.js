// Tasks data layer: IndexedDB mirror of the server rows + a durable outbox of ops.
// Every dispatch applies to the in-memory view synchronously (the UI reads it on the same
// frame), then persists the op and syncs in the background. The view is always
// server rows (`base`) with the queued outbox ops replayed on top.
(function (root) {
  'use strict';
  var C = root.TasksCore;
  var BATCH = 500;
  // The server drops a request body over 10M chars; stay far under it and split bigger outboxes into several posts.
  var BATCH_CHARS = 2000000;

  function idb(req) {
    return new Promise(function (res, rej) { req.onsuccess = function () { res(req.result); }; req.onerror = function () { rej(req.error); }; });
  }
  function txDone(tx) {
    return new Promise(function (res, rej) { tx.oncomplete = res; tx.onerror = function () { rej(tx.error); }; tx.onabort = function () { rej(tx.error); }; });
  }
  function openDb(name, onBlocked) {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(name, 2);
      // Each version only adds its own stores: an existing outbox must survive every upgrade.
      r.onupgradeneeded = function (e) {
        var d = r.result;
        if (e.oldVersion < 1) {
          d.createObjectStore('kv'); d.createObjectStore('lists', { keyPath: 'id' });
          d.createObjectStore('tasks', { keyPath: 'id' }); d.createObjectStore('outbox', { keyPath: 'q' });
        }
        d.createObjectStore('files'); d.createObjectStore('uploads');
      };
      r.onblocked = onBlocked; // resolves once the other windows close
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }

  // Rows cached by an older version of the app lack the newer fields.
  function withFields(t) { return t.attachments ? t : Object.assign({ deadline: null, attachments: [] }, t); }

  function create(cfg) {
    var db, base = C.newState(), view = C.newState(), outbox = [], cursor = 0, qn = 0;
    var back = {}, tried = {}, writing = {}; // per file id: upload back-off, sent this pass, bytes not yet on disk
    var pending = {}, uploader = null, listeners = [], synced = false, syncing = null, lastError = null, rejects = [], wq = Promise.resolve(), timer = null;
    var url = function (p) { return (cfg.baseUrl || '.') + '/' + p; };
    var headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token };
    var fetcher = cfg.fetch || function (u, o) { return root.fetch(u, o); };

    function emit() { listeners.forEach(function (f) { f(); }); }
    function persist(fn) {
      var p = wq.then(fn);
      wq = p.catch(function () {}); // one failed write must not stop every later one; the caller reports it
      return p;
    }
    function rebuild() {
      view = C.copyState(base);
      outbox.forEach(function (op) { C.applyOp(view, op); });
    }
    function status() { return { synced: synced, pending: outbox.length, syncing: !!syncing, error: lastError, rejects: rejects }; }

    async function load() {
      db = await openDb(cfg.dbName || 'tasks-clone', cfg.onBlocked);
      var tx = db.transaction(['kv', 'lists', 'tasks', 'outbox', 'uploads'], 'readonly');
      var got = await Promise.all([idb(tx.objectStore('kv').get('cursor')), idb(tx.objectStore('lists').getAll()),
        idb(tx.objectStore('tasks').getAll()), idb(tx.objectStore('outbox').getAll()), idb(tx.objectStore('uploads').getAll())]);
      got[4].forEach(function (id) { pending[id] = 'uploading'; });
      cursor = got[0] || 0;
      got[1].forEach(function (l) { base.lists[l.id] = l; });
      got[2].forEach(function (t) { base.tasks[t.id] = withFields(t); });
      outbox = got[3].sort(function (a, b) { return a.q - b.q; });
      qn = outbox.length ? outbox[outbox.length - 1].q + 1 : 0;
      rebuild();
    }

    // The tap path: applies to the view and notifies subscribers synchronously.
    function enqueue(type, fields) {
      var op = C.makeOp(type, fields);
      C.applyOp(view, op);
      var rec = Object.assign({ q: qn++ }, op);
      outbox.push(rec);
      return rec;
    }
    function dispatch(type, fields) {
      var rec = enqueue(type, fields);
      persist(function () { var tx = db.transaction('outbox', 'readwrite'); tx.objectStore('outbox').put(rec); return txDone(tx); }).catch(function (e) {
        // Still in memory, so it syncs if the app stays open, but a reload would lose it: tell the user.
        rejects.push({ type: rec.type, error: 'not saved on this device: ' + ((e && e.message) || e), op: rec });
        emit();
      });
      emit();
      sync();
      return rec;
    }

    // ---------------- attachment bytes ----------------
    // `files` caches bytes by file id (ArrayBuffer: WebKit cannot always store a Blob); `uploads` lists the ids
    // the server has not acknowledged. Both are written in the same transaction as the attach op, and until that
    // commits the op shows in the view but is `held`: neither it (nor anything after it) nor the file is sent.
    function attach(taskId, file) {
      var meta = { id: C.uuid(), name: file.name.slice(-C.LIMITS.fileName), mime: file.type, size: file.size };
      var rec = enqueue('task.attach', { id: taskId, file: meta });
      rec.held = writing[meta.id] = true;
      pending[meta.id] = 'uploading';
      persist(async function () {
        try {
          var buf = await file.arrayBuffer();
          var tx = db.transaction(['files', 'uploads', 'outbox'], 'readwrite');
          tx.objectStore('files').put({ buf: buf, mime: meta.mime }, meta.id);
          tx.objectStore('uploads').put(meta.id, meta.id);
          var stored = Object.assign({}, rec); delete stored.held;
          tx.objectStore('outbox').put(stored);
          await txDone(tx);
          delete rec.held; delete writing[meta.id];
          sync(); // not awaited: it waits for this write itself
        } catch (e) { // unreadable file or full disk: take the chip back and say why
          delete pending[meta.id]; delete writing[meta.id];
          outbox = outbox.filter(function (o) { return o !== rec; });
          rejects.push({ type: rec.type, error: meta.name + ': ' + ((e && e.message) || e), op: rec });
          rebuild(); emit();
          sync(); // whatever was waiting behind it can go
        }
      });
      emit();
      sync();
      return meta;
    }
    async function cached(id) {
      await wq;
      return idb(db.transaction('files', 'readonly').objectStore('files').get(id));
    }
    async function upload(id) {
      var got = await cached(id);
      if (!got) throw new Error('no local bytes for pending upload ' + id);
      var r = await fetcher(url('api/files/' + id), { method: 'PUT', headers: { Authorization: headers.Authorization }, body: got.buf });
      if (!r.ok) throw Object.assign(new Error('upload ' + r.status), { http: true });
      await persist(function () { var tx = db.transaction('uploads', 'readwrite'); tx.objectStore('uploads').delete(id); return txDone(tx); });
    }
    // Sends every pending file once; a failure stays listed, shows on its chip and is retried by a later sync. A file
    // the server answered with an error waits twice as long each time (up to an hour); with no network it does not.
    function pushUploads() {
      if (uploader || !Object.keys(pending).length) return uploader;
      tried = {};
      uploader = (async function () {
        var id;
        var due = function (k) { return !tried[k] && !writing[k] && !(back[k] && back[k].until > Date.now()); };
        try {
          await wq;
          while ((id = Object.keys(pending).find(due))) {
            tried[id] = true;
            if (pending[id] !== 'uploading') { pending[id] = 'uploading'; emit(); }
            try { await upload(id); delete pending[id]; delete back[id]; }
            catch (e) {
              console.error(e); pending[id] = 'failed';
              if (e.http) {
                var wait = back[id] ? Math.min(3600000, back[id].wait * 2) : 20000;
                back[id] = { wait: wait, until: Date.now() + wait };
              }
            }
            emit();
          }
        } finally { uploader = null; }
      })();
      return uploader;
    }
    // A tap on Retry: everything is due again, and the chips show it on this frame.
    function retryUploads() {
      back = {}; tried = {};
      Object.keys(pending).forEach(function (id) { pending[id] = 'uploading'; });
      emit();
      return pushUploads();
    }
    // The bytes as a Blob, fetched and cached if this device doesn't hold them. null: not uploaded by the other device yet.
    async function fileBlob(meta) {
      var got = await cached(meta.id);
      if (got) return new Blob([got.buf], { type: got.mime });
      var r = await fetcher(url('api/files/' + meta.id), { headers: { Authorization: headers.Authorization } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('download ' + r.status);
      var buf = await r.arrayBuffer();
      // Only a cache: the file opens whether or not it can be kept.
      persist(function () { var tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put({ buf: buf, mime: meta.mime }, meta.id); return txDone(tx); })
        .catch(function (e) { console.warn('file not cached: ' + ((e && e.message) || e)); });
      return new Blob([buf], { type: meta.mime });
    }

    async function post(ops) {
      var r = await fetcher(url('api/sync'), { method: 'POST', headers: headers, body: JSON.stringify({ since: cursor, ops: ops }) });
      if (!r.ok) throw new Error('sync ' + r.status);
      return r.json();
    }

    // The longest prefix of the outbox that fits one request.
    function nextBatch() {
      var sent = [], chars = 0;
      for (var i = 0; i < outbox.length && sent.length < BATCH && !outbox[i].held; i++) {
        chars += JSON.stringify(outbox[i]).length;
        if (chars > BATCH_CHARS) break;
        sent.push(outbox[i]);
      }
      return sent;
    }
    // A single op that cannot fit a request would wedge every later write: reject it locally, like a server rejection.
    async function dropOversized() {
      var o = outbox[0];
      rejects.push({ type: o.type, error: 'op larger than a request', op: o });
      outbox = outbox.slice(1);
      await persist(function () { var tx = db.transaction('outbox', 'readwrite'); tx.objectStore('outbox').delete(o.q); return txDone(tx); });
      rebuild(); emit();
    }

    function sync() {
      pushUploads();
      if (syncing) return syncing;
      syncing = (async function () {
        try {
          for (;;) {
            await wq;
            var sent = nextBatch();
            if (!sent.length && outbox.length) { if (!outbox[0].held) await dropOversized(); continue; } // held: the wait above covers its write
            var j;
            try { j = await post(sent.map(function (o) { var c = Object.assign({}, o); delete c.q; return c; })); }
            catch (e) { lastError = e.message || String(e); emit(); return; }
            lastError = null; synced = true;
            j.results.forEach(function (r, i) {
              if (r.status === 'rejected') rejects.push({ type: sent[i].type, error: r.error, op: sent[i] });
            });
            outbox = outbox.filter(function (o) { return sent.indexOf(o) < 0; });
            j.lists.forEach(function (l) { base.lists[l.id] = l; });
            j.tasks.forEach(function (t) { base.tasks[t.id] = withFields(t); });
            cursor = j.cursor;
            var persisted = persist(function () {
              var tx = db.transaction(['kv', 'lists', 'tasks', 'outbox'], 'readwrite');
              sent.forEach(function (o) { tx.objectStore('outbox').delete(o.q); });
              j.lists.forEach(function (l) { tx.objectStore('lists').put(l); });
              j.tasks.forEach(function (t) { tx.objectStore('tasks').put(t); });
              tx.objectStore('kv').put(cursor, 'cursor');
              return txDone(tx);
            });
            rebuild(); emit(); // render before the IndexedDB commit finishes
            await persisted;
            if (!outbox.length) return;
          }
        } catch (e) { // the local mirror could not be written; a reload re-sends, which the server ignores by opId
          console.error(e); lastError = 'not saved on this device: ' + (e.message || e);
        } finally { syncing = null; emit(); }
      })();
      emit();
      return syncing;
    }

    async function history(type, id) {
      var r = await fetcher(url('api/history?type=' + type + '&id=' + encodeURIComponent(id)), { headers: headers });
      if (!r.ok) throw new Error('history ' + r.status);
      return (await r.json()).changes;
    }

    function start() {
      var kick = function () { if (document.visibilityState !== 'hidden') sync(); };
      root.addEventListener('online', kick);
      document.addEventListener('visibilitychange', kick);
      root.addEventListener('pageshow', kick);
      timer = setInterval(kick, 20000);
      sync();
    }

    return {
      ready: load, start: start, dispatch: dispatch, sync: sync, history: history,
      attach: attach, fileBlob: fileBlob, uploadState: function (id) { return pending[id] || null; }, retryUploads: retryUploads,
      state: function () { return view; },
      status: status,
      dismissRejects: function () { rejects = []; emit(); },
      subscribe: function (f) { listeners.push(f); },
      idle: function () { return wq; },
      stop: function () { clearInterval(timer); }
    };
  }

  root.TasksData = { create: create };
})(typeof window !== 'undefined' ? window : globalThis);
