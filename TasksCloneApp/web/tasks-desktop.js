// Desktop layout (tasks.google.com): header, left nav, list columns side by side.
// All state lives in the store; this file only renders it and turns gestures into ops.
// A phone layout registers as TasksLayouts.mobile and reuses TasksCore/TasksData/TasksUI.
(function (root) {
  'use strict';
  var C = root.TasksCore, U = root.TasksUI, h = U.h, icon = U.icon;
  root.TasksLayouts = root.TasksLayouts || {};

  var SORT_LABELS = { my: 'My order', date: 'Date', deadline: 'Deadline', starred: 'Starred recently', title: 'Title' };
  var HOLD_MS = 1000;

  function mount(app, store) {
    var prefs = loadPrefs();
    var ui = { adding: null, editing: null, renaming: null, holdUntil: 0, holdTimer: null, focus: null, lastDeleted: null };
    var detail = null;

    function loadPrefs() {
      var p = {};
      try { p = JSON.parse(localStorage.getItem('tasks.prefs.v1') || '{}'); } catch (e) { p = {}; }
      return { navOpen: p.navOpen !== false, listsOpen: p.listsOpen !== false, shown: p.shown || null, view: p.view || 'lists', done: p.done || {} };
    }
    function savePrefs() { localStorage.setItem('tasks.prefs.v1', JSON.stringify(prefs)); }
    function S() { return store.state(); }
    function task(id) { return S().tasks[id]; }

    // ---------------- rendering ----------------
    function render() {
      var now = Date.now();
      if (ui.holdUntil > now) {
        if (!ui.holdTimer) ui.holdTimer = setTimeout(function () { ui.holdTimer = null; render(); }, ui.holdUntil - now);
        return;
      }
      var keep = captureFocus(), scroll = captureScroll();
      var lists = C.liveLists(S());
      if (!prefs.shown) prefs.shown = lists.map(function (l) { return l.id; }); // fresh browser: like the reference, every list is shown
      prefs.shown = prefs.shown.filter(function (id) { return C.listLive(S(), id); });
      if (!prefs.shown.length && lists.length && prefs.view === 'lists') prefs.shown = [lists[0].id];
      document.body.classList.add('dt');
      app.className = 'app desktop' + (prefs.navOpen ? '' : ' nav-closed');
      app.replaceChildren(header(), h('div', { class: 'body' }, nav(lists), main(lists)));
      restoreScroll(scroll); restoreFocus(keep);
    }
    function captureScroll() {
      var o = { main: 0, cols: {} }, m = app.querySelector('.main');
      if (m) o.main = m.scrollLeft;
      app.querySelectorAll('.col').forEach(function (c) { o.cols[c.dataset.col] = c.querySelector('.col-scroll').scrollTop; });
      var n = app.querySelector('.nav-lists'); o.nav = n ? n.scrollTop : 0;
      return o;
    }
    function restoreScroll(o) {
      // Fresh nodes start at 0, so only non-zero positions are written (a write forces a layout of every row).
      var m = app.querySelector('.main'); if (m && o.main) m.scrollLeft = o.main;
      app.querySelectorAll('.col').forEach(function (c) { var s = c.querySelector('.col-scroll'); if (o.cols[c.dataset.col]) s.scrollTop = o.cols[c.dataset.col]; });
      var n = app.querySelector('.nav-lists'); if (n && o.nav) n.scrollTop = o.nav;
    }
    function captureFocus() {
      var a = document.activeElement;
      if (ui.focus) { var f = ui.focus; ui.focus = null; return f; }
      if (!a || !app.contains(a)) return null;
      if (a.dataset && a.dataset.f) return { f: a.dataset.f, start: a.selectionStart, end: a.selectionEnd };
      var row = a.closest && a.closest('.trow'); if (row) return { row: row.dataset.id };
      return null;
    }
    function restoreFocus(k) {
      if (!k) return;
      var el = k.f ? app.querySelector('[data-f="' + k.f + '"]') : app.querySelector('.trow[data-id="' + k.row + '"]');
      if (!el) return;
      el.focus({ preventScroll: true });
      if (k.start !== undefined && k.start !== null && el.setSelectionRange) { try { el.setSelectionRange(k.start, k.end); } catch (e) { /* non-text input */ } }
    }

    // The clone's own mark (blue disc + check) sits where the reference has its product logo: 40px box at x=64.
    var LOGO = '<svg viewBox="0 0 40 40" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#3186ff"/><stop offset="1" stop-color="#9aa0ff"/></linearGradient></defs><circle cx="20" cy="21" r="17" fill="#bbe2ff"/><circle cx="20" cy="18.5" r="17" fill="url(#lg)"/><path d="M12.5 19l5.5 5.5 10-10.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    function header() {
      var st = store.status();
      return h('div', { class: 'header' },
        h('button', { class: 'icon-btn menu-btn', 'aria-label': 'Main menu', onclick: function () { prefs.navOpen = !prefs.navOpen; savePrefs(); render(); } }, icon('menu')),
        h('div', { class: 'brand' }, h('span', { class: 'logo', html: LOGO }), h('span', { class: 'brand-name' }, 'Tasks')),
        h('span', { class: 'grow' }),
        // Retry/syncing live inside the absolutely positioned right cluster, otherwise that cluster overlays them and swallows clicks.
        h('div', { class: 'hdr-right' },
          st.error ? h('button', { class: 'retry', 'data-act': 'Retry', onclick: function () { store.sync(); } }, icon('sync'), h('span', null, 'Retry')) : null,
          st.syncing && !st.error && st.pending ? h('span', { class: 'syncing', 'aria-label': 'Syncing' }) : null,
          h('button', { class: 'hdr-btn', 'aria-label': 'Support menu' }, icon('help')), h('button', { class: 'hdr-btn', 'aria-label': 'Apps' }, icon('apps')),
          h('span', { class: 'avatar', 'aria-label': 'Account' }, icon('person'))));
    }

    function nav(lists) {
      // "All tasks" is not a separate view: like the reference it shows every list as a column, so it is active exactly when all lists are shown.
      var allActive = prefs.view === 'lists' && lists.length > 0 && lists.every(function (l) { return prefs.shown.indexOf(l.id) >= 0; }), starActive = prefs.view === 'starred';
      return h('div', { class: 'nav' },
        h('button', { class: 'create', 'data-act': 'Create', onclick: function () { createTaskDialog(); } }, icon('add'), h('span', null, 'Create')),
        h('div', { class: 'nav-item' + (allActive ? ' active' : ''), 'data-nav': 'all', tabindex: '0', onclick: function () { prefs.view = 'lists'; prefs.shown = lists.map(function (l) { return l.id; }); savePrefs(); render(); } }, icon('taskAlt'), h('span', null, 'All tasks')),
        h('div', { class: 'nav-item' + (starActive ? ' active' : ''), 'data-nav': 'starred', tabindex: '0', onclick: function () { prefs.view = 'starred'; savePrefs(); render(); } }, icon(starActive ? 'star' : 'starO'), h('span', null, 'Starred')),
        h('div', { class: 'nav-section' }, h('span', null, 'Lists'), h('span', { class: 'grow' }),
          h('button', { class: 'icon-btn', 'aria-label': 'Toggle collapsing lists', 'data-act': 'Toggle lists', onclick: function () { prefs.listsOpen = !prefs.listsOpen; savePrefs(); render(); } }, icon(prefs.listsOpen ? 'expandLess' : 'dropDown'))),
        h('div', { class: 'nav-lists' }, prefs.listsOpen ? lists.map(function (l) {
          var on = prefs.shown.indexOf(l.id) >= 0;
          var n = C.listView(S(), l).open.length;
          return h('div', { class: 'nav-list', 'data-list': l.id, tabindex: '0', onclick: function () { toggleList(l.id); },
            oncontextmenu: function (e) { e.preventDefault(); listMenu({ x: e.clientX, y: e.clientY }, l); } },
            h('span', { class: 'cbox' + (on ? ' on' : ''), role: 'checkbox', 'aria-checked': on ? 'true' : 'false', 'aria-label': l.title }, on ? icon('check') : null),
            h('span', { class: 'nav-list-title' }, l.title), h('span', { class: 'grow' }), n ? h('span', { class: 'nav-count' }, String(n)) : null);
        }) : null,
        h('div', { class: 'nav-item new-list', 'data-act': 'Create new list', tabindex: '0', onclick: createListDialog }, icon('add'), h('span', null, 'Create new list'))));
    }
    function toggleList(id) {
      if (prefs.view !== 'lists') { prefs.view = 'lists'; if (prefs.shown.indexOf(id) < 0) prefs.shown.push(id); }
      else {
        var i = prefs.shown.indexOf(id);
        if (i >= 0) prefs.shown.splice(i, 1); else prefs.shown.push(id);
      }
      savePrefs(); render();
    }

    function main(lists) {
      var cols = [];
      if (prefs.view === 'starred') cols.push(starredColumn());
      else prefs.shown.forEach(function (id) { cols.push(listColumn(S().lists[id])); });
      return h('div', { class: 'main' }, cols);
    }

    // Own artwork for the empty state, same composition as the reference (tick disc and pill above a blue sheet, yellow dot).
    var EMPTY_ART = '<svg viewBox="0 0 160 124" aria-hidden="true"><circle cx="31" cy="23" r="17" fill="#fbdcd9"/><path d="M24 23l5 5 9-10" fill="none" stroke="#c0392b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".6"/><rect x="58" y="14" width="46" height="16" rx="8" fill="#b9ebc9"/><path d="M64 22h34" stroke="#3a7a52" stroke-width="2" stroke-linecap="round" opacity=".6"/><circle cx="14" cy="50" r="11" fill="#f9bb04"/><path d="M12 108V68c18-6 30 0 42 6 8-30 22-44 32-40 8 4 6 40 20 58H12z" fill="#c2e7ff"/><path d="M4 108h132M12 108c6-20 18-30 30-30m18 30c4-30 14-62 28-62" fill="none" stroke="#1f1f1f" stroke-width="1.4"/><path d="M110 46l24 4-4 36-24-4z" fill="#fff" stroke="#1f1f1f" stroke-width="1.4"/></svg>';
    function emptyState(done) {
      return h('div', { class: 'empty' }, h('span', { html: EMPTY_ART }), h('div', { class: 'empty-title' }, done ? 'All tasks complete' : 'No tasks yet'),
        h('div', { class: 'empty-sub' }, done ? 'Nice work!' : 'Add your to-dos and keep track of them across Google Workspace'));
    }
    // ---------------- columns ----------------
    function colShell(key, titleEl, body) {
      return h('div', { class: 'col', 'data-col': key }, h('span', { class: 'col-grip', 'aria-label': 'Drag column', onpointerdown: function (e) { startColDrag(e, e.currentTarget.parentNode); } }), (titleEl ? h('div', { class: 'col-head' }, titleEl) : null), h('div', { class: 'col-scroll' }, body));
    }
    function listColumn(list) {
      var v = C.listView(S(), list), body = [];
      body.push(addRow(list.id));
      if (ui.adding && ui.adding.listId === list.id && !ui.adding.parentId) body.push(editor());
      var movable = list.sort === 'my', heading = null;
      if (!v.open.length && !(ui.adding && ui.adding.listId === list.id)) body.push(emptyState(v.done.length > 0));
      v.open.forEach(function (g) {
        if (g.group && g.group.label !== heading) {
          heading = g.group.label;
          body.push(h('div', { class: 'group-head' + (g.group.overdue ? ' overdue' : '') }, heading));
        }
        // A heading other than "Overdue" already names the date, so the chip would repeat it.
        var said = function (t) { return !!g.group && !g.group.overdue && t.deadline === g.task.deadline; };
        body.push(row(g.task, { movable: movable, listId: list.id, noDeadline: said(g.task) }));
        g.subs.forEach(function (s) { body.push(row(s, { sub: true, movable: movable, listId: list.id, noDeadline: said(s) })); });
        if (ui.adding && ui.adding.parentId === g.task.id) body.push(editor());
      });
      if (v.done.length) body.push(doneSection(list.id, v.done));
      var titleEl = ui.renaming === list.id
        ? h('input', { class: 'rename', 'data-f': 'rename', value: list.title, 'aria-label': 'List title', onkeydown: function (e) {
            if (e.key === 'Enter') { e.target.blur(); } else if (e.key === 'Escape') { ui.renaming = null; render(); }
          }, onblur: function (e) { commitRename(list, e.target.value); } })
        : h('span', { class: 'col-title', 'data-f-title': '' }, list.title);
      var col = colShell(list.id, h('div', { class: 'col-head-in' }, titleEl,
        h('button', { class: 'icon-btn', 'aria-label': 'List options', 'data-act': 'List options', onclick: function (e) { col.classList.add('raised'); listMenu(e.currentTarget.getBoundingClientRect(), list, function () { col.classList.remove('raised'); }); } }, icon('more'))), body);
      col.addEventListener('contextmenu', function (e) { if (e.target.closest('.col-head')) { e.preventDefault(); listMenu({ x: e.clientX, y: e.clientY }, list); } });
      if (ui.renaming === list.id) setTimeout(function () { var i = col.querySelector('.rename'); if (i && document.activeElement !== i) { i.focus(); i.select(); } });
      return col;
    }
    function starredColumn() {
      var MONTH = 30 * 86400000, now = Date.now(), recent = [], older = [];
      C.starredView(S()).forEach(function (t) { (now - (t.starredAt || 0) < MONTH ? recent : older).push(row(t, { listId: t.listId, flat: true })); });
      var body = [h('div', { class: 'add-row star-add', 'data-act': 'Add a starred task', tabindex: '0', onclick: function () { createTaskDialog(true); } }, icon('addTask'), h('span', {}, 'Add a starred task'))];
      if (recent.length) body.push(h('div', { class: 'star-sec' }, 'Starred recently'));
      body = body.concat(recent);
      if (older.length) body.push(h('div', { class: 'star-sec' }, 'Starred over a month ago'));
      var col = colShell('starred', null, body.concat(older));
      col.appendChild(h('button', { class: 'icon-btn col-kebab', 'aria-label': 'List options', 'data-act': 'List options', onclick: function (e) {
        U.menu(e.currentTarget.getBoundingClientRect(), [{ label: 'Print list', onClick: function () {
          U.printList('Starred', { open: C.starredView(S()).map(function (t) { return { task: t, subs: [] }; }), done: [] });
        } }]);
      } }, icon('more')));
      return col;
    }
    function addRow(listId) {
      return h('button', { class: 'add-row' + (ui.adding && ui.adding.listId === listId && !ui.adding.parentId ? ' open' : ''), 'data-act': 'Add a task', onclick: function () { openEditor(listId, null); } }, icon('addTask'), h('span', null, 'Add a task'));
    }
    function doneSection(listId, done) {
      var open = !!prefs.done[listId];
      var out = [h('div', { class: 'done-head', 'data-act': 'Completed', tabindex: '0', onclick: function () { prefs.done[listId] = !open; savePrefs(); render(); } },
        h('span', { class: 'done-title' }, 'Completed (' + done.length + ')'), icon(open ? 'caretDown' : 'caretRight', 'chev'))];
      if (open) done.forEach(function (t) { out.push(row(t, { done: true, listId: listId, sub: !!t.parentId })); });
      return h('div', { class: 'done' }, out);
    }

    // ---------------- task row ----------------
    function row(t, o) {
      if (ui.editing && ui.editing.id === t.id && !o.done) return editRow(t, o);
      var el = h('div', { class: 'trow' + (o.sub ? ' sub' : '') + (o.done ? ' done' : ' open') + (t.starred ? ' starred' : ''), 'data-id': t.id, 'data-parent': t.parentId || '', tabindex: '0',
        onclick: function (e) { if (!e.target.closest('.check,.star,.chip,.drag-handle,.row-act')) startEdit(t); },
        oncontextmenu: function (e) { e.preventDefault(); taskMenu({ x: e.clientX, y: e.clientY }, t, o); },
        onkeydown: function (e) { rowKey(e, t, o); } },
        o.movable ? h('span', { class: 'drag-handle', 'aria-label': 'Drag', onpointerdown: function (e) { startDrag(e, el, t); } }, icon('drag')) : null,
        h('button', { class: 'check' + (o.done ? ' on' : ''), 'aria-label': o.done ? 'Mark incomplete' : 'Mark completed', 'data-act': 'complete', onclick: function () { o.done ? uncomplete(t) : complete(t, el); } }, icon('check')),
        h('div', { class: 'tmain' },
          h('div', { class: 'ttitle' }, t.title),
          t.details ? h('div', { class: 'tdetails' }, t.details) : null,
          o.done && t.completedAt ? h('div', { class: 'tdone' }, 'Completed: ' + new Date(t.completedAt).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })) : null,
          rowChips(t, o)),
        o.done ? h('button', { class: 'row-act del-act', 'aria-label': 'Delete task', 'data-act': 'Delete task', onclick: function () { del(t); } }, icon('del')) : null,
        o.flat ? h('button', { class: 'row-act resched', 'aria-label': 'Reschedule this task', title: 'Reschedule this task', 'data-act': 'Reschedule', onclick: function (e) { rescheduleMenu(e.currentTarget.getBoundingClientRect(), t); } }, icon('clock')) : null,
        o.done ? null : h('button', { class: 'row-act more', 'aria-label': o.flat ? 'More options' : 'More actions', title: o.flat ? 'More options' : null, 'data-act': 'Task options', onclick: function (e) { taskMenu(e.currentTarget.getBoundingClientRect(), t, o); } }, icon('more')),
        o.done ? null : h('button', { class: 'star row-act' + (t.starred ? ' on' : ''), 'aria-label': t.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function () { store.dispatch('task.update', { id: t.id, fields: { starred: !t.starred } }); } }, icon(t.starred ? 'star' : 'starO')));
      return el;
    }
    function rowChips(t, o) {
      var chips = [
        t.dueDate ? h('button', { class: 'chip' + (C.overdue(t) ? ' overdue' : ''), 'data-act': 'Date', onclick: function () { U.datePicker({ date: t.dueDate, time: t.dueTime, repeat: t.repeat }, function (r) { setDue(t, r); }); } },
          icon('clock'), h('span', null, C.dateLabel(t.dueDate, t.dueTime)), t.repeat ? icon('repeat') : null) : null,
        t.deadline && !o.noDeadline ? U.deadlineChip(t.deadline, function () { pickDeadline(t.id); }) : null,
        t.attachments.length ? U.clipPill(store, t) : null].filter(Boolean);
      return chips.length ? h('div', { class: 'tchips' }, chips) : null;
    }
    function rowKey(e, t, o) {
      if (e.target !== e.currentTarget) return;
      var mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter') { e.preventDefault(); startEdit(t); }
      else if (e.key === ' ') { e.preventDefault(); o.done ? uncomplete(t) : complete(t, e.currentTarget); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); del(t); }
      else if (mod && e.key === ']') { e.preventDefault(); store.dispatch('task.indent', { id: t.id }); ui.focus = { row: t.id }; }
      else if (mod && e.key === '[') { e.preventDefault(); store.dispatch('task.outdent', { id: t.id }); ui.focus = { row: t.id }; }
      else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveStep(t, e.key === 'ArrowUp' ? -1 : 1); }
      else if (e.key === 's') { store.dispatch('task.update', { id: t.id, fields: { starred: !t.starred } }); ui.focus = { row: t.id }; }
    }
    function moveStep(t, dir) {
      var sibs = C.siblings(S(), t.listId, t.parentId, null).filter(function (s) { return s.completed === t.completed; });
      var i = sibs.findIndex(function (s) { return s.id === t.id; }), j = i + dir;
      if (j < 0 || j >= sibs.length) return;
      store.dispatch('task.reorder', { id: t.id, afterId: dir < 0 ? (j > 0 ? sibs[j - 1].id : null) : sibs[j].id });
      ui.focus = { row: t.id };
    }

    // ---------------- actions ----------------
    function complete(t, rowEl) {
      rowEl.classList.add('completing');
      ui.holdUntil = Date.now() + HOLD_MS;
      var op = store.dispatch('task.complete', { id: t.id, nextId: t.repeat ? C.uuid() : undefined });
      U.snack('Task completed', 'Undo', function () { ui.holdUntil = 0; store.dispatch('task.uncomplete', { id: t.id }); });
      return op;
    }
    function uncomplete(t) { store.dispatch('task.uncomplete', { id: t.id }); }
    function del(t) {
      store.dispatch('task.delete', { id: t.id });
      U.snack('Task deleted', 'Undo', function () { store.dispatch('task.restore', { id: t.id }); });
    }
    function setDue(t, r) {
      store.dispatch('task.update', { id: t.id, fields: { dueDate: r.date, dueTime: r.time, repeat: r.repeat } });
    }
    function setDeadline(id, d) { store.dispatch('task.update', { id: id, fields: { deadline: d } }); }
    function pickDeadline(id) {
      // The dialog takes focus out of an open editor; hand it back however the dialog closes, or the
      // editor's focus-out handler closes it.
      U.deadlinePicker(task(id).deadline, function (d) { setDeadline(id, d); }, function () {
        if (ui.editing && ui.editing.id === id) { ui.focus = { f: 'ed-title' }; render(); }
      });
    }
    function commitRename(list, v) {
      v = v.trim(); ui.renaming = null;
      if (v && v !== list.title) store.dispatch('list.update', { id: list.id, fields: { title: v } });
      else render();
    }
    function createTask() {
      var lists = C.liveLists(S());
      if (!lists.length) return;
      if (prefs.view !== 'lists') { prefs.view = 'lists'; if (!prefs.shown.length) prefs.shown = [lists[0].id]; savePrefs(); }
      openEditor(prefs.shown[0] || lists[0].id, null);
    }
    function createListDialog() {
      var input = h('input', { class: 'field', placeholder: 'Enter name', 'aria-label': 'List title', oninput: function () { d.el.querySelector('[data-act=Done]').disabled = !input.value.trim(); }, onkeydown: function (e) { if (e.key === 'Enter') d.el.querySelector('[data-act=Done]').click(); } });
      var d = U.dialog({ title: 'Create new list', cls: 'list-dialog', body: h('div', { class: 'dlg-body' }, input), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Done', primary: true, onClick: function () {
          var v = input.value.trim(); if (!v) return false;
          var id = C.uuid();
          store.dispatch('list.create', { id: id, title: v });
          prefs.view = 'lists'; prefs.shown.push(id); savePrefs(); render();
        } }] });
      d.el.querySelector('[data-act=Done]').disabled = true;
      setTimeout(function () { input.focus(); });
    }
    function deleteListDialog(l) {
      U.dialog({ title: 'Delete this list?', cls: 'confirm-dialog', body: h('div', { class: 'dlg-body' }, 'All tasks in this list will be permanently deleted'), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Delete', primary: true, onClick: function () {
          store.dispatch('list.delete', { id: l.id });
          U.snack('List deleted', 'Undo', function () { store.dispatch('list.restore', { id: l.id }); });
        } }] });
    }
    function clearCompletedDialog(l) {
      U.dialog({ title: 'Delete all completed tasks?', cls: 'confirm-dialog', body: h('div', { class: 'dlg-body' }, 'Completed tasks in "' + l.title + '" will be deleted.'), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Delete', primary: true, onClick: function () { store.dispatch('list.clearCompleted', { listId: l.id }); } }] });
    }

    // ---------------- menus ----------------
    function listMenu(at, l, onClose) {
      var lists = C.liveLists(S());
      var sortItem = function (k) { return { label: SORT_LABELS[k], checked: l.sort === k, onClick: function () { store.dispatch('list.update', { id: l.id, fields: { sort: k } }); } }; };
      U.menu(at, [
        { head: 'Sort by' }, sortItem('my'), sortItem('date'), sortItem('deadline'), sortItem('starred'), sortItem('title'),
        { sep: true },
        { label: 'Rename list', onClick: function () { renameListDialog(l); } },
        { label: 'Delete list', disabled: lists.length < 2, onClick: function () { deleteListDialog(l); } },
        { label: 'Move list to first position', disabled: lists[0] && lists[0].id === l.id, onClick: function () { store.dispatch('list.reorder', { id: l.id, afterId: null }); } },
        { sep: true },
        { label: 'Print list', onClick: function () { U.printList(l.title, C.listView(S(), S().lists[l.id])); } },
        { label: 'Delete all completed tasks', onClick: function () { clearCompletedDialog(l); } },
        { label: 'Clean up old tasks', disabled: !C.staleTasks(S(), l.id).roots.length, onClick: function () { U.cleanUp(store, l.id); } }
      ], { alignRight: true, onClose: onClose });
    }
    function taskMenu(at, t, o) {
      var items = [];
      var deadline = { label: t.deadline ? 'Edit deadline' : 'Add deadline', icon: 'target', onClick: function () { pickDeadline(t.id); } };
      var attach = { label: 'Add attachment', icon: o.flat ? 'clip' : 'attach', onClick: function () {
        U.pickFiles(store, t.id);
        if (ui.editing && ui.editing.id === t.id) { ui.focus = { f: 'ed-title' }; render(); } // the menu took the focus with it
      } };
      var remove = { label: 'Delete', icon: 'del', onClick: function () { del(t); } };
      // The Starred view has its own, shorter set of actions.
      if (o.flat) {
        items.push({ label: 'Remove from Starred', icon: 'star', onClick: function () { store.dispatch('task.update', { id: t.id, fields: { starred: false } }); } }, deadline, attach, remove);
      } else {
      if (!t.parentId && o.movable) items.push({ label: 'Move to top', pad: true, onClick: function () { store.dispatch('task.reorder', { id: t.id, afterId: null }); } });
      items.push(deadline);
      if (!t.parentId) items.push({ label: 'Add a subtask', icon: 'subArrow', onClick: function () { openEditor(t.listId, t.id); } });
      if (!t.parentId) items.push({ label: 'Indent', pad: true, onClick: function () { store.dispatch('task.indent', { id: t.id }); } });
      else items.push({ label: 'Unindent', onClick: function () { store.dispatch('task.outdent', { id: t.id }); } });
      items.push(attach, remove);
      }
      // The reference lists every list under the actions, the current one highlighted: picking one moves the task.
      if (!t.parentId) { items.push({ sep: true }); C.liveLists(S()).forEach(function (l) {
        items.push({ label: l.title, pad: o.flat, selected: l.id === t.listId, onClick: function () { if (l.id !== t.listId) store.dispatch('task.move', { id: t.id, listId: l.id }); } });
      }); }
      items.push({ sep: true }, { label: 'History', icon: 'history', onClick: function () { openHistory(t.id); } });
      // Starred rows open rightward from the 24px circle around the kebab, as in the reference.
      if (o.flat) U.menu(inset(at), items, { cls: 'starred-menu' });
      else U.menu(at, items, { alignRight: true });
    }

    // A row button's rect shrunk to the reference's 24px one; a context-menu point has no width and stays.
    function inset(r) { return r.width === undefined ? r : { left: r.left + 2, right: r.right - 2, top: r.top + 2, bottom: r.bottom - 2, width: r.width - 4 }; }
    function rescheduleMenu(at, t) {
      var today = C.today(), tomorrow = C.addDays(today, 1), later = C.laterToday();
      var monday = C.addDays(today, (8 - C.parseDate(today).getDay()) % 7 || 7);
      function to(date, time) { setDue(task(t.id), { date: date, time: time, repeat: t.repeat }); }
      U.menu(inset(at), [
        later ? { label: 'Later today', hint: C.timeLabel(later), onClick: function () { to(today, later); } } : null,
        { label: 'Tomorrow', hint: C.DAY[C.parseDate(tomorrow).getDay()], onClick: function () { to(tomorrow, t.dueTime); } },
        { label: 'Next week', hint: 'Mon', onClick: function () { to(monday, t.dueTime); } },
        { label: 'Custom', onClick: function () { U.datePicker({ date: t.dueDate, time: t.dueTime, repeat: t.repeat }, function (r) { setDue(task(t.id), r); }); } }
      ].filter(Boolean), { cls: 'resched-menu' });
    }

    // Rename is a modal in the reference (Cancel / Done), not an inline title edit.
    function renameListDialog(l) {
      var input = h('input', { class: 'field', 'aria-label': 'List title', value: l.title, onkeydown: function (e) { if (e.key === 'Enter') d.el.querySelector('[data-act=Done]').click(); } });
      var d = U.dialog({ title: 'Rename list', cls: 'list-dialog', body: h('div', { class: 'dlg-body' }, input), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Done', primary: true, onClick: function () { var v = input.value.trim(); if (!v) return false; if (v !== l.title) store.dispatch('list.update', { id: l.id, fields: { title: v } }); } }] });
      setTimeout(function () { input.focus(); input.select(); });
    }

    // ---------------- inline add editor ----------------
    function openEditor(listId, parentId) {
      ui.adding = { listId: listId, parentId: parentId, title: '', details: '', date: null, time: null, repeat: null, starred: false };
      ui.focus = { f: 'ed-title', start: 0, end: 0 };
      render();
    }
    function saveAdding(keepOpen) {
      var a = ui.adding;
      if (!a || !a.title.trim()) return false;
      var id = C.uuid();
      store.dispatch('task.create', { id: id, listId: a.listId, parentId: a.parentId || undefined, title: a.title.trim(), details: a.details.trim() || undefined,
        dueDate: a.date || undefined, dueTime: a.time || undefined, repeat: a.repeat || undefined, starred: a.starred || undefined, afterId: a.parentId ? undefined : null });
      if (keepOpen) openEditor(a.listId, a.parentId); else ui.adding = null;
      return id;
    }
    function editor() {
      var a = ui.adding, today = C.today(), tomorrow = C.addDays(today, 1);
      function pick(anchor) {
        U.datePicker({ date: a.date, time: a.time, repeat: a.repeat }, function (r) { a.date = r.date; a.time = r.time; a.repeat = r.repeat; },
          function () { if (ui.adding) { ui.focus = { f: 'ed-title' }; render(); } });
      }
      function quick(label, d) {
        return h('button', { class: 'ed-chip' + (a.date === d ? ' set' : ''), 'data-act': label, onclick: function () { a.date = a.date === d ? null : d; if (!a.date) { a.time = null; a.repeat = null; } ui.focus = { f: 'ed-title' }; render(); } }, label);
      }
      var el = h('div', { class: 'editor edit add' + (a.parentId ? ' sub' : ''), onfocusout: function (e) {
        if (e.relatedTarget && el.contains(e.relatedTarget)) return;
        setTimeout(function () {
          if (!ui.adding || !el.isConnected || el.contains(document.activeElement) || document.querySelector('.datepicker,.dialog,.menu')) return;
          saveAdding(false); ui.adding = null; render();
        }, 0);
      } },
        h('span', { class: 'drag-handle edit-handle' }, icon('drag')),
        h('span', { class: 'ed-check' }),
        h('input', { class: 'ed-title', 'data-f': 'ed-title', placeholder: 'Title', value: a.title, 'aria-label': 'Title',
          oninput: function (e) { a.title = e.target.value; var k = el.querySelector('.row-act.more'); if (k) k.hidden = !a.title.trim(); },
          onkeydown: function (e) {
            if (e.key === 'Enter') { e.preventDefault(); a.title = e.target.value; saveAdding(true); }
            else if (e.key === 'Escape') { e.stopPropagation(); ui.adding = null; render(); }
          } }),
        h('button', { class: 'row-act more on', hidden: !a.title.trim(), 'aria-label': 'More actions', 'data-act': 'Task options', onclick: function (e) { var at = e.currentTarget.getBoundingClientRect(), id = saveAdding(false); ui.adding = null; if (id) { render(); taskMenu(at, task(id), { listId: a.listId }); } } }, icon('more')),
        h('button', { class: 'star row-act on-hover' + (a.starred ? ' on' : ''), 'aria-label': a.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function () { a.starred = !a.starred; ui.focus = { f: 'ed-title' }; render(); } }, icon(a.starred ? 'star' : 'starO')),
        h('div', { class: 'ed-det' }, icon('notes'), h('input', { class: 'ed-details', 'data-f': 'ed-details', placeholder: 'Details', value: a.details, 'aria-label': 'Details',
          oninput: function (e) { a.details = e.target.value; },
          onkeydown: function (e) {
            if (e.key === 'Enter') { e.preventDefault(); a.details = e.target.value; saveAdding(true); }
            else if (e.key === 'Escape') { e.stopPropagation(); ui.adding = null; render(); }
          } })),
        h('div', { class: 'ed-row' },
          quick('Today', today), quick('Tomorrow', tomorrow),
          a.date && a.date !== today && a.date !== tomorrow ? h('button', { class: 'ed-chip set', 'data-act': 'Date', onclick: function (e) { pick(e.currentTarget); } }, C.dateLabel(a.date, a.time)) : null,
          h('button', { class: 'ed-chip ic-only ed-date' + (a.date ? ' set' : ''), 'data-act': 'Date/time', 'aria-label': 'Date/time', onclick: function (e) { pick(e.currentTarget); } }, icon('clock')),
          h('span', { class: 'grow' }),
          a.parentId ? null : h('button', { class: 'ed-icon' + (a.repeat ? ' on' : ''), 'aria-label': 'Repeat', 'data-act': 'Repeat', onclick: function (e) { pick(e.currentTarget); } }, icon('repeat'))));
      return el;
    }

    // Create button: the reference opens a modal form (title, date and time, all-day, repeat, description, list) rather than an inline row.
    function createTaskDialog(starred) {
      var lists = C.liveLists(S());
      if (!lists.length) return;
      var st = { title: '', date: C.today(), time: null, repeat: null, allDay: false, details: '', listId: prefs.view === 'lists' && prefs.shown[0] || lists[0].id };
      var now = new Date(), m = Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30; if (m >= 1440) m = 1410;
      st.time = ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
      var body = h('div', { class: 'cd' }), save;
      // Repeat presets as the reference lists them; each is a plain rule so the saved task goes through the same
      // nextOccurrence path as a custom one. "Weekly on X" etc. follow the dialog's date.
      function presets() {
        var d = C.parseDate(st.date || C.today()), dn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()];
        var never = { type: 'never' };
        return [{ value: 'none', label: 'Does not repeat', rule: null }, { value: 'daily', label: 'Daily', rule: { freq: 'daily', interval: 1, end: never } },
          { value: 'weekly', label: 'Weekly on ' + dn, rule: { freq: 'weekly', interval: 1, byDay: [d.getDay()], end: never } },
          { value: 'monthly', label: 'Monthly on day ' + d.getDate(), rule: { freq: 'monthly', interval: 1, end: never } },
          { value: 'yearly', label: 'Annually on ' + U.longDate(C.ymd(d)).replace(/, \d+$/, ''), rule: { freq: 'yearly', interval: 1, end: never } },
          { value: 'custom', label: 'Custom', rule: null }];
      }
      function presetOf(rule) {
        if (!rule) return 'none';
        var hit = presets().filter(function (p) { return p.rule && JSON.stringify(p.rule) === JSON.stringify(rule); })[0];
        return hit ? hit.value : 'custom';
      }
      // The date input is read-only text ("December 6") that opens the calendar; the time input takes typed times.
      function fit(input) { var s = h('span', { class: 'cd-measure' }, input.value || input.placeholder); document.body.appendChild(s); input.style.width = s.offsetWidth + 'px'; s.remove(); }
      function draw() {
        var hadFocus = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.f : null;
        body.innerHTML = '';
        var title = h('input', { class: 'cd-title', 'data-f': 'cd-title', placeholder: 'Add title', 'aria-label': 'Title', value: st.title, oninput: function (e) { st.title = e.target.value; sync(); },
          onkeydown: function (e) { if (e.key === 'Enter' && st.title.trim()) save.click(); } });
        body.appendChild(h('button', { class: 'cd-close', 'aria-label': 'Close', onclick: function () { dlg.close(true); } }, icon('close')));
        body.appendChild(h('div', { class: 'cd-titlebox' }, title));
        var dateIn = h('input', { class: 'cd-in', 'data-act': 'Date', 'aria-label': 'Set date', readonly: true, placeholder: 'Set date', value: st.date ? U.longDate(st.date) : '',
          onfocus: function () { dateIn.select(); U.calendarPopover(dateIn.parentNode, st.date, function (s) { st.date = s; draw(); }); } });
        var dateField = h('div', { class: 'cd-field cd-datef' }, dateIn);
        var timeIn = h('input', { class: 'cd-in cd-timein', 'data-act': 'Time', 'aria-label': 'Set time', placeholder: 'Set time', value: st.time ? C.timeLabel(st.time) : '',
          onfocus: function () { timeIn.select(); U.timeList(timeIn.parentNode, st.time, function (t) { st.time = t; draw(); }); },
          onchange: function () { var t = timeIn.value.trim() ? parseTime(timeIn.value) : null; if (t !== undefined) st.time = t; draw(); },
          onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); timeIn.blur(); U.closePops(); } } });
        body.appendChild(h('div', { class: 'cd-row cd-when' }, h('span', { class: 'cd-ic' }, icon('clock')), dateField, st.allDay ? null : h('div', { class: 'cd-field cd-timef' }, timeIn)));
        body.appendChild(h('label', { class: 'cd-all' }, h('input', { type: 'checkbox', checked: st.allDay, 'aria-label': 'All day', onchange: function (e) { st.allDay = e.target.checked; draw(); } }), h('span', null, 'All day')));
        var repBtn = h('div', { class: 'cd-select', role: 'combobox', tabindex: '0', 'data-act': 'Repeat', 'aria-label': 'Set recurrence', onclick: function () {
          U.selectMenu(repBtn, presets(), presetOf(st.repeat), function (v) {
            if (v === 'custom') U.repeatDialog(st.repeat, st.date || C.today(), function (r, start, time) { st.repeat = r; st.date = start; st.time = time; draw(); }, { center: true, time: st.time });
            else { st.repeat = presets().filter(function (p) { return p.value === v; })[0].rule; draw(); }
          }, { width: 187 });
        } }, h('span', null, st.repeat ? (presets().filter(function (p) { return p.value === presetOf(st.repeat); })[0].rule ? presets().filter(function (p) { return p.value === presetOf(st.repeat); })[0].label : C.repeatLabel(st.repeat)) : 'Does not repeat'), icon('dropDown'));
        body.appendChild(h('div', { class: 'cd-row cd-rep' }, repBtn));
        body.appendChild(h('div', { class: 'cd-row cd-desc' }, h('span', { class: 'cd-ic' }, icon('notes')), h('textarea', { class: 'cd-details', 'data-f': 'cd-details', placeholder: 'Add description', 'aria-label': 'Details', value: st.details, oninput: function (e) { st.details = e.target.value; } })));
        var listBtn = h('div', { class: 'cd-select', role: 'combobox', tabindex: '0', 'data-act': 'List', 'aria-label': 'Task list', onclick: function () {
          U.selectMenu(listBtn, lists.map(function (l) { return { label: l.title, value: l.id }; }), st.listId, function (v) { st.listId = v; draw(); });
        } }, h('span', null, lists.filter(function (l) { return l.id === st.listId; })[0].title), icon('dropDown'));
        body.appendChild(h('div', { class: 'cd-row cd-list' }, h('span', { class: 'cd-ic' }, icon('checklist')), listBtn));
        save = h('button', { class: 'btn primary cd-save', 'data-act': 'Save', disabled: !st.title.trim(), onclick: function () {
          if (!st.title.trim()) return;
          store.dispatch('task.create', { id: C.uuid(), listId: st.listId, title: st.title.trim(), details: st.details.trim() || undefined, dueDate: st.date || undefined,
            dueTime: st.allDay ? undefined : st.time || undefined, repeat: st.repeat || undefined, starred: starred || undefined, afterId: null });
          if (!starred && (prefs.view !== 'lists' || prefs.shown.indexOf(st.listId) < 0)) { prefs.view = 'lists'; prefs.shown.push(st.listId); savePrefs(); render(); }
          dlg.close(false);
        } }, 'Save');
        body.appendChild(h('div', { class: 'cd-actions' }, save));
        fit(dateIn);
        if (hadFocus) { var f = body.querySelector('[data-f=' + hadFocus + ']'); if (f) f.focus(); }
      }
      // Typed time text: a valid time, or undefined to keep the old value (the redraw restores the old text).
      function parseTime(s) { return U.parseTimeText(s) || undefined; }
      function sync() { if (save) save.disabled = !st.title.trim(); }
      var dlg = U.dialog({ cls: 'create-dialog', body: body, title: '', noScrimClose: false, onClose: U.closePops });
      draw();
      setTimeout(function () { var i = body.querySelector('.cd-title'); if (i) i.focus(); });
    }

    // ---------------- column drag reorder ----------------
    function startColDrag(e, colEl) {
      if (e.button !== 0 || prefs.view !== 'lists') return;
      e.preventDefault();
      var id = colEl.dataset.col, cols = Array.prototype.slice.call(app.querySelectorAll('.col')).filter(function (c) { return c !== colEl; });
      var rects = cols.map(function (c) { var b = c.getBoundingClientRect(); return { id: c.dataset.col, mid: (b.left + b.right) / 2 }; });
      var x0 = e.clientX, moved = false, idx = 0;
      colEl.classList.add('col-dragging');
      function move(ev) {
        var dx = ev.clientX - x0; if (!moved && Math.abs(dx) < 5) return; moved = true;
        colEl.style.transform = 'translateX(' + dx + 'px)';
        var cx = colEl.getBoundingClientRect().left + colEl.offsetWidth / 2; idx = 0; while (idx < rects.length && rects[idx].mid < cx) idx++;
      }
      function up() {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        colEl.classList.remove('col-dragging'); colEl.style.transform = '';
        if (!moved) return;
        var order = rects.map(function (r) { return r.id; }); order.splice(idx, 0, id);
        if (order.join() === prefs.shown.join()) return;
        prefs.shown = order; savePrefs();
        store.dispatch('list.reorder', { id: id, afterId: idx ? order[idx - 1] : null });
        render();
      }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    }

    // ---------------- drag reorder / indent ----------------
    function startDrag(e, rowEl, t) {
      if (e.button !== 0) return;
      e.preventDefault();
      var scroller = rowEl.closest('.col-scroll');
      var all = Array.prototype.slice.call(scroller.querySelectorAll('.trow.open'));
      var rb0 = rowEl.getBoundingClientRect(); // the ghost starts where the row was, so measure it before the row collapses
      // Hide the dragged rows BEFORE measuring: .dragging collapses them, so rows below shift up, and candidates measured
      // earlier put the drop line (and the target row) one dragged-row-height too low (drag 41 vs the reference).
      all.forEach(function (r) { if (r.dataset.id === t.id || r.dataset.parent === t.id) r.classList.add('dragging'); });
      var cand = all.filter(function (r) { return r.dataset.id !== t.id && r.dataset.parent !== t.id; }).map(function (r) {
        var b = r.getBoundingClientRect();
        return { id: r.dataset.id, isSub: !!r.dataset.parent, parent: r.dataset.parent, top: b.top, bottom: b.bottom, mid: (b.top + b.bottom) / 2 };
      });
      var d = { isSub: !!t.parentId, hasSubs: all.some(function (r) { return r.dataset.parent === t.id; }) };
      var rb = rb0, x0 = e.clientX, y0 = e.clientY, moved = false, tgt = null;
      var ghost = rowEl.cloneNode(true); // cloned after the row got .dragging, so strip it
       ghost.classList.remove('dragging'); ghost.classList.add('ghost'); ghost.style.width = rb.width + 'px'; ghost.style.left = rb.left + 'px'; ghost.style.top = rb.top + 'px';
      var line = h('div', { class: 'drop-line' });
      function target(y, dx) {
        var i = 0; while (i < cand.length && cand[i].mid < y) i++;
        var up = dx > 28 && !d.hasSubs, down = dx < -28, wantSub = d.isSub ? !down : up;
        if (!wantSub) {
          while (cand[i] && cand[i].isSub) i++;
          var p = cand[i - 1];
          return { i: i, TP: null, A: p ? (p.isSub ? p.parent : p.id) : null, level: 0 };
        }
        var pr = cand[i - 1];
        if (!pr) return { i: i, TP: null, A: null, level: 0 };
        return { i: i, TP: pr.isSub ? pr.parent : pr.id, A: pr.isSub ? pr.id : null, level: 1 };
      }
      function move(ev) {
        var dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
        if (!moved) { moved = true; document.body.appendChild(ghost); scroller.appendChild(line); }
        ghost.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
        // Slot from the ghost's top edge shifted up half its height: the reference drops above a row the ghost's top only
        // just passes, while the raw pointer sat one row lower (41).
        // The shift grows from 0 with the drag distance, so a purely horizontal drag (indent/unindent) keeps the row's own slot.
        tgt = target(rb.top + dy - Math.min(Math.abs(dy), rb.height) / 2, dx);
        var sb = scroller.getBoundingClientRect();
        var yy = tgt.i === 0 ? (cand[0] ? cand[0].top : sb.top) : cand[tgt.i - 1].bottom;
        line.style.top = (yy - sb.top + scroller.scrollTop) + 'px';
        line.style.left = (tgt.level ? 56 : 24) + 'px';
      }
      function up() {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        ghost.remove(); line.remove();
        all.forEach(function (r) { r.classList.remove('dragging'); });
        if (moved && tgt) applyDrop(t, tgt);
      }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    }
    function applyDrop(t, g) {
      var cur = task(t.id), CP = cur.parentId, TP = g.TP, A = g.A;
      if (TP === CP) {
        var sibs = C.siblings(S(), cur.listId, CP, cur.id).filter(function (s) { return !s.completed; });
        var before = sibs.filter(function (s) { return s.position < cur.position; }).pop();
        if ((before ? before.id : null) === A) return;
        store.dispatch('task.reorder', { id: t.id, afterId: A });
        return;
      }
      if (CP !== null) store.dispatch('task.outdent', { id: t.id });
      if (TP !== null) {
        store.dispatch('task.reorder', { id: t.id, afterId: TP });
        store.dispatch('task.indent', { id: t.id });
        store.dispatch('task.reorder', { id: t.id, afterId: A });
      } else store.dispatch('task.reorder', { id: t.id, afterId: A });
    }

    // ---------------- detail / history dialog ----------------
    // Change history of one task: a dialog opened from the task's kebab menu.
    function openHistory(id) {
      var box = h('div', { class: 'd-history' }, 'Loading');
      U.dialog({ title: 'History', cls: 'detail-dialog', body: box, actions: [{ label: 'Done', primary: true, onClick: function () {} }] });
      store.history('task', id).then(function (rows) {
        box.innerHTML = '';
        if (!rows.length) box.appendChild(h('div', { class: 'hist-empty' }, 'No changes'));
        rows.slice().reverse().forEach(function (c) { box.appendChild(h('div', { class: 'hist-row', 'data-field': c.field }, h('span', { class: 'hist-when' }, new Date(c.ts).toLocaleString()), h('span', { class: 'hist-what' }, histText(c)))); });
      }).catch(function (err) { box.innerHTML = ''; box.appendChild(h('div', { class: 'hist-err' }, 'Could not load history: ' + err.message)); });
    }
    // In-place row editor: clicking a row edits it where it sits. Title and details are drafted locally and saved on blur/Enter.
    function startEdit(t) {
      ui.editing = { id: t.id, title: t.title, details: t.details || '' };
      ui.focus = { f: 'ed-title' };
      render();
    }
    function flushEdit() {
      var e = ui.editing; if (!e) return;
      var t = task(e.id); if (!t || t.deleted) return;
      var f = {};
      if (e.title.trim() && e.title !== t.title) f.title = e.title.trim();
      if (e.details !== (t.details || '')) f.details = e.details;
      if (Object.keys(f).length) store.dispatch('task.update', { id: e.id, fields: f });
    }
    function endEdit() { flushEdit(); ui.editing = null; render(); }
    function editRow(t, o) {
      var e = ui.editing, today = C.today(), tomorrow = C.addDays(today, 1);
      function upd(fields) { flushEdit(); ui.editing.title = fields.title !== undefined ? fields.title : ui.editing.title; ui.focus = { f: 'ed-title' }; store.dispatch('task.update', { id: t.id, fields: fields }); }
      // Focus goes back to the title however the picker is left, or a background click could no longer close the editor.
      function refocus() { if (ui.editing && ui.editing.id === t.id) { ui.focus = { f: 'ed-title' }; render(); } }
      function pick(anchor) { U.datePicker({ date: t.dueDate, time: t.dueTime, repeat: t.repeat }, function (r) { setDue(task(t.id), r); }, refocus); }
      function quick(label, d) {
        return h('button', { class: 'ed-chip' + (t.dueDate === d ? ' set' : ''), 'data-act': label, onclick: function () { flushEdit(); setDue(task(t.id), t.dueDate === d ? { date: null, time: null, repeat: null } : { date: d, time: t.dueTime, repeat: t.repeat }); ui.focus = { f: 'ed-title' }; } }, label);
      }
      function keys(field) { return function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); endEdit(); } else if (ev.key === 'Escape') { ev.stopPropagation(); ui.editing = null; render(); } }; }
      var el = h('div', { class: 'editor edit' + (o.sub ? ' sub' : '') + (t.starred ? ' starred' : ''), 'data-id': t.id, onfocusout: function (ev) {
        if (ev.relatedTarget && el.contains(ev.relatedTarget)) return;
        setTimeout(function () {
          if (!ui.editing || ui.editing.id !== t.id || !el.isConnected || el.contains(document.activeElement) || document.querySelector('.datepicker,.dialog,.menu,.viewer')) return;
          endEdit();
        }, 0);
      } },
        h('span', { class: 'drag-handle edit-handle' }, icon('drag')),
        h('button', { class: 'ed-check', 'aria-label': 'Mark completed', 'data-act': 'complete', onclick: function () { flushEdit(); ui.editing = null; complete(task(t.id), el); } }),
        h('textarea', { class: 'ed-title', 'data-f': 'ed-title', rows: 1, placeholder: 'Title', value: e.title, 'aria-label': 'Title', oninput: function (ev) { e.title = ev.target.value; fit(ev.target); }, onkeydown: keys() }),
        h('button', { class: 'row-act more on', 'aria-label': 'More actions', 'data-act': 'Task options', onmousedown: function (ev) { ev.preventDefault(); }, onclick: function (ev) { taskMenu(ev.currentTarget.getBoundingClientRect(), t, o); } }, icon('more')),
        h('div', { class: 'ed-det' }, icon('notes'), h('input', { class: 'ed-details', 'data-f': 'ed-details', placeholder: 'Details', value: e.details, 'aria-label': 'Details', oninput: function (ev) { e.details = ev.target.value; }, onkeydown: keys() })),
        h('div', { class: 'ed-row' },
          t.dueDate
            ? h('span', { class: 'ed-chip date-chip' + (C.overdue(t) ? ' overdue' : '') },
                h('button', { class: 'dc-main', 'data-act': 'Date', onclick: function (ev) { flushEdit(); pick(ev.currentTarget); } }, icon('clock'), h('span', null, C.dateLabel(t.dueDate, t.dueTime))),
                h('button', { class: 'dc-x', 'aria-label': 'Remove date', 'data-act': 'Remove date', onclick: function () { flushEdit(); setDue(task(t.id), { date: null, time: null, repeat: null }); ui.focus = { f: 'ed-title' }; } }, icon('close')))
            : [quick('Today', today), quick('Tomorrow', tomorrow),
               h('button', { class: 'ed-chip ic-only ed-date', 'data-act': 'Date/time', 'aria-label': 'Date/time', onclick: function (ev) { flushEdit(); pick(ev.currentTarget); } }, icon('clock'))],
          h('span', { class: 'grow' }),
          o.sub ? null : h('button', { class: 'ed-icon' + (t.repeat ? ' on' : ''), 'aria-label': 'Repeat', 'data-act': 'Repeat', onclick: function (ev) { flushEdit(); pick(ev.currentTarget); } }, icon('repeat'))),
        // Second row, as in the reference: deadline and files under the date chips.
        t.deadline || t.attachments.length ? h('div', { class: 'ed-row ed-extra' },
          t.deadline ? U.deadlineChip(t.deadline, function () { flushEdit(); pickDeadline(t.id); }, function () { flushEdit(); ui.focus = { f: 'ed-title' }; setDeadline(t.id, null); }) : null,
          t.attachments.map(function (a) { return U.attachmentChip(store, t.id, a); })) : null);
      function refit() { var ta = el.querySelector('.ed-title'); if (ta) fit(ta); }
      el.addEventListener('mouseenter', refit); el.addEventListener('mouseleave', refit); // hover narrows the title (star slot), so the wrap changes
      requestAnimationFrame(refit);
      return el;
    }
    function fit(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }
    function histText(c) {
      var v = function (x) {
        if (x === null || x === undefined || x === '' || (c.field === 'attachments' && !x.length)) return 'none';
        if (c.field === 'attachments') return x.map(function (a) { return a.name; }).join(', ');
        return typeof x === 'object' ? JSON.stringify(x) : String(x);
      };
      if (c.field === '*created') return 'Created: ' + v(c.new);
      return c.field + ': ' + v(c.old) + ' → ' + v(c.new);
    }

    // ---------------- global ----------------
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (U.closePops()) return; if (U.closeTopDialog()) return; U.closeMenus(); return; }
      var t = e.target;
      if (t.closest && t.closest('input,textarea,select,[contenteditable]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'c' && !U.dialogCount()) { e.preventDefault(); createTask(); }
    });
    store.subscribe(function () {
      render();
      var st = store.status();
      if (st.rejects.length) { var r = st.rejects[0]; store.dismissRejects(); U.snack(U.rejectNotice(store, r), 'Dismiss', function () {}); }
    });
    // A fresh account gets one list, but only after the first pull so a second device never invents a duplicate.
    var ensured = false;
    store.subscribe(function () {
      if (ensured || !store.status().synced) return;
      ensured = true;
      if (!C.liveLists(S()).length) store.dispatch('list.create', { id: C.uuid(), title: 'My Tasks' });
    });
    render();
    // Native shell / widget navigation: show the list's column, and for a task open its detail dialog.
    // A target this device hasn't synced yet is waited for (U.openTarget).
    function openTarget(target) {
      U.openTarget(store, target, function () {
        var t = target.kind === 'task' ? S().tasks[target.id] : null;
        var lid = t ? t.listId : target.id;
        if (prefs.view !== 'lists') prefs.view = 'lists';
        if (prefs.shown.indexOf(lid) < 0) prefs.shown.push(lid);
        savePrefs(); render();
        if (t) startEdit(t);
      });
    }
    return { render: render, prefs: prefs, open: openTarget };
  }

  root.TasksLayouts.desktop = { mount: mount };
})(window);
