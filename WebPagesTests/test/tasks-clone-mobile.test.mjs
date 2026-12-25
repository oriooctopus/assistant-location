// Phone layout (393x852) against a real tasks server on a temp database: add via the bottom sheet,
// swipe to complete, offline add then reconnect, detail/date/repeat screens, long-press drag, list menus.
// Runs in WebKit when GL_WEBKIT_PW/GL_WEBKIT_EXEC are set (~/.claude/bin/cycle-webkit.sh) and in Chromium when
// playwright is found; skipped when neither the server nor an engine exists (see tasks-clone-env.mjs).
import { describe, it as nodeIt, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CAN_RUN, SERVER, PW, BASE, startServer, serverState, serverOps, until } from './tasks-clone-env.mjs';

const it = (name, fn) => nodeIt(name, { timeout: 30000 }, fn);
const engines = {};
if (process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC && fs.existsSync(SERVER)) {
  const pw = await import(process.env.GL_WEBKIT_PW);
  engines.webkit = () => pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC });
}
if (!process.env.TASKS_MOBILE_WEBKIT_ONLY && CAN_RUN) {
  const pw = await import(PW);
  engines.chromium = () => pw.chromium.launch();
}

for (const [engine, launch] of Object.entries(engines)) describe('tasks clone phone UI (' + engine + ')', () => {
  let srv, browser, ctx, page, listId;
  before(async () => { srv = await startServer(); browser = await launch(); });
  after(async () => { await ctx?.close(); await browser?.close(); srv?.stop(); });

  beforeEach(async (t) => {
    await ctx?.close();
    ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true });
    page = await ctx.newPage();
    page.on('pageerror', (e) => { throw e; });
    page.setDefaultTimeout(6000); // a missing element fails with its selector instead of eating the test budget
    listId = 'list-' + Math.random().toString(36).slice(2);
    await serverOps([{ opId: 'mk-' + listId, ts: Date.now(), type: 'list.create', id: listId, title: 'L ' + t.name.slice(0, 12) }]);
    await page.goto(BASE + '/');
    await page.waitForSelector('html[data-ready]');
    await page.waitForSelector('.m-tab[data-tab="' + listId + '"]');
    await page.click('.m-tab[data-tab="' + listId + '"]');
  });

  const open = () => page.$$eval('.m-row.open:not(.sub) .m-title', (e) => e.map((x) => x.textContent));
  const mine = async () => (await serverState()).tasks.filter((t) => t.listId === listId);
  const slowNetwork = (ms) => page.route('**/api/sync', async (r) => { await new Promise((x) => setTimeout(x, ms)); await r.continue(); });
  const addViaSheet = async (...titles) => {
    await page.click('.m-fab');
    for (const t of titles) { await page.keyboard.type(t); await page.keyboard.press('Enter'); }
    await page.click('.m-scrim', { position: { x: 200, y: 100 } });
  };
  const swipe = async (sel, dx) => {
    const b = await until(() => page.locator(sel).first().boundingBox(), 'row box'); // null while a sync redraws the row
    const y = b.y + b.height / 2, x = b.x + 120;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 4 }); await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  };

  it('mounts the phone layout: star tab, list tabs, New list, FAB', async () => {
    assert.ok(await page.locator('.app.mobile').count());
    assert.equal(await page.locator('.m-tab-star').count(), 1);
    assert.equal(await page.locator('.m-tab-new').textContent(), 'New list');
    assert.equal(await page.locator('.m-tab.on').getAttribute('data-tab'), listId);
    assert.equal(await page.locator('.m-fab').count(), 1);
    assert.ok(!(await page.textContent('.app')).includes('null'), 'no stringified null child');
  });

  it('add via the sheet shows the row before the server answers, then the server has it', async () => {
    await slowNetwork(5000);
    await page.click('.m-fab');
    await page.keyboard.type('Buy milk');
    const t0 = Date.now();
    await page.click('.m-save');
    assert.deepEqual(await open(), ['Buy milk']);
    assert.ok(Date.now() - t0 < 1200, 'row rendered while the request was held');
    assert.equal(await page.locator('.m-sheet').count(), 0, 'Save closes the sheet');
    // Playwright's WebKit build does not hold routed requests, so "server has nothing yet" is only provable in chromium.
    if (engine === 'chromium') assert.equal((await mine()).length, 0);
    const got = await until(async () => { const m = await mine(); return m.length === 1 && m; }, 'server task');
    assert.equal(got[0].title, 'Buy milk');
  });

  it('the sheet takes details, a date and a star; Enter keeps it open for the next task', async () => {
    await page.click('.m-fab');
    await page.keyboard.type('Pay rent');
    await page.click('.m-add [data-act="Add details"]');
    await page.keyboard.type('landlord');
    await page.click('.m-add [data-act="star"]');
    await page.click('.m-add-date');
    await page.click('.m-day:not(.other) >> nth=14');
    await page.click('.m-screen [data-act="Done"]');
    assert.notEqual(await page.locator('.m-add-date').textContent(), 'Date/time');
    await page.click('.m-save');
    const row = page.locator('.m-row.open', { hasText: 'Pay rent' });
    assert.equal(await row.locator('.m-details').textContent(), 'landlord');
    assert.equal(await row.locator('.m-star.on').count(), 1);
    assert.equal(await row.locator('.m-chip').count(), 1);
    await until(async () => (await mine()).length === 1, 'server task');
    const t = (await mine())[0];
    assert.equal(t.details, 'landlord'); assert.ok(t.dueDate); assert.equal(t.starred, true);
    await page.click('.m-fab');
    await page.keyboard.type('one'); await page.keyboard.press('Enter');
    await page.keyboard.type('two'); await page.keyboard.press('Enter');
    assert.equal(await page.locator('.m-sheet').count(), 1);
    assert.deepEqual((await open()).slice(0, 2), ['two', 'one']);
  });

  it('swipe right completes on the same frame, moves to Completed, Undo restores; swipe left deletes', async () => {
    await addViaSheet('Finish report', 'Second');
    await slowNetwork(1500);
    await swipe('.m-row.open:has-text("Finish report")', 200);
    assert.equal(await page.locator('.m-row.open:has-text("Finish report")').count() === 0 || await page.locator('.m-row.completing').count() === 1, true);
    await page.waitForFunction(() => !document.querySelector('.m-row.completing'));
    assert.equal(await page.textContent('.m-done-title'), 'Completed (1)');
    await page.click('.snack-act');
    assert.deepEqual(await open(), ['Second', 'Finish report']);
    await until(async () => (await mine()).every((t) => !t.completed), 'server uncompleted');
    await swipe('.m-row.open:has-text("Second")', -200);
    await page.waitForFunction(() => document.querySelectorAll('.m-row.open').length === 1);
    assert.equal(await page.locator('.snack-text').textContent(), 'Task deleted');
    await until(async () => (await mine()).length === 1, 'server deleted one');
  });

  it('a short swipe snaps back and changes nothing', async () => {
    await addViaSheet('Stay');
    await swipe('.m-row.open', 40);
    assert.deepEqual(await open(), ['Stay']);
    assert.equal(await page.locator('.m-done-title').count(), 0);
  });

  it('offline: add and complete show on the tap frame; reconnect delivers them', async () => {
    await page.evaluate(() => window.TasksStore.idle());
    await ctx.setOffline(true);
    await addViaSheet('Offline one');
    assert.deepEqual(await open(), ['Offline one']);
    await page.click('.m-row.open .m-check');
    assert.equal(await page.locator('.m-row.completing').count(), 1);
    await page.waitForSelector('.m-done-title');
    assert.equal((await mine()).length, 0);
    await ctx.setOffline(false);
    await page.evaluate(() => window.TasksStore.sync());
    const got = await until(async () => { const m = await mine(); return m.length === 1 && m; }, 'server task after reconnect');
    assert.equal(got[0].title, 'Offline one'); assert.equal(got[0].completed, true);
    assert.equal(await page.locator('.retry').count(), 0);
  });

  it('offline: a queued write survives a reload and drains on reconnect', async () => {
    await page.evaluate(() => window.TasksStore.idle());
    await ctx.setOffline(true);
    await addViaSheet('Survives reload');
    await page.evaluate(() => window.TasksStore.idle());
    await ctx.setOffline(false);
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await until(async () => (await mine()).some((t) => t.title === 'Survives reload'), 'server task after reload');
  });

  it('tapping the star on a row stars it at once', async () => {
    await addViaSheet('Starme');
    await slowNetwork(1500);
    await page.click('.m-row.open .m-star');
    assert.equal(await page.locator('.m-row.open .m-star.on').count(), 1);
    await page.click('.m-tab-star');
    assert.deepEqual(await page.$$eval('.m-title', (e) => e.map((x) => x.textContent)).then((a) => a.filter((x) => x === 'Starme')), ['Starme']);
  });

  it('detail screen: edit title/details, add date and repeat, add and complete a subtask, history, delete', async () => {
    await addViaSheet('Plan trip');
    await page.click('.m-row.open .m-title');
    await page.waitForSelector('.m-detail');
    await page.fill('.m-d-title', 'Plan the trip');
    await page.fill('.m-d-details', 'flights');
    await page.click('.m-d-date');
    await page.click('.m-day:not(.other) >> nth=10');
    await page.click('.m-opt[data-row="repeat"]');
    await page.click('.m-opt[data-freq="weekly"]');
    await page.click('.m-screen.m-repeat [data-act="Done"]');
    await page.click('.m-screen.m-date [data-act="Done"]');
    assert.equal(await page.locator('.m-d-rep').count(), 1);
    await page.fill('.m-d-sub-input', 'Book hotel');
    await page.press('.m-d-sub-input', 'Enter');
    assert.equal(await page.locator('.m-d-sub', { hasText: 'Book hotel' }).count(), 1);
    await page.click('[data-act="History"]');
    await page.waitForSelector('.hist-row');
    await page.click('.m-detail [data-act="Back"]');
    assert.equal(await page.locator('.m-detail').count(), 0);
    assert.deepEqual(await open(), ['Plan the trip']);
    assert.equal(await page.locator('.m-row.sub .m-title').textContent(), 'Book hotel');
    await until(async () => { const t = (await mine()).find((x) => x.title === 'Plan the trip'); return t && t.details === 'flights' && t.repeat && t.repeat.freq === 'weekly'; }, 'server detail');
    await page.click('.m-row.open:not(.sub) .m-title');
    await page.click('.m-detail [data-act="Delete"]');
    assert.equal(await page.locator('.m-row').count(), 0);
    assert.equal(await page.locator('.snack-text').textContent(), 'Task deleted');
  });

  it('time screen sets a time on the task', async () => {
    await addViaSheet('Call');
    await page.click('.m-row.open .m-title');
    await page.click('.m-d-date');
    await page.click('.m-opt[data-row="time"]');
    await page.click('[data-time="09:30"]');
    await page.click('.m-screen.m-date [data-act="Done"]');
    await until(async () => (await mine())[0]?.dueTime === '09:30', 'server time');
  });

  it('long-press then drag reorders; the server keeps the order', async () => {
    await addViaSheet('a', 'b', 'c');
    assert.deepEqual(await open(), ['c', 'b', 'a']);
    const b = await page.locator('.m-row.open:has-text("c")').boundingBox();
    const x = b.x + 150, y = b.y + b.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.waitForTimeout(600);
    await page.mouse.move(x, y + b.height, { steps: 5 });
    await page.mouse.move(x, y + b.height * 2.6, { steps: 5 });
    await page.mouse.up();
    assert.deepEqual(await open(), ['b', 'a', 'c']);
    await until(async () => (await mine()).sort((p, q) => p.position - q.position).map((t) => t.title).join() === 'b,a,c', 'server order');
  });

  it('list options: sort by, rename, new list, completed section', async () => {
    await addViaSheet('b', 'a');
    await page.click('[data-act="List options"]');
    await page.click('.m-action[data-label="Sort by"]');
    await page.click('.m-action[data-label="Title"]');
    assert.deepEqual(await open(), ['a', 'b']);
    await page.click('[data-act="List options"]');
    await page.click('.m-action[data-label="Rename list"]');
    await page.fill('.m-name input', 'Renamed');
    await page.click('.m-name [data-act="Done"]');
    assert.equal(await page.locator('.m-tab.on').textContent(), 'Renamed');
    await page.click('[data-act="New list"]');
    await page.fill('.m-name input', 'Fresh');
    await page.click('.m-name [data-act="Done"]');
    assert.equal(await page.locator('.m-tab.on').textContent(), 'Fresh');
    assert.equal(await page.textContent('.m-empty'), 'No tasks yet');
    await until(async () => (await serverState()).lists.some((l) => l.title === 'Fresh'), 'server list');
  });

  it('the completed header toggles the completed rows', async () => {
    await addViaSheet('x');
    await page.click('.m-row.open .m-check');
    await page.waitForSelector('.m-done-title');
    assert.equal(await page.locator('.m-row.done').count(), 0);
    await page.click('.m-done-head');
    assert.equal(await page.locator('.m-row.done').count(), 1);
    await page.click('.m-row.done .m-check');
    assert.deepEqual(await open(), ['x']);
  });

  it('back from a task returns to the same list scroll offset', async () => {
    await serverOps(Array.from({ length: 40 }, (_, i) => ({ opId: 'bulk-' + listId + i, ts: Date.now() + i, type: 'task.create', id: 'bt-' + listId + i, listId, title: 'row ' + String(i).padStart(2, '0') })));
    await page.evaluate(() => window.TasksStore.sync());
    await page.waitForSelector('.m-row.open >> nth=30');
    await page.evaluate(() => { document.querySelector('.m-main').scrollTop = 600; });
    const y = await page.evaluate(() => document.querySelector('.m-main').scrollTop);
    assert.ok(y > 300);
    await page.click('.m-row.open >> nth=12');
    await page.waitForSelector('.m-detail');
    await page.click('.m-detail [data-act="Back"]');
    assert.equal(await page.evaluate(() => document.querySelector('.m-main').scrollTop), y);
    // Same again with the left-edge swipe.
    await page.click('.m-row.open >> nth=12');
    await page.waitForSelector('.m-detail');
    await page.waitForTimeout(300); // the screen slides in for 180ms; an edge press during it would hit the list beneath
    await page.mouse.move(4, 400); await page.mouse.down();
    await page.mouse.move(60, 400, { steps: 4 }); await page.mouse.move(140, 400, { steps: 4 }); await page.mouse.up();
    assert.equal(await page.locator('.m-detail').count(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('.m-main').scrollTop), y);
  });

  const seed = (ops) => serverOps(ops.map((o, i) => ({ opId: 'sd-' + listId + i + o.type + (o.id || ''), ts: Date.now() + i, ...o })));
  const full = async () => (await serverState()).all.tasks.filter((t) => t.listId === listId);
  const reload = async () => { await page.reload(); await page.waitForSelector('html[data-ready]'); await page.waitForSelector('.m-tab[data-tab="' + listId + '"].on'); };

  it('Undo of completing a parent reopens the subtasks it flipped (not earlier-done ones); clearing completed then deletes nothing open', async () => {
    await seed([{ type: 'task.create', id: 'P' + listId, listId, title: 'Charlie' },
      { type: 'task.create', id: 'C' + listId, listId, parentId: 'P' + listId, title: 'Charlie child' },
      { type: 'task.create', id: 'E' + listId, listId, parentId: 'P' + listId, title: 'Charlie early' },
      { type: 'task.complete', id: 'E' + listId }]);
    await reload();
    await swipe('.m-row.open:not(.sub):has-text("Charlie")', 200);
    await page.waitForSelector('.snack-act');
    await until(async () => (await full()).find((t) => t.title === 'Charlie child').completed, 'server cascaded the completion');
    await page.click('.snack-act');
    await until(async () => (await full()).every((t) => t.title === 'Charlie early' || !t.completed), 'server reopened parent and flipped subtask');
    assert.equal((await full()).find((t) => t.title === 'Charlie early').completed, true);
    await page.click('.m-more');
    await page.click('text=Delete all completed tasks');
    await page.click('.dialog-actions [data-act="Delete"]');
    await until(async () => (await full()).find((t) => t.title === 'Charlie early').deleted, 'completed task deleted');
    const after = await full();
    assert.deepEqual(after.filter((t) => t.deleted).map((t) => t.title), ['Charlie early']);
  });

  it('the star sits in a right-aligned column, not after the title text', async () => {
    await seed([{ type: 'task.create', id: 'A' + listId, listId, title: 'Hi' },
      { type: 'task.create', id: 'B' + listId, listId, title: 'A considerably longer task title for the row' }]);
    await reload();
    const rights = await page.$$eval('.m-row.open .m-star', (e) => e.map((x) => Math.round(x.getBoundingClientRect().right)));
    assert.equal(rights.length, 2);
    assert.equal(rights[0], rights[1], 'both stars share one right edge');
    assert.ok(rights[0] >= 393 - 24, 'star hugs the right edge, got ' + rights[0]);
  });

  it('the tab strip opens with the star tab visible and the selected list tab fully visible', async () => {
    const live = (await serverState()).lists.filter((l) => l.id !== listId);
    await serverOps(live.map((l, i) => ({ opId: 'del-' + l.id + i + Date.now(), ts: Date.now() + i, type: 'list.delete', id: l.id })));
    await seed([{ type: 'list.create', id: 'first-' + listId, title: 'Groceries', afterId: null }]);
    await reload();
    const g = await page.evaluate(() => {
      const sc = document.querySelector('.m-tabs-scroll').getBoundingClientRect(), r = (e) => e.getBoundingClientRect();
      const on = r(document.querySelector('.m-tab.on')), star = r(document.querySelector('.m-tab-star'));
      return { sc: [sc.left, sc.right], on: [on.left, on.right], star: [star.left, star.right], first: document.querySelector('.m-tab[data-tab^="first-"]') && 1 };
    });
    assert.ok(g.star[0] >= g.sc[0] - 0.5 && g.star[1] <= g.sc[1] + 0.5, 'star tab inside strip ' + JSON.stringify(g));
    assert.ok(g.on[0] >= g.sc[0] - 0.5 && g.on[1] <= g.sc[1] + 0.5, 'selected tab inside strip ' + JSON.stringify(g));
  });

  it('window.__tasksOpen opens a task detail (switching list) or a list, also when called before the store is ready', async () => {
    const other = 'other-' + listId;
    await seed([{ type: 'list.create', id: other, title: 'Other list' },
      { type: 'task.create', id: 'W' + listId, listId: other, title: 'Widget task' }]);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    await page.evaluate((id) => window.__tasksOpen({ kind: 'list', id }), other);
    assert.equal(await page.locator('.m-tab.on').getAttribute('data-tab'), other);
    await page.evaluate((id) => window.__tasksOpen({ kind: 'list', id }), listId);
    assert.equal(await page.locator('.m-tab.on').getAttribute('data-tab'), listId);
    await page.evaluate((id) => window.__tasksOpen({ kind: 'task', id }), 'W' + listId);
    await page.waitForSelector('.m-detail');
    assert.equal(await page.inputValue('.m-d-title'), 'Widget task');
    // cold launch: the shell calls it as soon as the page has loaded, before IndexedDB is open
    await page.addInitScript((id) => {
      let f; Object.defineProperty(window, '__tasksOpen', { configurable: true, get: () => f, set: (v) => { f = v; window.__early = document.documentElement.dataset.ready ? 'ready' : 'before-ready'; v({ kind: 'task', id }); } });
    }, 'W' + listId);
    await page.reload(); await page.waitForSelector('html[data-ready]');
    assert.equal(await page.evaluate(() => window.__early), 'before-ready');
    await page.waitForSelector('.m-detail');
    assert.equal(await page.inputValue('.m-d-title'), 'Widget task');
    assert.equal(await page.locator('.m-tab.on').getAttribute('data-tab'), other);
  });

  it('a write the server rejects shows a plain "Not saved: <title>" with no id or server wording', async () => {
    await addViaSheet('Rej A', 'Rej B');
    const ids = await until(async () => { const m = await mine(); return m.length === 2 && m; }, 'both synced');
    const b = ids.find((t) => t.title === 'Rej B'), a = ids.find((t) => t.title === 'Rej A');
    await serverOps([{ opId: 'del-' + b.id, ts: Date.now(), type: 'task.delete', id: b.id }]);
    await page.evaluate(([id, after]) => window.TasksStore.dispatch('task.reorder', { id, afterId: after }), [a.id, b.id]);
    await page.waitForSelector('.snack-text');
    const text = await page.locator('.snack-text').textContent();
    assert.equal(text, 'Not saved: Rej A');
    assert.ok(!/afterId|sibling|parent|[0-9a-z]{8}-|Change/.test(text) && !text.includes(b.id), text);
  });

  it('offline add into a list deleted meanwhile is rejected and says Not saved: <title>', async () => {
    await page.evaluate(() => window.TasksStore.idle());
    await ctx.setOffline(true);
    await addViaSheet('Orphan task');
    await page.evaluate(() => window.TasksStore.idle());
    await serverOps([{ opId: 'dl-' + listId, ts: Date.now(), type: 'list.delete', id: listId }]);
    await ctx.setOffline(false);
    await page.evaluate(() => window.TasksStore.sync());
    await page.waitForSelector('.snack-text');
    assert.equal(await page.locator('.snack-text').textContent(), 'Not saved: Orphan task');
    const st = await serverState();
    assert.equal(st.tasks.filter((t) => t.listId === listId).length, 0, 'no live task in the deleted list');
  });

  // ---- deadline, sort, clean-up, attachments, open target ----
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpiJAAAAABJRU5ErkJggg==', 'base64');
  const row = (title) => page.locator('.m-row', { hasText: title });
  const give = async (ops) => {
    await serverOps(ops.map((o, i) => ({ opId: 'sd-' + listId + i + o.type + (o.id || ''), ts: Date.now() + i, ...o })));
    await page.evaluate(() => window.TasksStore.sync());
  };
  const openDetail = async (title) => { await row(title).locator('.m-title').click(); await page.waitForSelector('.m-detail'); };

  it('Escape closes the date screen and the deadline dialog', async () => {
    await addViaSheet('Esc me');
    await openDetail('Esc me');
    for (const [opener, layer] of [['.m-d-date', '.m-screen.m-date'], ['.m-d-deadline', '.dl-dialog']]) {
      await page.click(opener);
      await page.waitForSelector(layer);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator(layer).count(), 0, layer);
      assert.equal(await page.locator('.m-detail').count(), 1, 'detail stays');
    }
  });
  const menu = async (...path) => { await page.click('[data-act="List options"]'); for (const l of path) await page.getByText(l, { exact: true }).click(); };
  const pickFile = async (file) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.m-detail [data-act="Add attachment"]')]);
    await chooser.setFiles(file);
  };

  it('deadline: set from the detail row, chip on the list row on the same frame, cleared with x', async () => {
    await addViaSheet('Ship it');
    await slowNetwork(1500);
    await openDetail('Ship it');
    await page.click('.m-d-deadline');
    await page.click('.dl-dialog [data-act=Done]');
    assert.equal((await page.locator('.m-detail .dl-chip').innerText()).trim(), 'Due tomorrow');
    await page.click('.m-detail [data-act="Back"]');
    assert.equal((await row('Ship it').locator('[data-act=Deadline]').innerText()).trim(), 'Due tomorrow');
    await until(async () => (await mine()).some((t) => t.deadline), 'server deadline');
    await openDetail('Ship it');
    await page.click('.m-detail [aria-label="Clear deadline"]');
    assert.equal(await page.locator('.m-detail .dl-chip').count(), 0);
    await until(async () => (await mine()).every((t) => !t.deadline), 'server cleared');
  });

  it('sort by deadline from the list menu shows headings', async () => {
    const day = (n) => page.evaluate((k) => window.TasksCore.addDays(window.TasksCore.today(), k), n);
    await give([{ type: 'task.create', id: 'n' + listId, listId, title: 'Nodate' },
      { type: 'task.create', id: 'o' + listId, listId, title: 'Late', deadline: await day(-3) }]);
    await menu('Sort by', 'Deadline');
    assert.deepEqual(await open(), ['Late', 'Nodate']);
    assert.deepEqual(await page.locator('.m-group-head').allInnerTexts(), ['Overdue', 'No deadline']);
  });

  it('clean up old tasks completes them and Undo restores; no Print on the phone', async () => {
    const old = await page.evaluate(() => window.TasksCore.addDays(window.TasksCore.today(), -40));
    await give([{ type: 'task.create', id: 'a' + listId, listId, title: 'Stale', dueDate: old },
      { type: 'task.create', id: 'f' + listId, listId, title: 'Fresh' }]);
    await page.click('[data-act="List options"]');
    assert.equal(await page.getByText('Print list', { exact: true }).count(), 0);
    await page.getByText('Clean up old tasks', { exact: true }).click();
    assert.equal(await page.textContent('.snack-text'), '1 task completed');
    assert.deepEqual(await open(), ['Fresh']);
    await until(async () => (await mine()).some((t) => t.completed), 'completed');
    await page.click('.snack-act');
    assert.deepEqual((await open()).sort(), ['Fresh', 'Stale']);
    await until(async () => (await mine()).every((t) => !t.completed), 'undone');
  });

  it('attachments: add (offline in chromium), upload, open as an image, remove', async () => {
    await addViaSheet('Filed');
    await page.evaluate(() => window.TasksStore.idle());
    await openDetail('Filed');
    // Real offline, not a routed abort. Chromium only: Playwright's WebKit cannot read a chosen file while
    // its emulated offline is on ("The I/O read operation failed"), which a real phone does not do.
    const offline = engine === 'chromium';
    if (offline) await ctx.setOffline(true);
    await pickFile({ name: 'dot.png', mimeType: 'image/png', buffer: png });
    if (offline) {
      await page.waitForSelector('.m-detail .att-chip.failed [aria-label="Retry upload"]');
      await ctx.setOffline(false);
    }
    const t = await until(async () => (await mine()).find((x) => x.attachments.length), 'op on server');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const { SECRET } = await import('./tasks-clone-env.mjs');
    await until(async () => (await fetch(BASE + '/api/files/' + t.attachments[0].id, { headers: { Authorization: 'Bearer ' + SECRET } })).status === 200, 'bytes uploaded');
    await page.click('.m-detail .att-chip .chip-main');
    await page.waitForSelector('.viewer img');
    await page.click('.viewer-close');
    assert.equal(await page.locator('.viewer').count(), 0);
    await page.click('.m-detail [aria-label="Remove dot.png"]');
    assert.equal(await page.locator('.m-detail .att-chip').count(), 0);
    await until(async () => (await mine()).every((x) => !x.attachments.length), 'detached');
  });

  it('detail Mark completed returns to the list with Undo, and Mark uncompleted reopens it', async () => {
    await addViaSheet('Finish me');
    await openDetail('Finish me');
    await page.click('.m-detail .m-d-complete:has-text("Mark completed")');
    await page.waitForSelector('.snack-text:has-text("Task completed")');
    assert.equal(await page.locator('.m-detail').count(), 0);
    await until(async () => (await mine()).some((t) => t.completed), 'completed on server');
    await page.locator('.m-done-head, [data-act=Completed]').first().click();
    await page.locator('.m-row', { hasText: 'Finish me' }).locator('.m-title').click();
    await page.click('.m-detail .m-d-complete:has-text("Mark uncompleted")');
    await until(async () => (await mine()).every((t) => !t.completed), 'uncompleted on server');
  });

  it('opening an unsynced task waits, then opens its detail; an unknown one says so', async () => {
    await page.evaluate(() => window.TasksStore.idle());
    await serverOps([{ opId: 'w-' + listId, ts: Date.now(), type: 'task.create', id: 'w' + listId, listId, title: 'Widget task' }]);
    const spun = await page.evaluate((id) => { window.__tasksOpen({ kind: 'task', id }); return !!document.querySelector('.open-wait'); }, 'w' + listId);
    assert.equal(spun, true);
    await page.waitForSelector('.m-detail');
    await page.evaluate(() => window.__tasksOpen({ kind: 'task', id: 'nope' }));
    await page.waitForSelector('.snack-text:has-text("Task not found")');
  });

  // ---- the iOS keyboard: visualViewport shrinks (and may be offset), innerHeight does not ----
  const KB = 336, H = 852;
  const homeIndicator = () => page.addStyleTag({ content: ':root { --sab: 34px; }' });
  const keyboard = (height, offsetTop = 0) => page.evaluate(([height, offsetTop]) => {
    const vv = window.visualViewport;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - height });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => offsetTop });
    vv.dispatchEvent(new Event('resize'));
  }, [height, offsetTop]);
  const box = (sel) => page.$eval(sel, async (e) => {
    await Promise.all(document.getAnimations().map((a) => a.finished));
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, padBottom: getComputedStyle(e).paddingBottom };
  });
  const sitsOnKeyboard = async (restPad) => {
    await keyboard(KB);
    assert.deepEqual(await box('.m-sheet').then((b) => [b.bottom, b.padBottom]), [H - KB, restPad], 'on the keyboard, no home-indicator padding');
    assert.deepEqual(await box('.m-scrim').then((b) => [b.top, b.bottom]), [0, H], 'the scrim still covers the screen');
    await keyboard(0);
    assert.equal((await box('.m-sheet')).bottom, H, 'back down when the keyboard closes');
  };

  it('keyboard: the add sheet sits on it, also when iOS has scrolled the viewport', async () => {
    await homeIndicator();
    await page.click('.m-fab');
    await sitsOnKeyboard('12px');
    assert.equal(await page.textContent('.m-add-date'), 'Date/time', 'no stringified null');
    assert.equal((await box('.m-sheet')).padBottom, '46px');
    await page.evaluate(() => { window.__pins = []; window.scrollTo = (x, y) => window.__pins.push([x, y]); });
    await keyboard(KB, 60);
    assert.equal((await box('.m-sheet')).bottom, H - KB, 'a pan does not eat the padding');
    assert.deepEqual(await page.evaluate(() => window.__pins[0]), [0, 0], 'the page is put back');
  });

  it('keyboard: the New list and Rename list sheets sit on it', async () => {
    await homeIndicator();
    await page.click('.m-tab-new');
    await sitsOnKeyboard('12px');
    await page.click('.m-sheet [data-act="Cancel"]');
    await page.click('[aria-label="List options"]');
    await page.click('.m-action[data-label="Rename list"]');
    await sitsOnKeyboard('12px');
  });

  it('keyboard: a low field on the detail screen scrolls into view above the footer', async () => {
    const id = 'kb-' + listId;
    await serverOps([{ opId: 'p' + id, ts: Date.now(), type: 'task.create', id, listId, title: 'Tall' },
      ...Array.from({ length: 9 }, (_, i) => ({ opId: i + id, ts: Date.now(), type: 'task.create', id: i + id, listId, parentId: id, title: 'Sub ' + i }))]);
    await page.evaluate(async () => { await window.TasksStore.sync(); await window.TasksStore.sync(); });
    await homeIndicator();
    await page.click(`.m-row[data-id="${id}"] .m-title`);
    const visibleAboveFooter = async (sel) => {
      const field = await box(sel), foot = await box('.m-d-foot');
      assert.deepEqual([foot.bottom, foot.padBottom], [H - KB, '4px'], 'the footer sits on the keyboard');
      assert.ok(field.bottom <= foot.top && field.top >= 56, `field ${field.top}-${field.bottom}, footer ${foot.top}`);
    };
    await page.$eval('.m-d-sub-input', (e) => e.focus({ preventScroll: true }));
    await keyboard(KB); // iOS order: focus, then the keyboard
    await visibleAboveFooter('.m-d-sub-input');
    await page.$eval('.m-d-title', (e) => e.focus());
    await page.$eval('.m-detail-body', (e) => { e.scrollTop = 0; });
    await page.$eval('.m-d-sub-input', (e) => e.focus({ preventScroll: true })); // keyboard already up
    await visibleAboveFooter('.m-d-sub-input');
    await keyboard(KB, KB); // iOS pans the page by up to the keyboard height on focus
    await visibleAboveFooter('.m-d-sub-input');
    for (const t of ['x1', 'x2', 'x3']) { await page.keyboard.type(t); await page.keyboard.press('Enter'); await visibleAboveFooter('.m-d-sub-input'); }
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'done on an empty field closes the keyboard');
    await keyboard(0);
    assert.equal((await box('.m-d-foot')).bottom, H);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
  });

  it('a tap on the dimmed area closes the sheet and does not reach the row beneath', async () => {
    await addViaSheet('Beneath');
    const b = await page.locator('.m-row.open .m-title').boundingBox();
    await page.click('[aria-label="List options"]');
    assert.equal(await page.locator('.m-sheet').count(), 1);
    await page.touchscreen.tap(b.x + 5, b.y + b.height / 2);
    await page.waitForFunction(() => !document.querySelector('.m-sheet'));
    assert.equal(await page.locator('.m-detail').count(), 0);
  });

  it('no time row ever sits under the home indicator', async () => {
    await homeIndicator();
    await page.click('.m-fab');
    await page.click('.m-add-date');
    await page.click('.m-opt[data-row="time"]');
    const scrollportBottom = () => page.$eval('.m-times', async (e) => {
      await Promise.all(document.getAnimations().map((a) => a.finished));
      return Math.round(e.getBoundingClientRect().top + e.clientTop + e.clientHeight);
    });
    assert.equal(await scrollportBottom(), H - 34);
    await page.$eval('.m-times', (e) => { e.scrollTop = e.scrollHeight; });
    assert.ok((await box('.m-times [data-time="23:45"]')).bottom <= H - 34);
  });

  it('hover styles are pointer-only; a press still shows', async () => {
    const bare = await page.evaluate(() => {
      const out = [];
      const walk = (rules, gated) => [...rules].forEach((r) => {
        if (r.selectorText && r.selectorText.includes(':hover') && !gated && !r.selectorText.includes('body.dt')) out.push(r.selectorText);
        if (r.cssRules) walk(r.cssRules, gated || /hover: *hover/.test(r.conditionText || ''));
      });
      [...document.styleSheets].forEach((s) => walk(s.cssRules, false));
      return out;
    });
    assert.deepEqual(bare, []);
    await page.click('[aria-label="List options"]');
    const row = page.locator('.m-action[data-label="Rename list"]');
    const bg = () => row.evaluate((e) => getComputedStyle(e).backgroundColor);
    const rest = await bg();
    await row.hover(); await page.mouse.down();
    assert.notEqual(await bg(), rest);
    await page.mouse.move(5, 5); await page.mouse.up();
  });

  it('a starred task has the list star colour on its detail screen', async () => {
    await addViaSheet('Shiny');
    await page.click('.m-row .m-star');
    const colour = async (sel) => { await page.waitForSelector(sel); return page.evaluate((s) => getComputedStyle(document.querySelector(s)).color, sel); };
    assert.equal(await colour('.m-row .m-star.on'), 'rgb(249, 171, 0)');
    await page.click('.m-row .m-title');
    assert.equal(await colour('.m-d-star.on'), 'rgb(249, 171, 0)');
  });
});
