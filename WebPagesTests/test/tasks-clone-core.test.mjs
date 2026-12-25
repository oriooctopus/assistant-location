// Core logic (no DOM): the optimistic op twin, views, and parity of the repeat engine with the server's.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER } from './tasks-clone-env.mjs';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../TasksCloneApp/web/tasks-core.js');
vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
const C = globalThis.TasksCore;
if (!C) throw new Error('tasks-core.js did not define TasksCore');

let S, n;
const op = (type, f) => { const o = C.makeOp(type, f); C.applyOp(S, o); return o; };
const mk = (title, extra = {}) => { const id = 't' + n++; op('task.create', { id, listId: 'L', title, ...extra }); return id; };
const order = (parent = null) => C.siblings(S, 'L', parent).map((t) => t.title);

beforeEach(() => { S = C.newState(); n = 0; C.env.now = () => 1_700_000_000_000; op('list.create', { id: 'L', title: 'A' }); op('list.create', { id: 'M', title: 'B' }); });

describe('tasks core', () => {
  it('staleTasks: this list only, over 30 days, never a parent with an open repeating subtask', () => {
    const ago = (d) => C.addDays(C.today(), -d);
    mk('edge', { dueDate: ago(30) }); mk('over', { dueDate: ago(31) });
    const p = mk('parent', { dueDate: ago(40) });
    mk('repeats', { parentId: p, dueDate: ago(1), repeat: { freq: 'daily', interval: 1, end: { type: 'never' } } });
    op('task.create', { id: 'other', listId: 'M', title: 'other list', dueDate: ago(40) });
    const got = C.staleTasks(S, 'L');
    assert.deepEqual(got.roots.map((t) => t.title), ['over']);
    assert.equal(got.count, 1);
  });
  it('create places at the end by default, first with afterId null, after a sibling with its id', () => {
    mk('a'); mk('b'); mk('c', { afterId: null }); mk('d', { afterId: 't0' });
    assert.deepEqual(order(), ['c', 'a', 'd', 'b']);
  });
  it('complete cascades to open subtasks; uncomplete reopens only the ones that completion flipped', () => {
    const p = mk('p'); const s = mk('s', { parentId: p }); const early = mk('early', { parentId: p });
    C.env.now = () => 1_700_000_000_000; op('task.complete', { id: early });
    C.env.now = () => 1_700_000_005_000; op('task.complete', { id: p });
    assert.equal(S.tasks[s].completed, true);
    op('task.uncomplete', { id: p });
    assert.equal(S.tasks[p].completed, false);
    assert.equal(S.tasks[s].completed, false);
    assert.equal(S.tasks[early].completed, true);
  });
  it('completing a repeating task spawns the next instance under the client id; uncomplete removes it', () => {
    const id = mk('r', { dueDate: '2026-12-06', repeat: { freq: 'daily', interval: 2, end: { type: 'never' } } });
    op('task.complete', { id, nextId: 'next' });
    assert.equal(S.tasks.next.dueDate, '2026-12-08');
    assert.equal(S.tasks[id].spawnedId, 'next');
    op('task.uncomplete', { id });
    assert.equal(S.tasks.next.deleted, true);
  });
  it('indent goes under the nearest top-level task above, outdent lands right after the parent', () => {
    mk('a'); mk('b'); mk('c');
    op('task.indent', { id: 't1' });
    assert.deepEqual(order(), ['a', 'c']); assert.deepEqual(order('t0'), ['b']);
    op('task.outdent', { id: 't1' });
    assert.deepEqual(order(), ['a', 'b', 'c']);
  });
  it('a task with subtasks cannot be indented and the first task has nothing above', () => {
    mk('a'); mk('b'); mk('c');
    op('task.indent', { id: 't1' });
    op('task.indent', { id: 't0' });
    assert.equal(S.tasks.t0.parentId, null);
    op('task.indent', { id: 't1' });
    assert.equal(S.tasks.t1.parentId, 't0');
  });
  it('move takes subtasks along; delete and restore round-trip with subtasks', () => {
    const p = mk('p'); const s = mk('s', { parentId: p });
    op('task.move', { id: p, listId: 'M' });
    assert.equal(S.tasks[s].listId, 'M');
    op('task.delete', { id: p });
    assert.equal(S.tasks[s].deleted, true);
    op('task.restore', { id: p });
    assert.equal(S.tasks[s].deleted, false);
  });
  it('clearing the due date clears time and repeat', () => {
    const id = mk('x', { dueDate: '2026-12-06', dueTime: '09:30', repeat: { freq: 'daily', interval: 1, end: { type: 'never' } } });
    op('task.update', { id, fields: { dueDate: null } });
    assert.deepEqual([S.tasks[id].dueTime, S.tasks[id].repeat], [null, null]);
  });
  it('list view splits open and completed, sorts per mode, and hides tasks of deleted lists', () => {
    const a = mk('b-task', { dueDate: '2026-12-09' }); mk('a-task'); const c = mk('c-task', { dueDate: '2026-12-07' });
    op('task.update', { id: a, fields: { starred: true } });
    op('task.complete', { id: c });
    const titles = (mode) => { op('list.update', { id: 'L', fields: { sort: mode } }); return C.listView(S, S.lists.L).open.map((g) => g.task.title); };
    assert.deepEqual(titles('my'), ['b-task', 'a-task']);
    assert.deepEqual(titles('title'), ['a-task', 'b-task']);
    assert.deepEqual(titles('date'), ['b-task', 'a-task']);
    assert.deepEqual(titles('starred'), ['b-task', 'a-task']);
    assert.equal(C.listView(S, S.lists.L).done.length, 1);
    op('list.delete', { id: 'L' });
    assert.equal(C.starredView(S).length, 0);
  });
  it('makeOp timestamps strictly increase within one millisecond', () => {
    const a = C.makeOp('task.delete', { id: 'x' }), b = C.makeOp('task.delete', { id: 'x' });
    assert.ok(b.ts > a.ts);
  });
  it('labels: today/tomorrow, time, overdue', () => {
    C.env.now = () => new Date(2026, 11, 6, 12, 0).getTime();
    assert.equal(C.dateLabel('2026-12-06'), 'Today');
    assert.equal(C.dateLabel('2026-12-07', '15:05'), 'Tomorrow, 3:05 PM');
    assert.equal(C.overdue({ dueDate: '2026-12-05', completed: false }), true);
    assert.equal(C.overdue({ dueDate: '2026-12-06', dueTime: '13:00', completed: false }), false);
  });
});

