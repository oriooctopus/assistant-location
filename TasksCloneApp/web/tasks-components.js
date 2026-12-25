// Shared components (no layout assumptions): element helper, icons, popover menu, modal
// dialog, snackbar, date/time picker and repeat dialog. Both the desktop and the future
// phone layout build on these.
(function (root) {
  'use strict';
  var C = root.TasksCore;

  // Text fields that become a title or details are capped at what the server accepts.
  var LIMIT_BY_LABEL = { Title: C.LIMITS.title, 'List title': C.LIMITS.title, Details: C.LIMITS.details, 'Add subtasks': C.LIMITS.title };
  function h(tag, a) {
    var el = document.createElement(tag);
    a = a || {};
    var cap = (tag === 'input' || tag === 'textarea') && LIMIT_BY_LABEL[a['aria-label']];
    if (cap) el.maxLength = cap;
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
    clip: 'M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5c0-1.38 1.12-2.5 2.5-2.5s2.5 1.12 2.5 2.5v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z',
    file: 'M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z',
    warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
    del: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4h-3.5zM10 11v6h1.5v-6zm2.5 0v6H14v-6z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    event: 'M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z',
    clock: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
    notes: 'M3 18h12v-2H3v2zM3 6v2h18V6H3zm0 7h18v-2H3v2z',
    sub: 'M19 15l-6 6-1.42-1.42L15.17 16H4V4h2v10h9.17l-3.59-3.58L13 9l6 6z',
    target: 'M16.51 3.52A9.6 9.6 0 1 0 20.48 7.49L19.06 8.24A8 8 0 1 1 15.76 4.94zM13.40 6.78A5.4 5.4 0 1 0 17.22 10.60L15.77 10.99A3.9 3.9 0 1 1 13.01 8.23zM8 12.1l1.2-1.2 2.3 2.3 9-9.4 1.3 1.2L11.5 15.6z',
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
  // Closes on the click, not on pointerdown: a scrim removed under a finger lets the click hit what is beneath it.
  // The press must also start on the scrim, so a text selection dragged out of a field does not close the dialog.
  function onScrimTap(scrim, close) {
    var down = false;
    scrim.addEventListener('pointerdown', function (e) { down = e.target === scrim; });
    scrim.addEventListener('click', function (e) { if (down && e.target === scrim) close(); });
  }
  function closeMenus() { openMenus.splice(0).forEach(function (m) { m.remove(); if (m._onClose) m._onClose(); }); document.removeEventListener('pointerdown', outside, true); }
  function outside(e) { if (!openMenus.some(function (m) { return m.contains(e.target); })) closeMenus(); }
  function menu(at, items, opts) {
    opts = opts || {};
    if (!opts.sub) closeMenus();
    var m = h('div', { class: 'menu' + (opts.cls ? ' ' + opts.cls : ''), role: 'menu' }); m._onClose = opts.onClose;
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
        it.icon ? h('span', { class: 'mi-ic' }, icon(it.icon)) : it.pad ? h('span', { class: 'mi-ic' }) : null, it.checked !== undefined ? h('span', { class: 'mi-check' }, it.checked ? icon('check') : null) : null, h('span', { class: 'mi-label' }, it.label), it.hint ? h('span', { class: 'mi-hint' }, it.hint) : null, it.sub ? icon('right') : null);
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
    var scrim = h('div', { class: 'scrim' });
    if (!o.noScrimClose) onScrimTap(scrim, function () { close(true); });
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
  // Plain notice for a write the server rejected: names the task when known, never the server's text.
  function rejectNotice(store, r) {
    console.warn('change rejected: ' + r.error);
    var t = r.type === 'task.create' ? r.op : store.state().tasks[r.op.id];
    return t && t.title ? 'Not saved: ' + t.title : 'Not saved';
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

  // ---------------- anchored popovers (calendar, time list, select menu) ----------------
  // One open at a time. They sit above dialogs (z-index in tasks-desktop.css) and close on an outside press;
  // the anchor field is exempt so its own click handler can toggle without close-then-reopen flicker.
  var pops = [];
  function closePops() { var any = pops.length > 0; pops.splice(0).forEach(function (p) { p.el.remove(); document.removeEventListener('pointerdown', p.out, true); if (p.onClose) p.onClose(); }); return any; }
  function popover(el, anchor, o) {
    closePops();
    el.classList.add('pop');
    overlay().appendChild(el);
    var p = { el: el, onClose: o.onClose, out: function (e) { if (!el.contains(e.target) && !(anchor && anchor.contains(e.target))) closePops(); } };
    pops.push(p);
    var r = anchor.getBoundingClientRect(), hh = el.offsetHeight, w = el.offsetWidth;
    var top = r.bottom + (o.gap || 0);
    // Below the anchor unless it would run off the viewport, then above (the list-menu reference opens upward).
    if (top + hh > innerHeight - 8) top = Math.max(8, r.top - (o.gap || 0) - hh);
    el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    el.style.top = top + 'px';
    setTimeout(function () { document.addEventListener('pointerdown', p.out, true); });
    return p;
  }
  var MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // "December 6", with the year only when it is not the current one (the reference fields show bare month and day).
  function longDate(s) { var d = C.parseDate(s); return MONTH_FULL[d.getMonth()] + ' ' + d.getDate() + (d.getFullYear() !== C.parseDate(C.today()).getFullYear() ? ', ' + d.getFullYear() : ''); }
  function shortDate(s) { var d = C.parseDate(s); return C.MON[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear(); }

  // Month grid. o.sel is the picked date (or null), o.onPick(date) fires on a day press. Six rows are always
  // rendered so the popover height does not jump between months (the reference reserves them too).
  function calendar(o) {
    var vd = C.parseDate(o.sel || C.today()), vy = vd.getFullYear(), vm = vd.getMonth();
    var el = h('div', { class: 'cal', role: 'region', 'aria-label': 'Calendar' });
    function draw() {
      el.innerHTML = '';
      el.appendChild(h('div', { class: 'cal-head' }, h('span', { class: 'cal-title' }, MONTH_FULL[vm] + ' ' + vy),
        h('span', { class: 'cal-nav' },
          h('button', { class: 'cal-btn', 'aria-label': 'Previous month', onclick: function () { vm--; if (vm < 0) { vm = 11; vy--; } draw(); } }, icon('left')),
          h('button', { class: 'cal-btn', 'aria-label': 'Next month', onclick: function () { vm++; if (vm > 11) { vm = 0; vy++; } draw(); } }, icon('right')))));
      var tb = h('tbody'), first = new Date(vy, vm, 1), start = new Date(vy, vm, 1 - first.getDay());
      // Only rows that touch the month are drawn; the .cal box keeps the six-row height (302px in the reference).
      var last = new Date(vy, vm + 1, 0).getDate();
      for (var r = 0; r < 6 && r * 7 < first.getDay() + last; r++) {
        var tr = h('tr');
        for (var c = 0; c < 7; c++) {
          var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + r * 7 + c), s = C.ymd(d);
          tr.appendChild(h('td', null, h('button', { class: 'cal-day' + (d.getMonth() !== vm ? ' other' : '') + (s === C.today() ? ' today' : '') + (s === o.sel ? ' sel' : ''),
            'data-date': s, onclick: (function (s) { return function () { o.sel = s; draw(); o.onPick(s); }; })(s) }, String(d.getDate()))));
        }
        tb.appendChild(tr);
      }
      el.appendChild(h('table', { class: 'cal-grid', role: 'grid' }, h('thead', null, h('tr', null, C.DAY.map(function (d) { return h('th', null, h('div', null, d[0])); }))), tb));
    }
    draw();
    return el;
  }
  function calendarPopover(anchor, sel, onPick) {
    var cal = calendar({ sel: sel, onPick: function (s) { closePops(); onPick(s); } });
    popover(h('div', { class: 'pop-cal' }, cal), anchor, { gap: 8 });
  }

  // Half-hour time list, 200px tall, selected row centred. cur may be null (nothing chosen): 9:00 AM is then the
  // highlighted row, as in the reference with an empty time field.
  function timeList(anchor, cur, onPick) {
    var opts = []; for (var m = 0; m < 1440; m += 30) opts.push(('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2));
    var hi = cur || '09:00';
    var el = h('div', { class: 'tl', role: 'listbox', 'aria-label': 'List of time values' }, opts.map(function (t) {
      return h('div', { class: 'tl-opt' + (t === hi ? ' sel' : ''), role: 'option', 'data-time': t, onclick: function () { closePops(); onPick(t); } }, C.timeLabel(t));
    }));
    popover(el, anchor, { gap: 8 });
    var i = opts.indexOf(hi); if (i >= 0) el.scrollTop = i * 40 - 80;
  }

  // Dropdown for the select-style fields (repeat presets, unit, list). items: [{label, value}], cur: value.
  function selectMenu(anchor, items, cur, onPick, o) {
    o = o || {};
    var el = h('div', { class: 'sm', role: 'listbox' }, items.map(function (it) {
      return h('div', { class: 'sm-opt' + (it.value === cur ? ' sel' : ''), role: 'option', 'data-value': it.value, onclick: function () { closePops(); onPick(it.value); } }, it.label);
    }));
    if (o.width) el.style.width = o.width + 'px'; else el.style.width = anchor.getBoundingClientRect().width + 'px';
    return popover(el, anchor, { gap: 0 });
  }

  // ---------------- inline date dialog (calendar, time, repeat) ----------------
  // The reference pins this to the top right of the window. init: { date, time, repeat }; onDone gets the new
  // { date, time, repeat }. An empty date on Done clears the whole due setting.
  function datePicker(init, onDone, onClose) {
    var st = { date: init.date, time: init.time, repeat: init.repeat };
    var timeIn = h('input', { class: 'dd-time', 'aria-label': 'Set time', placeholder: 'Set time', value: st.time ? C.timeLabel(st.time) : '',
      onfocus: function () { timeList(timeIn.parentNode, st.time, setTime); },
      onclick: function () { if (!document.querySelector('.tl')) timeList(timeIn.parentNode, st.time, setTime); },
      onchange: function () {
        if (!timeIn.value.trim()) { st.time = null; return; }
        var t = parseTimeText(timeIn.value); if (t) { st.time = t; if (!st.date) st.date = C.today(); }
        timeIn.value = st.time ? C.timeLabel(st.time) : '';
      },
      onkeydown: function (e) { if (e.key === 'Enter') { timeIn.blur(); closePops(); } } });
    function setTime(t) { st.time = t; if (!st.date) st.date = C.today(); timeIn.value = C.timeLabel(t); }
    var cal = calendar({ sel: st.date, onPick: function (s) { st.date = s; } });
    var repBtn = h('button', { class: 'dd-repeat', 'data-act': 'Repeat', onclick: openRepeat }, st.repeat ? C.repeatLabel(st.repeat) : 'Repeat');
    var body = h('div', { class: 'dd' }, cal,
      h('div', { class: 'dd-row' }, h('span', { class: 'dd-ic' }, icon('clock')), h('div', { class: 'dd-field' }, timeIn)),
      h('div', { class: 'dd-row' }, h('span', { class: 'dd-ic' }, icon('repeat')), repBtn));
    var d = dialog({ cls: 'dd-dialog', title: 'Date picker', body: body, actions: [
      { label: 'Cancel', onClick: function () {} },
      { label: 'Done', primary: true, onClick: function () {
        if (!st.date) onDone({ date: null, time: null, repeat: null });
        else onDone({ date: st.date, time: st.time, repeat: st.repeat });
      } }], onClose: function () { closePops(); if (onClose) onClose(); } });
    d.box.removeChild(d.box.querySelector('.dialog-title'));
    // The repeat dialog takes this one's place (same corner) and hands the rule and start date back.
    function openRepeat() {
      if (!st.date) st.date = C.today();
      d.el.style.display = 'none';
      repeatDialog(st.repeat, st.date, function (r, start, time) { st.repeat = r; st.date = start; st.time = time; timeIn.value = time ? C.timeLabel(time) : ''; var nc = calendar({ sel: st.date, onPick: function (s) { st.date = s; } }); cal.parentNode.replaceChild(nc, cal); cal = nc; repBtn.textContent = r ? C.repeatLabel(r) : 'Repeat'; },
        { time: st.time, onClose: function () { d.el.style.display = ''; } });
    }
    return d;
  }

  // ---------------- deadline ----------------
  function deadlinePicker(current, onDone, onClose) {
    var picked = current || C.addDays(C.today(), 1);
    dialog({ cls: 'dl-dialog', title: 'Deadline', body: calendar({ sel: picked, onPick: function (s) { picked = s; } }),
      onBox: function (box) { box.removeChild(box.querySelector('.dialog-title')); }, onClose: onClose,
      actions: [{ label: 'Cancel', onClick: function () {} }, { label: 'Done', primary: true, onClick: function () { onDone(picked); } }] });
  }
  // The pill under a title; onClear adds the x that removes the deadline.
  function deadlineChip(d, onOpen, onClear) {
    var cls = 'chip dl-chip' + (d < C.today() ? ' overdue' : '');
    var main = h('button', { class: onClear ? 'chip-main' : cls, 'data-act': 'Deadline', onclick: onOpen }, icon('target'), h('span', null, C.deadlineLabel(d)));
    if (!onClear) return main;
    return h('span', { class: cls }, main, h('button', { class: 'chip-x', 'aria-label': 'Clear deadline', onclick: onClear }, icon('close')));
  }

  // ---------------- attachments ----------------
  // Must run inside the click that asked for it, or the browser refuses to open the file dialog.
  function pickFiles(store, taskId) {
    var input = h('input', { type: 'file', multiple: true, class: 'file-input', onchange: function () {
      var big = [];
      Array.prototype.forEach.call(input.files, function (f) { if (f.size > C.LIMITS.file) big.push(f.name); else store.attach(taskId, f); });
      if (big.length) snack('Over 25 MB, not attached: ' + big.join(', '));
      input.remove();
    }, oncancel: function () { input.remove(); } });
    Array.prototype.forEach.call(document.querySelectorAll('.file-input'), function (e) { e.remove(); });
    document.body.appendChild(input);
    input.click();
  }
  // Only raster images are ever rendered here: the page holds the token, so uploaded markup (SVG, HTML) stays inert bytes.
  var RASTER = /^image\/(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i;
  // Long names lose their middle, never the extension.
  function attName(name) {
    var tail = (/\.[^.]{1,8}$/.exec(name) || [''])[0].length + 4, cut = name.length > tail ? name.length - tail : name.length;
    return h('span', { class: 'att-name' }, h('span', { class: 'att-head' }, name.slice(0, cut)), h('span', { class: 'att-tail' }, name.slice(cut)));
  }
  function viewer(name) {
    var box = h('div', { class: 'viewer', role: 'dialog', 'aria-label': name }, h('div', { class: 'spin viewer-spin', role: 'progressbar' }),
      h('button', { class: 'viewer-close', 'aria-label': 'Close', onclick: function () { close(); } }, icon('close')));
    var url = null;
    function key(e) { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } }
    function close() { box.remove(); if (url) URL.revokeObjectURL(url); document.removeEventListener('keydown', key, true); }
    document.addEventListener('keydown', key, true);
    overlay().appendChild(box);
    box.lastChild.focus();
    return { close: close, show: function (blob) {
      if (!box.isConnected) return;
      url = URL.createObjectURL(blob);
      box.querySelector('.viewer-spin').remove();
      box.appendChild(h('img', { src: url, alt: name }));
    } };
  }
  function handOff(att, blob) {
    var file = new File([blob], att.name, { type: att.mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      var share = function () {
        navigator.share({ files: [file] }).catch(function (e) {
          if (e.name === 'AbortError') return; // the share sheet was dismissed
          if (e.name !== 'NotAllowedError') throw e;
          snack(att.name, 'Share', share); // the download outlasted the tap; this one is a fresh tap
        });
      };
      return share();
    }
    var url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    h('a', { href: url, download: att.name }).click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function openAttachment(store, att, el) {
    var view = RASTER.test(att.mime) ? viewer(att.name) : null;
    if (el) el.classList.add('busy');
    var done = function () { if (el) el.classList.remove('busy'); };
    var fail = function (text) { done(); if (view) view.close(); snack(text); };
    store.fileBlob(att).then(function (blob) {
      if (!blob) return fail('File not uploaded yet');
      done();
      if (view) view.show(blob); else handOff(att, blob);
    }, function (e) { console.error(e); fail('Can\u2019t reach the server'); });
  }
  function uploadMark(state) {
    return state === 'uploading' ? h('span', { class: 'spin att-spin', role: 'progressbar', 'aria-label': 'Uploading' })
      : state === 'failed' ? icon('warn', 'att-warn') : null;
  }
  // Named chip: opens the file; x detaches; a failed upload adds Retry.
  function attachmentChip(store, taskId, att) {
    var state = store.uploadState(att.id);
    var chip = h('span', { class: 'chip att-chip' + (state ? ' ' + state : ''), 'data-file': att.id },
      h('button', { class: 'chip-main', 'data-act': 'Open attachment', onclick: function () { openAttachment(store, att, chip); } },
        uploadMark(state) || icon('file', 'att-file'), attName(att.name)),
      state === 'failed' ? h('button', { class: 'chip-x chip-retry', 'aria-label': 'Retry upload', title: 'Retry upload', 'data-act': 'Retry upload', onclick: function () { store.retryUploads(); } }, icon('sync')) : null,
      h('button', { class: 'chip-x', 'aria-label': 'Remove ' + att.name, onclick: function () { store.dispatch('task.detach', { id: taskId, fileId: att.id }); } }, icon('close')));
    return chip;
  }
  // The icon-only paperclip pill on a list row.
  function clipPill(store, task) {
    var states = task.attachments.map(function (a) { return store.uploadState(a.id); });
    var state = states.indexOf('failed') >= 0 ? 'failed' : states.indexOf('uploading') >= 0 ? 'uploading' : null;
    var pill = h('button', { class: 'chip clip-pill' + (state ? ' ' + state : ''), 'data-act': 'Attachments', 'aria-label': 'Attachments', onclick: function () {
      if (task.attachments.length === 1 && state !== 'failed') return openAttachment(store, task.attachments[0], pill);
      var items = task.attachments.map(function (a) { return { label: a.name, onClick: function () { openAttachment(store, a, pill); } }; });
      if (state === 'failed') items.push({ sep: true }, { label: 'Retry upload', onClick: function () { store.retryUploads(); } });
      menu(pill.getBoundingClientRect(), items);
    } }, uploadMark(state) || icon('clip'));
    return pill;
  }

  // ---------------- print ----------------
  // view: C.listView. The sheet exists only while printing; print() runs inside the click.
  function printList(title, view) {
    // Finished subtasks still belong under their open parent (struck through), in their own order.
    var subtasks = function (g) {
      return g.subs.concat(view.done.filter(function (t) { return t.parentId === g.task.id; })).sort(function (a, b) { return a.position - b.position; });
    };
    function row(t, sub) {
      return h('div', { class: 'pr-row' + (sub ? ' sub' : '') + (t.completed ? ' done' : '') },
        h('span', { class: 'pr-circle' }, h('span')), h('span', { class: 'pr-title' }, t.title),
        t.starred ? icon('star', 'pr-star') : null);
    }
    var sheet = h('div', { class: 'print-root' }, h('div', { class: 'pr-head' }, h('div', { class: 'pr-brand' }, 'TASKS'), h('div', { class: 'pr-list' }, title)),
      view.open.map(function (g) { return [row(g.task), subtasks(g).map(function (s) { return row(s, true); })]; }));
    Array.prototype.forEach.call(document.querySelectorAll('.print-root'), function (e) { e.remove(); });
    document.body.appendChild(sheet);
    document.body.classList.add('printing');
    var done = function () { sheet.remove(); document.body.classList.remove('printing'); root.removeEventListener('afterprint', done); };
    root.addEventListener('afterprint', done);
    root.print();
  }

  // ---------------- clean up old tasks ----------------
  function cleanUp(store, listId) {
    var stale = C.staleTasks(store.state(), listId);
    stale.roots.forEach(function (t) { store.dispatch('task.complete', { id: t.id }); });
    snack(stale.count + (stale.count === 1 ? ' task completed' : ' tasks completed'), 'Undo', function () {
      stale.roots.forEach(function (t) { store.dispatch('task.uncomplete', { id: t.id }); });
    });
  }

  // ---------------- opening a task or list from outside (widget taps) ----------------
  var cancelOpen = null;
  // target: { kind: 'task'|'list', id }. One that isn't on this device yet is synced first; any tap drops it.
  function openTarget(store, target, show) {
    if (target.kind !== 'task' && target.kind !== 'list') throw new Error('unknown target ' + JSON.stringify(target));
    if (cancelOpen) cancelOpen();
    var known = function () {
      var S = store.state();
      if (target.kind === 'list') return C.listLive(S, target.id);
      var t = S.tasks[target.id];
      return !!t && C.taskLive(S, t);
    };
    if (known()) return show();
    var wait = h('div', { class: 'spin open-wait', role: 'progressbar', 'aria-label': 'Opening' });
    var cancelled = false, cancel = cancelOpen = function () {
      cancelled = true; wait.remove(); cancelOpen = null;
      document.removeEventListener('pointerdown', cancel, true); document.removeEventListener('keydown', cancel, true);
    };
    document.addEventListener('pointerdown', cancel, true); document.addEventListener('keydown', cancel, true);
    overlay().appendChild(wait);
    // A sync already in flight may predate the task, so a miss gets one more round.
    store.sync().then(function () { return known() ? null : store.sync(); }).then(function () {
      if (cancelled) return;
      cancel();
      if (known()) show();
      else if (store.status().error) snack('Can\u2019t reach the server');
      else snack(target.kind === 'task' ? 'Task not found' : 'List not found');
    });
  }

  // ---------------- repeat dialog ----------------
  // rule: current rule or null; start: the first-occurrence date. onDone(rule, start). o.center puts it mid-window
  // (create dialog); otherwise it takes the top-right corner like the date dialog.
  var UNITS = [{ label: 'day', value: 'daily' }, { label: 'week', value: 'weekly' }, { label: 'month', value: 'monthly' }, { label: 'year', value: 'yearly' }];
  // Default "On" date and "After" count when the ends row is first chosen. 30 days / 30 occurrences come from the
  // reference for daily; the weekly 91 days (13 weeks) is one reading; monthly and yearly are guesses.
  var END_DAYS = { daily: 30, weekly: 91, monthly: 365, yearly: 365 * 5 };
  function repeatDialog(rule, start, onDone, o) {
    o = o || {};
    // o.time is the due time; the dialog edits it too (a "Set time" row), handed back as onDone's third argument.
    var st = { time: o.time || null, freq: rule ? rule.freq : 'daily', interval: rule ? rule.interval : 1, byDay: rule && rule.byDay ? rule.byDay.slice() : [], start: start,
      end: rule ? JSON.parse(JSON.stringify(rule.end)) : { type: 'never' } };
    var endDate = st.end.type === 'date' ? st.end.date : C.addDays(st.start, END_DAYS[st.freq]), endCount = st.end.type === 'count' ? st.end.count : 30;
    var body = h('div', { class: 'rp' });
    function draw() {
      body.innerHTML = '';
      var numIn = h('input', { class: 'rr-num', 'aria-label': 'Recurrence interval', value: String(st.interval), maxlength: '3', oninput: function (e) { st.interval = C.clampInterval(e.target.value); },
        onchange: function (e) { e.target.value = String(st.interval); } });
      var unit = h('div', { class: 'rr-unit', role: 'combobox', tabindex: '0', 'data-act': 'Unit', onclick: function () {
        selectMenu(unit, UNITS, st.freq, function (v) { st.freq = v; if (v === 'weekly' && !st.byDay.length) st.byDay = [C.parseDate(st.start).getDay()]; if (st.end.type !== 'date') endDate = C.addDays(st.start, END_DAYS[v]); draw(); });
      } }, h('span', { class: 'rr-unit-text' }, UNITS.filter(function (u) { return u.value === st.freq; })[0].label), icon('dropDown'));
      body.appendChild(h('div', { class: 'rr-sec' }, h('div', { class: 'rr-label' }, 'Repeats every'), h('div', { class: 'rr-line' }, h('div', { class: 'rr-numbox' }, numIn), unit)));
      if (st.freq === 'weekly') {
        body.appendChild(h('div', { class: 'rr-sec rr-days' }, C.DAY.map(function (d, i) {
          return h('button', { class: 'rr-day' + (st.byDay.indexOf(i) >= 0 ? ' on' : ''), 'aria-label': ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i], 'data-day': i, onclick: function () {
            var k = st.byDay.indexOf(i); if (k >= 0) { if (st.byDay.length > 1) st.byDay.splice(k, 1); } else st.byDay.push(i); draw();
          } }, d[0]);
        })));
      }
      var timeIn = h('input', { class: 'rr-timein', 'aria-label': 'Set time', placeholder: 'Set time', value: st.time ? C.timeLabel(st.time) : '',
        onfocus: function () { timeIn.select(); timeList(timeIn.parentNode, st.time, function (t) { st.time = t; timeIn.value = C.timeLabel(t); }); },
        onchange: function () { var t = timeIn.value.trim() ? parseTimeText(timeIn.value) : null; if (t || !timeIn.value.trim()) st.time = t; timeIn.value = st.time ? C.timeLabel(st.time) : ''; },
        onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); timeIn.blur(); closePops(); } } });
      body.appendChild(h('div', { class: 'rr-sec rr-time' }, h('div', { class: 'rr-timef' }, timeIn)));
      var startBtn = h('button', { class: 'rr-date', 'aria-label': 'Start date', 'data-act': 'Start date', onclick: function () {
        calendarPopover(startBtn, st.start, function (s) { st.start = s; if (st.end.type !== 'date') endDate = C.addDays(s, END_DAYS[st.freq]); draw(); });
      } }, longDate(st.start));
      body.appendChild(h('div', { class: 'rr-sec' }, h('div', { class: 'rr-label' }, 'Starts'), h('div', { class: 'rr-line' }, startBtn)));
      var endBtn = h('button', { class: 'rr-date', 'aria-label': 'Date on', 'data-act': 'End date', disabled: st.end.type !== 'date', onclick: function () {
        calendarPopover(endBtn, endDate, function (s) { endDate = s; st.end = { type: 'date', date: s }; draw(); });
      } }, shortDate(endDate));
      var cnt = h('input', { class: 'rr-num', 'aria-label': 'Occurrence count', disabled: st.end.type !== 'count', value: String(endCount), oninput: function (e) { endCount = Math.max(1, parseInt(e.target.value, 10) || 1); st.end = { type: 'count', count: endCount }; } });
      function radio(type, label, extra) {
        return h('label', { class: 'rr-end' }, h('input', { type: 'radio', name: 'rr-end', checked: st.end.type === type, 'data-end': type, onchange: function () {
          st.end = type === 'never' ? { type: 'never' } : type === 'date' ? { type: 'date', date: endDate } : { type: 'count', count: endCount }; draw();
        } }), h('span', { class: 'rr-radio' }), h('span', { class: 'rr-end-label' }, label), extra);
      }
      body.appendChild(h('div', { class: 'rr-sec' }, h('div', { class: 'rr-label' }, 'Ends'), h('div', { class: 'rr-ends', role: 'radiogroup' },
        radio('never', 'Never'), radio('date', 'On', endBtn), radio('count', 'After', h('span', { class: 'rr-count' }, h('span', { class: 'rr-numbox' }, cnt), h('span', { class: 'rr-occ' }, 'occurrences'))))));
    }
    draw();
    return dialog({ title: 'Repeats every', cls: 'rr-dialog' + (o.center ? ' center' : ''), body: body, onClose: function () { closePops(); if (o.onClose) o.onClose(); }, onBox: function (box) { box.removeChild(box.querySelector('.dialog-title')); }, actions: [
      { label: 'Cancel', onClick: function () {} },
      { label: 'Done', primary: true, onClick: function () {
        var out = { freq: st.freq, interval: st.interval, end: st.end };
        if (st.freq === 'weekly') out.byDay = st.byDay.slice().sort();
        onDone(out, st.start, st.time);
      } }] });
  }

  root.TasksUI = { deadlinePicker: deadlinePicker, deadlineChip: deadlineChip, pickFiles: pickFiles, attachmentChip: attachmentChip, clipPill: clipPill,
    printList: printList, cleanUp: cleanUp, openTarget: openTarget, h: h, icon: icon, menu: menu, closeMenus: closeMenus, dialog: dialog, closeTopDialog: closeTopDialog, snack: snack, rejectNotice: rejectNotice, hideSnack: hideSnack,
    datePicker: datePicker, repeatDialog: repeatDialog, calendarPopover: calendarPopover, timeList: timeList, selectMenu: selectMenu, closePops: closePops, onScrimTap: onScrimTap, longDate: longDate, overlay: overlay, parseTimeText: parseTimeText, dialogCount: function () { return dialogs.length; } };
})(window);
