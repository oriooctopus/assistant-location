// Core logic (no DOM): the optimistic op twin, views, and parity of the repeat engine with the server's.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
