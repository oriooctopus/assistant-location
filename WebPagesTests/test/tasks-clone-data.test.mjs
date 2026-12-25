// Data layer (tasks-data.js) against a fake fetch that behaves like the server's body cap: a batch the
// server would refuse must never be sent, and one op that cannot fit must not wedge the outbox.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIDB } from './tasks-clone-fakeidb.mjs';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../TasksCloneApp/web');
globalThis.indexedDB = makeIDB();
for (const f of ['tasks-core.js', 'tasks-data.js']) vm.runInThisContext(fs.readFileSync(path.join(web, f), 'utf8'), { filename: f });
const C = globalThis.TasksCore, D = globalThis.TasksData;
const MAX_BODY = 10 * 1024 * 1024;

function fakeServer() {
  const got = [], sizes = [];
  let seq = 0;
  const fetch = async (url, o) => {
    if (o.body.length > MAX_BODY) throw new Error('fetch failed'); // the real server destroys the request
    sizes.push(o.body.length);
    const { ops } = JSON.parse(o.body);
    got.push(...ops);
    return { ok: true, json: async () => ({ cursor: ++seq, lists: [], tasks: [], results: ops.map((x) => ({ opId: x.opId, status: 'applied' })) }) };
  };
  return { fetch, got, sizes };
}
let n = 0;
const mkStore = async (srv) => { const s = D.create({ fetch: srv.fetch, token: 't', dbName: 'data-test-' + ++n }); await s.ready(); return s; };

describe('outbox batching', () => {
  it('splits a large outbox so no request exceeds the cap, and delivers every op in order', async () => {
    const srv = fakeServer(), s = await mkStore(srv);
    s.dispatch('list.create', { id: 'L', title: 'L' });
    for (let i = 0; i < 12; i++) s.dispatch('task.create', { id: 't' + i, listId: 'L', title: 'x', details: 'y'.repeat(900_000) });
    await s.sync(); await s.idle();
    assert.ok(srv.sizes.length > 1, 'sent in several requests');
    assert.ok(Math.max(...srv.sizes) < MAX_BODY / 2, 'every request well under the cap: ' + srv.sizes);
    assert.deepEqual(srv.got.map((o) => o.id), ['L', ...Array.from({ length: 12 }, (_, i) => 't' + i)]);
    assert.equal(s.status().pending, 0);
  });
  it('an op too big for any request is rejected locally and later writes still go out', async () => {
    const srv = fakeServer(), s = await mkStore(srv);
    s.dispatch('list.create', { id: 'L', title: 'L' });
    s.dispatch('task.create', { id: 'huge', listId: 'L', title: 'big', details: 'x'.repeat(11 * 1024 * 1024) });
    s.dispatch('task.create', { id: 'after', listId: 'L', title: 'after' });
    await s.sync(); await s.idle();
    assert.deepEqual(srv.got.map((o) => o.id), ['L', 'after']);
    assert.equal(s.status().pending, 0); assert.equal(s.status().error, null);
    assert.equal(s.status().rejects.length, 1); assert.equal(s.status().rejects[0].op.id, 'huge');
    assert.equal(s.state().tasks.huge, undefined);
  });
});

// Upload server: /api/sync accepts everything, /api/files/<id> fails while `down`.
function fileServer() {
  const srv = fakeServer(), files = new Map();
  const state = { down: true, offline: false }, puts = [];
  const fetch = async (url, o) => {
    if (!url.includes('api/files/')) return srv.fetch(url, o);
    puts.push(url);
    if (state.offline) throw new TypeError('fetch failed');
    if (state.down) return { ok: false, status: 503 };
    files.set(url.split('/').pop(), Buffer.from(o.body).toString());
    return { ok: true, status: 200 };
  };
  return { fetch, got: srv.got, files, state, puts };
}
const rows = (dbName, store) => new Promise((done) => {
  const r = indexedDB.open(dbName, 2);
  r.onsuccess = () => { const q = r.result.transaction(store, 'readonly').objectStore(store).getAll(); q.onsuccess = () => done(q.result); };
});
const tick = () => new Promise((r) => setTimeout(r, 30));
const textFile = { name: 'a.txt', type: 'text/plain', size: 5, arrayBuffer: async () => new TextEncoder().encode('bytes').buffer };

