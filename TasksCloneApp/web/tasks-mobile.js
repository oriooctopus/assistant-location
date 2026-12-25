// Phone layout: list tab strip on top, task rows, FAB, add-task bottom sheet, full-screen
// task / date / repeat screens, action sheets, swipe and long-press drag. Registers as
// TasksLayouts.mobile on top of the same TasksStore / TasksCore / TasksUI as the desktop layout.
// Every tap renders synchronously in its handler (store.dispatch notifies subscribers inline);
// the server only reconciles afterwards.
(function (root) {
  'use strict';
  var C = root.TasksCore, U = root.TasksUI, h = U.h, icon = U.icon;
  root.TasksLayouts = root.TasksLayouts || {};

  var SORT_LABELS = { my: 'My order', date: 'Date', deadline: 'Deadline', starred: 'Starred recently', title: 'Title' };
  var HOLD_MS = 320, LONG_MS = 450, SWIPE_MIN = 90;

  function mount(app, store) {
    document.documentElement.classList.add('is-mobile');
    var prefs = loadPrefs();
    var ui = { holdUntil: 0, holdTimer: null, scrollTab: null, dragging: false, draft: null };
    var layers = [], detailSubs = [];
    var main = null;

    function loadPrefs() {
      var p;
      try { p = JSON.parse(localStorage.getItem('tasks.prefs.mobile.v1') || '{}'); } catch (e) { p = {}; }
      return { tab: p.tab || null, done: p.done || {} };
    }
    function savePrefs() { localStorage.setItem('tasks.prefs.mobile.v1', JSON.stringify(prefs)); }
    function S() { return store.state(); }
    function task(id) { return S().tasks[id]; }
    function listOf(id) { return S().lists[id]; }

    // ---------------- keyboard ----------------
    // As ListsApp/CycleApp: a WKWebView keyboard overlays the page (innerHeight keeps its size) and only
    // visualViewport shrinks. --kbh is the covered height that sheets and screens pad by; `kb` drops the
    // home-indicator padding (tasks-mobile.css).
    var vv = window.visualViewport;
    function fitKeyboard() {
      var root = document.documentElement;
      if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0); // iOS scrolls the page to show the caret; the page stays put
      var up = window.innerHeight - vv.height > 100;
      root.classList.toggle('kb', up);
      // offsetTop is left out: iOS pans the page on focus before the pin above takes effect, and subtracting that pan left the padding at 0.
      root.style.setProperty('--kbh', (up ? window.innerHeight - vv.height : 0) + 'px');
    }
    function reveal() {
      var a = document.activeElement, sc = a && a.closest('.m-detail-body, .m-rep-body, .m-sheet');
      if (!sc) return;
      var r = a.getBoundingClientRect(), v = sc.getBoundingClientRect();
      if (r.bottom > v.bottom) sc.scrollTop += Math.min(r.bottom - v.bottom + 12, r.top - v.top);
    }
    // Reveal on resize and focus only: revealing on scroll feeds back into itself (CycleApp/web/cycle-ui.js).
    vv.addEventListener('resize', function () { fitKeyboard(); reveal(); });
    vv.addEventListener('scroll', fitKeyboard);
    document.addEventListener('focusin', reveal);
    document.addEventListener('input', reveal);
    // iOS applies :active to a touch only when a touch listener exists.
    document.addEventListener('touchstart', function () {}, { passive: true });

    // ---------------- layers (sheets and screens) ----------------
    function pushLayer(el, close) {
      // Counted from the open layers, so it stays below the dialogs and notices (tasks-mobile.css) however long the app runs.
      el.style.zIndex = 200 + layers.length;
      U.overlay().appendChild(el);
      var l = { el: el, close: function () { var i = layers.indexOf(l); if (i < 0) return; layers.splice(i, 1); el.remove(); if (close) close(); } };
      layers.push(l);
      return l;
    }
    function sheet(cls, body, onClose) {
      var scrim = h('div', { class: 'm-scrim' }, h('div', { class: 'm-sheet ' + cls, role: 'dialog' }, body));
      U.onScrimTap(scrim, function () { l.close(); });
      var l = pushLayer(scrim, onClose);
      return l;
    }
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || U.closePops() || U.closeTopDialog()) return;
      var top = layers[layers.length - 1]; if (top) top.close();
    });
    function screen(cls, bar, body, onClose) {
      var el = h('div', { class: 'm-screen ' + cls }, bar, body);
      var l = pushLayer(el, onClose);
      // Left-edge swipe goes back through the same close path as the Back button (rules/app-navigation.md).
      var edge = null;
      el.addEventListener('pointerdown', function (e) { edge = e.clientX < 24 ? { x: e.clientX } : null; });
      el.addEventListener('pointermove', function (e) { if (edge && e.clientX - edge.x > 70) { edge = null; l.close(); } });
      el.addEventListener('pointerup', function () { edge = null; });
      return l;
    }
    function actionSheet(items) {
      var l = sheet('m-actions', items.map(function (it) {
        return h('button', { class: 'm-action' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : ''), 'data-label': it.label, onclick: function () {
          if (it.disabled) return;
          l.close();
          it.onClick();
        } }, h('span', { class: 'm-action-check' }, it.checked ? icon('check') : null), h('span', null, it.label));
      }));
      return l;
    }
    function bar(left, title, right) {
      return h('div', { class: 'm-bar' }, left, h('span', { class: 'm-bar-title' }, title || ''), right);
    }

    // ---------------- main render ----------------
    function render() {
      var now = Date.now();
      if (ui.holdUntil > now) {
        if (!ui.holdTimer) ui.holdTimer = setTimeout(function () { ui.holdTimer = null; render(); }, ui.holdUntil - now);
        return;
      }
      var lists = C.liveLists(S());
      if (prefs.tab !== 'starred' && !(prefs.tab && C.listLive(S(), prefs.tab))) prefs.tab = lists.length ? lists[0].id : null;
      var oldScroll = main ? main.scrollTop : 0, oldTabs = app.querySelector('.m-tabs-scroll');
      var tabsLeft = oldTabs ? oldTabs.scrollLeft : 0;
      app.className = 'app mobile';
      main = h('div', { class: 'm-main' }, body(lists));
      var st = store.status();
      var tabs = tabStrip(lists);
      // replaceChildren stringifies null, so the optional Retry strip is added only when there is an error.
      var kids = [tabs];
      if (st.error) kids.push(h('button', { class: 'm-retry retry', 'data-act': 'Retry', onclick: function () { store.sync(); } }, icon('sync'), h('span', null, 'Retry')));
      kids.push(main, h('button', { class: 'm-fab', 'data-act': 'Create', 'aria-label': 'Create', onclick: createTask }, icon('add')));
      app.replaceChildren.apply(app, kids);
      var sc = tabs.querySelector('.m-tabs-scroll');
      sc.scrollLeft = tabsLeft;
      var on = sc.querySelector('.m-tab.on');
      // Reveal the selected tab when the selection or the set of tabs changes (not on every sync render, which would undo the user's own scrolling):
      // scroll from the left edge by the least amount that shows the whole tab, so the star tab stays visible whenever both fit.
      var tabSig = lists.map(function (x) { return x.id + x.title; }).join('|');
      if (on && (ui.scrollTab !== prefs.tab || ui.tabSig !== tabSig)) {
        sc.scrollLeft = Math.max(0, on.getBoundingClientRect().right - sc.getBoundingClientRect().left + sc.scrollLeft + 8 - sc.clientWidth);
      }
      ui.tabSig = tabSig;
      ui.scrollTab = prefs.tab;
      main.scrollTop = oldScroll;
    }

    function tabStrip(lists) {
      var l = prefs.tab !== 'starred' && prefs.tab ? listOf(prefs.tab) : null;
      return h('div', { class: 'm-tabs' },
        h('div', { class: 'm-tabs-scroll' },
          h('button', { class: 'm-tab m-tab-star' + (prefs.tab === 'starred' ? ' on' : ''), 'data-tab': 'starred', 'aria-label': 'Starred', onclick: function () { selectTab('starred'); } }, icon('starO')),
          lists.map(function (x) {
            return h('button', { class: 'm-tab' + (prefs.tab === x.id ? ' on' : ''), 'data-tab': x.id, onclick: function () { selectTab(x.id); } }, x.title);
          }),
          h('button', { class: 'm-tab m-tab-new', 'data-act': 'New list', onclick: newListSheet }, icon('add'), h('span', null, 'New list'))),
        l ? h('button', { class: 'icon-btn m-more', 'data-act': 'List options', 'aria-label': 'List options', onclick: function () { listOptions(l); } }, icon('more')) : null);
    }
    function selectTab(id) { prefs.tab = id; savePrefs(); render(); if (main) main.scrollTop = 0; }

    function body(lists) {
      if (prefs.tab === 'starred') {
        var st = C.starredView(S());
        if (!st.length) return empty();
        return st.map(function (t) { return group(t, [], { flat: true }); });
      }
      var list = prefs.tab && listOf(prefs.tab);
      if (!list) return [];
      var v = C.listView(S(), list), out = [];
      if (!v.open.length && !v.done.length) out.push(empty());
      var movable = list.sort === 'my', heading = null;
      v.open.forEach(function (g) {
        if (g.group && g.group.label !== heading) {
          heading = g.group.label;
          out.push(h('div', { class: 'm-group-head' + (g.group.overdue ? ' overdue' : '') }, heading));
        }
        // A heading other than "Overdue" already names the date, so the chip would repeat it.
        out.push(group(g.task, g.subs, { movable: movable, said: g.group && !g.group.overdue ? g.task.deadline : null }));
      });
      if (v.done.length) {
        var open = !!prefs.done[list.id];
        out.push(h('button', { class: 'm-done-head', 'data-act': 'Completed', onclick: function () { prefs.done[list.id] = !open; savePrefs(); render(); } },
          h('span', { class: 'm-done-title' }, 'Completed (' + v.done.length + ')'), icon(open ? 'down' : 'right')));
        if (open) v.done.forEach(function (t) { out.push(h('div', { class: 'm-group' }, row(t, { done: true, sub: !!t.parentId }))); });
      }
      return out;
    }
    function empty() { return h('div', { class: 'm-empty' }, 'No tasks yet'); }

    function group(t, subs, o) {
      var g = h('div', { class: 'm-group', 'data-id': t.id }, row(t, { movable: o.movable, flat: o.flat, said: o.said }));
      subs.forEach(function (s) { g.appendChild(row(s, { sub: true, said: o.said })); });
      return g;
    }

    function row(t, o) {
      var inner = h('div', { class: 'm-row-in' },
        h('button', { class: 'm-check' + (o.done ? ' on' : ''), 'aria-label': o.done ? 'Mark incomplete' : 'Mark completed', 'data-act': 'complete', onclick: function (e) {
          e.stopPropagation(); o.done ? uncomplete(t) : complete(t, el);
        } }, h('span', { class: 'm-circle' }, icon('check'))),
        h('div', { class: 'm-row-body' },
          h('div', { class: 'ttitle m-title' }, t.title),
          t.details ? h('div', { class: 'm-details' }, t.details) : null,
          o.flat && listOf(t.listId) ? h('div', { class: 'm-details' }, listOf(t.listId).title) : null,
          rowChips(t, o)),
        o.done ? null : h('button', { class: 'm-star' + (t.starred ? ' on' : ''), 'aria-label': t.starred ? 'Remove star' : 'Add star', 'data-act': 'star', onclick: function (e) {
          e.stopPropagation(); store.dispatch('task.update', { id: t.id, fields: { starred: !t.starred } });
        } }, icon(t.starred ? 'star' : 'starO')));
      var el = h('div', { class: 'm-row trow' + (o.done ? ' done' : ' open') + (o.sub ? ' sub' : ''), 'data-id': t.id,
        onclick: function (e) { if (!el._noclick && !e.target.closest('.clip-pill')) openDetail(t.id); } },
        h('div', { class: 'm-swipe m-swipe-l' }, icon('check')), h('div', { class: 'm-swipe m-swipe-r' }, icon('del')), inner);
      gesture(el, inner, t, o);
      return el;
    }

    function rowChips(t, o) {
      var chips = [
        t.dueDate ? h('span', { class: 'm-chip' + (C.overdue(t) ? ' overdue' : ''), 'data-act': 'Date' }, icon('event'), C.dateLabel(t.dueDate, t.dueTime), t.repeat ? icon('repeat') : null) : null,
        t.deadline && t.deadline !== o.said ? h('span', { class: 'm-chip' + (C.deadlineGroup(t.deadline).overdue ? ' overdue' : ''), 'data-act': 'Deadline' }, icon('target'), C.deadlineLabel(t.deadline)) : null,
        t.attachments.length ? U.clipPill(store, t) : null].filter(Boolean);
      return chips.length ? h('div', { class: 'm-chips' }, chips) : null;
    }

    // ---------------- gestures: swipe, long-press drag ----------------
    function gesture(el, inner, t, o) {
      var st = null;
      el.addEventListener('pointerdown', function (e) {
        if (e.button !== 0 || e.target.closest('.m-check,.m-star,.clip-pill')) return;
        st = { x: e.clientX, y: e.clientY, mode: null, dx: 0 };
        if (o.movable) st.timer = setTimeout(function () { if (st && !st.mode) { st.mode = 'drag'; startDrag(el, e.pointerId, st); } }, LONG_MS);
      });
      el.addEventListener('pointermove', function (e) {
        if (!st) return;
        var dx = e.clientX - st.x, dy = e.clientY - st.y;
        if (st.mode === 'drag') { dragMove(el, st, dy); return; }
        if (!st.mode) {
          if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5) { st.mode = 'swipe'; clearTimeout(st.timer); try { el.setPointerCapture(e.pointerId); } catch (x) { /* capture is best effort */ } }
          else if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(st.timer);
        }
        if (st.mode === 'swipe') {
          st.dx = dx; inner.style.transform = 'translateX(' + dx + 'px)'; inner.style.transition = 'none';
          el.classList.toggle('swipe-l', dx > 0); el.classList.toggle('swipe-r', dx < 0);
        }
      });
      function end(e, cancelled) {
        if (!st) return;
        var s = st; st = null; clearTimeout(s.timer);
        if (s.mode === 'drag') { dragEnd(el, t, cancelled); el._noclick = true; setTimeout(function () { el._noclick = false; }, 100); return; }
        if (s.mode !== 'swipe') return;
        el._noclick = true; setTimeout(function () { el._noclick = false; }, 100);
        inner.style.transition = 'transform .15s';
        if (!cancelled && Math.abs(s.dx) >= SWIPE_MIN) {
          inner.style.transform = 'translateX(' + (s.dx > 0 ? '100%' : '-100%') + ')';
          if (s.dx > 0) { o.done ? uncomplete(t) : complete(t, el); } else del(t);
        } else { inner.style.transform = ''; el.classList.remove('swipe-l', 'swipe-r'); }
      }
      el.addEventListener('pointerup', function (e) { end(e, false); });
      el.addEventListener('pointercancel', function (e) { end(e, true); });
    }
    document.addEventListener('touchmove', function (e) { if (ui.dragging) e.preventDefault(); }, { passive: false });

    function startDrag(el, pid, st) {
      var g = el.closest('.m-group');
      ui.dragging = true;
      try { el.setPointerCapture(pid); } catch (x) { /* capture is best effort */ }
      st.group = g;
      g.classList.add('dragging');
      if (navigator.vibrate) navigator.vibrate(10);
    }
    // The lifted group follows the finger; the drop position is decided from the geometry on release.
    function dragMove(el, st, dy) { st.group.style.transform = 'translateY(' + dy + 'px)'; }
    function dragEnd(el, t, cancelled) {
      var g = el.closest('.m-group');
      ui.dragging = false;
      var others = Array.prototype.slice.call(main.querySelectorAll('.m-group[data-id]')).filter(function (x) { return x !== g; });
      var r = g.getBoundingClientRect(), mid = r.top + r.height / 2, n = 0;
      others.forEach(function (x) { var q = x.getBoundingClientRect(); if (q.top + q.height / 2 < mid) n++; });
      g.classList.remove('dragging'); g.style.transform = '';
      if (cancelled) return;
      var afterId = n === 0 ? null : others[n - 1].dataset.id;
      var cur = others.indexOf(others.filter(function (x) { return x.compareDocumentPosition(g) & 4; }).pop());
      var curAfter = cur < 0 ? null : others[cur].dataset.id;
      if (afterId !== curAfter) store.dispatch('task.reorder', { id: t.id, afterId: afterId });
    }

    // ---------------- actions ----------------
    function complete(t, rowEl) {
      if (rowEl) { rowEl.classList.add('completing'); ui.holdUntil = Date.now() + HOLD_MS; }
      var op = store.dispatch('task.complete', { id: t.id, nextId: t.repeat ? C.uuid() : undefined });
      U.snack('Task completed', 'Undo', function () { ui.holdUntil = 0; store.dispatch('task.uncomplete', { id: t.id }); });
      return op;
    }
    function uncomplete(t) { store.dispatch('task.uncomplete', { id: t.id }); }
    function del(t) {
      store.dispatch('task.delete', { id: t.id });
      U.snack('Task deleted', 'Undo', function () { store.dispatch('task.restore', { id: t.id }); });
    }
    function createTask() {
      var lists = C.liveLists(S());
      if (!lists.length) return;
      var starred = prefs.tab === 'starred';
      openAdd(starred ? lists[0].id : prefs.tab, null, starred);
    }

    // ---------------- list menus ----------------
    function listOptions(l) {
      var lists = C.liveLists(S());
      actionSheet([
        { label: 'Sort by', onClick: function () { sortSheet(l); } },
        { label: 'Rename list', onClick: function () { nameSheet('Rename list', l.title, function (v) { if (v !== l.title) store.dispatch('list.update', { id: l.id, fields: { title: v } }); }); } },
        { label: 'Delete list', danger: true, disabled: lists.length < 2, onClick: function () { deleteListDialog(l); } },
        { label: 'Delete all completed tasks', danger: true, onClick: function () { clearCompletedDialog(l); } },
        { label: 'Clean up old tasks', disabled: !C.staleTasks(S(), l.id).roots.length, onClick: function () { U.cleanUp(store, l.id); } }]);
    }
    function sortSheet(l) {
      actionSheet(Object.keys(SORT_LABELS).map(function (k) {
        return { label: SORT_LABELS[k], checked: (l.sort || 'my') === k, onClick: function () { store.dispatch('list.update', { id: l.id, fields: { sort: k } }); } };
      }));
    }
    function nameSheet(title, initial, onDone) {
      var input = h('input', { class: 'm-input', 'data-f': 'list-title', placeholder: 'Enter name', 'aria-label': 'List title', value: initial || '', enterkeyhint: 'done', onkeydown: function (e) { if (e.key === 'Enter') save(); } });
      var l = sheet('m-name', [h('div', { class: 'm-sheet-title' }, title), input,
        h('div', { class: 'm-sheet-actions' }, h('button', { class: 'btn', 'data-act': 'Cancel', onclick: function () { l.close(); } }, 'Cancel'),
          h('button', { class: 'btn primary', 'data-act': 'Done', onclick: save }, 'Done'))]);
      function save() { var v = input.value.trim(); if (!v) return; l.close(); onDone(v); }
      input.focus();
    }
    function newListSheet() {
      nameSheet('New list', '', function (v) {
        var id = C.uuid();
        store.dispatch('list.create', { id: id, title: v });
        prefs.tab = id; savePrefs(); render();
      });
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

    // ---------------- add-task bottom sheet ----------------
    function openAdd(listId, parentId, starred) {
      var a = ui.draft && ui.draft.listId === listId && ui.draft.parentId === parentId ? ui.draft
        : { listId: listId, parentId: parentId, title: '', details: '', date: null, time: null, repeat: null, starred: !!starred, showDetails: false };
      ui.draft = a;
      var title = h('input', { class: 'm-input m-add-title', 'data-f': 'ed-title', placeholder: parentId ? 'New subtask' : 'New task', 'aria-label': 'Title', value: a.title, enterkeyhint: 'done',
        oninput: function (e) { a.title = e.target.value; refresh(); }, onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); save(true); } } });
      var det = h('input', { class: 'm-input m-add-details', 'data-f': 'ed-details', placeholder: 'Add details', 'aria-label': 'Details', value: a.details,
        oninput: function (e) { a.details = e.target.value; }, onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); save(true); } } });
      var detBtn = h('button', { class: 'icon-btn', 'data-act': 'Add details', 'aria-label': 'Add details', onclick: function () { a.showDetails = !a.showDetails; refresh(); if (a.showDetails) det.focus(); else title.focus(); } }, icon('notes'));
      var dateBtn = h('button', { class: 'm-chip m-add-date', 'data-act': 'Date/time', onclick: function () {
        openDateScreen({ date: a.date, time: a.time, repeat: a.repeat }, function (r) { a.date = r.date; a.time = r.time; a.repeat = r.repeat; refresh(); });
      } });
      var starBtn = h('button', { class: 'icon-btn m-add-star', 'data-act': 'star', onclick: function () { a.starred = !a.starred; refresh(); } });
      var saveBtn = h('button', { class: 'm-save', 'data-act': 'Save', onclick: function () { save(false); } }, 'Save');
      function refresh() {
        det.style.display = a.showDetails ? '' : 'none';
        detBtn.classList.toggle('on', a.showDetails || !!a.details);
        // replaceChildren prints a null argument as the text "null", so the repeat icon is filtered out, not passed as null.
        dateBtn.replaceChildren(...[icon('event'), a.date ? C.dateLabel(a.date, a.time) : 'Date/time', a.repeat && icon('repeat')].filter(Boolean));
        dateBtn.classList.toggle('set', !!a.date);
        starBtn.replaceChildren(icon(a.starred ? 'star' : 'starO'));
        starBtn.classList.toggle('on', a.starred); starBtn.setAttribute('aria-label', a.starred ? 'Remove star' : 'Add star');
        saveBtn.classList.toggle('off', !a.title.trim());
      }
      var l = sheet('m-add', [title, det, h('div', { class: 'm-add-row' }, detBtn, dateBtn, starBtn, h('span', { class: 'grow' }), saveBtn)]);
      refresh();
      title.focus();
      function save(keepOpen) {
        if (!a.title.trim()) return;
        store.dispatch('task.create', { id: C.uuid(), listId: a.listId, parentId: a.parentId || undefined, title: a.title.trim(), details: a.details.trim() || undefined,
          dueDate: a.date || undefined, dueTime: a.time || undefined, repeat: a.repeat || undefined, starred: a.starred || undefined, afterId: a.parentId ? undefined : null });
        ui.draft = null;
        if (keepOpen) { a.title = ''; a.details = ''; a.date = null; a.time = null; a.repeat = null; a.showDetails = false; ui.draft = a; title.value = ''; det.value = ''; refresh(); title.focus(); }
        else l.close();
      }
    }

    // ---------------- date / time / repeat screens ----------------
    function openDateScreen(init, onDone) {
      var st = { date: init.date, time: init.time, repeat: init.repeat };
      var vd = C.parseDate(st.date || C.today()), vy = vd.getFullYear(), vm = vd.getMonth();
      var content = h('div', { class: 'm-date-body' });
      var l = screen('m-date', bar(h('button', { class: 'icon-btn', 'data-act': 'Close', 'aria-label': 'Close', onclick: function () { l.close(); } }, icon('close')), 'Date/time',
        h('span', { class: 'm-bar-right' },
          h('button', { class: 'btn', 'data-act': 'Clear', onclick: function () { l.close(); onDone({ date: null, time: null, repeat: null }); } }, 'Clear'),
          h('button', { class: 'btn primary', 'data-act': 'Done', onclick: function () {
            l.close();
            if (!st.date && (st.time || st.repeat)) st.date = C.today();
            onDone(st.date ? { date: st.date, time: st.time, repeat: st.repeat } : { date: null, time: null, repeat: null });
          } }, 'Done'))), content);
      function draw() {
        content.replaceChildren();
        var grid = h('div', { class: 'm-cal' });
        C.DAY.forEach(function (d) { grid.appendChild(h('div', { class: 'm-dow' }, d[0])); });
        var first = new Date(vy, vm, 1), start = new Date(vy, vm, 1 - first.getDay());
        for (var i = 0; i < 42; i++) {
          var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), s = C.ymd(d);
          grid.appendChild(h('button', { class: 'm-day' + (d.getMonth() !== vm ? ' other' : '') + (s === C.today() ? ' today' : '') + (s === st.date ? ' sel' : ''), 'data-date': s,
            onclick: (function (s) { return function () { st.date = s; draw(); }; })(s) }, h('span', null, String(d.getDate()))));
        }
        content.appendChild(h('div', { class: 'm-cal-head' }, h('span', { class: 'm-cal-title' }, C.MON[vm] + ' ' + vy),
          h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: function () { vm--; if (vm < 0) { vm = 11; vy--; } draw(); } }, icon('left')),
          h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: function () { vm++; if (vm > 11) { vm = 0; vy++; } draw(); } }, icon('right'))));
        content.appendChild(grid);
        content.appendChild(h('div', { class: 'm-rows' },
          h('div', { class: 'm-opt', 'data-row': 'time', onclick: function () { timeSheet(st.time, function (t) { st.time = t; if (!st.date) st.date = C.today(); draw(); }); } },
            icon('clock'), h('span', { class: 'm-opt-text' }, st.time ? C.timeLabel(st.time) : 'Set time'),
            st.time ? h('button', { class: 'icon-btn sm', 'aria-label': 'Clear time', onclick: function (e) { e.stopPropagation(); st.time = null; draw(); } }, icon('close')) : null),
          h('div', { class: 'm-opt', 'data-row': 'repeat', onclick: function () {
            openRepeatScreen(st.repeat, function (r) { st.repeat = r; if (r && !st.date) st.date = C.today(); draw(); });
          } }, icon('repeat'), h('span', { class: 'm-opt-text' }, st.repeat ? C.repeatLabel(st.repeat) : 'Does not repeat'))));
      }
      draw();
      return l;
    }
    function timeSheet(cur, onPick) {
      var items = [];
      for (var m = 0; m < 24 * 60; m += 15) items.push(('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2));
      var l = sheet('m-actions m-times', items.map(function (t) {
        return h('button', { class: 'm-action' + (t === cur ? ' sel' : ''), 'data-time': t, onclick: function () { l.close(); onPick(t); } }, h('span', { class: 'm-action-check' }, t === cur ? icon('check') : null), h('span', null, C.timeLabel(t)));
      }));
      var sel = l.el.querySelector('.sel');
      var box = l.el.querySelector('.m-sheet');
      box.scrollTop = sel ? sel.offsetTop - box.clientHeight / 2 : 9 * 4 * 48 - 100;
    }

    function openRepeatScreen(rule, onDone) {
      var r = rule ? JSON.parse(JSON.stringify(rule)) : null;
      var st = { freq: r ? r.freq : 'none', interval: r ? r.interval : 1, byDay: r && r.byDay ? r.byDay.slice() : [], end: r ? r.end : { type: 'never' } };
      var content = h('div', { class: 'm-rep-body' });
      var l = screen('m-repeat', bar(h('button', { class: 'icon-btn', 'data-act': 'Back', 'aria-label': 'Back', onclick: function () { l.close(); } }, icon('left')), 'Repeat',
        h('span', { class: 'm-bar-right' }, h('button', { class: 'btn primary', 'data-act': 'Done', onclick: function () {
          l.close();
          if (st.freq === 'none') { onDone(null); return; }
          var out = { freq: st.freq, interval: st.interval, end: st.end };
          if (st.freq === 'weekly' && st.byDay.length) out.byDay = st.byDay.slice().sort();
          onDone(out);
        } }, 'Done'))), content);
      var FREQ = [['none', 'Does not repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']];
      function stepper(label, val, onChange, unit) {
        return h('div', { class: 'm-opt m-step', 'data-row': label },
          h('span', { class: 'm-opt-text' }, label),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Decrease', onclick: function () { onChange(Math.max(1, val - 1)); } }, h('span', { class: 'm-pm' }, '−')),
          h('span', { class: 'm-step-val' }, val + (unit ? ' ' + unit + (val === 1 ? '' : 's') : '')),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Increase', onclick: function () { onChange(val + 1); } }, h('span', { class: 'm-pm' }, '+')));
      }
      function draw() {
        content.replaceChildren();
        FREQ.forEach(function (f) {
          content.appendChild(h('div', { class: 'm-opt', 'data-freq': f[0], onclick: function () { st.freq = f[0]; draw(); } }, h('span', { class: 'm-opt-text' }, f[1]), st.freq === f[0] ? icon('check') : null));
        });
        if (st.freq === 'none') return;
        var unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[st.freq];
        content.appendChild(h('div', { class: 'm-rep-sec' }));
        content.appendChild(stepper('Repeat every', st.interval, function (v) { st.interval = C.clampInterval(v); draw(); }, unit));
        if (st.freq === 'weekly') {
          content.appendChild(h('div', { class: 'm-days' }, C.DAY.map(function (d, i) {
            return h('button', { class: 'm-dayc' + (st.byDay.indexOf(i) >= 0 ? ' on' : ''), 'aria-label': d, 'data-day': i, onclick: function () {
              var k = st.byDay.indexOf(i); if (k >= 0) st.byDay.splice(k, 1); else st.byDay.push(i); draw();
            } }, d[0]);
          })));
        }
        content.appendChild(h('div', { class: 'm-rep-sec' }, 'Ends'));
        content.appendChild(h('div', { class: 'm-opt', 'data-end': 'never', onclick: function () { st.end = { type: 'never' }; draw(); } }, h('span', { class: 'm-opt-text' }, 'Never'), st.end.type === 'never' ? icon('check') : null));
        content.appendChild(h('div', { class: 'm-opt', 'data-end': 'date' }, h('span', { class: 'm-opt-text' }, 'On'),
          h('input', { class: 'm-input m-end-date', type: 'date', 'aria-label': 'End date', value: st.end.type === 'date' ? st.end.date : C.addDays(C.today(), 30),
            onfocus: function () { st.end = { type: 'date', date: this.value }; }, oninput: function (e) { st.end = { type: 'date', date: e.target.value }; } }),
          st.end.type === 'date' ? icon('check') : null));
        var cnt = st.end.type === 'count' ? st.end.count : 5;
        var cs = stepper('After', cnt, function (v) { st.end = { type: 'count', count: v }; draw(); }, 'time');
        cs.dataset.end = 'count';
        content.appendChild(cs);
      }
      draw();
      return l;
    }

    // ---------------- task detail screen ----------------
    function openDetail(id) {
      var t0 = task(id); if (!t0) return;
      var histOpen = false, lastSig = null;
      var done = h('button', { class: 'm-d-complete', 'data-act': 'complete', onclick: function () {
        var t = task(id);
        if (t.completed) { uncomplete(t); return; }
        l.close(); complete(t);
      } });
      var top = h('div', { class: 'm-d-top' }), mid = h('div', { class: 'm-d-mid' }), hist = h('div', { class: 'm-d-hist' });
      var title = h('input', { class: 'm-d-title', 'data-f': 'title', placeholder: 'Title', 'aria-label': 'Title', value: t0.title, onblur: commit,
        onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } } });
      var det = h('textarea', { class: 'm-d-details', 'data-f': 'details', placeholder: 'Add details', 'aria-label': 'Details', rows: '1', onblur: commit, oninput: grow });
      det.value = t0.details || '';
      function grow() { det.style.height = 'auto'; det.style.height = det.scrollHeight + 'px'; }
      var starBtn = h('button', { class: 'icon-btn m-d-star', 'data-act': 'star', onclick: function () { var t = task(id); store.dispatch('task.update', { id: id, fields: { starred: !t.starred } }); } });
      var addSub = h('div', { class: 'm-d-sub add' }, icon('sub'), h('input', { class: 'm-d-sub-input', 'data-f': 'subtask', placeholder: 'Add subtasks', 'aria-label': 'Add subtasks', enterkeyhint: 'done', onkeydown: function (e) {
        if (e.key !== 'Enter') return;
        if (!e.target.value.trim()) e.target.blur();
        else { var t = task(id); store.dispatch('task.create', { id: C.uuid(), listId: t.listId, parentId: id, title: e.target.value.trim() }); e.target.value = ''; reveal(); }
      } }));
      var l = screen('m-detail', bar(h('button', { class: 'icon-btn', 'data-act': 'Back', 'aria-label': 'Back', onclick: function () { l.close(); } }, icon('left')), '',
        h('span', { class: 'm-bar-right' }, starBtn, h('button', { class: 'icon-btn', 'data-act': 'Delete', 'aria-label': 'Delete', onclick: function () { l.close(); var t = task(id); if (t) del(t); } }, icon('del')))),
        [h('div', { class: 'm-detail-body' }, top, h('div', { class: 'm-d-row' }, icon('sub', 'hidden'), title), h('div', { class: 'm-d-row' }, icon('notes'), det), mid, addSub, hist), h('div', { class: 'm-d-foot' }, done)],
        function () { commit(); var i = detailSubs.indexOf(sub); if (i >= 0) detailSubs.splice(i, 1); });
      function commit() {
        var t = task(id); if (!t || t.deleted) return;
        var f = {};
        var tv = title.value.trim();
        if (tv && tv !== t.title) f.title = tv; else if (!tv) title.value = t.title;
        if (det.value !== (t.details || '')) f.details = det.value;
        if (Object.keys(f).length) store.dispatch('task.update', { id: id, fields: f });
      }
      function drawDyn() {
        var t = task(id);
        if (!t || t.deleted || !C.listLive(S(), t.listId)) { l.close(); return; }
        // Rebuilding the rows under a finger loses the tap: a title blur commits, the store notifies, and the
        // Date/time row the user is pressing would be replaced before its click fires. Redraw only when something
        // those rows show has changed.
        var sig = JSON.stringify([t.completed, t.starred, t.dueDate, t.dueTime, t.repeat, t.deadline, t.attachments.map(function (a) { return [a.id, store.uploadState(a.id)]; }), t.listId, t.parentId, C.children(S(), id).map(function (s) { return [s.id, s.title, s.completed]; }),
          S().lists[t.listId].title, C.overdue(t), histOpen]);
        if (sig === lastSig) return;
        lastSig = sig;
        done.textContent = t.completed ? 'Mark uncompleted' : 'Mark completed';
        starBtn.replaceChildren(icon(t.starred ? 'star' : 'starO'));
        starBtn.classList.toggle('on', t.starred); starBtn.setAttribute('aria-label', t.starred ? 'Remove star' : 'Add star');
        var lists = C.liveLists(S());
        top.replaceChildren(t.parentId ? h('div', { class: 'm-d-parent' }, (task(t.parentId) || {}).title || '') :
          h('button', { class: 'm-d-list', 'data-act': 'List', onclick: function () {
            actionSheet(lists.map(function (x) { return { label: x.title, checked: x.id === t.listId, onClick: function () { if (x.id !== t.listId) store.dispatch('task.move', { id: id, listId: x.id }); } }; }));
          } }, listOf(t.listId).title, icon('down')));
        var subs = C.children(S(), id);
        mid.replaceChildren.apply(mid, [
          h('div', { class: 'm-d-row m-d-date', 'data-act': 'Date/time', onclick: function () {
            var c = task(id);
            openDateScreen({ date: c.dueDate, time: c.dueTime, repeat: c.repeat }, function (r) { store.dispatch('task.update', { id: id, fields: { dueDate: r.date, dueTime: r.time, repeat: r.repeat } }); });
          } }, icon('event'),
            t.dueDate ? h('span', { class: 'm-chip' + (C.overdue(t) ? ' overdue' : ''), 'data-act': 'Date' }, C.dateLabel(t.dueDate, t.dueTime), t.repeat ? icon('repeat') : null) : h('span', { class: 'm-d-ph' }, 'Add date/time'),
            t.dueDate ? h('button', { class: 'icon-btn sm', 'aria-label': 'Clear date', 'data-act': 'Clear date', onclick: function (e) { e.stopPropagation(); store.dispatch('task.update', { id: id, fields: { dueDate: null } }); } }, icon('close')) : null),
          t.repeat ? h('div', { class: 'm-d-row m-d-rep' }, icon('repeat'), h('span', null, C.repeatLabel(t.repeat))) : null,
          h('div', { class: 'm-d-row m-d-date m-d-deadline', 'data-act': t.deadline ? null : 'Deadline', onclick: t.deadline ? null : function () { pickDeadline(id); } }, icon('target'),
            t.deadline ? U.deadlineChip(t.deadline, function () { pickDeadline(id); }, function () { setDeadline(id, null); }) : h('span', { class: 'm-d-ph' }, 'Add deadline')),
          h('div', { class: 'm-d-row m-d-date m-d-att' }, icon('clip'),
            h('div', { class: 'm-d-files' },
              t.attachments.map(function (a) { return U.attachmentChip(store, id, a); }),
              t.attachments.length ? h('button', { class: 'icon-btn sm', 'data-act': 'Add attachment', 'aria-label': 'Add attachment', title: 'Add attachment', onclick: function () { U.pickFiles(store, id); } }, icon('add'))
                : h('button', { class: 'm-d-ph m-d-addfile', 'data-act': 'Add attachment', onclick: function () { U.pickFiles(store, id); } }, 'Add attachment')))
        ].filter(Boolean).concat(
          subs.map(function (s) {
            return h('div', { class: 'm-d-sub' + (s.completed ? ' done' : ''), 'data-id': s.id },
              h('button', { class: 'm-check' + (s.completed ? ' on' : ''), 'aria-label': s.completed ? 'Mark incomplete' : 'Mark completed', onclick: function () { store.dispatch(s.completed ? 'task.uncomplete' : 'task.complete', { id: s.id }); } }, h('span', { class: 'm-circle' }, icon('check'))),
              h('span', { class: 'm-d-sub-title', onclick: function () { l.close(); openDetail(s.id); } }, s.title),
              h('button', { class: 'icon-btn sm', 'aria-label': 'Delete subtask', onclick: function () { store.dispatch('task.delete', { id: s.id }); } }, icon('close')));
          })));
        addSub.style.display = t.parentId ? 'none' : '';
        hist.replaceChildren(h('button', { class: 'm-d-histbtn', 'data-act': 'History', onclick: function () { histOpen = true; commit(); showHistory(); } }, 'History'), h('div', { class: 'm-d-histbox' }));
        if (histOpen) showHistory();
      }
      function showHistory() {
        var box = hist.querySelector('.m-d-histbox');
        box.textContent = 'Loading';
        store.history('task', id).then(function (rows) {
          box.replaceChildren();
          if (!rows.length) box.appendChild(h('div', { class: 'hist-empty' }, 'No changes'));
          rows.slice().reverse().forEach(function (c) { box.appendChild(h('div', { class: 'hist-row', 'data-field': c.field }, h('span', { class: 'hist-when' }, new Date(c.ts).toLocaleString()), h('span', { class: 'hist-what' }, histText(c)))); });
        }).catch(function (err) { box.replaceChildren(h('div', { class: 'hist-err' }, 'Could not load history: ' + err.message)); });
      }
      function sub() { if (layers.indexOf(l) >= 0) drawDyn(); }
      detailSubs.push(sub);
      drawDyn();
      grow();
    }
    function setDeadline(id, d) { store.dispatch('task.update', { id: id, fields: { deadline: d } }); }
    function pickDeadline(id) { U.deadlinePicker(task(id).deadline, function (d) { setDeadline(id, d); }); }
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
    store.subscribe(function () {
      render();
      detailSubs.slice().forEach(function (f) { f(); });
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
    // Native shell / widget navigation: a list switches to its tab, a task switches to its list and opens its detail screen.
    // A target this device hasn't synced yet is waited for (U.openTarget).
    function openTarget(target) {
      U.openTarget(store, target, function () {
        if (target.kind === 'list') { selectTab(target.id); return; }
        var t = task(target.id);
        selectTab(t.listId); openDetail(t.id);
      });
    }
    return { render: render, prefs: prefs, open: openTarget };
  }

  root.TasksLayouts.mobile = { mount: mount };
})(window);
