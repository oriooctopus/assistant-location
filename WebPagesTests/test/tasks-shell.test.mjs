// tasks-shell.js (TasksCloneApp/) is injected by the iOS shell on top of the web UI. Run in a vm with a
// fake window/IndexedDB: what it posts to native (widget snapshot, outbox handoff) is the contract with
// TasksCloneStateStore.m.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../../TasksCloneApp/tasks-shell.js', import.meta.url), 'utf8');

function boot({ state, outbox = [], ready = true }) {
  const posted = [];
  let listener = null;
  const listeners = {};
  const doc = { documentElement: { dataset: ready ? { ready: '1' } : {} }, visibilityState: 'visible',
    addEventListener: (n, f) => { listeners['doc:' + n] = f; } };
  const win = {
    webkit: { messageHandlers: { tasksShell: { postMessage: (m) => posted.push(m) } } },
    TasksStore: { state: () => state, subscribe: (f) => { listener = f; } },
    addEventListener: (n, f) => { listeners['win:' + n] = f; },
    indexedDB: { open: (name) => {
      const req = { };
      win.openedDb = name;
      setImmediate(() => {
        const store = { getAll: () => { const g = {}; setImmediate(() => { g.result = outbox.map((o) => ({ ...o })); g.onsuccess(); }); return g; } };
        req.result = { transaction: () => ({ objectStore: (s) => { assert.equal(s, 'outbox'); return store; } }), close() {} };
        req.onsuccess();
      });
      return req;
    } },
    setTimeout, clearTimeout, JSON, Object, Array, MutationObserver: class { observe() {} },
  };
  win.window = win; win.document = doc;
  vm.runInNewContext(SRC, win);
  return { posted, win, change: () => listener(), fire: (n) => listeners[n]() , setState: (s) => { state = s; }, doc };
}

const task = (id, over = {}) => ({ id, listId: 'L1', parentId: null, title: id, dueDate: null, starred: false, position: 1, completed: false, deleted: false, ...over });
const baseState = () => ({
  lists: { L1: { id: 'L1', title: 'My Tasks', position: 1, deleted: false }, L2: { id: 'L2', title: 'Gone', position: 2, deleted: true } },
  tasks: { a: task('a', { position: 2 }), b: task('b', { completed: true }), c: task('c', { parentId: 'a' }), d: task('d', { deleted: true }), e: task('e', { listId: 'L2' }), f: task('f', { dueDate: '2026-12-25', starred: true, extra: 'x' }) },
});

test('snapshot posts only open top-level tasks of live lists, with just the widget fields', () => {
  const { posted } = boot({ state: baseState() });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].method, 'snapshot');
  const { lists, tasks } = posted[0].params;
  assert.deepEqual(lists, [{ id: 'L1', title: 'My Tasks', position: 1 }]);
  assert.deepEqual(tasks.map((t) => t.id).sort(), ['a', 'f']);
  assert.deepEqual(tasks.find((t) => t.id === 'f'), { id: 'f', listId: 'L1', title: 'f', dueDate: '2026-12-25', starred: true, position: 1 });
});

test('a store change reposts after the debounce, an identical state does not', async () => {
  const s = boot({ state: baseState() });
  s.change();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(s.posted.length, 1, 'same snapshot is not reposted');
  delete s.win.TasksStore.state().tasks.a;
  s.change();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(s.posted.length, 2);
  assert.deepEqual(s.posted[1].params.tasks.map((t) => t.id), ['f']);
});

test('an empty (not yet synced) store posts nothing, so the widget keeps its last snapshot', () => {
  const { posted } = boot({ state: { lists: {}, tasks: {} } });
  assert.equal(posted.length, 0);
});

test('going to the background hands the queued ops to native in order, without the queue key', async () => {
  const outbox = [{ q: 2, opId: 'o2', ts: 2, type: 'task.complete', id: 'a' }, { q: 1, opId: 'o1', ts: 1, type: 'task.create', id: 'a', title: 'x' }];
  const s = boot({ state: baseState(), outbox });
  s.doc.visibilityState = 'hidden';
  s.fire('doc:visibilitychange');
  await new Promise((r) => setTimeout(r, 20));
  const handoff = s.posted.find((m) => m.method === 'handoff');
  assert.ok(handoff, 'handoff posted');
  assert.deepEqual(handoff.params.ops.map((o) => o.opId), ['o1', 'o2']);
  assert.ok(handoff.params.ops.every((o) => !('q' in o)));
  assert.equal(s.win.openedDb, 'tasks-clone');
});

test('an empty outbox posts no handoff', async () => {
  const s = boot({ state: baseState(), outbox: [] });
  s.fire('win:pagehide');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.posted.filter((m) => m.method === 'handoff').length, 0);
});

// A native view over the web view cannot be dimmed by the page: a strip over the status bar stayed white behind sheets.
test('the view controller lays nothing native over the status bar', () => {
  const vc = fs.readFileSync(new URL('../../TasksCloneApp/TasksCloneViewController.m', import.meta.url), 'utf8');
  assert.doesNotMatch(vc, /safeAreaLayoutGuide|statusStrip/);
});

test('the view controller holds the web view still when iOS pans it for the keyboard', () => {
  const vc = fs.readFileSync(new URL('../../TasksCloneApp/TasksCloneViewController.m', import.meta.url), 'utf8');
  assert.match(vc, /scrollView\.delegate = self/);
  assert.match(vc, /scrollViewDidScroll:[\s\S]{0,160}contentOffset = CGPointZero/);
});