describe('attachment uploads', () => {
  it('a failed upload stays listed with its bytes, and a new store over the same database sends them', async () => {
    const srv = fileServer(), dbName = 'data-test-up';
    const open = async () => { const s = D.create({ fetch: srv.fetch, token: 't', dbName }); await s.ready(); return s; };
    const first = await open();
    first.dispatch('list.create', { id: 'L', title: 'L' });
    first.dispatch('task.create', { id: 'T', listId: 'L', title: 'x' });
    const meta = first.attach('T', textFile);
    await first.sync(); await first.retryUploads(); await first.idle();
    assert.equal(first.uploadState(meta.id), 'failed');
    assert.equal(srv.files.size, 0);
    first.stop();
    srv.state.down = false;
    const second = await open();
    await second.sync(); await second.retryUploads(); await second.idle();
    assert.equal(srv.files.get(meta.id), 'bytes');
    assert.equal(second.uploadState(meta.id), null);
    assert.deepEqual(await rows(dbName, 'uploads'), [], 'the upload marker is gone');
    second.stop();
  });
  it('a server error backs off per file, doubling up to an hour; Retry resets it', async () => {
    const srv = fileServer(), s = D.create({ fetch: srv.fetch, token: 't', dbName: 'data-test-backoff' });
    await s.ready();
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      s.dispatch('task.create', { id: 'T', listId: 'L', title: 'x' });
      const meta = s.attach('T', textFile);
      const pass = async (ms) => { now += ms; await s.sync(); await s.idle(); await new Promise((r) => setTimeout(r, 30)); };
      await pass(0);
      assert.equal(srv.puts.length, 1);
      await pass(19000); assert.equal(srv.puts.length, 1, 'still backing off');
      await pass(2000); assert.equal(srv.puts.length, 2);
      await pass(21000); assert.equal(srv.puts.length, 2, 'second wait is longer');
      await pass(20000); assert.equal(srv.puts.length, 3);
      for (let i = 0; i < 12; i++) await pass(3600000);
      assert.equal(srv.puts.length, 15, 'never waits longer than an hour');
      await s.retryUploads(); assert.equal(srv.puts.length, 16, 'Retry sends at once');
      await pass(21000); assert.equal(srv.puts.length, 17, 'and starts the back-off over');
      assert.equal(s.uploadState(meta.id), 'failed');
    } finally { Date.now = real; }
  });
  it('with the network down nothing backs off: every pass tries again', async () => {
    const srv = fileServer(), s = D.create({ fetch: srv.fetch, token: 't', dbName: 'data-test-offline' });
    await s.ready();
    srv.state.offline = true;
    s.attach('T', textFile);
    for (let i = 0; i < 3; i++) { await s.sync(); await s.idle(); await new Promise((r) => setTimeout(r, 30)); }
    assert.equal(srv.puts.length, 3);
  });
  it('upgrading the version 1 database keeps its queued ops', async () => {
    const dbName = 'data-test-v1';
    await new Promise((done) => {
      const r = indexedDB.open(dbName, 1);
      r.onupgradeneeded = () => { for (const [n, k] of [['kv'], ['lists', 'id'], ['tasks', 'id'], ['outbox', 'q']]) r.result.createObjectStore(n, k && { keyPath: k }); };
      r.onsuccess = () => {
        const tx = r.result.transaction('outbox', 'readwrite');
        tx.objectStore('outbox').put({ q: 0, opId: 'old-1', ts: 1, type: 'list.create', id: 'OLD', title: 'kept' });
        tx.oncomplete = done;
      };
    });
    const srv = fakeServer(), s = D.create({ fetch: srv.fetch, token: 't', dbName });
    await s.ready(); await s.sync(); await s.idle();
    assert.deepEqual(srv.got.map((o) => o.id), ['OLD']);
    s.stop();
  });
});

describe('a failing IndexedDB', () => {
  const fail = (store) => { indexedDB.failPut = (n) => n === store; };
  it('one failed outbox write is reported, and later writes are still saved and synced', async () => {
    const srv = fakeServer(), dbName = 'data-test-idbfail';
    const s = D.create({ fetch: srv.fetch, token: 't', dbName });
    await s.ready();
    fail('outbox');
    s.dispatch('list.create', { id: 'first', title: 'first' });
    await s.idle().catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
    indexedDB.failPut = null;
    assert.equal(s.status().rejects.length, 1, 'the failed save is visible');
    s.dispatch('list.create', { id: 'second', title: 'second' });
    await s.sync(); await s.idle();
    assert.deepEqual(srv.got.map((o) => o.id), ['first', 'second']);
    assert.equal(s.status().pending, 0);
  });
  it('a downloaded file opens even when it cannot be cached', async () => {
    const s = D.create({ token: 't', dbName: 'data-test-idbcache', fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('bytes').buffer }) });
    await s.ready();
    fail('files');
    try {
      const blob = await s.fileBlob({ id: 'f1', mime: 'text/plain' });
      assert.equal(await blob.text(), 'bytes');
      const again = await s.fileBlob({ id: 'f1', mime: 'text/plain' });
      assert.equal(await again.text(), 'bytes');
    } finally { indexedDB.failPut = null; }
  });
  it('rows cached by the older app gain the new fields when the server sends them without them', async () => {
    const s = D.create({ token: 't', dbName: 'data-test-oldrows', fetch: async () => ({ ok: true, json: async () => ({ cursor: 1, lists: [], results: [], tasks: [{ id: 'T', listId: 'L', title: 'old' }] }) }) });
    await s.ready();
    await s.sync(); await s.idle();
    assert.deepEqual(s.state().tasks.T.attachments, []);
    assert.equal(s.state().tasks.T.deadline, null);
  });
});