describe('repeat parity with the server engine', { skip: !fs.existsSync(path.join(path.dirname(SERVER), 'repeat.mjs')) && 'server repeat.mjs not found' }, () => {
  it('nextOccurrence matches the server for a spread of rules and dates', async () => {
    const R = await import(path.join(path.dirname(SERVER), 'repeat.mjs'));
    const rules = [];
    for (const freq of ['daily', 'weekly', 'monthly', 'yearly']) for (const interval of [1, 2, 3]) for (const end of [{ type: 'never' }, { type: 'count', count: 3 }, { type: 'count', count: 1 }, { type: 'date', date: '2027-02-10' }]) {
      rules.push({ freq, interval, end });
      if (freq === 'weekly') rules.push({ freq, interval, end, byDay: [1, 3, 5] }, { freq, interval, end, byDay: [0] });
    }
    let checked = 0;
    for (const rule of rules) for (const date of ['2026-12-06', '2027-01-31', '2028-02-29', '2026-12-31', '2027-02-10']) {
      assert.deepEqual(C.nextOccurrence(rule, date), R.nextOccurrence(rule, date), JSON.stringify([rule, date]));
      checked++;
    }
    assert.ok(checked > 300);
  });
});

describe('data-integrity invariants (optimistic twin of the server rules)', () => {
  const R = (extra = {}) => ({ freq: 'daily', interval: 1, end: { type: 'never' }, ...extra });
  const unique = () => {
    const seen = {};
    for (const t of C.allTasks(S).filter((x) => !x.deleted)) {
      const k = t.listId + '/' + t.parentId + '/' + t.position;
      assert.equal(seen[k], undefined, 'duplicate position ' + k + ': ' + seen[k] + ' and ' + t.id);
      seen[k] = t.id;
    }
  };
  const shown = () => {
    const inList = C.liveLists(S).flatMap((l) => { const v = C.listView(S, l); return v.open.flatMap((o) => [o.task, ...o.subs]).concat(v.done).map((t) => t.id); });
    return new Set(inList);
  };

  it('A: a subtask restored under a deleted parent becomes top level and shows in the list', () => {
    const p = mk('p'); const c = mk('c', { parentId: p, starred: true }); mk('o');
    op('task.delete', { id: p }); op('task.restore', { id: c });
    assert.equal(S.tasks[c].parentId, null); assert.equal(S.tasks[c].deleted, false);
    assert.ok(shown().has(c)); unique();
  });
  it('A: creating under a deleted parent is a no-op, like the server rejection', () => {
    const p = mk('p'); op('task.delete', { id: p });
    op('task.create', { id: 'late', listId: 'L', parentId: p, title: 'late' });
    assert.equal(S.tasks.late, undefined);
  });
  it('A: no view shows a task the list view hides (starred view vs list view with an orphan row)', () => {
    const p = mk('p'); const c = mk('c', { parentId: p, starred: true }); op('task.delete', { id: p });
    // the row as a stale server could leave it: live subtask under a deleted parent
    S.tasks[c] = { ...S.tasks[c], deleted: false };
    assert.ok(!shown().has(c));
    assert.deepEqual(C.starredView(S).map((t) => t.id), []);
  });
  it('B: a deleted subtask follows its parent to another list', () => {
    const p = mk('p'); const c = mk('c', { parentId: p });
    op('task.delete', { id: c }); op('task.move', { id: p, listId: 'M' });
    assert.equal(S.tasks[c].listId, 'M');
  });
  it('C: the spawned occurrence gets its own position, right after the original', () => {
    const r = mk('r', { dueDate: '2026-12-13', repeat: R() }); const q = mk('q');
    op('task.complete', { id: r, nextId: 'r2' });
    assert.ok(S.tasks[r].position < S.tasks.r2.position && S.tasks.r2.position < S.tasks[q].position); unique();
  });
  it('C: 70 inserts after one anchor stay unique and in insertion order', () => {
    const a = mk('a'); mk('b');
    for (let i = 0; i < 70; i++) mk('n' + i, { afterId: a });
    unique();
    assert.deepEqual(order(), ['a', ...Array.from({ length: 70 }, (_, i) => 'n' + (69 - i)), 'b']);
  });
  it('D: interval clamp and the end of the calendar', () => {
    assert.deepEqual([C.clampInterval('99999999'), C.clampInterval('0'), C.clampInterval(''), C.clampInterval('7')], [999, 1, 1, 7]);
    assert.equal(C.nextOccurrence(R({ interval: 999 }), '9999-12-31'), null);
    const id = mk('r', { dueDate: '2026-12-13', repeat: R({ interval: 999 }) });
    op('task.complete', { id, nextId: 'n2' }); // must not throw, and the tap does something
    assert.equal(S.tasks[id].completed, true);
  });
  it('E: field limits match the server', () => {
    assert.deepEqual([C.LIMITS.title, C.LIMITS.details], [1000, 100000]);
  });
});

