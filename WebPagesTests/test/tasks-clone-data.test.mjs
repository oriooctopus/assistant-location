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