describe('attach is sent only once it is on disk', () => {
  // A dispatch just before leaves a sync waiting on the older write: the case that sent the attach early.
  const setup = async (dbName) => {
    const srv = fileServer(); srv.state.down = false;
    // The task comes down from the server, so it stays in the view once the outbox is empty.
    const row = { id: 'T', listId: 'L', parentId: null, title: 'x', attachments: [], deadline: null, updatedAt: {} };
    const s = D.create({ token: 't', dbName, fetch: async (url, o) => {
      const r = await srv.fetch(url, o);
      if (url.includes('api/files/') || !o.body.includes('"seed"')) return r;
      return { ok: true, json: async () => ({ ...(await r.json()), tasks: [row] }) };
    } });
    await s.ready();
    s.dispatch('list.create', { id: 'L', title: 'seed' });
    await s.sync(); await s.idle(); await tick();
    s.dispatch('list.create', { id: 'M', title: 'M' });
    return { srv, s, attachSent: () => srv.got.filter((o) => o.type === 'task.attach').length };
  };
  it('shows the file at once but holds the op and bytes until the write commits', async () => {
    const { srv, s, attachSent } = await setup('data-test-held');
    let read;
    const meta = s.attach('T', { ...textFile, arrayBuffer: () => new Promise((r) => { read = r; }) });
    s.dispatch('task.update', { id: 'T', fields: { title: 'after' } });
    assert.equal(s.state().tasks.T.attachments.length, 1);
    await tick();
    assert.equal(attachSent(), 0);
    assert.equal(srv.puts.length, 0);
    assert.equal(s.uploadState(meta.id), 'uploading');
    read(await textFile.arrayBuffer());
    await s.idle(); await tick(); await s.sync(); await s.idle(); await tick();
    assert.equal(attachSent(), 1);
    assert.equal(srv.files.get(meta.id), 'bytes');
    assert.deepEqual(srv.got.slice(-3).map((o) => o.type), ['list.create', 'task.attach', 'task.update'], 'order kept');
    assert.deepEqual(await rows('data-test-held', 'outbox'), []);
  });
  it('a failed local write takes the file back and sends nothing', async () => {
    const { srv, s, attachSent } = await setup('data-test-attfail');
    indexedDB.failPut = (n) => n === 'files';
    try {
      const meta = s.attach('T', textFile);
      assert.equal(s.state().tasks.T.attachments.length, 1);
      s.dispatch('list.create', { id: 'behind', title: 'behind' });
      await tick();
      assert.equal(srv.got.at(-1).id, 'behind', 'what was held behind it is sent on its own');
      await s.sync(); await s.idle(); await tick(); await s.sync(); await s.idle();
      assert.equal(attachSent(), 0);
      assert.equal(srv.puts.length, 0);
      assert.deepEqual(s.state().tasks.T.attachments, []);
      assert.equal(s.uploadState(meta.id), null);
      assert.equal(s.status().pending, 0);
      assert.match(s.status().rejects[0].error, /a\.txt: QuotaExceededError/);
      assert.deepEqual(await rows('data-test-attfail', 'outbox'), []);
    } finally { indexedDB.failPut = null; }
  });
  it('an attach that cannot even be queued leaves no pending upload', async () => {
    const { s } = await setup('data-test-attthrow');
    const { applyOp, uuid } = C;
    C.applyOp = () => { throw new Error('bad op'); };
    C.uuid = () => 'never-queued';
    try { assert.throws(() => s.attach('T', textFile), /bad op/); } finally { C.applyOp = applyOp; C.uuid = uuid; }
    assert.equal(s.uploadState('never-queued'), null);
  });
  // The uploader is mid-way through file A when file B is attached and still being read; A then fails.
  const busyUploader = async (dbName) => {
    let failA, puts = 0;
    const srv = fileServer(); srv.state.down = false;
    const s = D.create({ token: 't', dbName, fetch: (url, o) => (url.includes('api/files/') && !puts++
      ? new Promise((r) => { failA = () => r({ ok: false, status: 503 }); }) : srv.fetch(url, o)) });
    await s.ready();
    s.attach('T', textFile);
    await tick();
    let read, unreadable;
    const b = s.attach('T', { ...textFile, arrayBuffer: () => new Promise((r, j) => { read = r; unreadable = j; }) });
    await tick();
    failA();
    await tick();
    return { srv, s, b, read, unreadable };
  };
  it('a file read while the uploader was busy is sent as soon as it is on disk', async () => {
    const { srv, b, read } = await busyUploader('data-test-busy');
    read(await textFile.arrayBuffer());
    await tick(); await tick();
    assert.equal(srv.files.get(b.id), 'bytes');
  });
  it('an unreadable file leaves no upload behind, even with the uploader busy', async () => {
    const { s, b, unreadable } = await busyUploader('data-test-busybad');
    unreadable(new Error('cannot read'));
    await tick(); await tick();
    assert.equal(s.uploadState(b.id), null);
    assert.equal(s.status().rejects.length, 1);
  });
});
