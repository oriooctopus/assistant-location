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

  // Another open tab still holds the previous database version, so the upgrade waits for it: say so instead of staying blank.
  var blocked = null;
  var store = root.TasksData.create({ baseUrl: cfg.baseUrl, token: cfg.token, dbName: root.TASKS_DB_NAME, onBlocked: function () {
    blocked = document.createElement('div'); blocked.className = 'boot-offline'; blocked.textContent = 'Close other Tasks tabs';
    document.getElementById('app').appendChild(blocked);
  } });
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
    if (blocked) blocked.remove();
    // A fresh browser has nothing cached: show a spinner (not an empty shell that looks like zero lists) until the first sync answers,
    // and only "Offline" + Retry (not the shell) while that first sync is failing.
    var has = function () { return Object.keys(store.state().lists).length > 0 || store.status().synced; };
    if (has()) { mount(); store.start(); return; }
    var app = document.getElementById('app');
    var spin = document.createElement('div'); spin.className = 'boot-spin'; spin.setAttribute('role', 'progressbar'); spin.setAttribute('aria-label', 'Loading');
    var off = document.createElement('div'); off.className = 'boot-offline';
    var offText = document.createElement('span'); offText.textContent = 'Offline';
    var retry = document.createElement('button'); retry.className = 'retry'; retry.setAttribute('data-act', 'Retry'); retry.textContent = 'Retry';
    retry.onclick = function () { store.sync(); };
    off.append(offText, retry);
    app.appendChild(spin);
    store.subscribe(function () {
      if (root.TasksApp) return;
      if (has()) { spin.remove(); off.remove(); mount(); return; }
      if (store.status().error) { spin.remove(); if (!off.parentNode) app.appendChild(off); }
    });
    store.start();
  }, function (e) {
    if (e.name !== 'VersionError') throw e;
    // This cached app is older than the database a newer one wrote: reloading picks up the newer app.
    var off = document.createElement('div'); off.className = 'boot-offline';
    var reload = document.createElement('button'); reload.className = 'retry'; reload.setAttribute('data-act', 'Reload'); reload.textContent = 'Reload';
    reload.onclick = function () { reload.textContent = 'Reloading'; location.reload(); };
    off.appendChild(reload);
    document.getElementById('app').appendChild(off);
  });

  if ('serviceWorker' in navigator && !root.TASKS_NO_SW) navigator.serviceWorker.register('sw.js');
})(window);
