// Desktop UI against a real tasks server (temporary database) in headless chromium: optimistic writes,
// the durable outbox (offline, reload with a queued write, retry), undo, drag, dialogs, history, themes.
// Skipped unless the server and playwright are found (see tasks-clone-env.mjs).
import { describe, it as nodeIt, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { CAN_RUN, BASE, startServer, launch, serverState, serverOps, until } from './tasks-clone-env.mjs';

// A hung wait fails one test instead of eating the whole file's budget. 40s, not 20s: the four test files run in
// parallel on one box, each launching chromium, and multi-step tests (picker flows) measured 20s+ under that load, which
// is what failed this suite in 2 of 3 four-file runs while the file alone always passed.
const it = (name, fn) => nodeIt(name, { timeout: 40000 }, fn);

describe('tasks clone desktop UI', { skip: !CAN_RUN && 'needs the tasks server and playwright' }, () => {
  let srv, browser, ctx, page, listId;
  before(async () => { srv = await startServer(); browser = await launch(); });
  after(async () => { await ctx?.close(); await browser?.close(); srv?.stop(); });

  // Each test: a fresh browser profile (empty IndexedDB) and its own list on the shared server.
  beforeEach(async (t) => {
    await ctx?.close();
    ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await ctx.newPage();
    page.on('pageerror', (e) => { throw e; });
    listId = 'list-' + Math.random().toString(36).slice(2);
    await serverOps([{ opId: 'mk-' + listId, ts: Date.now(), type: 'list.create', id: listId, title: 'L ' + t.name.slice(0, 20) }]);
    // First load mirrors the server (prefs are pruned to known lists), then pin the view to this test's list.
    await page.goto(BASE + '/');
    await page.waitForSelector('.col');
    await page.evaluate((id) => localStorage.setItem('tasks.prefs.v1', JSON.stringify({ view: 'lists', shown: [id], done: {} })), listId);
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await page.waitForSelector('.col[data-col="' + listId + '"]');
  });

  const open = () => page.$$eval('.trow.open .ttitle', (e) => e.map((x) => x.textContent));
  const add = async (...titles) => {
    await page.click('.col .add-row');
    for (const t of titles) { await page.keyboard.type(t); await page.keyboard.press('Enter'); }
    await page.keyboard.press('Escape');
  };
  const mine = async () => (await serverState()).tasks.filter((t) => t.listId === listId);
  const idle = () => page.evaluate(() => window.TasksStore.idle());
  const slowNetwork = (ms) => page.route('**/api/sync', async (r) => { await new Promise((x) => setTimeout(x, ms)); await r.continue(); });
  const rowOf = (title) => page.locator('.trow', { has: page.locator('.ttitle', { hasText: new RegExp('^' + title + '$') }) });

  it('add shows the task before the server answers, then the server has it', async () => {
    await slowNetwork(1500);
    const t0 = Date.now();
    await add('Buy milk');
    assert.deepEqual(await open(), ['Buy milk']);
    assert.ok(Date.now() - t0 < 1200, 'row rendered while the request was still held');
    assert.equal((await mine()).length, 0);
    const got = await until(async () => { const m = await mine(); return m.length === 1 && m; }, 'server task');
    assert.equal(got[0].title, 'Buy milk');
    assert.equal(await page.locator('.retry').count(), 0);
  });

  it('new tasks go to the top; Enter keeps the editor open for the next one', async () => {
    await add('one', 'two');
    assert.deepEqual(await open(), ['two', 'one']);
  });

  it('complete changes the row on the same frame, moves it to Completed, and Undo brings it back', async () => {
    await add('Finish report');
    await slowNetwork(1500);
    const sync = await page.evaluate(() => {
      const row = document.querySelector('.trow.open');
      row.querySelector('.check').click();
      return row.classList.contains('completing') && window.TasksStore.state() && Object.values(window.TasksStore.state().tasks).some((t) => t.completed);
    });
    assert.equal(sync, true, 'row styled and store updated in the click handler itself');
    await page.waitForFunction(() => !document.querySelector('.trow.open'));
    assert.equal(await page.textContent('.done-title'), 'Completed (1)');
    await page.click('.snack-act');
    assert.deepEqual(await open(), ['Finish report']);
    assert.equal(await page.locator('.done-title').count(), 0);
    await until(async () => (await mine()).every((t) => !t.completed), 'server uncompleted');
  });

  it('completing a repeating task shows the next instance at once and the server agrees on its date', async () => {
    await page.click('.col .add-row');
    await page.keyboard.type('Water plants');
    await page.click('.ed-date');
    await page.click('.dd-dialog .cal-day.today');
    await page.click('.dd-repeat');
    await page.click('.rr-dialog [data-act=Done]');
    await page.click('.dd-dialog [data-act=Done]');
    await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    const due = await page.evaluate((id) => Object.values(window.TasksStore.state().tasks).find((t) => t.listId === id).dueDate, listId);
    await page.click('.trow .check');
    await page.waitForFunction(() => document.querySelectorAll('.trow.open').length === 1 && !document.querySelector('.trow.completing') && document.querySelector('.trow.open .ttitle'));
    const local = await page.evaluate((id) => Object.values(window.TasksStore.state().tasks).find((t) => t.listId === id && !t.completed).dueDate, listId);
    assert.notEqual(local, due);
    await until(async () => { const m = await mine(); return m.length === 2 && m.every((t) => t.dueDate); }, 'server spawn');
    const open = (await mine()).find((t) => !t.completed);
    assert.equal(open.dueDate, local);
  });

  it('drag handle reorders on screen at once and the server order follows', async () => {
    await add('c', 'b', 'a');
    assert.deepEqual(await open(), ['a', 'b', 'c']);
    await until(async () => (await mine()).length === 3, 'all synced');
    const row = rowOf('c'); const first = rowOf('a');
    await row.hover();
    const h = (await row.locator('.drag-handle').boundingBox());
    const target = await first.boundingBox();
    await page.mouse.move(h.x + 8, h.y + 10); await page.mouse.down();
    await page.mouse.move(h.x + 8, target.y + 4, { steps: 6 }); await page.mouse.up();
    assert.deepEqual(await open(), ['c', 'a', 'b']);
    await until(async () => { const m = (await mine()).sort((x, y) => x.position - y.position).map((t) => t.title); return m.join() === 'c,a,b'; }, 'server order');
  });

  it('Move to top in the task menu puts the task first and the server follows', async () => {
    await add('c', 'b', 'a');
    await until(async () => (await mine()).length === 3, 'all synced');
    await rowOf('c').hover();
    await rowOf('c').locator('.row-act.more').click();
    await page.click('.menu .mi[data-label="Move to top"]');
    assert.deepEqual(await open(), ['c', 'a', 'b']);
    await until(async () => { const m = (await mine()).sort((x, y) => x.position - y.position).map((t) => t.title); return m.join() === 'c,a,b'; }, 'server order');
  });

  it('dragging the column grip reorders columns', async () => {
    const other = 'list-' + Math.random().toString(36).slice(2);
    await serverOps([{ opId: 'mk-' + other, ts: Date.now(), type: 'list.create', id: other, title: 'Other col' }]);
    await page.reload(); await page.waitForSelector('html[data-ready]'); await page.waitForSelector('.nav-item', { hasText: 'Other col' });
    await page.evaluate(([a, b]) => localStorage.setItem('tasks.prefs.v1', JSON.stringify({ view: 'lists', shown: [a, b], done: {} })), [listId, other]);
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await page.waitForSelector('.col[data-col="' + other + '"]');
    const order = () => page.$$eval('.col', (c) => c.map((x) => x.dataset.col));
    assert.deepEqual(await order(), [listId, other]);
    const g = await page.locator('.col').first().locator('.col-grip').boundingBox();
    const t = await page.locator('.col').nth(1).boundingBox();
    await page.mouse.move(g.x + 18, g.y + 2); await page.mouse.down();
    await page.mouse.move(t.x + t.width - 20, g.y + 2, { steps: 8 }); await page.mouse.up();
    assert.deepEqual(await order(), [other, listId]);
  });

  it('dragging right indents under the task above, dragging left unindents', async () => {
    await add('child', 'parent');
    await until(async () => (await mine()).length === 2, 'synced');
    const h = await rowOf('child').hover().then(() => rowOf('child').locator('.drag-handle').boundingBox());
    await page.mouse.move(h.x + 8, h.y + 10); await page.mouse.down();
    await page.mouse.move(h.x + 60, h.y + 10, { steps: 5 }); await page.mouse.up();
    assert.equal(await page.locator('.trow.sub').count(), 1);
    await until(async () => { const m = await mine(); const c = m.find((t) => t.title === 'child'); return c && c.parentId === m.find((t) => t.title === 'parent').id; }, 'server indent');
    const h2 = await rowOf('child').hover().then(() => rowOf('child').locator('.drag-handle').boundingBox());
    await page.mouse.move(h2.x + 8, h2.y + 10); await page.mouse.down();
    await page.mouse.move(h2.x - 50, h2.y + 10, { steps: 5 }); await page.mouse.up();
    assert.equal(await page.locator('.trow.sub').count(), 0);
    await until(async () => (await mine()).every((t) => t.parentId === null), 'server outdent');
  });

  it('offline add keeps the task, shows Retry, and reconnecting drains the outbox to the server', async () => {
    await ctx.setOffline(true);
    await add('Written offline');
    assert.deepEqual(await open(), ['Written offline']);
    await page.waitForSelector('.retry');
    assert.equal((await mine()).length, 0);
    await ctx.setOffline(false);
    await until(async () => (await mine()).length === 1, 'drained after online');
    await page.waitForFunction(() => !document.querySelector('.retry'));
    assert.deepEqual(await open(), ['Written offline']);
  });

  it('Retry button drains a failed write without any other trigger', async () => {
    await page.route('**/api/sync', (r) => r.abort());
    await add('Needs retry');
    await page.waitForSelector('.retry');
    await page.unroute('**/api/sync');
    await page.click('.retry');
    await until(async () => (await mine()).length === 1, 'server task after retry');
  });

  it('a queued write survives a reload while the server is unreachable, then syncs', async () => {
    await page.route('**/api/sync', (r) => r.abort());
    await add('Survives reload');
    await idle();
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.deepEqual(await open(), ['Survives reload']);
    assert.equal((await mine()).length, 0);
    await page.unroute('**/api/sync');
    await page.waitForSelector('.retry'); await page.click('.retry');
    await until(async () => (await mine()).length === 1, 'server task after reload');
  });

  it('the shell opens with the server unreachable (service worker cache) and shows mirrored tasks', async () => {
    await add('Cached task');
    await until(async () => (await mine()).length === 1, 'synced');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    await ctx.setOffline(true);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.deepEqual(await open(), ['Cached task']);
  });

  it('delete shows Undo, which restores the task on the server too', async () => {
    await add('Doomed');
    await until(async () => (await mine()).length === 1, 'synced');
    await rowOf('Doomed').click({ button: 'right' });
    await page.click('.mi[data-label=Delete]');
    assert.deepEqual(await open(), []);
    await page.click('.snack-act');
    assert.deepEqual(await open(), ['Doomed']);
    await until(async () => (await mine()).length === 1, 'restored');
  });

  it('edit mode wraps a long title onto several lines and keeps the kebab clear of it', async () => {
    const long = 'Invented long title for the wrapping check that keeps going well past a single line of the narrow column';
    await add(long);
    await until(async () => (await mine()).length === 1, 'synced');
    await rowOf(long).locator('.ttitle').click();
    await page.waitForSelector('.editor.edit .ed-title');
    await page.mouse.move(5, 5);
    const r = await page.evaluate(() => {
      const b = (s) => { const q = document.querySelector(s).getBoundingClientRect(); return { x: q.x, y: q.y, r: q.right, b: q.bottom, h: q.height }; };
      return { title: b('.editor.edit .ed-title'), kebab: b('.editor.edit .row-act.more') };
    });
    assert.ok(r.title.h > 24, 'title field taller than one 20px line, got ' + r.title.h);
    const hit = r.title.x < r.kebab.r && r.title.r > r.kebab.x && r.title.y < r.kebab.b && r.title.b > r.kebab.y;
    assert.ok(!hit, 'title box must not intersect the kebab box ' + JSON.stringify(r));
    await page.hover('.editor.edit');
    const r2 = await page.evaluate(() => ({ t: document.querySelector('.editor.edit .ed-title').getBoundingClientRect().right, k: document.querySelector('.editor.edit .row-act.more').getBoundingClientRect().x }));
    assert.ok(r2.t <= r2.k, 'hovered (star shown) kebab also clear of the title ' + JSON.stringify(r2));
  });

  it('a fresh browser shows a spinner, not an empty shell, until the first sync answers', async () => {
    const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await fresh.newPage();
    let release; const gate = new Promise((r) => { release = r; });
    await p2.route('**/api/sync', async (r) => { await gate; await r.continue(); });
    await p2.goto(BASE + '/');
    await p2.waitForSelector('.boot-spin');
    await p2.waitForTimeout(500);
    assert.equal(await p2.locator('.boot-spin').count(), 1, 'spinner visible while the sync is pending');
    assert.equal(await p2.locator('[data-act="Create new list"]').count(), 0, 'no new-list affordance before data exists');
    release();
    await p2.waitForSelector('.col');
    assert.equal(await p2.locator('.boot-spin').count(), 0, 'spinner gone once rendered');
    assert.equal(await p2.locator('[data-act="Create new list"]').count(), 1, 'new-list affordance appears with the data');
    await fresh.close();
  });

  it('clicking a row edits it in place; History is in the kebab menu; subtask via kebab', async () => {
    await add('Original');
    await until(async () => (await mine()).length === 1, 'synced');
    await rowOf('Original').locator('.ttitle').click();
    assert.equal(await page.locator('.dialog').count(), 0, 'row click must not open a dialog');
    await page.waitForSelector('.editor.edit .ed-title');
    await page.fill('.editor.edit .ed-title', 'Renamed');
    await page.fill('.editor.edit .ed-details', 'some notes');
    await page.click('.editor.edit [data-act=Tomorrow]');
    await page.press('.editor.edit .ed-title', 'Enter');
    await until(async () => (await mine()).some((t) => t.title === 'Renamed' && t.details === 'some notes' && t.dueDate), 'edits synced');
    assert.equal(await page.locator('.editor.edit').count(), 0, 'Enter closes the editor');
    await rowOf('Renamed').locator('.row-act.more').click();
    await page.click('.mi[data-label="Add a subtask"]');
    await page.fill('.editor .ed-title', 'sub one'); await page.press('.editor .ed-title', 'Enter'); await page.keyboard.press('Escape');
    await until(async () => (await mine()).length === 2, 'sub synced');
    await rowOf('Renamed').locator('.row-act.more').click();
    await page.click('.mi[data-label="History"]');
    await page.waitForSelector('.hist-row[data-field=title]');
    assert.ok(await page.locator('.hist-row[data-field="*created"]').count());
    assert.match(await page.textContent('.hist-row[data-field=title] .hist-what'), /Original → Renamed|title: "Original" → "Renamed"/);
    await page.click('.dialog [data-act=Done]');
    assert.equal(await page.locator('.trow.sub').count(), 1);
  });

  it('kebab Delete removes the task and its server row', async () => {
    await add('Remove me');
    await until(async () => (await mine()).length === 1, 'synced');
    await rowOf('Remove me').locator('.row-act.more').click();
    await page.click('.mi[data-label=Delete]');
    assert.deepEqual(await open(), []);
    await until(async () => (await mine()).length === 0, 'server delete');
  });

  it('list menu: Move list to first position reorders lists', async () => {
    const mk = (id, title, afterId) => ({ opId: 'mv-' + id, ts: Date.now(), type: 'list.create', id, title, afterId });
    await serverOps([mk('mvB' + listId, 'MvB', listId), mk('mvC' + listId, 'MvC', 'mvB' + listId)]);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    const order = () => page.evaluate(() => [...document.querySelectorAll('.nav-list')].map((e) => e.textContent.replace(/\d+$/, '').trim()));
    const before = await order();
    await page.click('.nav-list:has-text("MvC")', { button: 'right' });
    await page.click('.mi[data-label="Move list to first position"]');
    const after = await order();
    assert.equal(after[0], 'MvC'); assert.equal(before.indexOf('MvC') > 0, true);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.equal((await order())[0], 'MvC', 'persisted through the server');
    await serverOps([{ opId: 'mvd-' + listId, ts: Date.now(), type: 'list.delete', id: 'mvB' + listId }, { opId: 'mve-' + listId, ts: Date.now(), type: 'list.delete', id: 'mvC' + listId }]);
  });

  it('list menu: sort by title reorders, delete completed asks first and clears', async () => {
    await add('b', 'a', 'c');
    await page.click('.col [aria-label="List options"]');
    await page.click('.mi[data-label=Title]');
    assert.deepEqual(await open(), ['a', 'b', 'c']);
    assert.equal(await page.locator('.drag-handle').count(), 0, 'no drag handles outside My order');
    await page.click('.trow .check'); await page.waitForFunction(() => !document.querySelector('.trow.completing'));
    await page.click('.done-head');
    assert.equal(await page.locator('.trow.done').count(), 1);
    await page.click('.col [aria-label="List options"]'); await page.click('.mi[data-label="Delete all completed tasks"]');
    await page.click('.dialog [data-act=Delete]');
    assert.equal(await page.locator('.trow.done').count(), 0);
    await until(async () => (await mine()).length === 2, 'server cleared');
    assert.equal((await serverState()).lists.find((l) => l.id === listId).sort, 'title');
  });

  it('create new list from the nav shows it as a column and rename works inline', async () => {
    await page.click('.new-list');
    await page.fill('.dialog input', 'Groceries'); await page.click('.dialog [data-act=Done]');
    await page.waitForSelector('.col-title:text("Groceries")');
    await page.click('.col:has(.col-title:text("Groceries")) [aria-label="List options"]'); await page.click('.mi[data-label="Rename list"]');
    await page.fill('.dialog input', 'Food'); await page.click('.dialog [data-act=Done]');
    await page.waitForSelector('.col-title:text("Food")');
    await until(async () => (await serverState()).lists.some((l) => l.title === 'Food'), 'list on server');
    assert.equal(await page.locator('.col').count(), 2);
  });

  it('Create opens the task dialog: Save is disabled until a title, then adds the task to the chosen list', async () => {
    await page.click('.create');
    await page.waitForSelector('.create-dialog .cd-title');
    assert.equal(await page.locator('.cd-save').isDisabled(), true);
    await page.fill('.cd-title', 'From dialog'); await page.fill('.cd-details', 'dlg notes');
    await page.click('.cd [data-act=List]'); await page.click(`.sm-opt[data-value="${listId}"]`);
    await page.click('.cd-save');
    await page.waitForSelector('.trow:has-text("From dialog")');
    await until(async () => (await mine()).some((t) => t.title === 'From dialog' && t.details === 'dlg notes'), 'dialog task on server');
  });

  it('create dialog pickers: date, time and a custom repeat survive Save and a reload', async () => {
    await page.click('.create');
    await page.fill('.cd-title', 'Picker task');
    await page.click('.cd [data-act=Date]'); await page.click('.pop .cal-nav .cal-btn[aria-label="Next month"]');
    await page.click('.pop .cal-day:not(.other) >> nth=14');
    await page.click('.cd [data-act=Time]'); await page.click('.tl-opt[data-time="09:00"]');
    await page.click('.cd [data-act=Repeat]'); await page.click('.sm-opt[data-value=weekly]');
    await page.click('.cd-save');
    await page.waitForSelector('.trow:has-text("Picker task")');
    await until(async () => (await mine()).some((t) => t.title === 'Picker task' && t.dueTime === '09:00' && t.repeat && t.repeat.freq === 'weekly'), 'picker values on server');
    await page.reload(); await page.waitForSelector('html[data-ready]');
    const t = (await mine()).find((x) => x.title === 'Picker task');
    assert.match(t.dueDate, /^\d{4}-\d\d-15$/);
    assert.match(await rowOf('Picker task').locator('.chip').textContent(), /9:00 AM/);
  });

  it('create-list Done stays disabled while the name is empty', async () => {
    await page.click('.new-list, [data-act="Create new list"]');
    assert.equal(await page.locator('.dialog [data-act=Done]').isDisabled(), true);
    await page.fill('.dialog input', 'zz neutral'); 
    assert.equal(await page.locator('.dialog [data-act=Done]').isDisabled(), false);
  });

  it('inline date dialog: month nav, time, every N weeks on chosen days, start date, ends after N; all persist through reload', async () => {
    await page.click('.col .add-row');
    await page.keyboard.type('Rule task');
    await page.click('.ed-date');
    await page.click('.dd-dialog .cal-nav .cal-btn[aria-label="Next month"]');
    const title = await page.textContent('.dd-dialog .cal-title');
    await page.click('.dd-dialog .cal-day:not(.other) >> nth=9');
    await page.click('.dd-time'); await page.click('.tl-opt[data-time="09:00"]');
    await page.click('.dd-repeat');
    await page.fill('.rr-dialog .rr-num[aria-label="Recurrence interval"]', '2');
    await page.click('.rr-unit'); await page.click('.sm-opt[data-value=weekly]');
    await page.click('.rr-day[data-day="1"]'); await page.click('.rr-day[data-day="3"]');
    await page.click('.rr-date[data-act="Start date"]'); await page.click('.pop .cal-day:not(.other) >> nth=19');
    await page.click('.rr-end input[data-end=count]');
    await page.fill('.rr-num[aria-label="Occurrence count"]', '5');
    await page.click('.rr-dialog [data-act=Done]');
    assert.match(await page.textContent('.dd-repeat'), /2 weeks/i);
    await page.click('.dd-dialog [data-act=Done]');
    await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    const want = (t) => t.dueTime === '09:00' && t.repeat && t.repeat.freq === 'weekly' && t.repeat.interval === 2 && t.repeat.end.type === 'count' && t.repeat.end.count === 5
      && t.repeat.byDay.includes(1) && t.repeat.byDay.includes(3) && /-20$/.test(t.dueDate);
    await until(async () => (await mine()).some((t) => t.title === 'Rule task' && want(t)), 'repeat rule on server');
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.ok(title.length > 4);
    assert.ok((await mine()).some((t) => t.title === 'Rule task' && want(t)));
    await rowOf('Rule task').locator('.ttitle').click();
    await page.click('.editor.edit .dc-main');
    assert.match(await page.textContent('.dd-repeat'), /2 weeks/i);
    assert.equal(await page.inputValue('.dd-time'), '9:00 AM');
    await page.click('.dd-dialog [data-act=Cancel]');
  });

  it('repeat dialog ends: on a date, and cancel leaves the task untouched', async () => {
    await page.click('.col .add-row');
    await page.keyboard.type('Ends task');
    await page.click('.ed-date'); await page.click('.dd-dialog .cal-day.today');
    await page.click('.dd-repeat');
    await page.click('.rr-end input[data-end=date]');
    await page.click('.rr-date[data-act="End date"]'); await page.click('.pop .cal-day:not(.other) >> nth=0');
    await page.click('.rr-dialog [data-act=Done]'); await page.click('.dd-dialog [data-act=Done]');
    await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    await until(async () => (await mine()).some((t) => t.title === 'Ends task' && t.repeat && t.repeat.end.type === 'date' && t.repeat.end.date), 'end date on server');
  });

  it('row kebab opens the task menu without opening the editor; inert items do nothing; a list entry moves the task', async () => {
    await add('Kebab');
    const other = 'list-' + Math.random().toString(36).slice(2);
    await serverOps([{ opId: 'mk-' + other, ts: Date.now(), type: 'list.create', id: other, title: 'Other dest' }]);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    await rowOf('Kebab').hover();
    await rowOf('Kebab').locator('.row-act.more').click();
    await page.waitForSelector('.menu .mi[data-label="Add attachment"]');
    assert.equal(await page.locator('.dialog').count(), 0, 'kebab must not open the details dialog');
    await page.click('.menu .mi[data-label="Add deadline"]');
    assert.equal(await page.locator('.menu').count(), 0);
    assert.equal(await rowOf('Kebab').count(), 1, 'inert item leaves the task alone');
    await rowOf('Kebab').hover(); await rowOf('Kebab').locator('.row-act.more').click();
    await page.click('.menu .mi[data-label="Other dest"]');
    await until(async () => (await serverState()).tasks.some((t) => t.title === 'Kebab' && t.listId === other), 'task moved on server');
  });

  it('date picker sets date and time on a task; Starred view lists starred tasks', async () => {
    await add('Dated');
    await rowOf('Dated').locator('.star').click();
    await rowOf('Dated').locator('.ttitle').click();
    await page.click('.editor.edit [data-act="Date/time"]');
    await page.click('.dd-dialog .cal-day.today');
    await page.click('.dd-time'); await page.click('.tl-opt[data-time="09:30"]');
    await page.click('.dd-dialog [data-act=Done]');
    await page.click('.editor.edit .ed-title'); await page.keyboard.press('Enter');
    assert.match(await page.textContent('.chip'), /Today, 9:30 AM/);
    await until(async () => (await mine()).some((t) => t.dueTime === '09:30' && t.starred), 'server has date+star');
    await page.click('[data-nav=starred]');
    assert.deepEqual(await open(), ['Dated']);
  });

  it('Add a starred task presets the star', async () => {
    await page.click('[data-nav=starred]');
    await page.click('.star-add');
    await page.fill('.cd-title', 'Starry');
    await page.click('.cd [data-act=List]'); await page.click(`.sm-opt[data-value="${listId}"]`);
    await page.click('.cd-save');
    await until(async () => (await mine()).some((t) => t.title === 'Starry' && t.starred), 'starred on server');
  });

  it('dark system theme switches the surface colors', async () => {
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.emulateMedia({ colorScheme: 'light' }); const light = await bg();
    await page.emulateMedia({ colorScheme: 'dark' }); const dark = await bg();
    assert.equal(light, 'rgb(248, 250, 253)');
    assert.notEqual(dark, light);
  });

  it('a store change while typing in the add editor keeps the editor open and focused', async () => {
    await page.click('.col .add-row');
    await page.keyboard.type('half');
    await page.evaluate((id) => window.TasksStore.dispatch('list.update', { id, fields: { title: 'Renamed list' } }), listId);
    await page.waitForSelector('.col-title:text("Renamed list")');
    await page.waitForTimeout(100);
    await page.keyboard.type('way');
    assert.equal(await page.inputValue('.ed-title'), 'halfway');
  });

  it('keyboard: c opens the add editor, Escape closes it', async () => {
    await page.keyboard.press('c');
    await page.waitForSelector('.editor .ed-title:focus');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.editor').count(), 0);
  });

  const seed = (ops) => serverOps(ops.map((o, i) => ({ opId: 'sd-' + listId + i + o.type + (o.id || ''), ts: Date.now() + i, ...o })));
  const full = async () => (await serverState()).all.tasks.filter((t) => t.listId === listId);

  it('Undo of completing a parent reopens the subtasks it flipped (not earlier-done ones); clearing completed then deletes nothing open', async () => {
    await seed([{ type: 'task.create', id: 'P' + listId, listId, title: 'Charlie' },
      { type: 'task.create', id: 'C' + listId, listId, parentId: 'P' + listId, title: 'Charlie child' },
      { type: 'task.create', id: 'E' + listId, listId, parentId: 'P' + listId, title: 'Charlie early' },
      { type: 'task.complete', id: 'E' + listId }]);
    await page.reload(); await page.waitForSelector('html[data-ready]'); await page.waitForSelector('.trow.open');
    await rowOf('Charlie').first().locator('.check').click();
    await until(async () => (await full()).find((t) => t.title === 'Charlie child').completed, 'server cascaded the completion');
    await page.click('.snack-act');
    await until(async () => (await full()).every((t) => t.title === 'Charlie early' || !t.completed), 'server reopened parent and subtask');
    assert.equal((await full()).find((t) => t.title === 'Charlie early').completed, true);
    await page.click('.col .more, .col [data-act="List options"]');
    await page.click('text=Delete all completed tasks');
    await page.click('.dialog-actions [data-act="Delete"]');
    await until(async () => (await full()).find((t) => t.title === 'Charlie early').deleted, 'completed task deleted');
    assert.deepEqual((await full()).filter((t) => t.deleted).map((t) => t.title), ['Charlie early']);
  });

  it('window.__tasksOpen edits a task in place or shows a list, also when called before the store is ready', async () => {
    const other = 'other-' + listId;
    await seed([{ type: 'list.create', id: other, title: 'Other list' }, { type: 'task.create', id: 'W' + listId, listId: other, title: 'Widget task' }]);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    await page.evaluate((id) => window.__tasksOpen({ kind: 'list', id }), other);
    await page.waitForSelector('.col[data-col="' + other + '"]');
    await page.evaluate((id) => window.__tasksOpen({ kind: 'task', id }), 'W' + listId);
    await page.waitForSelector('.editor.edit .ed-title');
    assert.equal(await page.inputValue('.editor.edit .ed-title'), 'Widget task');
    await page.addInitScript((id) => {
      let f; Object.defineProperty(window, '__tasksOpen', { configurable: true, get: () => f, set: (v) => { f = v; window.__early = document.documentElement.dataset.ready ? 'ready' : 'before-ready'; v({ kind: 'task', id }); } });
    }, 'W' + listId);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.equal(await page.evaluate(() => window.__early), 'before-ready');
    await page.waitForSelector('.editor.edit .ed-title');
    assert.equal(await page.inputValue('.editor.edit .ed-title'), 'Widget task');
  });

  it('a write the server rejects shows a plain "Not saved: <title>" with no id or server wording', async () => {
    await add('Rej A', 'Rej B');
    const ids = await until(async () => { const m = await mine(); return m.length === 2 && m; }, 'both synced');
    const b = ids.find((t) => t.title === 'Rej B'), a = ids.find((t) => t.title === 'Rej A');
    await serverOps([{ opId: 'del-' + b.id, ts: Date.now(), type: 'task.delete', id: b.id }]);
    await page.evaluate(([id, after]) => window.TasksStore.dispatch('task.reorder', { id, afterId: after }), [a.id, b.id]);
    await page.waitForSelector('.snack-text');
    const text = await page.locator('.snack-text').textContent();
    assert.equal(text, 'Not saved: Rej A');
    assert.ok(!/afterId|sibling|parent|[0-9a-z]{8}-|Change/.test(text) && !text.includes(b.id), text);
  });

  it('a fresh browser whose first sync fails shows only Offline and Retry; Retry then renders the lists', async () => {
    const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await fresh.newPage();
    await p2.route('**/api/sync', (r) => r.fulfill({ status: 500, body: 'boom' }));
    await p2.goto(BASE + '/');
    await p2.waitForSelector('.boot-offline');
    assert.equal(await p2.locator('#app').innerText(), 'Offline\nRetry');
    assert.equal(await p2.locator('.boot-spin').count(), 0);
    assert.equal(await p2.locator('[data-act="Create new list"]').count(), 0);
    assert.equal(await p2.locator('.col').count(), 0);
    await p2.unroute('**/api/sync');
    await p2.click('.boot-offline .retry');
    await p2.waitForSelector('.col');
    assert.equal(await p2.locator('.boot-offline').count(), 0);
    await fresh.close();
  });

  it('index.html links an apple-touch-icon that is served as image/png and precached', async () => {
    const html = await (await fetch(BASE + '/')).text();
    const href = /<link rel="apple-touch-icon" href="([^"]+)"/.exec(html)?.[1];
    assert.ok(href, 'apple-touch-icon link');
    const r = await fetch(BASE + '/' + href);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await r.arrayBuffer());
    assert.equal(png.readUInt32BE(16), 180); assert.equal(png.readUInt32BE(20), 180);
    assert.ok((await (await fetch(BASE + '/sw.js')).text()).includes("'" + href + "'"), 'sw precaches it');
  });
});
