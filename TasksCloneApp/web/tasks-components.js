// Shared components (no layout assumptions): element helper, icons, popover menu, modal
// dialog, snackbar, date/time picker and repeat dialog. Both the desktop and the future
// phone layout build on these.
(function (root) {
  'use strict';
  var C = root.TasksCore;

  function h(tag, a) {
    var el = document.createElement(tag);
    a = a || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, k) {
    if (k === null || k === undefined || k === false) return;
    if (Array.isArray(k)) k.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof k === 'object' ? k : document.createTextNode(String(k)));
  }

  var ICONS = {
    add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    history: 'M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
    more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    starO: 'M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z',
    star: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
    menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
    down: 'M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z',
    right: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
    left: 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z',
    subArrow: 'M19 15l-6 6-1.42-1.42L15.17 16H4V4h2v10h9.17l-3.59-3.58L13 9l6 6z',
    attach: 'M12 3L2.5 19h19L12 3zm0 4.3L17.9 17H6.1L12 7.3zM12 10l-2.6 4.5h5.2L12 10z',
    del: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4h-3.5zM10 11v6h1.5v-6zm2.5 0v6H14v-6z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    event: 'M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z',
    clock: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
    notes: 'M3 18h12v-2H3v2zM3 6v2h18V6H3zm0 7h18v-2H3v2z',
    sub: 'M19 15l-6 6-1.42-1.42L15.17 16H4V4h2v10h9.17l-3.59-3.58L13 9l6 6z',
    target: 'M12 2a10 10 0 1010 10h-2a8 8 0 11-8-8V2zm0 4a6 6 0 106 6h-2a4 4 0 11-4-4V6zm0 4a2 2 0 102 2 2 2 0 00-2-2zm1-1l5-5 1.4 1.4-5 5z',
    drag: 'M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    addTask: 'M22 5.18L10.59 16.6l-4.24-4.24 1.41-1.41 2.83 2.83 10-10L22 5.18zM12 20c-4.41 0-8-3.59-8-8s3.59-8 8-8c1.57 0 3.04.46 4.28 1.25l1.45-1.45C16.1 2.67 14.13 2 12 2 6.48 2 2 6.48 2 12s4.48 10 10 10c1.73 0 3.36-.44 4.78-1.22l-1.5-1.5c-1 .46-2.11.72-3.28.72zm7-5h-3v2h3v3h2v-3h3v-2h-3v-3h-2v3z',
    help: 'M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z',
    apps: 'M6 8a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4zM6 14a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4zM6 20a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4zm6 0a2 2 0 100-4 2 2 0 000 4z',
    expandLess: 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z',
    dropDown: 'M7 10l5 5 5-5z',
    caretRight: 'M10 17l5-5-5-5z',
    caretDown: 'M7 10l5 5 5-5z',
    taskAlt: 'M22 5.18L10.59 16.6l-4.24-4.24 1.41-1.41 2.83 2.83 10-10L22 5.18zM12 20c-4.41 0-8-3.59-8-8s3.59-8 8-8c1.57 0 3.04.46 4.28 1.25l1.45-1.45C16.1 2.67 14.13 2 12 2 6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10h-2c0 4.41-3.59 8-8 8z',
    checklist: 'M3 5v14h18V5H3zm16 12H5V7h14v10zM7 9h2v2H7V9zm4 0h6v2h-6V9zm-4 4h2v2H7v-2zm4 0h6v2h-6v-2z',
    person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
    sync: 'M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z'
  };
  function icon(name, cls) {
    return h('span', { class: 'ic ' + (cls || ''), html: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="' + ICONS[name] + '"/></svg>' });
  }

  var layer = null;
  function overlay() {
    if (!layer) { layer = h('div', { id: 'overlay' }); document.body.appendChild(layer); }
    return layer;
  }

  // ---------------- popover menu ----------------
  // items: { label, onClick, danger, checked, disabled, sub:[items] } or { sep:true }.
  // Closes on outside press, Escape, or after an item runs.
  var openMenus = [];
  function closeMenus() { openMenus.splice(0).forEach(function (m) { m.remove(); if (m._onClose) m._onClose(); }); document.removeEventListener('pointerdown', outside, true); }
  function outside(e) { if (!openMenus.some(function (m) { return m.contains(e.target); })) closeMenus(); }
  function menu(at, items, opts) {
    opts = opts || {};
    if (!opts.sub) closeMenus();
    var m = h('div', { class: 'menu', role: 'menu' }); m._onClose = opts.onClose;
    items.forEach(function (it) {
      if (it.sep) { m.appendChild(h('div', { class: 'menu-sep' })); return; }
      if (it.head) { m.appendChild(h('div', { class: 'menu-head' }, it.head)); return; }
      var row = h('div', { class: 'mi' + (it.danger ? ' danger' : '') + (it.selected ? ' selected' : '') + ((it.icon || it.pad) ? ' has-ic' : '') + (it.disabled ? ' disabled' : ''), role: 'menuitem', 'data-label': it.label, tabindex: '-1',
        onclick: function (e) {
          e.stopPropagation();
          if (it.disabled) return;
          if (it.sub) { menu(row.getBoundingClientRect(), it.sub, { sub: true, side: true }); return; }
          closeMenus(); it.onClick();
        } },
        it.icon ? h('span', { class: 'mi-ic' }, icon(it.icon)) : it.pad ? h('span', { class: 'mi-ic' }) : null, it.checked !== undefined ? h('span', { class: 'mi-check' }, it.checked ? icon('check') : null) : null, h('span', { class: 'mi-label' }, it.label), it.sub ? icon('right') : null);
      m.appendChild(row);
    });
    overlay().appendChild(m);
    openMenus.push(m);
    var w = m.offsetWidth, hh = m.offsetHeight, x, y;
    if (opts.side) { x = at.right; y = at.top - 8; if (x + w > innerWidth) x = at.left - w; }
    else if (at.width !== undefined) { x = at.left; y = at.bottom; if (opts.alignRight) x = at.right - w; }
    else { x = at.x; y = at.y; }
    m.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, innerHeight - hh - 8)) + 'px';
    if (!opts.sub) setTimeout(function () { document.addEventListener('pointerdown', outside, true); });
    return m;
  }

  // ---------------- modal dialog ----------------
  var dialogs = [];
  function dialog(o) {
    var scrim = h('div', { class: 'scrim', onpointerdown: function (e) { if (e.target === scrim && !o.noScrimClose) close(true); } });
    var box = h('div', { class: 'dialog ' + (o.cls || ''), role: 'dialog', 'aria-label': o.title || '' });
    if (o.title) box.appendChild(h('div', { class: 'dialog-title' }, o.title));
    box.appendChild(o.body);
    if (o.onBox) o.onBox(box);
    var actions = h('div', { class: 'dialog-actions' });
    (o.actions || []).forEach(function (a) {
      actions.appendChild(h('button', { class: 'btn ' + (a.primary ? 'primary' : ''), 'data-act': a.label, onclick: function () { if (a.onClick() !== false) close(false); } }, a.label));
    });
    if (o.actions && o.actions.length) box.appendChild(actions);
    scrim.appendChild(box);
    overlay().appendChild(scrim);
    var d = { el: scrim, box: box, close: close };
    dialogs.push(d);
    function close(cancelled) {
      var i = dialogs.indexOf(d); if (i < 0) return;
      dialogs.splice(i, 1); scrim.remove();
      if (o.onClose) o.onClose(cancelled);
    }
    return d;
  }
  function closeTopDialog() { var d = dialogs[dialogs.length - 1]; if (d) { d.close(true); return true; } return false; }

  // ---------------- snackbar ----------------
  var snackEl = null, snackTimer = null;
  function snack(text, actionLabel, onAction) {
    if (snackEl) snackEl.remove();
    clearTimeout(snackTimer);
    snackEl = h('div', { class: 'snack', role: 'status' }, h('span', { class: 'snack-text' }, text),
      actionLabel ? h('button', { class: 'snack-act', onclick: function () { hideSnack(); onAction(); } }, actionLabel) : null);
    overlay().appendChild(snackEl);
    snackTimer = setTimeout(hideSnack, 7000);
  }
  function hideSnack() { if (snackEl) { snackEl.remove(); snackEl = null; } clearTimeout(snackTimer); }

  // ---------------- time ----------------
  function timeOptions() {
    var out = [];
    for (var m = 0; m < 24 * 60; m += 15) out.push(('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2));
    return out;
  }
  function parseTimeText(s) {
    var m = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?\s*$/i.exec(s);
    if (!m) return null;
    var hh = +m[1], mm = m[2] ? +m[2] : 0;
    if (mm > 59) return null;
    if (m[3]) { if (hh < 1 || hh > 12) return null; hh = hh % 12 + (m[3].toLowerCase() === 'p' ? 12 : 0); }
    else if (hh > 23) return null;
    return ('0' + hh).slice(-2) + ':' + ('0' + mm).slice(-2);
  }

  // ---------------- date / time / repeat picker ----------------
  // init: { date, time, repeat }. onDone receives the new { date, time, repeat }.
  function datePicker(anchor, init, onDone) {
    var st = { date: init.date, time: init.time, repeat: init.repeat };
    var vd = C.parseDate(st.date || C.today()); var vy = vd.getFullYear(), vm = vd.getMonth();
    var pop = h('div', { class: 'datepicker', role: 'dialog', 'aria-label': 'Date' });
    function draw() {
      pop.innerHTML = '';
      var title = C.MON[vm] + ' ' + vy;
      pop.appendChild(h('div', { class: 'dp-head' }, h('span', { class: 'dp-title' }, title),
        h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: function () { vm--; if (vm < 0) { vm = 11; vy--; } draw(); } }, icon('left')),
        h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: function () { vm++; if (vm > 11) { vm = 0; vy++; } draw(); } }, icon('right'))));
      var grid = h('div', { class: 'dp-grid' });
      C.DAY.forEach(function (d) { grid.appendChild(h('div', { class: 'dp-dow' }, d[0])); });
      var first = new Date(vy, vm, 1), start = new Date(vy, vm, 1 - first.getDay());
      for (var i = 0; i < 42; i++) {
        var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), s = C.ymd(d);
        grid.appendChild(h('button', { class: 'dp-day' + (d.getMonth() !== vm ? ' other' : '') + (s === C.today() ? ' today' : '') + (s === st.date ? ' sel' : ''),
          'data-date': s, onclick: (function (s) { return function () { st.date = s; draw(); }; })(s) }, String(d.getDate())));
      }
      pop.appendChild(grid);
      pop.appendChild(h('div', { class: 'dp-row', 'data-row': 'time', onclick: function (e) { pickTime(e.currentTarget); } }, icon('clock'),
        h('span', { class: 'dp-row-text' }, st.time ? C.timeLabel(st.time) : 'Add time'),
        st.time ? h('button', { class: 'icon-btn sm', 'aria-label': 'Clear time', onclick: function (e) { e.stopPropagation(); st.time = null; draw(); } }, icon('close')) : null));
      pop.appendChild(h('div', { class: 'dp-row', 'data-row': 'repeat', onclick: function () {
        if (!st.date) st.date = C.today();
        repeatDialog(st.repeat, function (r) { st.repeat = r; draw(); });
      } }, icon('repeat'), h('span', { class: 'dp-row-text' }, st.repeat ? C.repeatLabel(st.repeat) : 'Does not repeat')));
      pop.appendChild(h('div', { class: 'dp-actions' },
        h('button', { class: 'btn', 'data-act': 'Clear', onclick: function () { finish(); onDone({ date: null, time: null, repeat: null }); } }, 'Clear'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn', 'data-act': 'Cancel', onclick: finish }, 'Cancel'),
        h('button', { class: 'btn primary', 'data-act': 'OK', onclick: function () {
          finish();
          if (!st.date) onDone({ date: null, time: null, repeat: null });
          else onDone({ date: st.date, time: st.time, repeat: st.repeat });
        } }, 'OK')));
    }
    function pickTime(rowEl) {
      var items = timeOptions().map(function (t) { return { label: C.timeLabel(t), checked: t === st.time, onClick: function () { st.time = t; if (!st.date) st.date = C.today(); draw(); } }; });
      var m = menu(rowEl.getBoundingClientRect(), items, { sub: true });
      m.classList.add('time-menu');
      m.style.top = Math.max(8, Math.min(rowEl.getBoundingClientRect().bottom, innerHeight - m.offsetHeight - 8)) + 'px';
      var sel = m.querySelector('.mi-check svg'); if (sel) sel.closest('.mi').scrollIntoView({ block: 'center' });
    }
    function outsideDown(e) {
      if (pop.contains(e.target) || e.target.closest('.menu,.dialog')) return;
      finish();
    }
    function finish() { pop.remove(); document.removeEventListener('pointerdown', outsideDown, true); closeMenus(); }
    pop.addEventListener('pointerdown', function (e) { if (!e.target.closest('.dp-row[data-row=time]')) closeMenus(); });
    draw();
    overlay().appendChild(pop);
    var r = anchor.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8)) + 'px';
    setTimeout(function () { document.addEventListener('pointerdown', outsideDown, true); });
    return { close: finish };
  }

  function repeatDialog(rule, onDone) {
    var r = rule ? JSON.parse(JSON.stringify(rule)) : null;
    var st = { freq: r ? r.freq : 'none', interval: r ? r.interval : 1, byDay: r && r.byDay ? r.byDay.slice() : [], end: r ? r.end : { type: 'never' } };
    var body = h('div', { class: 'repeat-body' });
    function draw() {
      body.innerHTML = '';
      var sel = h('select', { class: 'field', 'aria-label': 'Repeat', onchange: function (e) { st.freq = e.target.value; draw(); } },
        [['none', 'Does not repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']].map(function (o) {
          return h('option', { value: o[0], selected: o[0] === st.freq }, o[1]);
        }));
      body.appendChild(sel);
      if (st.freq === 'none') return;
      var unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[st.freq];
      body.appendChild(h('div', { class: 'rp-row' }, h('span', null, 'Repeat every'),
        h('input', { class: 'field num', type: 'number', min: '1', value: String(st.interval), 'aria-label': 'Interval', oninput: function (e) { st.interval = Math.max(1, parseInt(e.target.value, 10) || 1); } }),
        h('span', null, unit + (st.interval === 1 ? '' : 's'))));
      if (st.freq === 'weekly') {
        body.appendChild(h('div', { class: 'rp-days' }, C.DAY.map(function (d, i) {
          return h('button', { class: 'rp-day' + (st.byDay.indexOf(i) >= 0 ? ' on' : ''), 'aria-label': d, 'data-day': i, onclick: function () {
            var k = st.byDay.indexOf(i); if (k >= 0) st.byDay.splice(k, 1); else st.byDay.push(i); draw();
          } }, d[0]);
        })));
      }
      body.appendChild(h('div', { class: 'rp-ends' }, h('div', { class: 'rp-label' }, 'Ends'),
        endRow('never', 'Never'),
        endRow('date', 'On', h('input', { class: 'field', type: 'date', 'aria-label': 'End date', value: st.end.type === 'date' ? st.end.date : C.addDays(C.today(), 30),
          onfocus: function () { st.end = { type: 'date', date: this.value }; }, oninput: function (e) { st.end = { type: 'date', date: e.target.value }; } })),
        endRow('count', 'After', h('input', { class: 'field num', type: 'number', min: '1', 'aria-label': 'Occurrences', value: String(st.end.type === 'count' ? st.end.count : 5),
          onfocus: function () { st.end = { type: 'count', count: +this.value || 1 }; }, oninput: function (e) { st.end = { type: 'count', count: Math.max(1, parseInt(e.target.value, 10) || 1) }; } }), ' occurrences')));
    }
    function endRow(type, label, extra, tail) {
      return h('label', { class: 'rp-end' }, h('input', { type: 'radio', name: 'rp-end', checked: st.end.type === type, 'data-end': type, onchange: function () {
        st.end = type === 'never' ? { type: 'never' } : type === 'date' ? { type: 'date', date: body.querySelector('input[type=date]').value } : { type: 'count', count: +body.querySelector('input[aria-label=Occurrences]').value || 1 };
      } }), h('span', null, label), extra, tail);
    }
    draw();
    dialog({ title: 'Repeat', cls: 'repeat-dialog', body: body, actions: [
      { label: 'Cancel', onClick: function () {} },
      { label: 'Done', primary: true, onClick: function () {
        if (st.freq === 'none') { onDone(null); return; }
        var out = { freq: st.freq, interval: st.interval, end: st.end };
        if (st.freq === 'weekly' && st.byDay.length) out.byDay = st.byDay.slice().sort();
        onDone(out);
      } }] });
  }

  root.TasksUI = { h: h, icon: icon, menu: menu, closeMenus: closeMenus, dialog: dialog, closeTopDialog: closeTopDialog, snack: snack, hideSnack: hideSnack,
    datePicker: datePicker, repeatDialog: repeatDialog, overlay: overlay, parseTimeText: parseTimeText, dialogCount: function () { return dialogs.length; } };
})(window);