describe('deadline and attachments: the optimistic twin agrees with the server', () => {
  const A = '0f8fad5b-d9cb-469f-a165-70867728950e', B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const file = (id) => ({ id, name: id.slice(0, 4) + '.txt', mime: 'text/plain', size: 3 });
  it('gives the same deadline and files after the same ops, detach beating a replayed attach', async () => {
    const { createStore } = await import(path.join(path.dirname(SERVER), 'store.mjs'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-parity-'));
    const server = createStore(path.join(dir, 'db.sqlite'));
    try {
      const ops = [
        ['list.create', { id: 'L', title: 'A' }],
        ['task.create', { id: 'r', listId: 'L', title: 'r', deadline: '2026-12-30', dueDate: '2026-12-06', repeat: { freq: 'daily', interval: 1, end: { type: 'never' } } }],
        ['task.attach', { id: 'r', file: file(A) }], ['task.attach', { id: 'r', file: file(B) }],
        ['task.detach', { id: 'r', fileId: A }], 'replay the first attach',
        ['task.create', { id: 'p', listId: 'L', title: 'p' }],
        ['task.update', { id: 'p', fields: { deadline: '2027-01-02' } }],
        ['task.update', { id: 'p', fields: { deadline: null } }],
        ['task.complete', { id: 'r', nextId: 'r2' }],
      ];
      let ts = 1_700_000_000_000;
      S = C.newState();
      let first;
      for (const step of ops) {
        C.env.now = () => ++ts;
        const o = typeof step === 'string' ? first : C.makeOp(step[0], structuredClone(step[1]));
        if (!first && o.type === 'task.attach') first = o;
        const type = o.type;
        C.applyOp(S, o);
        const res = server.applyOps([o])[0];
        assert.equal(res.status, 'applied', type + ' ' + res.error);
      }
      for (const id of ['r', 'p', 'r2']) {
        const pick = (t) => ({ deadline: t.deadline, files: t.attachments.map((a) => a.id), completed: t.completed });
        assert.deepEqual(pick(S.tasks[id]), pick(server.getTask(id)), id);
      }
      assert.deepEqual(S.tasks.r.attachments.map((a) => a.id), [B]);
      assert.equal(S.tasks.r2.deadline, null, 'a spawned repeat carries no deadline');
    } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
