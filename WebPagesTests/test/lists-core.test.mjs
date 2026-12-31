// Pure-logic tests for ListsApp/web/lists-core.js (+ lists-dict.js). No DOM, no
// bridge. Test names start with "lists:" so `--test-name-pattern lists` finds them.
import test from 'node:test';
import assert from 'node:assert/strict';
import C, { Dict } from './lists-load.mjs';

let t = 1_000_000, n = 0;
C.setEnv({ now: () => (t += 10), uid: () => `id-${++n}` });
const L = 'list-groceries';
const catId = (name) => `cat-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
const reload = (s) => C.normalizeLoaded(JSON.parse(JSON.stringify(s)));
const it = (s, id) => C.find(s.items, id);
const cl = (o) => JSON.parse(JSON.stringify(o));

test('lists: dictionary has 500+ entries, resolves plurals/modifiers, and does not know gochujang or drain cleaner', () => {
  assert.ok(Dict.size() >= 500, `size ${Dict.size()}`);
  assert.equal(Dict.lookup('Bananas'), 'Produce');
  assert.equal(Dict.lookup('organic bananas'), 'Produce');
  assert.equal(Dict.lookup('cookie'), 'Bakery');
  assert.equal(Dict.lookup('toilet paper'), 'Household');
  assert.equal(Dict.lookup('gochujang'), null);
  assert.equal(Dict.lookup('drain cleaner'), null);
});

test('lists: add uses the dictionary instantly, history records it, nothing is pending', () => {
  const s = C.newState();
  const i = C.addItem(s, L, '  milk ');
  assert.equal(i.name, 'milk');
  assert.equal(i.categoryId, catId('Dairy'));
  assert.deepEqual(i.history.map((h) => h.what), ['Added', 'Categorized as Dairy']);
  assert.deepEqual(s.sync.pending, {});
  assert.ok(s.sync.outbox.items[i.id]);
});

test('lists: learned beats the dictionary, and a manual category teaches learned', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'milk');
  C.setCategory(s, a.id, catId('Beverages'));
  assert.equal(s.learned.milk.c, catId('Beverages'));
  const b = C.addItem(s, L, 'Milk ');
  // the first milk is still open on the list, so this is the same item, not a new one
  assert.equal(b.id, a.id);
  C.toggle(s, a.id);
  C.toggle(s, a.id);
  C.deleteItem(s, a.id);
  const c = C.addItem(s, L, 'MILK');
  assert.equal(c.categoryId, catId('Beverages'));
});

test('lists: unknown item lands in Other with the pending flag until the AI answers', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'gochujang');
  assert.equal(i.categoryId, C.OTHER_ID);
  assert.ok(s.sync.pending[i.id]);
  assert.equal(C.pendingItems(s).length, 1);
  assert.equal(C.applyAI(s, i.id, 'gochujang', catId('Pantry')), true);
  assert.equal(it(s, i.id).categoryId, catId('Pantry'));
  assert.deepEqual(s.sync.pending, {});
  assert.equal(it(s, i.id).history.at(-1).what, 'Categorized by AI as Pantry');
  assert.equal(s.learned.gochujang.c, catId('Pantry'));
});

test('lists: a late AI answer never overrides a manual category', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'gochujang');
  C.setCategory(s, i.id, catId('Frozen')); // user picks while the request is in flight
  assert.equal(C.applyAI(s, i.id, 'gochujang', catId('Pantry')), false);
  assert.equal(it(s, i.id).categoryId, catId('Frozen'));
  assert.equal(s.learned.gochujang.c, catId('Frozen'));
  assert.ok(!it(s, i.id).history.some((h) => /AI/.test(h.what)));
});

test('lists: an AI answer for a renamed or deleted item is dropped', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'gochujang');
  C.renameItem(s, a.id, 'zzz sauce');
  assert.equal(C.applyAI(s, a.id, 'gochujang', catId('Pantry')), false);
  const b = C.addItem(s, L, 'qqq');
  C.deleteItem(s, b.id);
  assert.equal(C.applyAI(s, b.id, 'qqq', catId('Pantry')), false);
});

test('lists: check and uncheck move items between groups and the Checked section, with history', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'apples');
  C.addItem(s, L, 'milk');
  C.addItem(s, L, 'bananas');
  let g = C.grouped(s, L);
  assert.deepEqual(g.groups.map((x) => x.category.name), ['Produce', 'Dairy']);
  assert.deepEqual(g.groups[0].items.map((x) => x.name), ['apples', 'bananas']);
  assert.equal(C.itemCounts(s)[L], 3);
  C.toggle(s, a.id);
  g = C.grouped(s, L);
  assert.deepEqual(g.checked.map((x) => x.name), ['apples']);
  assert.equal(C.itemCounts(s)[L], 2);
  C.toggle(s, a.id);
  assert.equal(C.grouped(s, L).checked.length, 0);
  assert.deepEqual(it(s, a.id).history.map((h) => h.what).slice(-2), ['Checked', 'Unchecked']);
  C.toggle(s, a.id);
  C.deleteChecked(s, L);
  assert.equal(C.grouped(s, L).checked.length, 0);
});

test('lists: deletes are tombstones that stay in state and in the push', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'apples');
  C.deleteItem(s, a.id);
  assert.equal(s.items.length, 1);
  assert.equal(it(s, a.id).deleted, true);
  assert.equal(C.grouped(s, L).groups.length, 0);
  assert.equal(C.itemCounts(s)[L], undefined);
  assert.equal(C.buildPush(s).body.changes.items[0].deleted, true);
  const list = C.addList(s, 'Hardware');
  C.addItem(s, list.id, 'screws');
  C.deleteList(s, list.id);
  assert.equal(C.liveLists(s).length, 1);
  assert.ok(s.items.filter((i) => i.listId === list.id).every((i) => i.deleted));
});

test('lists: deleteChecked removes only the checked items of that list', () => {
  const s = C.newState();
  const other = C.addList(s, 'Hardware');
  const keep = C.addItem(s, L, 'keep'), gone = C.addItem(s, L, 'gone');
  const oc = C.addItem(s, other.id, 'checked elsewhere'), ou = C.addItem(s, other.id, 'unchecked elsewhere');
  C.toggle(s, gone.id); C.toggle(s, oc.id);
  C.deleteChecked(s, L);
  assert.equal(it(s, gone.id).deleted, true);
  assert.equal(it(s, keep.id).deleted, false, 'unchecked item of the list kept');
  assert.equal(it(s, oc.id).deleted, false, 'checked item of another list kept');
  assert.equal(it(s, ou.id).deleted, false);
});

test('lists: deleteList tombstones every item of that list and nothing else', () => {
  const s = C.newState();
  const doomed = C.addList(s, 'Costco'), other = C.addList(s, 'Hardware');
  const mine = [C.addItem(s, doomed.id, 'a'), C.addItem(s, doomed.id, 'b'), C.addItem(s, doomed.id, 'c')];
  C.toggle(s, mine[2].id);
  const theirs = [C.addItem(s, other.id, 'x'), C.addItem(s, L, 'y')];
  C.deleteList(s, doomed.id);
  for (const i of mine) { assert.equal(it(s, i.id).deleted, true, i.name); assert.ok(s.sync.outbox.items[i.id]); }
  for (const i of theirs) assert.equal(it(s, i.id).deleted, false, i.name);
  assert.equal(C.itemCounts(s)[other.id], 1);
});

test('lists: a list tombstone beats a later edit, on merge and in the push', () => {
  const s = C.newState();
  const l = C.addList(s, 'Costco');
  const i = C.addItem(s, l.id, 'milk');
  const remote = { ...cl(l), deleted: true, updatedAt: l.updatedAt + 1 };
  const later = { ...cl(l), name: 'Costco run', updatedAt: l.updatedAt + 999999 };
  C.applySync(s, C.buildPush(s).sent, { now: 5, changes: { lists: [remote], categories: [], items: [], learned: {} } });
  assert.equal(C.find(s.lists, l.id).deleted, true);
  C.applySync(s, C.buildPush(s).sent, { now: 6, changes: { lists: [later], categories: [], items: [], learned: {} } });
  assert.equal(C.find(s.lists, l.id).deleted, true, 'later live edit loses to the tombstone');
  assert.equal(C.find(s.lists, l.id).name, 'Costco');
  assert.equal(it(s, i.id).deleted, true, 'its item is reaped');
});

test('lists: items of a deleted or missing list are hidden everywhere and tombstoned by the merge', () => {
  const s = C.newState();
  const l = C.addList(s, 'Hardware');
  C.applySync(s, C.buildPush(s).sent, { now: 1, changes: { lists: [], categories: [], items: [], learned: {} } });
  const orphan = { id: 'o1', listId: l.id, name: 'nails', note: '', categoryId: catId('Other'), checked: false, createdAt: 5, updatedAt: 5, deleted: false, history: [] };
  const lost = { ...orphan, id: 'o2', listId: 'never-synced', name: 'ghost' };
  s.lists.find((x) => x.id === l.id).deleted = true;
  s.items.push(orphan, lost);
  assert.equal(C.itemCounts(s)[l.id], undefined, 'counts skip them before any merge');
  assert.equal(C.grouped(s, l.id).groups.length, 0);
  C.applySync(s, C.buildPush(s).sent, { now: 2, changes: { lists: [], categories: [], items: [], learned: {} } });
  for (const id of ['o1', 'o2']) { assert.equal(it(s, id).deleted, true, id); assert.ok(s.sync.outbox.items[id], id + ' queued'); }
  assert.deepEqual(C.buildPush(s).body.changes.items.map((x) => x.id).sort(), ['o1', 'o2']);
});

test('lists: equal updatedAt tie-break is deleted first, then the greater canonical JSON', () => {
  const mk = () => { const s = C.newState(); const i = C.addItem(s, L, 'milk'); s.sync.outbox.items = {}; return [s, i]; };
  const pull = (s, r) => C.applySync(s, { lists: {}, categories: {}, items: {}, learned: {}, widget: null }, { now: 9, changes: { lists: [], categories: [], items: [r], learned: {} } });
  let [s, i] = mk();
  i.checked = true; // live copy sorts greater by canonical JSON, so only the deleted rule can pick the tombstone
  pull(s, { ...cl(i), checked: false, deleted: true });
  assert.equal(it(s, i.id).deleted, true, 'remote tombstone wins the tie');
  [s, i] = mk();
  i.deleted = true;
  pull(s, { ...cl(i), deleted: false, checked: true });
  assert.equal(it(s, i.id).deleted, true, 'local tombstone wins the tie');
  [s, i] = mk();
  pull(s, { ...cl(i), name: 'zzz' });
  assert.equal(it(s, i.id).name, 'zzz', 'greater JSON wins');
  [s, i] = mk();
  pull(s, { ...cl(i), name: 'aaa' });
  assert.equal(it(s, i.id).name, 'milk', 'smaller JSON loses');
});

test('lists: deleting a category moves its items to Other and Other cannot be deleted', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'apples');
  const before = a.updatedAt;
  C.deleteCategory(s, catId('Produce'));
  assert.equal(it(s, a.id).categoryId, C.OTHER_ID);
  assert.ok(it(s, a.id).updatedAt > before);
  assert.equal(it(s, a.id).history.at(-1).what, 'Moved to Other (category deleted)');
  assert.deepEqual(C.grouped(s, L).groups.map((x) => x.category.name), ['Other']);
  assert.throws(() => C.deleteCategory(s, C.OTHER_ID), /Other cannot be deleted/);
  // a stale item pointing at a dead category (merge race) still shows under Other
  it(s, a.id).categoryId = catId('Produce');
  assert.deepEqual(C.grouped(s, L).groups.map((x) => x.category.name), ['Other']);
});

test('lists: reorder swaps order of two lists and categories', () => {
  const s = C.newState();
  const b = C.addList(s, 'B');
  C.moveList(s, b.id, -1);
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['B', 'Groceries']);
  C.moveCategory(s, catId('Dairy'), -1);
  assert.deepEqual(C.liveCategories(s, L).slice(0, 3).map((c) => c.name), ['Produce', 'Dairy', 'Bakery']);
});

test('lists: pinned lists sort first, setListPinned touches and syncs the flag, old state loads as unpinned', () => {
  const s = C.newState();
  const b = C.addList(s, 'B'), c = C.addList(s, 'C');
  assert.equal(b.pinned, false);
  s.sync.outbox.lists = {};
  C.setListPinned(s, c.id, true);
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['C', 'Groceries', 'B']);
  assert.deepEqual(Object.keys(s.sync.outbox.lists), [c.id]);
  assert.ok(c.updatedAt > 0);
  const at = c.updatedAt;
  C.setListPinned(s, c.id, true);
  assert.equal(c.updatedAt, at, 'no-op when unchanged');
  C.setListPinned(s, c.id, false);
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['Groceries', 'B', 'C']);
  const old = JSON.parse(JSON.stringify(s));
  old.lists.forEach((l) => delete l.pinned);
  assert.ok(C.normalizeLoaded(old).lists.every((l) => l.pinned === false));
});

test('lists: moveList never crosses the pinned boundary, and reorders inside a group', () => {
  const s = C.newState();
  const b = C.addList(s, 'B'), c = C.addList(s, 'C'), d = C.addList(s, 'D');
  C.setListPinned(s, c.id, true); C.setListPinned(s, d.id, true);
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['C', 'D', 'Groceries', 'B']);
  C.moveList(s, d.id, 1);   // pinned D down into unpinned: no-op
  C.moveList(s, 'list-groceries', -1);   // unpinned Groceries up into pinned: no-op
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['C', 'D', 'Groceries', 'B']);
  C.moveList(s, d.id, -1);
  C.moveList(s, b.id, -1);
  assert.deepEqual(C.liveLists(s).map((l) => l.name), ['D', 'C', 'B', 'Groceries']);
});

test('lists: suggest ranks prefix first, uses this list past names incl. checked and deleted, flags names already on the list, ignores other lists', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'oat milk');
  C.addItem(s, L, 'milk');
  C.addItem(s, L, 'almond milk');
  C.toggle(s, a.id);
  const d = C.addItem(s, L, 'milkshake mix');
  C.deleteItem(s, d.id);
  const other = C.addList(s, 'Todo');
  C.addItem(s, other.id, 'mild salsa');
  assert.deepEqual(C.suggest(s, 'mil', L), [
    { name: 'milkshake mix', onList: false }, { name: 'milk', onList: true }, { name: 'almond milk', onList: true }, { name: 'oat milk', onList: false }]);
  assert.deepEqual(C.suggest(s, '', L), []);
});

// ---------- sync ----------
test('lists: LWW merge, remote newer replaces local and clears its outbox entry', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'apples');
  const push = C.buildPush(s);
  const remote = { ...JSON.parse(JSON.stringify(i)), name: 'pears', updatedAt: i.updatedAt + 1000 };
  C.applySync(s, push.sent, { now: 5, changes: { items: [remote] } });
  assert.equal(it(s, i.id).name, 'pears');
  assert.deepEqual(s.sync.outbox.items, {});
  assert.equal(s.sync.cursor, 5);
});

test('lists: LWW merge, local newer survives an older remote and stays queued', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'apples');
  C.applySync(s, C.buildPush(s).sent, { now: 1, changes: {} }); // acked
  C.renameItem(s, i.id, 'local edit');
  const stale = { ...JSON.parse(JSON.stringify(i)), name: 'remote edit', updatedAt: i.updatedAt - 5 };
  C.applySync(s, { lists: {}, categories: {}, items: {}, learned: {}, widget: null }, { now: 2, changes: { items: [stale] } });
  assert.equal(it(s, i.id).name, 'local edit');
  assert.ok(s.sync.outbox.items[i.id]);
});

test('lists: an edit made while a sync is in flight stays in the outbox', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'apples');
  const push = C.buildPush(s);
  C.toggle(s, i.id); // user taps during the request
  C.applySync(s, push.sent, { now: 3, changes: { items: [JSON.parse(JSON.stringify(push.body.changes.items[0]))] } });
  assert.equal(it(s, i.id).checked, true);
  assert.ok(s.sync.outbox.items[i.id]);
});

test('lists: the outbox survives a reload and still pushes everything', () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'gochujang');
  C.addList(s, 'Hardware');
  C.setCategory(s, i.id, catId('Pantry'));
  C.setWidgetList(s, C.liveLists(s)[1].id);
  const r = reload(s);
  const push = C.buildPush(r);
  assert.equal(push.body.changes.items.length, 1);
  assert.equal(push.body.changes.lists.length, 1);
  assert.equal(push.body.changes.learned.gochujang.c, catId('Pantry'));
  assert.ok(push.body.changes.widgetListId);
  assert.deepEqual(reload(r).sync.pending, {}); // manual category cleared pending before the reload
  const p = C.newState();
  const q = C.addItem(p, L, 'zzz');
  assert.deepEqual(Object.keys(reload(p).sync.pending), [q.id]); // pending AI work survives too
});

test('lists: state version other than 1 throws, null seeds defaults once', () => {
  assert.throws(() => C.normalizeLoaded({ v: 2 }), /unsupported/);
  const s = C.normalizeLoaded(null);
  assert.deepEqual(s.categories.map((c) => c.name), [...C.DEFAULT_CATEGORIES.map((c) => c[0]), 'Other']);
  assert.deepEqual(C.liveCategories(s, L).map((c) => c.name), [...C.DEFAULT_CATEGORIES.map((c) => c[0]), 'Other']);
  assert.equal(s.lists.length, 1);
  assert.equal(Object.keys(s.sync.outbox.items).length + Object.keys(s.sync.outbox.categories).length, 0);
});

// A minimal in-memory twin of the box's /api/sync (same LWW + server stamp cursor)
// so two ListsCore clients can be driven through the real syncOnce.
function fakeBox() {
  const db = { lists: {}, categories: {}, items: {}, learned: {}, widget: null }, stamp = { n: 0 };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/categorize')) return { ok: true, json: async () => ({ categoryId: catId('Pantry') }) };
    const s = ++stamp.n;
    for (const k of ['lists', 'categories', 'items']) {
      for (const r of body.changes[k]) if (!db[k][r.id] || r.updatedAt > db[k][r.id].updatedAt) db[k][r.id] = { ...r, _s: s };
    }
    for (const [key, r] of Object.entries(body.changes.learned)) if (!db.learned[key] || r.t > db.learned[key].t) db.learned[key] = { ...r, _s: s };
    const out = { lists: [], categories: [], items: [], learned: {} };
    for (const k of ['lists', 'categories', 'items']) out[k] = Object.values(db[k]).filter((r) => r._s > body.since);
    for (const [key, r] of Object.entries(db.learned)) if (r._s > body.since) out.learned[key] = r;
    return { ok: true, json: async () => ({ now: s, changes: out }) };
  };
  return { fetch, db };
}

test('lists: two clients converge A to B and B to A through sync', async () => {
  const box = fakeBox();
  const ctx = { fetch: box.fetch, baseUrl: '', token: 'x' };
  const A = C.newState(), B = C.newState();
  const a1 = C.addItem(A, L, 'apples');
  await C.syncOnce(A, ctx);
  await C.syncOnce(B, ctx);
  assert.equal(it(B, a1.id).name, 'apples');
  C.toggle(B, a1.id); // B -> A
  C.addItem(B, L, 'milk');
  await C.syncOnce(B, ctx);
  await C.syncOnce(A, ctx);
  assert.equal(it(A, a1.id).checked, true);
  assert.deepEqual(A.items.map((i) => i.name).sort(), ['apples', 'milk']);
  C.deleteItem(A, a1.id); // A's tombstone reaches B
  await C.syncOnce(A, ctx);
  await C.syncOnce(B, ctx);
  assert.equal(it(B, a1.id).deleted, true);
  assert.deepEqual(A.sync.outbox, { lists: {}, categories: {}, items: {}, learned: {}, widget: false });
});

test('lists: categorizePending applies the answer, and a failed request stays pending for retry', async () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'gochujang');
  const ok = await C.categorizePending(s, { fetch: fakeBox().fetch, baseUrl: '', token: 'x' });
  assert.equal(ok.applied, 1);
  assert.equal(it(s, i.id).categoryId, catId('Pantry'));
  const j = C.addItem(s, L, 'qqq');
  const down = await C.categorizePending(s, { fetch: async () => { throw new Error('offline'); }, baseUrl: '', token: 'x' });
  assert.equal(down.failed.length, 1);
  assert.ok(s.sync.pending[j.id]);
  const again = await C.categorizePending(s, { fetch: fakeBox().fetch, baseUrl: '', token: 'x' });
  assert.equal(again.applied, 1);
});

test('lists: a manual pick made during an in-flight categorize wins over the answer', async () => {
  const s = C.newState();
  const i = C.addItem(s, L, 'gochujang');
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = async () => { await gate; return { ok: true, json: async () => ({ categoryId: catId('Pantry') }) }; };
  const p = C.categorizePending(s, { fetch: slow, baseUrl: '', token: 'x' });
  C.setCategory(s, i.id, catId('Snacks'));
  release();
  const r = await p;
  assert.equal(r.applied, 0);
  assert.equal(it(s, i.id).categoryId, catId('Snacks'));
});

test('lists: two-step confirm arms on first tap, fires on second, and re-arms or clears otherwise', () => {
  const c = C.makeConfirm();
  assert.equal(c.tap('a'), false);          // first tap arms
  assert.equal(c.armed(), 'a');
  assert.equal(c.tap('a'), true);           // second tap fires
  assert.equal(c.armed(), null);
  assert.equal(c.tap('a'), false);          // fired once; next tap arms again, never double-fires
  assert.equal(c.tap('b'), false);          // a different target re-arms to b
  assert.equal(c.tap('a'), false);          // a is not armed any more
  c.tap('a'); c.disarm();                   // tap elsewhere
  assert.equal(c.tap('a'), false);
});

test('lists: field commit flush writes a pending edit once and is a no-op when clean', async () => {
  let committed = 0;
  const f = C.makeFieldCommit(() => { committed++; }, 20);
  f.flush();
  assert.equal(committed, 0);               // nothing typed
  f.input();
  assert.equal(f.dirty(), true);
  f.flush();                                // navigation before the debounce fires
  assert.equal(committed, 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(committed, 1);               // the timer must not commit a second time
  f.input();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(committed, 2);               // debounce path commits by itself
});

test('lists: band text colour reaches 4.5:1 on every default colour and on arbitrary picks', () => {
  const colors = C.DEFAULT_CATEGORIES.map((c) => c[1]);
  for (let i = 0; i < 200; i++) colors.push('#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'));
  for (const col of colors) assert.ok(C.contrast(col, C.textOn(col)) >= 4.5, `${col} -> ${C.textOn(col)} ${C.contrast(col, C.textOn(col))}`);
});

test('lists: Bakery, Snacks and Pantry defaults differ clearly in hue/lightness, Dairy is far from the nav blue', () => {
  const col = Object.fromEntries(C.DEFAULT_CATEGORIES);
  const d = (a, b) => { const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
  for (const [a, b] of [['Bakery', 'Snacks'], ['Bakery', 'Pantry'], ['Snacks', 'Pantry']]) assert.ok(d(col[a], col[b]) > 90, `${a}/${b} ${d(col[a], col[b])}`);
  assert.ok(d(col.Dairy, '#2b6cb0') > 120, `Dairy ${d(col.Dairy, '#2b6cb0')}`);
});

test('lists: categories are per list: a new list offers only Other, grocery categories stay on Groceries', () => {
  const s = C.newState();
  const w = C.addList(s, 'Work');
  assert.deepEqual(C.liveCategories(s, w.id).map((c) => c.id), [C.OTHER_ID]);
  assert.equal(C.liveCategories(s, L).at(-1).id, C.OTHER_ID, 'Other is always last');
  const esme = C.addCategory(s, w.id, 'Esme', '#2e9e4f'), money = C.addCategory(s, w.id, 'Money', '#7d5236');
  assert.equal(esme.listId, w.id);
  assert.deepEqual(C.liveCategories(s, w.id).map((c) => c.name), ['Esme', 'Money', 'Other']);
  assert.equal(C.liveCategories(s, L).some((c) => c.id === esme.id), false);
  C.moveCategory(s, money.id, -1);
  assert.deepEqual(C.liveCategories(s, w.id).map((c) => c.name), ['Money', 'Esme', 'Other']);
});

test('lists: an item can only be set to its own list\'s categories (or Other), and a foreign category displays as Other', () => {
  const s = C.newState();
  const w = C.addList(s, 'Work'), cw = C.addCategory(s, w.id, 'Esme', '#2e9e4f');
  const i = C.addItem(s, w.id, 'call mom'); // a list with a category: unknown name goes to the AI
  assert.ok(s.sync.pending[i.id]);
  assert.equal(C.setCategory(s, i.id, catId('Produce')), null, 'grocery category is not offered on Work');
  assert.ok(C.setCategory(s, i.id, cw.id));
  assert.equal(C.categoryOf(s, it(s, i.id)).id, cw.id);
  it(s, i.id).categoryId = catId('Produce'); // stale/foreign pointer
  assert.equal(C.categoryOf(s, it(s, i.id)).id, C.OTHER_ID);
  assert.deepEqual(C.grouped(s, w.id).groups.map((x) => x.category.name), ['Other']);
});

test('lists: dictionary and learned only use the item\'s list; a list with only Other never asks the AI', () => {
  const s = C.newState();
  const w = C.addList(s, 'Work');
  const m = C.addItem(s, w.id, 'milk'); // dictionary says Dairy, Work has no Dairy and no categories at all
  assert.equal(m.categoryId, C.OTHER_ID);
  assert.deepEqual(s.sync.pending, {});
  const g = C.addItem(s, L, 'milk');
  assert.equal(g.categoryId, catId('Dairy'));
  C.setCategory(s, g.id, catId('Beverages')); // teaches learned -> a Groceries category
  C.addCategory(s, w.id, 'Esme', '#2e9e4f');
  const w2 = C.addItem(s, w.id, 'milk tea');
  assert.ok(s.sync.pending[w2.id], 'learned into another list is ignored, name unknown on Work -> AI');
});

test('lists: categorizePending sends only the item\'s list categories, and an AI answer outside the list falls to Other', async () => {
  const s = C.newState();
  const w = C.addList(s, 'Work');
  C.addCategory(s, w.id, 'Esme', '#2e9e4f');
  const i = C.addItem(s, w.id, 'zzz thing');
  let sent;
  const fetch = async (url, o) => { sent = JSON.parse(o.body); return { ok: true, json: async () => ({ categoryId: catId('Produce') }) }; };
  await C.categorizePending(s, { fetch, baseUrl: '', token: 'x' });
  assert.deepEqual(sent.categories.map((c) => c.name), ['Esme', 'Other']);
  assert.equal(it(s, i.id).categoryId, C.OTHER_ID);
});

test('lists: deleting a list tombstones its categories', () => {
  const s = C.newState();
  const w = C.addList(s, 'Work'), cw = C.addCategory(s, w.id, 'Esme', '#2e9e4f');
  C.deleteList(s, w.id);
  assert.equal(C.find(s.categories, cw.id).deleted, true);
  assert.equal(C.find(s.categories, C.OTHER_ID).deleted, false);
});

test('lists: matchItem is a case-insensitive substring on name or note; blank matches all', () => {
  const x = { name: 'Greek Yogurt', note: 'Oat, not dairy' };
  assert.ok(C.matchItem(x, 'yog'));
  assert.ok(C.matchItem(x, 'OAT'));
  assert.ok(C.matchItem(x, '  '));
  assert.ok(!C.matchItem(x, 'pasta'));
  assert.ok(C.matchItem({ name: 'Milk' }, 'milk'));
});

test('lists: a default category takes unrecognised names without the AI; known names keep their own category', () => {
  const s = C.newState();
  C.setDefaultCategory(s, L, catId('Pantry'));
  assert.ok(s.sync.outbox.lists[L], 'queued for sync');
  const loaded = reload(s);
  const a = C.addItem(loaded, L, 'gochujang');
  assert.equal(a.categoryId, catId('Pantry'));
  assert.deepEqual(loaded.sync.pending, {});
  assert.equal(loaded.learned.gochujang, undefined, 'a default is not a learned choice');
  assert.equal(C.addItem(loaded, L, 'milk').categoryId, catId('Dairy'));
  // Cleared: back to Other + AI.
  C.setDefaultCategory(loaded, L, null);
  assert.ok(!('defaultCategoryId' in C.find(loaded.lists, L)));
  const b = C.addItem(loaded, L, 'drain cleaner');
  assert.equal(b.categoryId, C.OTHER_ID);
  assert.ok(loaded.sync.pending[b.id]);
});

test('lists: a deleted default category counts as unset, and a default must be the list\'s own category', () => {
  const s = C.newState();
  const work = C.addList(s, 'Work');
  assert.equal(C.setDefaultCategory(s, work.id, catId('Pantry')), null);
  assert.equal(C.setDefaultCategory(s, L, C.OTHER_ID), null);
  C.setDefaultCategory(s, L, catId('Pantry'));
  C.deleteCategory(s, catId('Pantry'));
  assert.equal(C.defaultCategory(s, L), null);
  assert.equal(C.addItem(s, L, 'gochujang').categoryId, C.OTHER_ID);
});

test('lists: archiving takes an item off its list without deleting it; restoring keeps its crossed-off state', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'milk'), b = C.addItem(s, L, 'bread');
  C.toggle(s, a.id);
  const before = Object.keys(it(s, a.id)).sort();
  s.sync.outbox.items = {};
  C.setArchived(s, a.id, true);
  assert.ok(s.sync.outbox.items[a.id], 'queued for sync');
  assert.deepEqual(C.archivedItems(s, L).map((i) => i.id), [a.id]);
  assert.ok(!JSON.stringify(C.grouped(s, L)).includes(a.id));
  const binned = C.addItem(s, L, 'eggs');
  C.setArchived(s, binned.id, true); C.deleteItem(s, binned.id);
  s.lists.push({ ...cl(s.lists[0]), id: 'list-2' });
  C.setArchived(s, C.addItem(s, 'list-2', 'tape').id, true);
  assert.deepEqual(C.archivedItems(s, L).map((i) => i.id), [a.id], 'not a deleted one, not another list\'s');
  C.setArchived(s, b.id, true);
  assert.ok(!C.itemCounts(s)[L]);
  C.reapOrphans(s); C.deleteChecked(s, L);
  assert.equal(it(s, a.id).deleted, false, 'neither the reaper nor Delete Crossed Off Items may touch an archived item');
  C.setArchived(s, a.id, false);
  assert.equal(it(s, a.id).checked, true);
  assert.deepEqual(Object.keys(it(s, a.id)).sort(), before, 'no leftover key: the server compares records whole');
  assert.deepEqual(it(s, a.id).history.slice(-2).map((h) => h.what), ['Archived', 'Restored']);
});

test('lists: adding an archived name restores that item uncrossed; an item on the list wins over an archived one', () => {
  const s = C.newState();
  const a = C.addItem(s, L, 'milk');
  C.setArchived(s, a.id, true);
  assert.equal(C.suggest(s, 'mil', L)[0].onList, false);
  C.setArchived(s, a.id, false); C.toggle(s, a.id); C.setArchived(s, a.id, true);
  assert.equal(C.addItem(s, L, 'Milk').id, a.id);
  assert.equal(it(s, a.id).archived, undefined);
  assert.equal(it(s, a.id).checked, false);
  C.setArchived(s, a.id, true);
  const { archived, ...rest } = cl(it(s, a.id));
  s.items.push({ ...rest, id: 'other', checked: true });
  assert.equal(C.addItem(s, L, 'milk').id, 'other');
  assert.equal(it(s, a.id).archived, true);
});
