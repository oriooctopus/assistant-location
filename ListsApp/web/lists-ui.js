// Lists UI: screens, navigation, persistence and sync wiring. All list logic
// (categorizing, LWW merge, history) lives in lists-core.js (ListsCore); this
// file only renders state and calls the core, so every write is optimistic by
// construction: mutate state in memory, save, repaint, THEN let the network
// catch up in the background.
(function () {
  'use strict';
  var Core = window.ListsCore;

  // ------------------------------------------------------------------ bridge
  // Native handler `lists` speaks the gl-bridge protocol ({id,method,params} out,
  // window.__glReply(id,result,error) back). We do NOT load gl-bridge.js: its
  // call() targets the `gl` handler, so this page keeps its own tiny client.
  var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.lists;
  var calls = {}, nextCall = 1;
  function bridgeCall(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextCall++;
      calls[id] = { resolve: resolve, reject: reject };
      handler.postMessage({ id: id, method: method, params: params || {} });
    });
  }
  window.__glReply = function (id, result, error) {
    var c = calls[id];
    if (!c) return;
    delete calls[id];
    if (error) c.reject(new Error(typeof error === 'string' ? error : (error.message || JSON.stringify(error))));
    else c.resolve(result);
  };

  // ------------------------------------------------------------------ state
  var LS_KEY = 'lists.state.v1';
  var state = null;          // the whole app state blob (see lists-core.js)
  var ctx = null;            // {fetch, baseUrl, token} once we have credentials
  var loaded = false;        // LOAD-BEARING: save() refuses to run before a successful load,
                             // otherwise a failed loadState would overwrite real data with a seed.

  // Reads state from native (bridge) or localStorage (plain browser). Resolves
  // the raw blob or null (first run). A rejection is shown as a Retry screen.
  function loadRaw() {
    if (handler) return bridgeCall('loadState').then(function (r) { return r ? r.state : null; });
    var s = localStorage.getItem(LS_KEY);
    return Promise.resolve(s ? JSON.parse(s) : null);
  }

  var saveTimer = null;
  // Debounced (<=300ms, per contract) persist. Called after EVERY mutation;
  // the visibilitychange handler flushes immediately so a backgrounded app
  // never loses the last 250ms of edits.
  function save() {
    if (!loaded) return;
    if (saveTimer) return;
    saveTimer = setTimeout(flushSave, 250);
  }
  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!loaded) return;
    if (handler) bridgeCall('saveState', { state: state }).catch(function (e) { console.error('saveState failed', e); setStatus('error'); });
    else localStorage.setItem(LS_KEY, JSON.stringify(state));
  }

  // ------------------------------------------------------------------ dom helpers
  // h('div', {class:'x', onclick:fn, text:'t'}, [children]) -> element. Text goes
  // through textContent only, so item names can never inject markup.
  function h(tag, props, kids) {
    var e = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;       // only ever our own icon strings
      else if (k === 'style') e.style.cssText = v;
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }
  var ICONS = {
    back: '<path d="M15 5l-7 7 7 7"/>', fwd: '<path d="M9 5l7 7-7 7"/>', up: '<path d="M6 15l6-6 6 6"/>',
    down: '<path d="M6 9l6 6 6-6"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    pencil: '<path d="M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3"/>',
    tag: '<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12.5l9 5 9-5M3 17l9 5 9-5"/>',
    dots: '<circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/>',
    trash: '<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
    pin: '<path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 15v6"/>',
    archive: '<path d="M3 4h18v5H3zM5 9v11h14V9M10 13h4"/>',
    restore: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
    broom: '<path d="M14 3l4 4-5 5M13 12l-8 7 3 2c4-1 7-4 8-8"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    // Solid list glyph marking a suggestion that is already open on the list.
    onList: '<path fill="currentColor" stroke="none" d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v2h8V8H8zm0 4v2h8v-2H8zm0 4v2h5v-2H8z"/>',
    clear: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke="#fff" stroke-width="2"/>',
    eyeOff: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 3l16 18"/>'
  };
  // Solid white glyphs on the category bands, for the default grocery categories only.
  var CAT_ICONS = {
    'cat-produce': '<path d="M12 7.5c-2-1.6-7.5-1.2-7.5 4.8 0 5.4 3.4 9.2 5.2 9.2 1 0 1.4-.5 2.3-.5s1.3.5 2.3.5c1.8 0 5.2-3.8 5.2-9.2 0-6-5.5-6.4-7.5-4.8z"/><path d="M12 7.5c0-2.2 1.2-3.8 3.4-4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    'cat-bakery': '<path d="M4.5 11.5A4 4 0 0 1 7 4h10a4 4 0 0 1 2.5 7.5V19a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/>',
    'cat-dairy': '<path d="M8 2h8v3l2.5 4.5V21a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V9.5L8 5z"/>',
    'cat-meat-seafood': '<ellipse cx="14.5" cy="9.5" rx="7" ry="5.5" transform="rotate(-45 14.5 9.5)"/><path d="M10.5 13.5L6 18" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><circle cx="4.4" cy="17.8" r="1.8"/><circle cx="6.2" cy="19.6" r="1.8"/>',
    'cat-frozen': '<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9 3.5l3 2.5 3-2.5M9 20.5l3-2.5 3 2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    'cat-pantry': '<path d="M6 5.5c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5v13c0 1.4-2.7 2.5-6 2.5s-6-1.1-6-2.5z"/>',
    'cat-snacks': '<path fill-rule="evenodd" d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM9 7.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm-4 5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/>',
    'cat-beverages': '<path d="M10 2h4v4.5l1.8 3V21a1 1 0 0 1-1 1H9.2a1 1 0 0 1-1-1V9.5l1.8-3z"/>',
    'cat-household': '<path d="M12 3l9.5 8.5H18.5V21h-4.5v-6h-4v6H5.5v-9.5H2.5z"/>',
    'cat-personal-care': '<path d="M12 2s7 7.6 7 12.5a7 7 0 0 1-14 0C5 9.6 12 2 12 2z"/>',
    'cat-other': '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5M3 16.5l9 5 9-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
  };
  function band(cat) {
    var g = CAT_ICONS[cat.id];
    return h('div', { class: 'band' }, [g ? h('span', { class: 'band-ico', html: '<svg viewBox="0 0 24 24" aria-hidden="true">' + g + '</svg>' }) : null, h('span', { class: 'band-nm', text: cat.name })]);
  }
  // Per-device view preference, like the reference app's eye button: crossed-off items hidden per list.
  var HIDE_KEY = 'lists.hideCrossed.v1';
  function hiddenCrossed(id) { return !!JSON.parse(localStorage.getItem(HIDE_KEY) || '{}')[id]; }
  function setHiddenCrossed(id, on) {
    var m = JSON.parse(localStorage.getItem(HIDE_KEY) || '{}');
    if (on) m[id] = true; else delete m[id];
    localStorage.setItem(HIDE_KEY, JSON.stringify(m));
  }
  function ico(name) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[name] + '</svg>'; }
  function iconBtn(name, label, cls, fn) { return h('button', { class: cls, html: ico(name), 'aria-label': label, title: label, onclick: fn }); }

  // ------------------------------------------------------------------ navigation
  // stack of {route, scroll}. The last entry is the visible screen; `scroll` of
  // every OTHER entry is the offset of its .scroll element when we left it.
  var stack = [{ route: { name: 'home' }, scroll: 0 }];
  var ui = { edit: false, adding: false, q: '', pick: null };   // transient, never persisted

  // ---- never drop typed text ----
  // fieldFlushers: detail-screen fields (rebuilt on every repaint). sheetFlushers:
  // open sheets (destroyed by any screen change). flushAll() runs before ANY
  // navigation or repaint so an edit still sitting in a debounce timer (or in a
  // sheet) is committed instead of being wiped by the rebuild.
  var fieldFlushers = [], sheetFlushers = [];
  function flushFields() { fieldFlushers.slice().forEach(function (f) { f(); }); }
  function flushAll() {
    flushFields();
    var sf = sheetFlushers; sheetFlushers = [];
    sf.forEach(function (f) { f(); });
  }
  // Commit without repainting: used while a field is focused, because a repaint
  // would rebuild the very input being typed in.
  function quiet(fn) { fn(state); save(); scheduleSync(); }

  // ---- two-step destructive confirm (state machine lives in the core) ----
  // First tap arms: the button turns red and says what will go. Second tap does
  // it. A tap anywhere else, or any repaint/navigation, disarms.
  var conf = Core.makeConfirm(), armedBtn = null;
  function disarm() { conf.disarm(); if (armedBtn) { armedBtn.reset(); armedBtn = null; } }
  function confirmBtn(key, label, armedLabel, cls, fn) {
    var b = h('button', { class: cls, text: label });
    b.reset = function () { b.classList.remove('armed'); b.textContent = label; };
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      if (conf.tap(key)) { armedBtn = null; fn(); return; }
      if (armedBtn && armedBtn !== b) armedBtn.reset();
      b.classList.add('armed'); b.textContent = armedLabel; armedBtn = b;
    });
    return b;
  }
  document.addEventListener('pointerdown', function (e) { if (armedBtn && !armedBtn.contains(e.target)) disarm(); }, true);

  function cur() { return stack[stack.length - 1]; }
  function scroller() { return document.querySelector('.scroll'); }

  // Forward navigation. Saves the scroll offset of the screen being LEFT from
  // the element that actually scrolls (.scroll, not window), so back() can put
  // it back. The new screen starts at the top (fresh open).
  function go(route) {
    flushAll(); disarm();
    var s = scroller();
    cur().scroll = s ? s.scrollTop : 0;
    stack.push({ route: route, scroll: 0 });
    ui.edit = ui.adding = false;
    renderScreen();
  }
  // The ONE back path: nav chevron and left-edge swipe both call this.
  // The scroll offset is restored AFTER renderScreen() has rebuilt the content,
  // because setting scrollTop before the height exists gets clamped to 0.
  function back() {
    if (stack.length < 2) return;
    flushAll(); disarm();
    stack.pop();
    ui.edit = ui.adding = false;
    renderScreen();
    var s = scroller();
    if (s) s.scrollTop = cur().scroll;
  }
  // Native -> page: show a given list (widget tap). Starts at the top of it.
  window.__listsOpen = function (p) {
    if (!state || !p || !Core.find(state.lists, p.listId)) return;
    flushAll(); disarm(); ui.edit = ui.adding = false;
    stack = [{ route: { name: 'home' }, scroll: 0 }, { route: { name: 'list', id: p.listId }, scroll: 0 }];
    renderScreen();
  };
  window.__listsForeground = function () { syncNow(); kickCategorize(); };
  // Load straight into this list (browser and iOS app alike).
  // Tried after the local load and again after the first sync, in case this client had no copy yet.
  var defaultPending = 'Things To Work On';
  function openDefault() {
    if (!defaultPending || stack.length > 1) { defaultPending = null; return; }
    var l = state.lists.filter(function (x) { return !x.deleted && x.name === defaultPending; })[0];
    if (l) { defaultPending = null; window.__listsOpen({ listId: l.id }); }
  }

  // JS edge-swipe back. The WKWebView has native back gestures off (single
  // page, no history entries), so we detect a drag that starts within 24px of
  // the left edge and travels right >70px, mostly horizontally.
  // Touch uses touchstart/touchend, NOT pointer events: once the browser claims
  // a finger drag over a scroller for panning it fires pointercancel and never
  // pointerup, so a pointer-only swipe never reached back() on a real device.
  // touchend still fires after the pan starts. Pointer events stay for mouse
  // only (pointerType 'mouse'), so one gesture is seen by exactly one path.
  var swipe = null;
  // An open category grid owns the finger: no swipe back underneath it.
  function swipeStart(x, y) { swipe = x <= 24 && !(hold && hold.open) ? { x: x, y: y } : null; }
  function swipeEnd(x, y) {
    var s = swipe; swipe = null;
    if (s && x - s.x > 70 && Math.abs(y - s.y) < 60) back();
  }
  document.addEventListener('touchstart', function (e) {
    var t = e.touches.length === 1 ? e.touches[0] : null;
    if (t) swipeStart(t.clientX, t.clientY); else swipe = null;
  }, { capture: true, passive: true });
  document.addEventListener('touchend', function (e) {
    var t = e.changedTouches[0];
    if (t) swipeEnd(t.clientX, t.clientY);
  }, { capture: true, passive: true });
  document.addEventListener('touchcancel', function () { swipe = null; }, { capture: true, passive: true });
  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse') swipeStart(e.clientX, e.clientY);
  }, true);
  document.addEventListener('pointerup', function (e) {
    if (e.pointerType === 'mouse') swipeEnd(e.clientX, e.clientY);
  }, true);

  // ------------------------------------------------------------------ hold a row to pick its category
  // Hold an item row: the category grid opens by the finger; slide to a category and release, or lift in place and
  // tap. `hold` carries only the item id, never a row or item object: a sync repaint replaces both mid-gesture.
  // Touch listeners sit on the row itself because a touch keeps firing on its (possibly detached) target.
  var HOLD_MS = 320, hold = null;
  function heldRow() { return document.querySelector('.row.item[data-id="' + hold.id + '"]'); }
  function closeHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    if (hold.open) {
      hold.shade.remove(); hold.menu.remove();
      document.querySelector('.screen').classList.remove('holding');
      var r = heldRow();
      if (r) r.classList.remove('held');
    }
    hold = null;
  }
  // The new gesture, or null where a hold does nothing: the swipe-back edge and the pencil cell.
  function newHold(e, id, p) {
    closeHold();
    if (p.clientX <= 24 || e.target.closest('.pcell')) return null;
    hold = { id: id, x: p.clientX, y: p.clientY, open: false, timer: setTimeout(openHold, HOLD_MS) };
    return hold;
  }
  function openHold() {
    clearTimeout(hold.timer);
    var it = Core.find(state.items, hold.id);
    if (!it || it.deleted || Core.liveCategories(state, it.listId).length < 2) { hold = null; return; }
    var screen = document.querySelector('.screen');
    hold.open = true;
    hold.shade = h('div', { class: 'shade', onclick: closeHold });
    hold.menu = h('div', { class: 'hold', onmousedown: keepFocus });
    screen.classList.add('holding');   // the list must not scroll under the finger
    screen.appendChild(hold.shade); screen.appendChild(hold.menu);
    paintHold();
    if (!hold) return;
    var box = screen.getBoundingClientRect(), y = hold.y - box.top;
    var min = parseFloat(getComputedStyle(screen.querySelector('.nav')).paddingTop) + 8;
    hold.menu.style.maxHeight = (box.height - min - 40) + 'px';
    var mh = hold.menu.offsetHeight, top = y - 48 - mh >= min ? y - 48 - mh : y + 44;
    hold.menu.style.top = Math.max(min, Math.min(top, box.height - mh - 40)) + 'px';
  }
  // (Re)build the open grid from current state; a repaint may have moved, renamed or deleted things.
  function paintHold() {
    var it = Core.find(state.items, hold.id);
    var cats = it && !it.deleted ? Core.liveCategories(state, it.listId) : [];
    if (cats.length < 2) return closeHold();
    hold.title = h('div', { class: 'nm' });
    hold.menu.innerHTML = '';
    hold.menu.appendChild(h('div', { class: 'head' }, [hold.title]));
    hold.menu.appendChild(h('div', { class: 'grid' }, cats.map(function (c) { return chip(c, c.id === Core.categoryOf(state, it).id, pickHeld); })));
    setHot(hold.hot);
    var r = heldRow();
    if (r) r.classList.add('held');
  }
  // The chip under the sliding finger (null: none), named in the grid's title.
  function setHot(id) {
    var it = Core.find(state.items, hold.id), name = it.name;
    hold.hot = null;
    Array.prototype.forEach.call(hold.menu.querySelectorAll('.chip'), function (b) {
      var on = b.getAttribute('data-cat') === id;
      b.classList.toggle('hot', on);
      if (on) { hold.hot = id; name += ' \u2192 ' + b.textContent; }
    });
    hold.title.textContent = name;
  }
  function holdMove(p) {
    var far = Math.abs(p.clientX - hold.x) > 10 || Math.abs(p.clientY - hold.y) > 10;
    if (!hold.open) { if (far) closeHold(); return; }   // moved before the hold fired: a scroll
    if (hold.sticky) return;
    if (far) hold.moved = true;
    if (!hold.moved) return;   // lifting without sliding never picks what happens to be under the finger
    var el = document.elementFromPoint(p.clientX, p.clientY), c = el && el.closest('.hold .chip');
    setHot(c ? c.getAttribute('data-cat') : null);
  }
  function holdEnd() {
    if (!hold.open) return closeHold();
    if (hold.sticky) return;
    if (hold.hot) pickHeld(hold.hot);
    else if (hold.moved) closeHold();
    else hold.sticky = true;   // lifted in place: the grid stays for a tap
  }
  // Run `change` (which repaints) and slide every surviving row from where it was, so rows visibly travel instead of
  // jumping. `lead` is the row drawn above the others while it moves, if any.
  function slideRows(change, lead) {
    function tops() {
      var m = {};
      Array.prototype.forEach.call(document.querySelectorAll('.row.item[data-id]'), function (e) { m[e.getAttribute('data-id')] = { el: e, top: e.getBoundingClientRect().top }; });
      return m;
    }
    var old = tops();
    change();
    var now = tops();
    Object.keys(now).forEach(function (k) {
      var d = old[k] ? old[k].top - now[k].top : 0;
      if (!d) return;
      var el = now[k].el;
      if (k === lead) el.classList.add('moving');
      el.animate([{ transform: 'translateY(' + d + 'px)' }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.7,.3,1)' })
        .onfinish = function () { el.classList.remove('moving'); };
    });
  }
  // Move the held item to the picked category.
  function pickHeld(categoryId) {
    var id = hold.id, it = Core.find(state.items, id);
    closeHold();
    if (categoryId === Core.categoryOf(state, it).id && !state.sync.pending[id]) return;
    ui.flash = { id: id, at: Date.now(), scrolled: false, block: 'nearest' };
    slideRows(function () { mutate(function (s) { Core.setCategory(s, id, categoryId); }); }, id);
  }
  function holdable(row, id) {
    var g = null;   // this row's touch gesture; g.open stays true after the grid closes, so its release never clicks
    row.addEventListener('touchstart', function (e) {
      g = e.touches.length === 1 ? newHold(e, id, e.touches[0]) : null;
    }, { passive: true });
    row.addEventListener('touchmove', function (e) {
      if (!g) return;
      if (g.open) e.preventDefault();
      if (hold === g) holdMove(e.touches[0]);
    }, { passive: false });
    row.addEventListener('touchend', function (e) {
      if (!g) return;
      if (g.open) e.preventDefault();   // no click: the release must not cross the item off
      if (hold === g) holdEnd();
    });
    row.addEventListener('touchcancel', function () { if (g && hold === g) closeHold(); });
    // Mouse: the grid covers the row once open, so the release cannot click it.
    row.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      var m = newHold(e, id, e);
      if (!m) return;
      function move(ev) { if (hold === m) holdMove(ev); }
      function up() {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        if (hold === m) holdEnd();
      }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
    // Right-click. A touch long-press also raises this in some browsers: its gesture is already running.
    row.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      if (hold || !newHold(e, id, e)) return;
      openHold();
      if (hold) hold.sticky = true;
    });
  }
  // ------------------------------------------------------------------ swipe a row left to archive it
  // The row follows the finger over an "Archive" backing; letting go past the threshold archives, short of it the row
  // springs back. Works from anywhere on the row, the pencil cell included (that is where a right thumb starts).
  // `archiving` is the swipe on screen, from the first sideways move until its row is gone or back in place.
  // While it is set, background repaints wait (refresh() marks it stale): a rebuild would yank the row from the finger.
  var ARCHIVE_MS = 160, archiving = null;
  function endArchiving(g) {
    if (archiving !== g) return;   // the screen was replaced mid-swipe: nothing of it is left to clean up
    archiving = null;
    g.back.remove(); g.row.classList.remove('swiping'); g.row.style.transform = g.row.style.transition = '';
    if (g.stale) refresh(false);
  }
  function archivable(row, id) {
    var g = null;
    function start(p) { g = archiving ? null : { x: p.clientX, y: p.clientY, row: row, on: false, dx: 0 }; }
    // True once this gesture is a swipe and owns the pointer.
    function move(p) {
      if (!g) return false;
      var dx = p.clientX - g.x, dy = p.clientY - g.y;
      if (!g.on) {
        if (hold && hold.open) { g = null; return false; }   // the category grid has the finger
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return false;
        if (dx > 0 || Math.abs(dx) <= Math.abs(dy)) { g = null; return false; }   // a scroll, or a swipe right
        closeHold();
        g.on = true; archiving = g;
        g.back = h('div', { class: 'archive-back', style: 'top:' + row.offsetTop + 'px;height:' + row.offsetHeight + 'px' }, [h('span', { html: ico('archive') }), h('span', { text: 'Archive' })]);
        row.parentNode.appendChild(g.back);
        row.classList.add('swiping');
      }
      g.dx = Math.min(0, dx);
      g.back.classList.toggle('go', past());
      row.style.transform = 'translateX(' + g.dx + 'px)';
      return true;
    }
    // 120px: just past the 114px the icon and word need, so the label is never cut off when it appears.
    function past() { return -g.dx > 120; }
    // Returns true when the gesture was a swipe, so the caller swallows the click.
    function end(cancelled) {
      var s = g, go = s && s.on && !cancelled && past();
      g = null;
      if (!s || !s.on) return false;
      if (archiving !== s) return true;
      if (go) quiet(function (st) { Core.setArchived(st, id, true); });   // saved now; the animation only shows it
      row.style.transition = 'transform ' + ARCHIVE_MS + 'ms ease-out';
      row.style.transform = go ? 'translateX(-100%)' : 'none';
      // A timer, not transitionend: that never fires for a row that is already where it is going, or detached.
      setTimeout(function () {
        if (archiving !== s) return;
        if (go) { s.stale = false; slideRows(function () { endArchiving(s); refresh(true); }); }
        else endArchiving(s);
      }, ARCHIVE_MS);
      return true;
    }
    row.addEventListener('touchstart', function (e) { if (e.touches.length === 1) start(e.touches[0]); else end(true); }, { passive: true });
    row.addEventListener('touchmove', function (e) { if (move(e.touches[0])) e.preventDefault(); }, { passive: false });
    row.addEventListener('touchend', function (e) { if (end(false)) e.preventDefault(); });   // no click: must not cross the item off
    row.addEventListener('touchcancel', function () { end(true); });
    row.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      start(e);
      function up() {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        if (!end(false)) return;
        // The click that follows a mouse drag comes right after pointerup; swallow just that one.
        document.addEventListener('click', stopClick, true);
        setTimeout(function () { document.removeEventListener('click', stopClick, true); }, 0);
      }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }
  function stopClick(e) { e.stopPropagation(); e.preventDefault(); }
  function keepFocus(e) { e.preventDefault(); }   // tapping must not drop the keyboard
  function chip(cat, on, pick) {
    return h('button', { class: 'chip' + (on ? ' on' : ''), 'data-cat': cat.id, 'aria-pressed': on ? 'true' : 'false', onclick: function () { pick(cat.id); } },
      [cat.color ? h('span', { class: 'dot', style: 'background:' + cat.color }) : null, h('span', { text: cat.name })]);
  }

  // ------------------------------------------------------------------ mutate + sync
  // The only way UI code changes state: apply, persist, repaint at once, then
  // schedule a background sync. Nothing here waits on the network.
  function mutate(fn) {
    flushFields();
    var r = fn(state);
    save();
    refresh(true);
    scheduleSync();
    return r;
  }

  var syncing = false, lastFailed = false, online = true, syncTimer = null;
  function outboxCount() {
    var o = state.sync.outbox, n = 0;
    ['lists', 'categories', 'items', 'learned'].forEach(function (k) { n += Object.keys(o[k]).length; });
    return n + (o.widget ? 1 : 0) + Object.keys(state.sync.pending).length;
  }
  // 'ok' | 'pending' (both hidden: pending edits are not worth a badge) | 'error' (red button, tap retries).
  function setStatus(forced) {
    var s = forced || (lastFailed ? 'error' : (state && (outboxCount() || syncing) ? 'pending' : 'ok'));
    var el = document.querySelector('.sync');
    if (el) el.setAttribute('data-status', s);
  }
  function scheduleSync() {
    setStatus();
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncTimer = null; syncNow(); kickCategorize(); }, 400);
  }
  // One push+pull. Single-flight: a write made mid-flight stays in the outbox
  // (core keeps it by updatedAt) and the trailing scheduleSync() picks it up.
  function syncNow() {
    if (!ctx || syncing || !state) return Promise.resolve();
    syncing = true; setStatus();
    return Core.syncOnce(state, ctx).then(function (changed) {
      lastFailed = false;
      save();
      if (changed) refresh(false);
    }).catch(function (e) {
      lastFailed = true;
      console.warn('sync failed', e);
    }).then(function () {
      syncing = false; setStatus();
      if (!lastFailed && Object.keys(state.sync.outbox.items).length + Object.keys(state.sync.outbox.lists).length + Object.keys(state.sync.outbox.categories).length > 0) scheduleSync();
    });
  }
  // Ask the box to categorize items still in Other. Failures leave them
  // pending (spinner stays) and are retried on online/foreground/poll.
  function kickCategorize() {
    if (!ctx || !state || !Core.pendingItems(state).length) return;
    Core.categorizePending(state, ctx).then(function (r) {
      if (r.applied || r.settled) { save(); refresh(false); }
      if (r.applied) scheduleSync();
      if (r.failed.length) { lastFailed = true; console.warn('categorize failed', r.failed[0]); }
      else lastFailed = false;
      setStatus();
    });
  }
  window.addEventListener('online', function () { online = true; syncNow(); kickCategorize(); });
  window.addEventListener('offline', function () { online = false; });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushSave();
    else { syncNow(); kickCategorize(); }
  });
  // Light poll while visible so edits from another device show up without a tap.
  setInterval(function () {
    if (document.visibilityState === 'visible' && state) { syncNow(); kickCategorize(); }
  }, 15000);

  // ------------------------------------------------------------------ sheets
  // Modal bottom sheet (window.prompt/confirm are unavailable in WKWebView).
  // opts: {title, value, placeholder, okLabel, onOk(value), extra: node, danger:{label,onClick}}
  function sheet(opts) {
    var screen = document.querySelector('.screen');
    var input = opts.placeholder !== undefined || opts.value !== undefined
      ? h('input', { class: 'field', value: opts.value || '', placeholder: opts.placeholder || '', autocapitalize: 'words', enterkeyhint: 'done' }) : null;
    function close() { disarm(); sheetFlushers = sheetFlushers.filter(function (f) { return f !== flush; }); if (bd.parentNode) bd.parentNode.removeChild(bd); }
    // Navigation while the sheet is open: keep what was typed (a changed, non-empty value is saved).
    function flush() { if (input && input.value.trim() && input.value !== (opts.value || '')) ok(); else close(); }
    function ok() {
      var v = input ? input.value : '';
      if (input && !v.trim()) return;
      close();
      opts.onOk(v, opts);
    }
    var actions = [h('button', { text: 'Cancel', onclick: close })];
    if (opts.danger) actions.unshift(confirmBtn('sheet-del', opts.danger.label, opts.danger.armedLabel || 'Delete?', 'danger', function () { close(); opts.danger.onClick(); }));
    actions.push(h('button', { class: 'primary', text: opts.okLabel || 'Save', onclick: ok }));
    var bd = h('div', { class: 'backdrop', onclick: function (e) { if (e.target === bd) close(); } }, [
      h('div', { class: 'sheet' }, [h('h2', { text: opts.title }), input, opts.extra, h('div', { class: 'sheet-actions' }, actions)])
    ]);
    if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok(); });
    screen.appendChild(bd);
    sheetFlushers.push(flush);
    if (input) { input.focus(); input.select(); }
  }

  var PALETTE = ['#e53935', '#f4511e', '#fb8c00', '#c79100', '#7cb342', '#43a047', '#00897b', '#00acc1', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#6d4c41', '#757575'];
  // Swatch grid; `pick` holds the chosen color for the sheet's onOk to read.
  function swatches(pick) {
    var wrap = h('div', { class: 'swatches' });
    // A category's current colour may be outside the palette (seeded pastels): show it as its own swatch so the selection is always visible.
    var colors = PALETTE.indexOf(pick.color) < 0 ? [pick.color].concat(PALETTE) : PALETTE;
    wrap.style.gridTemplateColumns = 'repeat(' + Math.ceil(colors.length / 2) + ', 1fr)';
    function paint() {
      wrap.innerHTML = '';
      colors.forEach(function (c) {
        wrap.appendChild(h('button', { class: c === pick.color ? 'on' : '', 'aria-label': c, 'aria-pressed': c === pick.color ? 'true' : 'false', onclick: function () { pick.color = c; paint(); } }, [h('i', { style: 'background:' + c })]));
      });
    }
    paint();
    return wrap;
  }

  // ------------------------------------------------------------------ screens
  // Each screen returns {title, left, right, body(), add}. body() builds the
  // scroller's contents and is re-run on every refresh; nav/add are built once
  // per route change so the add input keeps focus while the list repaints.
  function syncDot() {
    return h('button', { class: 'sync', 'data-status': 'ok', 'aria-label': 'Sync', onclick: function () { lastFailed = false; syncNow(); kickCategorize(); } }, [h('i', { text: '!' })]);
  }
  function navBack() { return h('button', { class: 'rbtn', html: ico('back'), 'aria-label': 'Back', onclick: back }); }
  function dotsBtn(cls, label, fn) { return h('button', { class: cls + ' dots', html: ico('dots'), 'aria-label': label, onclick: fn }); }
  function doneBtn() { return h('button', { class: 'cbtn', html: ico('check'), 'aria-label': 'Done', onclick: back }); }
  function glyph() { return h('span', { class: 'glyph', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.5 2.5h11a2.5 2.5 0 0 1 2.5 2.5v14a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 19V5a2.5 2.5 0 0 1 2.5-2.5z"/><path d="M8 8h8M8 12h8M8 16h8" stroke="#fff" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>' }); }
  function plural(n) { return n + (n === 1 ? ' item' : ' items'); }
  // {total, left, crossed} for one list, counting the items shown on it.
  function tally(listId) {
    var t = 0, c = 0;
    state.items.forEach(function (i) { if (i.listId === listId && Core.itemShown(state, i)) { t++; if (i.checked) c++; } });
    return { total: t, left: t - c, crossed: c };
  }
  function remaining(n, short) {
    if (!n.total) return 'No items';
    return n.crossed ? (short ? plural(n.left) : n.left + ' of ' + plural(n.total)) + ' remaining' : plural(n.total);
  }

  // Popover menu under the nav "..." button. items: [{icon, label, fn, armed}]; `armed` (the
  // label shown after the first tap) makes the item a two-step confirm.
  function menu(items) {
    var screen = document.querySelector('.screen');
    function close() { disarm(); if (bd.parentNode) bd.parentNode.removeChild(bd); }
    var pop = h('div', { class: 'pop' }, items.map(function (it) {
      var lab = h('span', { text: it.label });
      var b = h('button', { class: 'mi', 'data-label': it.label }, [h('span', { class: 'mi-ico', html: ico(it.icon) }), lab]);
      b.reset = function () { b.classList.remove('armed'); lab.textContent = it.label; };
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (it.armed) {
          if (!conf.tap('menu:' + it.label)) {
            if (armedBtn && armedBtn !== b) armedBtn.reset();
            b.classList.add('armed'); lab.textContent = it.armed; armedBtn = b; return;
          }
          armedBtn = null;
        }
        close(); it.fn();
      });
      return b;
    }));
    var bd = h('div', { class: 'popbd', onclick: function (e) { if (e.target === bd) close(); } }, [pop]);
    screen.appendChild(bd);
  }

  function homeScreen() {
    return {
      title: 'Lists', bold: true,
      left: [syncDot()],
      right: function () {
        if (ui.edit) return [h('button', { class: 'pill txt', text: 'Done', onclick: function () { ui.edit = false; refresh(true); } })];
        return [h('div', { class: 'pill' }, [
          iconBtn('plus', 'Add list', 'pb', function () {
            sheet({ title: 'New list', value: '', placeholder: 'Name', okLabel: 'Add', onOk: function (v) { mutate(function (s) { Core.addList(s, v); }); } });
          }),
          dotsBtn('pb', 'More', function () {
            menu([
              { icon: 'pencil', label: 'Edit Lists', fn: function () { ui.edit = true; refresh(true); } },
              { icon: 'gear', label: 'Settings', fn: function () { go({ name: 'settings' }); } }
            ]);
          })])];
      },
      body: function () {
        var lists = Core.liveLists(state);
        var card = h('div', { class: 'card' });
        lists.forEach(function (l, i) {
          var n = tally(l.id);
          // Arrows hide at a pinned/unpinned boundary: Core.moveList refuses to cross it.
          var prev = lists[i - 1], next = lists[i + 1];
          var canUp = prev && !!prev.pinned === !!l.pinned, canDown = next && !!next.pinned === !!l.pinned;
          card.appendChild(h('div', { class: 'row lrow', onclick: function () { if (!ui.edit) go({ name: 'list', id: l.id }); } }, [
            glyph(),
            h('div', { class: 'grow' }, [h('div', { class: 'nm' }, [h('span', { text: l.name }), l.pinned ? h('span', { class: 'pin-ico', html: ico('pin'), 'aria-label': 'Pinned' }) : null]), h('div', { class: 'sub', text: remaining(n, true) })]),
            ui.edit ? h('div', { class: 'tail' }, [
              canUp ? iconBtn('up', 'Move up', 'icon-btn', function (e) { e.stopPropagation(); mutate(function (s) { Core.moveList(s, l.id, -1); }); }) : null,
              canDown ? iconBtn('down', 'Move down', 'icon-btn', function (e) { e.stopPropagation(); mutate(function (s) { Core.moveList(s, l.id, 1); }); }) : null
            ]) : dotsBtn('icon-btn blue', 'List options', function (e) {
              e.stopPropagation();
              menu([
                { icon: 'pin', label: l.pinned ? 'Unpin' : 'Pin', fn: function () { mutate(function (s) { Core.setListPinned(s, l.id, !l.pinned); }); } },
                { icon: 'up', label: 'Reorder', fn: function () { ui.edit = true; refresh(true); } },
                { icon: 'pencil', label: 'Rename', fn: function () { editList(l); } }
              ]);
            })
          ]));
        });
        return [h('div', { class: 'label', text: 'Lists' }), card];
      }
    };
  }
  function editList(l) {
    var n = state.items.filter(function (i) { return !i.deleted && i.listId === l.id; }).length;
    sheet({
      title: 'Rename list', value: l.name, placeholder: 'Name', okLabel: 'Save',
      onOk: function (v) { mutate(function (s) { Core.renameList(s, l.id, v); }); },
      danger: { label: 'Delete', armedLabel: n ? 'Delete ' + n + ' items?' : 'Delete?', onClick: function () { mutate(function (s) { Core.deleteList(s, l.id); }); } }
    });
  }

  // Items of one list grouped by category, crossed-off ones in place (a category
  // holding only crossed items still shows).
  function inlineGroups(id) {
    var g = Core.grouped(state, id), by = {}, order = [];
    g.groups.forEach(function (grp) { by[grp.category.id] = { category: grp.category, items: grp.items.slice() }; });
    g.checked.forEach(function (it) {
      var c = Core.categoryOf(state, it);
      (by[c.id] = by[c.id] || { category: c, items: [] }).items.push(it);
    });
    Core.liveCategories(state, id).forEach(function (c) {
      if (!by[c.id]) return;
      by[c.id].items.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || (a.id < b.id ? -1 : 1); });
      order.push(by[c.id]);
    });
    return order;
  }

  function listScreen(id) {
    var list = Core.find(state.lists, id);
    // Add field. Enter adds and keeps focus: the toolbar survives refresh()
    // (only .scroll is rebuilt). Focusing it switches the screen to add mode:
    // the nav hides and the body shows suggestions instead of the list.
    var input;
    function setAdding(on) {
      ui.adding = on;
      ui.pick = null;
      document.querySelector('.screen').classList.toggle('adding', on);
      if (!on) { input.value = ''; input.blur(); }
      paintBody();
    }
    // Adding leaves add mode and shows the list scrolled to the new row, which flashes once.
    // ui.pick is the chip tapped for the typed text. Only that choice goes through setCategory (which learns it);
    // an untouched preselection is left to addItem.
    function addWith(s, name, pick) {
      var it = Core.addItem(s, id, name);
      if (it && pick) Core.setCategory(s, it.id, pick);
      return it;
    }
    function add(name, pick) {
      if (!name.trim()) return;
      var it = null;
      mutate(function (s) { it = addWith(s, name, pick); });
      if (!it) return;
      ui.flash = { id: it.id, at: Date.now(), scrolled: false };
      setAdding(false);
      kickCategorize();
    }
    input = h('input', { type: 'text', placeholder: '+ Add Item', enterkeyhint: 'enter', autocapitalize: 'sentences', autocomplete: 'off', autocorrect: 'off', maxlength: Core.MAX_NAME,
      onfocus: function () { if (!ui.adding) setAdding(true); }, oninput: function () { paintBody(); },
      onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); add(input.value, ui.pick); } } });
    function eyeBtn() {
      var hid = hiddenCrossed(id);
      var b = h('button', { class: 'tb-ico', html: ico(hid ? 'eyeOff' : 'eye'), 'aria-label': hid ? 'Show Crossed Off Items' : 'Hide Crossed Off Items', 'aria-pressed': hid ? 'true' : 'false',
        onclick: function () {
          hid = !hid; setHiddenCrossed(id, hid);
          b.innerHTML = ico(hid ? 'eyeOff' : 'eye');
          b.setAttribute('aria-label', hid ? 'Show Crossed Off Items' : 'Hide Crossed Off Items');
          b.setAttribute('aria-pressed', hid ? 'true' : 'false');
          paintBody();
        } });
      return b;
    }
    // Search: a second bar under the add toolbar, opened by the magnifier. ui.q is the single
    // source of truth (body() reads it); the bar is CSS-hidden unless .screen has .searching.
    var sIn = h('input', { type: 'text', placeholder: 'Search', enterkeyhint: 'search', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', 'aria-label': 'Search items',
      oninput: function () { ui.q = sIn.value; paintBody(); },
      onkeydown: function (e) { if (e.key === 'Escape') closeSearch(); } });
    function closeSearch() {
      ui.q = ''; sIn.value = ''; sIn.blur();
      document.querySelector('.screen').classList.remove('searching');
      paintBody();
    }
    var searchBar = h('div', { class: 'searchbar' }, [h('div', { class: 'tb-field' }, [sIn, h('button', { class: 'sx', html: ico('clear'), 'aria-label': 'Clear search',
      onmousedown: function (e) { e.preventDefault(); }, onclick: function () { closeSearch(); } })])]);
    var searchBtn = h('button', { class: 'tb-ico', html: ico('search'), 'aria-label': 'Search',
      onclick: function () { document.querySelector('.screen').classList.add('searching'); sIn.focus(); } });
    function suggRows() {
      var q = input.value.trim(), box = h('div', { class: 'rows' });
      // Like the reference app, every suggestion has a pencil cell: it adds the item (or
      // reuses the one already on the list) and opens Item Details, so the category can be
      // picked while adding instead of hunting for the row afterwards.
      // `typed`: the row for the typed text, the only one the chips' choice applies to.
      function row(label, n, onList, typed) {
        return h('div', { class: 'row item sugg', onmousedown: keepFocus, onclick: function () { add(n, typed ? ui.pick : null); } }, [
          onList ? h('span', { class: 'sugg-on', html: ico('onList'), 'aria-label': 'On list' }) : null,
          h('div', { class: 'grow nm', text: label }),
          h('button', { class: 'pcell', html: ico('pencil'), 'aria-label': 'Add with details', onmousedown: function (e) { e.preventDefault(); },
            onclick: function (e) {
              e.stopPropagation();
              var it = null, pick = typed ? ui.pick : null;
              mutate(function (s) { it = addWith(s, n, pick); });
              kickCategorize();
              go({ name: 'item', id: it.id });
            } })
        ]);
      }
      if (q) box.appendChild(row('Add “' + q + '”', q, false, true));
      Core.suggest(state, q, id, 12).forEach(function (x) { box.appendChild(row(x.name, x.name, x.onList)); });
      paintPanel(q);
      return [box];
    }
    // Category chips for the typed text, under the suggestions and so right above the keyboard. The preselected one
    // is what addItem would do; "Auto" (the AI decides) is offered only when that is what it would do.
    function paintPanel(q) {
      var p = document.querySelector('.panel'), cats = Core.liveCategories(state, id);
      var top = p.scrollTop;
      p.innerHTML = '';
      if (!q) ui.pick = null;
      if (!q || cats.length < 2) return;
      if (ui.pick && !Core.find(cats, ui.pick)) ui.pick = null;   // that category was deleted on another device
      var guess = Core.planAdd(state, id, q).categoryId, sel = ui.pick || guess;
      function pick(c) { ui.pick = c; paintPanel(q); }
      var grid = h('div', { class: 'grid' }, cats.map(function (c) { return chip(c, c.id === sel, pick); }));
      if (!guess) grid.appendChild(chip({ id: 'auto', name: 'Auto' }, !sel, function () { pick(null); }));
      p.appendChild(grid);
      p.scrollTop = top;
      var on = grid.querySelector('.chip.on'), a = on.getBoundingClientRect(), b = p.getBoundingClientRect();
      if (a.bottom > b.bottom) p.scrollTop += a.bottom - b.bottom + 8; else if (a.top < b.top) p.scrollTop -= b.top - a.top + 8;
    }
    return {
      title: list ? list.name : '', sub: list ? remaining(tally(id)) : '', glyph: true,
      left: [navBack()], search: searchBar,
      adopt: function (live) { input = live; },   // refresh() keeps the live add bar; this screen's closures must read it, not their own detached input
      right: function () {
        return [syncDot(), dotsBtn('rbtn', 'List menu', function () {
          var n = tally(id);
          var items = [{ icon: 'pencil', label: 'Rename List', fn: function () { editList(Core.find(state.lists, id)); } },
            { icon: 'tag', label: 'Categories', fn: function () { go({ name: 'cats', listId: id }); } }];
          if (n.crossed) items.push({ icon: 'broom', label: 'Delete Crossed Off Items', armed: 'Delete ' + n.crossed + '?', fn: function () { mutate(function (s) { Core.deleteChecked(s, id); }); } });
          var arch = Core.archivedItems(state, id).length, all = n.total + arch;   // deleting the list takes the archived ones too
          if (arch) items.push({ icon: 'archive', label: 'Archived', fn: function () { go({ name: 'archived', listId: id }); } });
          items.push({ icon: 'trash', label: 'Delete List', armed: all ? 'Delete ' + all + ' items?' : 'Delete?', fn: function () { back(); mutate(function (s) { Core.deleteList(s, id); }); } });
          menu(items);
        })];
      },
      panel: h('div', { class: 'panel', onmousedown: keepFocus }),
      // The clear ⓧ sits inside the field; CSS shows it only in add mode with text typed
      // (:placeholder-shown), so no JS has to track visibility. mousedown is cancelled so the
      // field keeps focus and the keyboard stays up, as in the reference app.
      add: h('div', { class: 'toolbar' }, [h('div', { class: 'tb-field' }, [input, h('button', { class: 'tb-x', html: ico('clear'), 'aria-label': 'Clear',
        onmousedown: function (e) { e.preventDefault(); },
        onclick: function () { input.value = ''; paintBody(); } })]), searchBtn, eyeBtn(), h('button', { class: 'tb-done', text: 'Done', onmousedown: function (e) { e.preventDefault(); }, onclick: function () { setAdding(false); } })]),
      body: function () {
        if (ui.adding) return suggRows();
        document.querySelector('.panel').innerHTML = '';
        var hide = hiddenCrossed(id), q = ui.q.trim();
        var groups = inlineGroups(id).map(function (grp) {
          var items = q ? grp.items.filter(function (it) { return Core.matchItem(it, q); }) : hide ? grp.items.filter(function (it) { return !it.checked; }) : grp.items;
          if (!items.length) return null;
          var rows = h('div', { class: 'rows' });
          items.forEach(function (it) { rows.appendChild(itemRow(it)); });
          return h('div', { class: 'group' }, [band(grp.category), rows]);
        }).filter(Boolean);
        return q && !groups.length ? [h('div', { class: 'no-items', text: 'No items' })] : groups;
      }
    };
  }
  // One item row: tapping the row crosses it off in place (tap again to uncross);
  // the pencil cell opens details. A spinner shows while the AI is categorizing.
  var FLASH_MS = 900;
  function itemRow(it) {
    var pending = !!state.sync.pending[it.id];
    // A repaint mid-flash (e.g. the category arriving) resumes the animation instead of restarting it.
    var f = ui.flash && ui.flash.id === it.id ? Date.now() - ui.flash.at : -1, flashing = f >= 0 && f < FLASH_MS;
    var row = h('div', { 'data-id': it.id, class: 'row item' + (it.checked ? ' done' : '') + (flashing ? ' flash' : '') + (hold && hold.open && hold.id === it.id ? ' held' : ''), style: flashing ? 'animation-delay:-' + f + 'ms' : null, onclick: function () { mutate(function (s) { Core.toggle(s, it.id); }); } }, [
      h('div', { class: 'grow' }, [h('span', { class: 'nm', text: it.name }), it.checked ? h('div', { class: 'nm-x', 'aria-hidden': 'true' }, [h('span', { text: it.name })]) : null, it.note ? h('span', { class: 'note', text: it.note }) : null]),
      pending ? h('span', { class: 'spin', 'aria-label': 'Categorizing' }) : null,
      h('button', { class: 'pcell', html: ico('pencil'), 'aria-label': 'Details', onclick: function (e) { e.stopPropagation(); go({ name: 'item', id: it.id }); } })
    ]);
    holdable(row, it.id);
    archivable(row, it.id);
    return row;
  }

  // A list's archived items. Tapping one opens its details (history, delete); the arrow puts it back on the list.
  function archivedScreen(listId) {
    return {
      title: 'Archived', bold: true,
      left: [navBack()],
      right: function () { return [syncDot()]; },
      body: function () {
        var items = Core.archivedItems(state, listId);
        if (!items.length) return [h('div', { class: 'no-items', text: 'No items' })];
        return [h('div', { class: 'card topgap' }, items.map(function (it) {
          return h('div', { class: 'row lrow pick', onclick: function () { go({ name: 'item', id: it.id }); } }, [
            h('span', { class: 'dot', style: 'background:' + Core.categoryOf(state, it).color }),
            h('div', { class: 'grow nm', text: it.name }),
            iconBtn('restore', 'Restore', 'icon-btn blue', function (e) { e.stopPropagation(); mutate(function (s) { Core.setArchived(s, it.id, false); }); })
          ]);
        }))];
      }
    };
  }

  function itemScreen(id) {
    var it = Core.find(state.items, id);
    return {
      title: 'Item Details', modal: true, semi: true,
      left: [],
      right: function () { return [syncDot(), doneBtn()]; },
      body: function () {
        var out = [];
        // Name and note commit from a debounced `input` (and on blur/Enter), and
        // flushFields() commits any pending edit before every navigation or repaint.
        // quiet() = no repaint while the field is being typed in.
        var name = h('input', { class: 'f-name', value: it.name, 'aria-label': 'Name', enterkeyhint: 'done', maxlength: Core.MAX_NAME });
        var note = h('input', { class: 'f-note', value: it.note, placeholder: 'Add note', 'aria-label': 'Note', enterkeyhint: 'done' });
        var nameC = Core.makeFieldCommit(function () { quiet(function (s) { Core.renameItem(s, id, name.value); }); }, 800);
        var noteC = Core.makeFieldCommit(function () { quiet(function (s) { Core.setNote(s, id, note.value.trim()); }); }, 800);
        name.addEventListener('input', nameC.input); note.addEventListener('input', noteC.input);
        name.addEventListener('change', function () {
          nameC.flush();
          // An emptied name is never saved; show the stored one again on this frame instead of leaving a blank field.
          if (!name.value.trim()) name.value = Core.find(state.items, id).name;
        });
        note.addEventListener('change', noteC.flush);
        fieldFlushers.push(nameC.flush, noteC.flush);
        // Enter commits, closes the keyboard and repaints so History shows the edit.
        [name, note].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { i.blur(); flushFields(); refresh(true); } }); });
        out.push(h('div', { class: 'card namecard' }, [name, note]));
        var cat = Core.categoryOf(state, it), pend = state.sync.pending[id];
        out.push(h('div', { class: 'label', text: 'Info' }));
        out.push(h('div', { class: 'card' }, [
          h('div', { class: 'row', onclick: function () { go({ name: 'pick', id: id }); } }, [
            h('span', { class: 'row-ico', html: ico('layers') }), h('div', { class: 'grow nm', text: 'Category' }),
            pend ? h('span', { class: 'spin' }) : null,
            h('span', { class: 'val' }, [h('span', { class: 'dot sm', style: 'background:' + cat.color }), h('span', { text: cat.name })]),
            h('span', { class: 'chev', html: ico('fwd') })
          ])
        ]));
        out.push(h('div', { class: 'label', text: 'History' }));
        var hist = h('div', { class: 'card hist' });
        it.history.slice().reverse().forEach(function (e) {
          hist.appendChild(h('div', { class: 'row' }, [h('div', { class: 'grow', text: e.what }), h('span', { class: 'when', text: Core.formatTime(e.at) })]));
        });
        out.push(hist);
        // Leave FIRST: mutate() repaints, and repainting a deleted item's detail
        // screen would hit renderScreen's "target vanished" pop and then our back() would pop twice.
        out.push(h('div', { class: 'card gap' }, [confirmBtn('item:' + id, 'Delete', 'Delete?', 'btn-danger', function () { back(); mutate(function (s) { Core.deleteItem(s, id); }); })]));
        return out;
      }
    };
  }

  function pickScreen(id) {
    var it = Core.find(state.items, id);
    return {
      title: 'Change Category', sub: it.name, modal: true,
      left: [navBack()],
      right: function () { return [syncDot(), doneBtn()]; },
      body: function () {
        var curCat = Core.categoryOf(state, it).id, card = h('div', { class: 'card topgap' });
        Core.liveCategories(state, it.listId).forEach(function (c) {
          var on = c.id === curCat;
          card.appendChild(h('div', { class: 'row lrow pick', onclick: function () {
            back();
            if (!on) mutate(function (s) { Core.setCategory(s, id, c.id); });
          } }, [
            h('span', { class: 'dot', style: 'background:' + c.color }), h('div', { class: 'grow nm', text: c.name }),
            h('span', { class: 'check', html: on ? ico('check') : '' })
          ]));
        });
        return [card];
      }
    };
  }

  function catsScreen(listId) {
    function editCat(c) {
      var pick = { color: c.color }, isOther = c.id === Core.OTHER_ID;
      sheet({
        title: 'Category', value: c.name, placeholder: 'Name', okLabel: 'Save', extra: swatches(pick),
        onOk: function (v) { mutate(function (s) { Core.editCategory(s, c.id, { name: v, color: pick.color }); }); },
        danger: isOther ? null : { label: 'Delete', armedLabel: 'Delete?', onClick: function () { mutate(function (s) { Core.deleteCategory(s, c.id); }); } }
      });
    }
    return {
      title: 'Categories', bold: true,
      left: [navBack()],
      right: function () {
        return [syncDot(), h('div', { class: 'pill' }, [
          h('button', { class: 'pb txt', text: ui.edit ? 'Done' : 'Edit', onclick: function () { ui.edit = !ui.edit; refresh(true); } }),
          iconBtn('plus', 'Add category', 'pb', function () {
            var pick = { color: PALETTE[8] };
            sheet({ title: 'New category', value: '', placeholder: 'Name', okLabel: 'Add', extra: swatches(pick),
              onOk: function (v) { mutate(function (s) { Core.addCategory(s, listId, v, pick.color); }); } });
          })])];
      },
      body: function () {
        var cats = Core.liveCategories(state, listId), rows = h('div', { class: 'card topgap' }), def = Core.defaultCategory(state, listId);
        cats.forEach(function (c, i) {
          var isDef = !!def && def.id === c.id;
          rows.appendChild(h('div', { class: 'row lrow', onclick: function () { editCat(c); } }, [
            h('span', { class: 'dot', style: 'background:' + c.color }), h('div', { class: 'grow' }, [h('div', { class: 'nm', text: c.name }), isDef ? h('div', { class: 'sub', text: 'Default' }) : null]),
            ui.edit ? h('div', { class: 'tail' }, [
              i > 0 && c.id !== Core.OTHER_ID ? iconBtn('up', 'Move up', 'icon-btn', function (e) { e.stopPropagation(); mutate(function (s) { Core.moveCategory(s, c.id, -1); }); }) : null,
              i < cats.length - 2 && c.id !== Core.OTHER_ID ? iconBtn('down', 'Move down', 'icon-btn', function (e) { e.stopPropagation(); mutate(function (s) { Core.moveCategory(s, c.id, 1); }); }) : null
            ]) : h('div', { class: 'tail' }, [
              // Tapping the current default's star clears it. Other has none: it is already where items go without a default.
              c.id !== Core.OTHER_ID ? iconBtn('star', isDef ? 'Clear default' : 'Make default', 'icon-btn star' + (isDef ? ' on' : ''), function (e) {
                e.stopPropagation(); mutate(function (s) { Core.setDefaultCategory(s, listId, isDef ? null : c.id); });
              }) : null,
              h('span', { class: 'chev', html: ico('fwd') })])
          ]));
        });
        return [rows];
      }
    };
  }

  function settingsScreen() {
    return {
      title: 'Settings', bold: true,
      left: [navBack()],
      right: function () { return [syncDot()]; },
      body: function () {
        var rows = h('div', { class: 'card' });
        Core.liveLists(state).forEach(function (l) {
          rows.appendChild(h('div', { class: 'row lrow pick', onclick: function () { mutate(function (s) { Core.setWidgetList(s, l.id); }); } }, [
            h('div', { class: 'grow nm', text: l.name }),
            h('span', { class: 'check', html: state.widgetListId === l.id ? ico('check') : '' })
          ]));
        });
        return [h('div', { class: 'label', text: 'Widget list' }), rows];
      }
    };
  }

  // ------------------------------------------------------------------ render
  var view = null;   // the current screen object, so refresh() can re-run body()
  function build(route) {
    if (route.name === 'home') return homeScreen();
    if (route.name === 'pick') { var pi = Core.find(state.items, route.id); return pi && !pi.deleted ? pickScreen(route.id) : null; }
    if (route.name === 'list') return Core.find(state.lists, route.id) && !Core.find(state.lists, route.id).deleted ? listScreen(route.id) : null;
    if (route.name === 'item') { var i = Core.find(state.items, route.id); return i && !i.deleted ? itemScreen(route.id) : null; }
    if (route.name === 'cats') { var cl = Core.find(state.lists, route.listId); return cl && !cl.deleted ? catsScreen(route.listId) : null; }
    if (route.name === 'archived') { var al = Core.find(state.lists, route.listId); return al && !al.deleted ? archivedScreen(route.listId) : null; }
    if (route.name === 'settings') return settingsScreen();
    throw new Error('unknown route ' + route.name);
  }
  // Full render for a route change: nav, scroller and (list only) add bar.
  // If the target was deleted (e.g. by another device) we fall back one screen.
  function renderScreen() {
    var app = document.getElementById('app');
    flushAll();   // a sheet or field from the screen being replaced must not lose its text
    archiving = null;   // a swipe dies with its row
    closeHold(); ui.pick = null;   // neither the category grid nor a chip choice outlives its view
    ui.q = '';   // search never outlives its list screen
    view = build(cur().route);
    if (!view) { stack.pop(); if (!stack.length) stack = [{ route: { name: 'home' }, scroll: 0 }]; renderScreen(); return; }
    app.innerHTML = '';
    var screen = h('div', { class: 'screen' + (view.add ? ' has-add' : '') + (view.modal ? ' modal' : '') }, [
      h('div', { class: 'nav' }, [
        h('div', { class: 'nav-slot', 'data-slot': 'left' }, view.left || []),
        h('div', { class: 'ttl' }),
        h('div', { class: 'nav-slot right', 'data-slot': 'right' }, [])
      ]),
      view.add, view.search,
      h('div', { class: 'scroll' }), view.panel
    ]);
    app.appendChild(screen);
    paintTitle(); paintRight(); paintBody();
    setStatus();
  }
  function paintTitle() {
    var t = document.querySelector('.nav .ttl');
    t.className = 'ttl' + (view.bold ? ' bold' : '') + (view.semi ? ' semi' : '');
    t.innerHTML = '';
    t.appendChild(h('div', { class: 't1' }, [view.glyph ? glyph() : null, h('span', { text: view.title })]));
    if (view.sub) t.appendChild(h('div', { class: 't2', text: view.sub }));
  }
  function paintRight() {
    var slot = document.querySelector('[data-slot="right"]');
    slot.innerHTML = '';
    (view.right ? view.right() : []).forEach(function (n) { slot.appendChild(n); });
  }
  function paintBody() {
    var s = scroller(), top = s.scrollTop;
    disarm(); fieldFlushers = [];   // fields were flushed by the caller; the new body builds new ones
    s.innerHTML = '';
    view.body().forEach(function (n) { s.appendChild(n); });
    s.scrollTop = top;   // content swap keeps the reader's place
    var fl = ui.flash && !ui.flash.scrolled && s.querySelector('.row.flash');
    if (fl) { ui.flash.scrolled = true; fl.scrollIntoView({ block: ui.flash.block || 'center' }); }
  }
  // Repaint after a state change without touching the add bar or open sheets.
  // `force` = our own write; a remote/background repaint (force=false) is skipped
  // while a detail-screen field has focus so it cannot eat what's being typed.
  function refresh(force) {
    if (!view) return;
    if (!force && archiving) { archiving.stale = true; return; }
    var a = document.activeElement;
    // A deleted target (another device removed it) must close its screen even mid-typing; only a live one waits for the field.
    if (!force && a && a.tagName === 'INPUT' && a.closest('.scroll') && build(cur().route)) return;
    flushFields();   // commit typed text BEFORE the rebuild replaces the input
    var r = cur().route;
    if (!build(r)) { renderScreen(); return; }       // target vanished
    if (r.name === 'item' || r.name === 'list') {
      var fresh = build(r);
      if (fresh.adopt) fresh.adopt(view.add.querySelector('input'));
      view.body = fresh.body; view.title = fresh.title; view.sub = fresh.sub;   // keep the live add bar, take new closures
    } else { view = build(r); }
    paintTitle(); paintRight(); paintBody(); setStatus();
    if (hold && hold.open) paintHold();
  }

  // ------------------------------------------------------------------ boot
  function fatal(msg) {
    var app = document.getElementById('app');
    app.innerHTML = '';
    app.appendChild(h('div', { class: 'fatal' }, [h('div', { class: 't', text: 'Couldn\u2019t load' }), h('div', { class: 'why', text: msg }), h('button', { text: 'Retry', onclick: boot })]));
  }
  // Load state, then show the UI immediately; credentials and the first sync
  // arrive afterwards so a slow/offline network never delays first paint.
  function boot() {
    loadRaw().then(function (raw) {
      state = Core.normalizeLoaded(raw);
      loaded = true;
      if (raw === null) flushSave();
      renderScreen();
      openDefault();
      return credentials();
    }).then(function () { syncNow().then(openDefault); kickCategorize(); }, function (e) {
      if (!loaded) fatal(e.message);
      else console.error(e);
    });
  }
  function credentials() {
    var p = handler ? bridgeCall('getApiToken') : Promise.resolve(window.LISTS_CONFIG);
    return p.then(function (c) {
      if (c && c.token) ctx = { fetch: window.fetch.bind(window), baseUrl: c.baseUrl || '', token: c.token };
      else { lastFailed = true; setStatus(); }
    }, function (e) { lastFailed = true; console.error('getApiToken failed', e); setStatus(); });
  }

  // ------------------------------------------------------------------ keyboard
  // Same precedent as CycleApp: a WKWebView keyboard overlays the page (dvh and
  // innerHeight do not shrink) while visualViewport does. #app takes its height
  // from --vvh so the add bar and sheets ride above the keys; `kb` drops the
  // home-indicator padding (the keyboard covers that area). The input accessory
  // bar is already removed natively (ListsViewController hideInputAccessoryBar).
  if (window.visualViewport) {
    var vv = window.visualViewport;
    var fit = function () {
      var root = document.documentElement;
      root.style.setProperty('--vvh', vv.height + 'px');
      root.classList.toggle('kb', window.innerHeight - vv.height > 100);
      if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);   // iOS scrolls the page to reveal the caret; the page must stay put
      var a = document.activeElement, sc = scroller();
      if (a && sc && sc.contains(a)) { var r = a.getBoundingClientRect(), v = sc.getBoundingClientRect(); if (r.bottom > v.bottom) sc.scrollTop += r.bottom - v.bottom + 12; }
    };
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  }

  // Test/debug surface (read by the Playwright scroll+swipe checks).
  window.ListsUI = { go: go, back: back, stack: function () { return stack; }, state: function () { return state; }, syncNow: syncNow };
  boot();
})();
