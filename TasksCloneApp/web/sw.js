// Caches the app shell so the page opens with the server unreachable. Network first (the
// server injects the token into index.html), cache as the offline answer. /api/ is never cached.
var CACHE = 'tasks-shell-v15';
var SHELL = ['./', 'index.html', 'tasks.css', 'tasks-core.js', 'tasks-data.js', 'tasks-components.js', 'tasks-desktop.js', 'tasks-mobile.js', 'tasks-mobile.css', 'tasks-desktop.css', 'tasks-app.js', 'favicon.svg', 'apple-touch-icon.png', 'fonts/GoogleSans-var.woff2', 'fonts/GoogleSansFlex-var.woff2'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.indexOf('/api/') >= 0 || u.pathname.slice(-7) === '/health') return;
  e.respondWith(fetch(r).then(function (res) {
    if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(r, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(r, { ignoreSearch: true }).then(function (m) { return m || (r.mode === 'navigate' ? caches.match('./') : Response.error()); });
  }));
});
