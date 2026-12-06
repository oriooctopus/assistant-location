// Injected by TasksCloneViewController at document end, on top of the bundled web UI (web/). It is the
// only code that talks to the native shell, so web/ stays a plain web app. It does two jobs:
//   1. widget snapshot: after the store is ready, posts the open tasks to native on every store change
//      (debounced) so the home-screen widget shows what the page shows, including edits not yet synced.
//   2. outbox handoff: when the page goes to the background, posts the page's queued ops (read from the
//      same IndexedDB outbox the page keeps) so native can keep sending them while the app is suspended.
//      The server stores every opId, so an op sent by both the page and native is applied once.
// Uses only the public web API: window.TasksStore.{state,subscribe} and the IndexedDB schema in
// web/tasks-data.js ('outbox' store, keyPath q).
(function (root) {
  'use strict';
  var post = function (method, params) { root.webkit.messageHandlers.tasksShell.postMessage({ method: method, params: params }); };
  var store = root.TasksStore;
  if (!store) throw new Error('tasks-shell: window.TasksStore missing (web/tasks-app.js did not run)');

  var last = '', timer = null;
  function snapshot() {
    var S = store.state();
    var lists = Object.keys(S.lists).map(function (k) { return S.lists[k]; }).filter(function (l) { return !l.deleted; });
    // Before the first sync of a fresh install the view is empty: keep the widget's previous snapshot.
    if (!lists.length) return;
    var live = {};
    lists.forEach(function (l) { live[l.id] = true; });
    var tasks = Object.keys(S.tasks).map(function (k) { return S.tasks[k]; })
      .filter(function (t) { return !t.deleted && !t.completed && !t.parentId && live[t.listId]; })
      .map(function (t) { return { id: t.id, listId: t.listId, title: t.title, dueDate: t.dueDate, starred: !!t.starred, position: t.position }; });
    var body = JSON.stringify({
      lists: lists.map(function (l) { return { id: l.id, title: l.title, position: l.position }; }),
      tasks: tasks
    });
    if (body === last) return;
    last = body;
    post('snapshot', JSON.parse(body));
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(snapshot, 400); }

  function start() { store.subscribe(schedule); snapshot(); }
  // tasks-app.js sets data-ready once the store has loaded and the layout is mounted.
  if (document.documentElement.dataset.ready === '1') start();
  else new MutationObserver(function (_, obs) {
    if (document.documentElement.dataset.ready === '1') { obs.disconnect(); start(); }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-ready'] });

  function handoff() {
    var req = indexedDB.open(root.TASKS_DB_NAME || 'tasks-clone');
    req.onerror = function () { throw req.error; };
    req.onsuccess = function () {
      var get = req.result.transaction('outbox', 'readonly').objectStore('outbox').getAll();
      get.onsuccess = function () {
        req.result.close();
        var ops = get.result.sort(function (a, b) { return a.q - b.q; }).map(function (o) { var c = Object.assign({}, o); delete c.q; return c; });
        if (ops.length) post('handoff', { ops: ops });
      };
    };
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') handoff(); });
  root.addEventListener('pagehide', handoff);
})(window);
