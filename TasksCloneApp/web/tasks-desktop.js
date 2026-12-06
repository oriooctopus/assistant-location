// Desktop layout (tasks.google.com): header, left nav, list columns side by side.
// All state lives in the store; this file only renders it and turns gestures into ops.
// A phone layout registers as TasksLayouts.mobile and reuses TasksCore/TasksData/TasksUI.
(function (root) {
  'use strict';
  var C = root.TasksCore, U = root.TasksUI, h = U.h, icon = U.icon;
  root.TasksLayouts = root.TasksLayouts || {};

  var SORT_LABELS = { my: 'My order', date: 'Date', starred: 'Starred recently', title: 'Title' };
  var HOLD_MS = 320;

  function mount(app, store) {
    var prefs = loadPrefs();
    var ui = { adding: null, renaming: null, holdUntil: 0, holdTimer: null, focus: null, lastDeleted: null };
    var detail = null;

    function loadPrefs() {
      var p = {};
      try { p = JSON.parse(localStorage.getItem('tasks.prefs.v1') || '{}'); } catch (e) { p = {}; }
      return { navOpen: p.navOpen !== false, shown: p.shown || [], view: p.view || 'lists', done: p.done || {} };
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
      prefs.shown = prefs.shown.filter(function (id) { return C.listLive(S(), id); });
      if (!prefs.shown.length && lists.length && prefs.view === 'lists') prefs.shown = [lists[0].id];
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
      var m = app.querySelector('.main'); if (m) m.scrollLeft = o.main;
      app.querySelectorAll('.col').forEach(function (c) { var s = c.querySelector('.col-scroll'); if (o.cols[c.dataset.col] !== undefined) s.scrollTop = o.cols[c.dataset.col]; });
      var n = app.querySelector('.nav-lists'); if (n) n.scrollTop = o.nav;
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

    function header() {
      var st = store.status();
      return h('div', { class: 'header' },
        h('button', { class: 'icon-btn', 'aria-label': 'Main menu', onclick: function () { prefs.navOpen = !prefs.navOpen; savePrefs(); render(); } }, icon('menu')),
        h('div', { class: 'brand' }, h('span', { class: 'logo' }, icon('check')), h('span', { class: 'brand-name' }, 'Tasks')),
        h('span', { class: 'grow' }),
        st.error ? h('button', { class: 'retry', 'data-act': 'Retry', onclick: function () { store.sync(); } }, icon('sync'), h('span', null, 'Retry')) : null,
        st.syncing && !st.error && st.pending ? h('span', { class: 'syncing', 'aria-label': 'Syncing' }) : null);
    }

    function nav(lists) {
      var allActive = prefs.view === 'all', starActive = prefs.view === 'starred';
      return h('div', { class: 'nav' },
        h('button', { class: 'create', 'data-act': 'Create', onclick: function () { createTask(); } }, icon('add'), h('span', null, 'Create')),
        h('div', { class: 'nav-item' + (allActive ? ' active' : ''), 'data-nav': 'all', tabindex: '0', onclick: function () { prefs.view = 'all'; savePrefs(); render(); } }, icon('check'), h('span', null, 'All tasks')),
        h('div', { class: 'nav-item' + (starActive ? ' active' : ''), 'data-nav': 'starred', tabindex: '0', onclick: function () { prefs.view = 'starred'; savePrefs(); render(); } }, icon('starO'), h('span', null, 'Starred')),
        h('div', { class: 'nav-section' }, 'Lists'),
        h('div', { class: 'nav-lists' }, lists.map(function (l) {
          var on = prefs.view === 'lists' && prefs.shown.indexOf(l.id) >= 0;
          return h('div', { class: 'nav-list', 'data-list': l.id, tabindex: '0', onclick: function () { toggleList(l.id); },
            oncontextmenu: function (e) { e.preventDefault(); listMenu({ x: e.clientX, y: e.clientY }, l); } },
            h('span', { class: 'cbox' + (on ? ' on' : ''), role: 'checkbox', 'aria-checked': on ? 'true' : 'false', 'aria-label': l.title }, on ? icon('check') : null),
            h('span', { class: 'nav-list-title' }, l.title));
        })),
        h('div', { class: 'nav-item new-list', 'data-act': 'Create new list', tabindex: '0', onclick: createListDialog }, icon('add'), h('span', null, 'Create new list')));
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
      if (prefs.view === 'all') cols.push(allColumn(lists));
      else if (prefs.view === 'starred') cols.push(starredColumn());
      else prefs.shown.forEach(function (id) { cols.push(listColumn(S().lists[id])); });
      return h('div', { class: 'main' }, cols);
    }

    // ---------------- columns ----------------
    function colShell(key, titleEl, body) {
      return h('div', { class: 'col', 'data-col': key }, h('div', { class: 'col-head' }, titleEl), h('div', { class: 'col-scroll' }, body));
    }
    function listColumn(list) {
      var v = C.listView(S(), list), body = [];
      body.push(ui.adding && ui.adding.listId === list.id && !ui.adding.parentId ? editor() : addRow(list.id));
      var movable = list.sort === 'my';
      v.open.forEach(function (g) {
        body.push(row(g.task, { movable: movable, listId: list.id }));
        g.subs.forEach(function (s) { body.push(row(s, { sub: true, movable: movable, listId: list.id })); });
        if (ui.adding && ui.adding.parentId === g.task.id) body.push(editor());
      });
      if (v.done.length) body.push(doneSection(list.id, v.done));
      var titleEl = ui.renaming === list.id
        ? h('input', { class: 'rename', 'data-f': 'rename', value: list.title, 'aria-label': 'List title', onkeydown: function (e) {
            if (e.key === 'Enter') { e.target.blur(); } else if (e.key === 'Escape') { ui.renaming = null; render(); }
          }, onblur: function (e) { commitRename(list, e.target.value); } })
        : h('span', { class: 'col-title', 'data-f-title': '' }, list.title);
      var col = colShell(list.id, h('div', { class: 'col-head-in' }, titleEl,
        h('button', { class: 'icon-btn', 'aria-label': 'List options', 'data-act': 'List options', onclick: function (e) { listMenu(e.currentTarget.getBoundingClientRect(), list); } }, icon('more'))), body);
      col.addEventListener('contextmenu', function (e) { if (e.target.closest('.col-head')) { e.preventDefault(); listMenu({ x: e.clientX, y: e.clientY }, list); } });
      if (ui.renaming === list.id) setTimeout(function () { var i = col.querySelector('.rename'); if (i && document.activeElement !== i) { i.focus(); i.select(); } });
      return col;
    }
    function allColumn(lists) {
      var body = [];
      lists.forEach(function (l) {
        var v = C.listView(S(), l);
        if (!v.open.length) return;
        body.push(h('div', { class: 'group-head' }, l.title));
        v.open.forEach(function (g) {
          body.push(row(g.task, { listId: l.id }));
          g.subs.forEach(function (s) { body.push(row(s, { sub: true, listId: l.id })); });
        });
      });
      return colShell('all', h('div', { class: 'col-head-in' }, h('span', { class: 'col-title' }, 'All tasks')), body);
    }
    function starredColumn() {
      var body = C.starredView(S()).map(function (t) { return row(t, { listId: t.listId, flat: true }); });
      return colShell('starred', h('div', { class: 'col-head-in' }, h('span', { class: 'col-title' }, 'Starred')), body);
    }
    function addRow(listId) {
      return h('button', { class: 'add-row', 'data-act': 'Add a task', onclick: function () { openEditor(listId, null); } }, icon('addTask'), h('span', null, 'Add a task'));
    }
    function doneSection(listId, done) {
      var open = !!prefs.done[listId];
      var out = [h('div', { class: 'done-head', 'data-act': 'Completed', tabindex: '0', onclick: function () { prefs.done[listId] = !open; savePrefs(); render(); } },
        h('span', { class: 'done-title' }, 'Completed (' + done.length + ')'), icon(open ? 'down' : 'right', 'chev'))];
      if (open) done.forEach(function (t) { out.push(row(t, { done: true, listId: listId, sub: !!t.parentId })); });
      return h('div', { class: 'done' }, out);
    }

    // ---------------- task row ----------------
    function row(t, o) {
      var el = h('div', { class: 'trow' + (o.sub ? ' sub' : '') + (o.done ? ' done' : ' open') + (t.starred ? ' starred' : ''), 'data-id': t.id, 'data-parent': t.parentId || '', tabindex: '0',
        onclick: function (e) { if (!e.target.closest('.check,.star,.chip,.drag-handle')) openDetail(t.id); },
        oncontextmenu: function (e) { e.preventDefault(); taskMenu({ x: e.clientX, y: e.clientY }, t); },
        onkeydown: function (e) { rowKey(e, t, o); } },
        o.movable ? h('span', { class: 'drag-handle', 'aria-label': 'Drag', onpointerdown: function (e) { startDrag(e, el, t); } }, icon('drag')) : null,
        h('button', { class: 'check' + (o.done ? ' on' : ''), 'aria-label': o.done ? 'Mark incomplete' : 'Mark completed', 'data-act': 'complete', onclick: function () { o.done ? uncomplete(t) : complete(t, el); } }, icon('check')),
        h('div', { class: 'tmain' },
          h('div', { class: 'ttitle' }, t.title),
          t.details ? h('div', { class: 'tdetails' }, t.details) : null,
          t.dueDate ? h('button', { class: 'chip' + (C.overdue(t) ? ' overdue' : ''), 'data-act': 'Date', onclick: function (e) { U.datePicker(e.currentTarget, { date: t.dueDate, time: t.dueTime, repeat: t.repeat }, function (r) { setDue(t, r); }); } },
            icon('event'), h('span', null, C.dateLabel(t.dueDate, t.dueTime)), t.repeat ? icon('repeat') : null) : null),
        o.done ? null : h('button', { class: 'star' + (t.starred ? ' on' : ''), 'aria-label': t.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function () { store.dispatch('task.update', { id: t.id, fields: { starred: !t.starred } }); } }, icon(t.starred ? 'star' : 'starO')));
      return el;
    }
    function rowKey(e, t, o) {
      if (e.target !== e.currentTarget) return;
      var mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter') { e.preventDefault(); openDetail(t.id); }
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
      var input = h('input', { class: 'field', placeholder: 'Enter title', 'aria-label': 'List title', onkeydown: function (e) { if (e.key === 'Enter') d.el.querySelector('[data-act=Done]').click(); } });
      var d = U.dialog({ title: 'Create new list', body: h('div', { class: 'dlg-body' }, input), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Done', primary: true, onClick: function () {
          var v = input.value.trim(); if (!v) return false;
          var id = C.uuid();
          store.dispatch('list.create', { id: id, title: v });
          prefs.view = 'lists'; prefs.shown.push(id); savePrefs(); render();
        } }] });
      setTimeout(function () { input.focus(); });
    }
    function deleteListDialog(l) {
      U.dialog({ title: 'Delete this list?', body: h('div', { class: 'dlg-body' }, '"' + l.title + '" and its tasks will be deleted.'), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Delete', primary: true, onClick: function () {
          store.dispatch('list.delete', { id: l.id });
          U.snack('List deleted', 'Undo', function () { store.dispatch('list.restore', { id: l.id }); });
        } }] });
    }
    function clearCompletedDialog(l) {
      U.dialog({ title: 'Delete all completed tasks?', body: h('div', { class: 'dlg-body' }, 'Completed tasks in "' + l.title + '" will be deleted.'), actions: [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Delete', primary: true, onClick: function () { store.dispatch('list.clearCompleted', { listId: l.id }); } }] });
    }

    // ---------------- menus ----------------
    function listMenu(at, l) {
      var lists = C.liveLists(S());
      U.menu(at, [
        { label: 'Sort by', sub: Object.keys(SORT_LABELS).map(function (k) {
          return { label: SORT_LABELS[k], checked: l.sort === k, onClick: function () { store.dispatch('list.update', { id: l.id, fields: { sort: k } }); } };
        }) },
        { sep: true },
        { label: 'Rename list', onClick: function () { ui.renaming = l.id; if (prefs.shown.indexOf(l.id) < 0 || prefs.view !== 'lists') { prefs.view = 'lists'; prefs.shown.push(l.id); } render(); } },
        { label: 'Delete list', disabled: lists.length < 2, onClick: function () { deleteListDialog(l); } },
        { sep: true },
        { label: 'Delete all completed tasks', onClick: function () { clearCompletedDialog(l); } }
      ], { alignRight: true });
    }
    function taskMenu(at, t) {
      var others = C.liveLists(S()).filter(function (l) { return l.id !== t.listId; });
      var items = [];
      if (!t.parentId) items.push({ label: 'Add a subtask', onClick: function () { openEditor(t.listId, t.id); } });
      if (!t.parentId) items.push({ label: 'Indent', onClick: function () { store.dispatch('task.indent', { id: t.id }); } });
      else items.push({ label: 'Unindent', onClick: function () { store.dispatch('task.outdent', { id: t.id }); } });
      items.push({ label: t.starred ? 'Remove star' : 'Add star', onClick: function () { store.dispatch('task.update', { id: t.id, fields: { starred: !t.starred } }); } });
      if (!t.parentId && others.length) items.push({ label: 'Move to another list', sub: others.map(function (l) {
        return { label: l.title, onClick: function () { store.dispatch('task.move', { id: t.id, listId: l.id }); } };
      }) });
      items.push({ sep: true }, { label: 'Delete', danger: true, onClick: function () { del(t); } });
      U.menu(at, items);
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
      store.dispatch('task.create', { id: C.uuid(), listId: a.listId, parentId: a.parentId || undefined, title: a.title.trim(), details: a.details.trim() || undefined,
        dueDate: a.date || undefined, dueTime: a.time || undefined, repeat: a.repeat || undefined, starred: a.starred || undefined, afterId: a.parentId ? undefined : null });
      if (keepOpen) openEditor(a.listId, a.parentId); else ui.adding = null;
      return true;
    }
    function editor() {
      var a = ui.adding;
      var el = h('div', { class: 'editor' + (a.parentId ? ' sub' : ''), onfocusout: function (e) {
        if (e.relatedTarget && el.contains(e.relatedTarget)) return;
        setTimeout(function () {
          if (!ui.adding || !el.isConnected || el.contains(document.activeElement) || document.querySelector('.datepicker,.dialog,.menu')) return;
          saveAdding(false); ui.adding = null; render();
        }, 0);
      } },
        h('input', { class: 'ed-title', 'data-f': 'ed-title', placeholder: 'Title', value: a.title, 'aria-label': 'Title',
          oninput: function (e) { a.title = e.target.value; },
          onkeydown: function (e) {
            if (e.key === 'Enter') { e.preventDefault(); a.title = e.target.value; saveAdding(true); }
            else if (e.key === 'Escape') { e.stopPropagation(); ui.adding = null; render(); }
          } }),
        h('input', { class: 'ed-details', 'data-f': 'ed-details', placeholder: 'Details', value: a.details, 'aria-label': 'Details',
          oninput: function (e) { a.details = e.target.value; },
          onkeydown: function (e) {
            if (e.key === 'Enter') { e.preventDefault(); a.details = e.target.value; saveAdding(true); }
            else if (e.key === 'Escape') { e.stopPropagation(); ui.adding = null; render(); }
          } }),
        h('div', { class: 'ed-row' },
          h('button', { class: 'chip ed-date' + (a.date ? ' set' : ''), 'data-act': 'Date/time', onclick: function (e) {
            U.datePicker(e.currentTarget, { date: a.date, time: a.time, repeat: a.repeat }, function (r) { a.date = r.date; a.time = r.time; a.repeat = r.repeat; ui.focus = { f: 'ed-title' }; render(); });
          } }, icon('event'), h('span', null, a.date ? C.dateLabel(a.date, a.time) : 'Date/time'), a.repeat ? icon('repeat') : null),
          h('span', { class: 'grow' }),
          h('button', { class: 'star' + (a.starred ? ' on' : ''), 'aria-label': a.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function () { a.starred = !a.starred; ui.focus = { f: 'ed-title' }; render(); } }, icon(a.starred ? 'star' : 'starO'))));
      return el;
    }

    // ---------------- drag reorder / indent ----------------
    function startDrag(e, rowEl, t) {
      if (e.button !== 0) return;
      e.preventDefault();
      var scroller = rowEl.closest('.col-scroll');
      var all = Array.prototype.slice.call(scroller.querySelectorAll('.trow.open'));
      var cand = all.filter(function (r) { return r.dataset.id !== t.id && r.dataset.parent !== t.id; }).map(function (r) {
        var b = r.getBoundingClientRect();
        return { id: r.dataset.id, isSub: !!r.dataset.parent, parent: r.dataset.parent, top: b.top, bottom: b.bottom, mid: (b.top + b.bottom) / 2 };
      });
      var d = { isSub: !!t.parentId, hasSubs: all.some(function (r) { return r.dataset.parent === t.id; }) };
      var rb = rowEl.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, moved = false, tgt = null;
      var ghost = rowEl.cloneNode(true); ghost.classList.add('ghost'); ghost.style.width = rb.width + 'px'; ghost.style.left = rb.left + 'px'; ghost.style.top = rb.top + 'px';
      var line = h('div', { class: 'drop-line' });
      all.forEach(function (r) { if (r.dataset.id === t.id || r.dataset.parent === t.id) r.classList.add('dragging'); });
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
        tgt = target(ev.clientY, dx);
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
    function openDetail(id) {
      if (detail) detail.close(false);
      var t0 = task(id); if (!t0) return;
      var body = h('div', { class: 'detail' });
      var d = U.dialog({ title: 'Edit details', cls: 'detail-dialog', body: body, onClose: function () { commitDetail(); detail = null; } });
      detail = d;
      function commitDetail() {
        var t = task(id); if (!t) return;
        var title = body.querySelector('.d-title'), det = body.querySelector('.d-details');
        if (!title) return;
        var f = {};
        if (title.value !== t.title) f.title = title.value;
        if (det.value !== t.details) f.details = det.value;
        if (Object.keys(f).length) store.dispatch('task.update', { id: id, fields: f });
      }
      var histOpen = false;
      function draw() {
        var t = task(id);
        if (!t || t.deleted) { d.close(false); return; }
        var keep = { title: body.querySelector('.d-title'), det: body.querySelector('.d-details') };
        var sv = { title: keep.title ? keep.title.value : t.title, det: keep.det ? keep.det.value : t.details };
        var hadFocus = document.activeElement && body.contains(document.activeElement) ? document.activeElement.className : null;
        body.innerHTML = '';
        var subs = C.children(S(), t.id);
        body.appendChild(h('div', { class: 'd-head' },
          h('input', { class: 'd-title', placeholder: 'Title', 'aria-label': 'Title', value: sv.title }),
          h('button', { class: 'star' + (t.starred ? ' on' : ''), 'aria-label': t.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function () { store.dispatch('task.update', { id: id, fields: { starred: !t.starred } }); } }, icon(t.starred ? 'star' : 'starO'))));
        body.appendChild(h('div', { class: 'd-row' }, icon('notes'), h('textarea', { class: 'd-details', placeholder: 'Details', 'aria-label': 'Details', rows: '2', value: sv.det })));
        body.appendChild(h('div', { class: 'd-row' }, icon('event'), h('button', { class: 'chip big' + (t.dueDate ? ' set' : '') + (C.overdue(t) ? ' overdue' : ''), 'data-act': 'Date/time', onclick: function (e) {
          U.datePicker(e.currentTarget, { date: t.dueDate, time: t.dueTime, repeat: t.repeat }, function (r) { setDue(task(id), r); });
        } }, t.dueDate ? C.dateLabel(t.dueDate, t.dueTime) : 'Add date/time'),
          t.repeat ? h('span', { class: 'd-repeat' }, icon('repeat'), C.repeatLabel(t.repeat)) : null));
        var lists = C.liveLists(S());
        body.appendChild(h('div', { class: 'd-row' }, icon('right'), h('select', { class: 'field d-list', 'aria-label': 'List', disabled: !!t.parentId, onchange: function (e) {
          store.dispatch('task.move', { id: id, listId: e.target.value });
        } }, lists.map(function (l) { return h('option', { value: l.id, selected: l.id === t.listId }, l.title); }))));
        var subBox = h('div', { class: 'd-subs' }, subs.map(function (s) {
          return h('div', { class: 'd-sub' + (s.completed ? ' done' : ''), 'data-id': s.id },
            h('button', { class: 'check' + (s.completed ? ' on' : ''), 'aria-label': s.completed ? 'Mark incomplete' : 'Mark completed', onclick: function () { store.dispatch(s.completed ? 'task.uncomplete' : 'task.complete', { id: s.id }); } }, icon('check')),
            h('span', { class: 'd-sub-title' }, s.title),
            h('button', { class: 'icon-btn sm', 'aria-label': 'Delete subtask', onclick: function () { store.dispatch('task.delete', { id: s.id }); } }, icon('close')));
        }));
        if (!t.parentId) {
          subBox.appendChild(h('div', { class: 'd-sub add' }, icon('sub'), h('input', { class: 'd-sub-input', placeholder: 'Add a subtask', 'aria-label': 'Add a subtask', onkeydown: function (e) {
            if (e.key === 'Enter' && e.target.value.trim()) { store.dispatch('task.create', { id: C.uuid(), listId: t.listId, parentId: id, title: e.target.value.trim() }); }
          } })));
        }
        body.appendChild(subBox);
        var hist = h('div', { class: 'd-history' });
        body.appendChild(h('div', { class: 'd-actions' },
          h('button', { class: 'btn danger', 'data-act': 'Delete', onclick: function () { d.close(false); del(task(id)); } }, icon('del'), 'Delete'),
          h('button', { class: 'btn', 'data-act': 'History', onclick: function () { histOpen = true; showHistory(hist); } }, 'History'),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn primary', 'data-act': 'Done', onclick: function () { d.close(false); } }, 'Done')));
        body.appendChild(hist);
        if (histOpen) showHistory(hist);
        if (hadFocus) { var f = body.querySelector('.' + hadFocus.split(' ')[0]); if (f && f.focus) f.focus(); }
      }
      function showHistory(box) {
        commitDetail();
        box.textContent = 'Loading';
        store.history('task', id).then(function (rows) {
          box.innerHTML = '';
          if (!rows.length) box.appendChild(h('div', { class: 'hist-empty' }, 'No changes'));
          rows.slice().reverse().forEach(function (c) { box.appendChild(h('div', { class: 'hist-row', 'data-field': c.field }, h('span', { class: 'hist-when' }, new Date(c.ts).toLocaleString()), h('span', { class: 'hist-what' }, histText(c)))); });
        }).catch(function (err) { box.innerHTML = ''; box.appendChild(h('div', { class: 'hist-err' }, 'Could not load history: ' + err.message)); });
      }
      var sub = function () {
        if (!detail || detail !== d) { return; }
        // Typing must not be clobbered: redraw only the parts that change from outside (stars, subtasks, due, list).
        var tt = task(id); if (!tt) return;
        draw();
      };
      store.subscribe(sub);
      draw();
      setTimeout(function () { var i = body.querySelector('.d-title'); if (i) i.focus(); });
    }
    function histText(c) {
      var v = function (x) { return x === null || x === undefined || x === '' ? 'none' : typeof x === 'object' ? JSON.stringify(x) : String(x); };
      if (c.field === '*created') return 'Created: ' + v(c.new);
      return c.field + ': ' + v(c.old) + ' → ' + v(c.new);
    }

    // ---------------- global ----------------
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (U.closeTopDialog()) return; U.closeMenus(); return; }
      var t = e.target;
      if (t.closest && t.closest('input,textarea,select,[contenteditable]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'c' && !U.dialogCount()) { e.preventDefault(); createTask(); }
    });
    store.subscribe(function () {
      render();
      var st = store.status();
      if (st.rejects.length) { var r = st.rejects[0]; store.dismissRejects(); U.snack('Change not saved: ' + r.error, 'Dismiss', function () {}); }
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
    function openTarget(target) {
      var t = target.kind === 'task' ? S().tasks[target.id] : null;
      var lid = target.kind === 'list' ? target.id : t && t.listId;
      if (!lid || !C.listLive(S(), lid) || (target.kind === 'task' && (!t || t.deleted))) throw new Error('unknown target ' + JSON.stringify(target));
      if (prefs.view !== 'lists') prefs.view = 'lists';
      if (prefs.shown.indexOf(lid) < 0) prefs.shown.push(lid);
      savePrefs(); render();
      if (t) openDetail(t.id);
    }
    return { render: render, prefs: prefs, open: openTarget };
  }

  root.TasksLayouts.desktop = { mount: mount };
})(window);
