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
  const state = { down: true };
  const fetch = async (url, o) => {
    if (!url.includes('api/files/')) return srv.fetch(url, o);
    if (state.down) return { ok: false, status: 503 };
    files.set(url.split('/').pop(), Buffer.from(o.body).toString());
    return { ok: true, status: 200 };
  };
  return { fetch, got: srv.got, files, state };
}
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
    second.stop();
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
