// Boot: open the store, pick a layout, register the service worker.
// Layout is chosen by the shell flag (window.TASKS_SHELL, set by the iOS shell) or viewport
// width. Only the desktop layout exists so far; the phone layout registers as TasksLayouts.mobile.
(function (root) {
  'use strict';
  var cfg = root.TASKS_CONFIG;
  if (!cfg) throw new Error('TASKS_CONFIG missing: the page must be served by the tasks server');

  function pickLayout() {
    var wantMobile = !!root.TASKS_SHELL || root.innerWidth < 800;
    return wantMobile && root.TasksLayouts.mobile ? root.TasksLayouts.mobile : root.TasksLayouts.desktop;
  }

  var store = root.TasksData.create({ baseUrl: cfg.baseUrl, token: cfg.token, dbName: root.TASKS_DB_NAME });
  root.TasksStore = store;
  // The native shell (widget taps) calls this possibly before the store is ready: the last target waits and is applied once mounted.
  var pendingOpen = null;
  root.__tasksOpen = function (target) {
    if (root.TasksApp) root.TasksApp.open(target); else pendingOpen = target;
  };
  function mount() {
    root.TasksApp = pickLayout().mount(document.getElementById('app'), store);
    if (pendingOpen) { var t = pendingOpen; pendingOpen = null; root.TasksApp.open(t); }
    document.documentElement.dataset.ready = '1';
  }
  store.ready().then(function () {
    // A fresh browser has nothing cached: show a spinner (not an empty shell that looks like zero lists) until the first sync answers.
    var has = function () { return Object.keys(store.state().lists).length > 0 || store.status().synced || store.status().error; };
    if (has()) { mount(); store.start(); return; }
    var spin = document.createElement('div'); spin.className = 'boot-spin'; spin.setAttribute('role', 'progressbar'); spin.setAttribute('aria-label', 'Loading');
    document.getElementById('app').appendChild(spin);
    store.subscribe(function () { if (!root.TasksApp && has()) { spin.remove(); mount(); } });
    store.start();
  });

  if ('serviceWorker' in navigator && !root.TASKS_NO_SW) navigator.serviceWorker.register('sw.js');
})(window);
