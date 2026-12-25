// Tasks core: pure state logic, no DOM, no network. Loaded as a classic script
// (window.TasksCore) and via vm in WebPagesTests. The op vocabulary and field names
// mirror the server (tasks-clone/README.md); applyOp is the optimistic twin of the
// server's handlers, and the server's rows replace ours on the next pull.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.TasksCore = factory(root);
})(this, function (root) {
  'use strict';

  // Mirrors the server's validation (tasks-clone/store.mjs, repeat.mjs): longer text or a bigger interval is rejected there.
  var LIMITS = { title: 1000, details: 100000, interval: 999, file: 25 * 1024 * 1024, fileName: 255 };
  function clampInterval(v) { v = parseInt(v, 10); return Math.min(LIMITS.interval, Math.max(1, v || 1)); }

  var env = { now: function () { return Date.now(); }, uid: uuid };
  function uuid() {
    var b = new Uint8Array(16);
    root.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  // ---------------- dates and repeat (port of the server's repeat.mjs) ----------------
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymd(new Date(env.now())); }
  function addDays(s, n) { var d = parseDate(s); d.setDate(d.getDate() + n); return ymd(d); }
  function parseDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function dim(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }

  function nextOccurrence(rule, dueDate) {
    var p = dueDate.split('-'), y = +p[0], m = +p[1] - 1, day = +p[2];
    var d = new Date(Date.UTC(y, m, day));
    var next = Object.assign({}, rule), out;
    if (rule.freq === 'daily') out = new Date(d.getTime() + rule.interval * 86400000);
    else if (rule.freq === 'weekly') {
      var days = rule.byDay && rule.byDay.length ? Array.from(new Set(rule.byDay)).sort(function (a, b) { return a - b; }) : [d.getUTCDay()];
      var dow = d.getUTCDay();
      var later = days.find(function (x) { return x > dow; });
      out = new Date(d.getTime() + (later !== undefined ? later - dow : rule.interval * 7 - dow + days[0]) * 86400000);
    } else if (rule.freq === 'monthly') {
      var anchor = rule.anchorDay || day, idx = m + rule.interval;
      var ny = y + Math.floor(idx / 12), nm = idx % 12;
      out = new Date(Date.UTC(ny, nm, Math.min(anchor, dim(ny, nm)))); next.anchorDay = anchor;
    } else {
      var a2 = rule.anchorDay || day, ny2 = y + rule.interval;
      out = new Date(Date.UTC(ny2, m, Math.min(a2, dim(ny2, m)))); next.anchorDay = a2;
    }
    var date = out.toISOString().slice(0, 10);
    if (!/^\d{4}-/.test(date)) return null; // ran past year 9999: the series is over
    if (rule.end.type === 'date' && date > rule.end.date) return null;
    if (rule.end.type === 'count') {
      if (rule.end.count <= 1) return null;
      next.end = { type: 'count', count: rule.end.count - 1 };
    }
    return { date: date, rule: next };
  }

  // ---------------- state ----------------
  // lists / tasks are objects keyed by id; rows are replaced, never mutated.
  function newState() { return { lists: {}, tasks: {} }; }
  function copyState(S) { return { lists: Object.assign({}, S.lists), tasks: Object.assign({}, S.tasks) }; }
  function byPos(a, b) { return (a.position - b.position) || (a.id < b.id ? -1 : 1); }
  function liveLists(S) {
    return Object.keys(S.lists).map(function (k) { return S.lists[k]; }).filter(function (l) { return !l.deleted; }).sort(byPos);
  }
  function allTasks(S) { return Object.keys(S.tasks).map(function (k) { return S.tasks[k]; }); }
  function listLive(S, id) { var l = S.lists[id]; return !!l && !l.deleted; }
  // A task shows only while it, its list and (for a subtask) its parent are live.
  function taskLive(S, t) {
    if (t.deleted || !listLive(S, t.listId)) return false;
    var p = t.parentId && S.tasks[t.parentId];
    return !t.parentId || (!!p && !p.deleted);
  }
  function children(S, id) { return allTasks(S).filter(function (t) { return t.parentId === id && !t.deleted; }).sort(byPos); }
  function siblings(S, listId, parentId, excludeId) {
    return allTasks(S).filter(function (t) { return !t.deleted && t.listId === listId && t.parentId === parentId && t.id !== excludeId; }).sort(byPos);
  }
  var MIN_GAP = 1e-6;
  // Like the server: when the gap after the anchor has run out, renumber the siblings first so positions stay unique.
  function placeAfter(S, listId, parentId, excludeId, afterId) {
    var sibs = siblings(S, listId, parentId, excludeId);
    var i = -1; sibs.forEach(function (s, n) { if (s.id === afterId) i = n; });
    if (i >= 0 && sibs[i + 1] && sibs[i + 1].position - sibs[i].position < MIN_GAP) {
      sibs.forEach(function (s, n) { patchTask(S, s.id, { position: (n + 1) * 1024 }); });
      sibs = siblings(S, listId, parentId, excludeId);
    }
    return posAfter(sibs, afterId);
  }
  function posAfter(sibs, afterId) {
    if (afterId === undefined) return sibs.length ? sibs[sibs.length - 1].position + 1024 : 1024;
    if (afterId === null) return sibs.length ? sibs[0].position - 1024 : 1024;
    var i = -1; sibs.forEach(function (s, n) { if (s.id === afterId) i = n; });
    if (i < 0) return sibs.length ? sibs[sibs.length - 1].position + 1024 : 1024;
    return sibs[i + 1] ? (sibs[i].position + sibs[i + 1].position) / 2 : sibs[i].position + 1024;
  }
  function patchTask(S, id, patch) { S.tasks[id] = Object.assign({}, S.tasks[id], patch); }
  function patchList(S, id, patch) { S.lists[id] = Object.assign({}, S.lists[id], patch); }
  function listsSorted(S, excludeId) { return liveLists(S).filter(function (l) { return l.id !== excludeId; }); }

  function newTaskRow(op, position) {
    var due = op.dueDate || null;
    return { id: op.id, listId: op.listId, parentId: op.parentId || null, title: op.title || '', details: op.details || '',
      dueDate: due, dueTime: due ? op.dueTime || null : null, repeat: due ? op.repeat || null : null,
      deadline: op.deadline || null, attachments: [],
      starred: !!op.starred, starredAt: op.starred ? op.ts : null, position: position, completed: false, completedAt: null,
      deleted: false, createdAt: op.ts, spawnedId: null, updatedAt: {}, seq: 0 };
  }
  function tombstone(S, id, ts) {
    patchTask(S, id, { deleted: true, deletedAt: ts });
    children(S, id).forEach(function (c) { patchTask(S, c.id, { deleted: true, deletedAt: ts }); });
  }

  // Merged per file id, so two devices adding offline both keep theirs, and a detach outlives an older attach.
  function setAttachment(S, taskId, fileId, file, ts) {
    var t = S.tasks[taskId]; if (!t) return;
    var key = 'att:' + fileId;
    if ((t.updatedAt[key] || 0) > ts) return;
    var at = -1; t.attachments.forEach(function (a, i) { if (a.id === fileId) at = i; });
    var next = t.attachments.filter(function (a) { return a.id !== fileId; });
    if (file) next.splice(at < 0 ? next.length : at, 0, file);
    var stamps = Object.assign({}, t.updatedAt); stamps[key] = ts;
    patchTask(S, taskId, { attachments: next, updatedAt: stamps });
  }

  // Optimistic twin of the server handlers. A no-op (unknown id, rule violation) is silent
  // here on purpose: the server is the judge and its rejection surfaces through sync.
  var handlers = {
    'list.create': function (S, op) {
      var l = { id: op.id, title: op.title, position: posAfter(liveLists(S), op.afterId), sort: op.sort || 'my', deleted: false,
        createdAt: op.ts, updatedAt: {}, seq: 0 };
      S.lists[op.id] = l;
    },
    'list.update': function (S, op) { if (S.lists[op.id]) patchList(S, op.id, op.fields); },
    'list.reorder': function (S, op) {
      if (S.lists[op.id]) patchList(S, op.id, { position: posAfter(liveLists(S).filter(function (l) { return l.id !== op.id; }), op.afterId) });
    },
    'list.delete': function (S, op) { if (S.lists[op.id]) patchList(S, op.id, { deleted: true }); },
    'list.restore': function (S, op) { if (S.lists[op.id]) patchList(S, op.id, { deleted: false }); },
    'list.clearCompleted': function (S, op) {
      allTasks(S).forEach(function (t) {
        if (t.listId === op.listId && !t.deleted && t.completed) tombstone(S, t.id, op.ts);
      });
    },
    'task.create': function (S, op) {
      var par = op.parentId && S.tasks[op.parentId];
      if (par && par.deleted) return; // the server rejects a subtask under a deleted parent
      S.tasks[op.id] = newTaskRow(op, placeAfter(S, op.listId, op.parentId || null, null, op.afterId));
    },
    'task.update': function (S, op) {
      var t = S.tasks[op.id]; if (!t) return;
      var f = Object.assign({}, op.fields);
      if ('starred' in f) f.starredAt = f.starred ? op.ts : null;
      if ('dueDate' in f && !f.dueDate) { f.dueDate = null; f.dueTime = null; f.repeat = null; }
      if (!('dueDate' in f) && !t.dueDate) { delete f.dueTime; delete f.repeat; }
      patchTask(S, op.id, f);
    },
    'task.complete': function (S, op) {
      var t = S.tasks[op.id]; if (!t || t.completed) return;
      patchTask(S, op.id, { completed: true, completedAt: op.ts });
      if (op.cascade !== false) children(S, op.id).forEach(function (c) { if (!c.completed) patchTask(S, c.id, { completed: true, completedAt: op.ts }); });
      if (t.repeat && t.dueDate && !t.deleted) {
        var nx = nextOccurrence(t.repeat, t.dueDate);
        if (nx && op.nextId) {
          S.tasks[op.nextId] = Object.assign({}, newTaskRow({ id: op.nextId, listId: t.listId, parentId: t.parentId, title: t.title, details: t.details,
            dueDate: nx.date, dueTime: t.dueTime, repeat: nx.rule, starred: t.starred, ts: op.ts }, placeAfter(S, t.listId, t.parentId, null, t.id)), { starredAt: t.starredAt });
          patchTask(S, op.id, { spawnedId: op.nextId });
        }
      }
    },
    'task.uncomplete': function (S, op) {
      var t = S.tasks[op.id]; if (!t || !t.completed) return;
      patchTask(S, op.id, { completed: false, completedAt: null, spawnedId: null });
      children(S, op.id).forEach(function (c) { if (c.completed && c.completedAt === t.completedAt) patchTask(S, c.id, { completed: false, completedAt: null }); });
      var s = t.spawnedId && S.tasks[t.spawnedId];
      if (s && !s.deleted && !s.completed) tombstone(S, s.id, op.ts);
    },
    'task.attach': function (S, op) { setAttachment(S, op.id, op.file.id, op.file, op.ts); },
    'task.detach': function (S, op) { setAttachment(S, op.id, op.fileId, null, op.ts); },
    'task.delete': function (S, op) { if (S.tasks[op.id]) tombstone(S, op.id, op.ts); },
    'task.restore': function (S, op) {
      var t = S.tasks[op.id]; if (!t) return;
      var ts = t.deletedAt;
      patchTask(S, op.id, { deleted: false, deletedAt: null });
      allTasks(S).forEach(function (c) { if (c.parentId === op.id && c.deleted && c.deletedAt === ts) patchTask(S, c.id, { deleted: false, deletedAt: null }); });
      // a subtask restored under a deleted parent becomes a top-level task, as on the server
      var p = t.parentId && S.tasks[t.parentId];
      if (p && p.deleted) patchTask(S, op.id, { parentId: null, position: placeAfter(S, t.listId, null, op.id, undefined) });
    },
    'task.reorder': function (S, op) {
      var t = S.tasks[op.id]; if (!t) return;
      patchTask(S, op.id, { position: placeAfter(S, t.listId, t.parentId, t.id, op.afterId) });
    },
    'task.indent': function (S, op) {
      var t = S.tasks[op.id]; if (!t || t.parentId !== null || children(S, t.id).length) return;
      var prev = siblings(S, t.listId, null, t.id).filter(function (s) { return s.completed === t.completed && s.position < t.position; }).pop();
      if (!prev) return;
      patchTask(S, t.id, { parentId: prev.id, position: placeAfter(S, t.listId, prev.id, t.id, undefined) });
    },
    'task.outdent': function (S, op) {
      var t = S.tasks[op.id]; if (!t || t.parentId === null) return;
      patchTask(S, t.id, { parentId: null, position: placeAfter(S, t.listId, null, t.id, t.parentId) });
    },
    'task.move': function (S, op) {
      var t = S.tasks[op.id]; if (!t || op.listId === t.listId || !S.lists[op.listId]) return;
      var pos = placeAfter(S, op.listId, null, null, op.afterId);
      allTasks(S).forEach(function (c) { if (c.parentId === t.id) patchTask(S, c.id, { listId: op.listId }); });
      patchTask(S, t.id, { listId: op.listId, parentId: null, position: pos });
    }
  };
  function applyOp(S, op) {
    var h = handlers[op.type];
    if (!h) throw new Error('unknown op type ' + op.type);
    h(S, op);
  }

  var lastTs = 0;
  // ts must grow strictly so two taps in one millisecond keep their order under last-write-wins.
  function makeOp(type, fields) {
    lastTs = Math.max(env.now(), lastTs + 1);
    return Object.assign({ opId: env.uid(), ts: lastTs, type: type }, fields);
  }

  // ---------------- views ----------------
  var COLLATOR = typeof Intl !== 'undefined' ? new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }) : null;
  function cmpTitle(a, b) { return COLLATOR.compare(a.title, b.title) || byPos(a, b); }
  function cmpDate(a, b) {
    if (a.dueDate !== b.dueDate) { if (!a.dueDate) return 1; if (!b.dueDate) return -1; return a.dueDate < b.dueDate ? -1 : 1; }
    if (a.dueTime !== b.dueTime) { if (!a.dueTime) return -1; if (!b.dueTime) return 1; return a.dueTime < b.dueTime ? -1 : 1; }
    return byPos(a, b);
  }
  function cmpStar(a, b) {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    return ((b.starredAt || 0) - (a.starredAt || 0)) || byPos(a, b);
  }
  function cmpDeadline(a, b) {
    if (a.deadline === b.deadline) return byPos(a, b);
    if (!a.deadline) return 1; if (!b.deadline) return -1;
    return a.deadline < b.deadline ? -1 : 1;
  }
  var SORTS = { my: byPos, date: cmpDate, deadline: cmpDeadline, starred: cmpStar, title: cmpTitle };
  // The heading a task sits under when sorted by deadline.
  function deadlineGroup(d) {
    if (!d) return { label: 'No deadline', overdue: false };
    var t = today();
    if (d < t) return { label: 'Overdue', overdue: true };
    return { label: d === t || d === addDays(t, 1) ? 'Due ' + dateLabel(d).toLowerCase() : dateLabel(d), overdue: false };
  }

  // One list column: open top-level tasks (sorted per mode) with their open subtasks,
  // and the completed tasks, newest first.
  function listView(S, list) {
    var tasks = allTasks(S).filter(function (t) { return t.listId === list.id && taskLive(S, t); });
    var subs = {};
    tasks.forEach(function (t) { if (t.parentId && !t.completed) (subs[t.parentId] = subs[t.parentId] || []).push(t); });
    var open = tasks.filter(function (t) { return !t.completed && !t.parentId; }).sort(SORTS[list.sort] || byPos)
      .map(function (t) { return { task: t, subs: (subs[t.id] || []).sort(byPos), group: list.sort === 'deadline' ? deadlineGroup(t.deadline) : null }; });
    var done = tasks.filter(function (t) { return t.completed; }).sort(function (a, b) { return (b.completedAt - a.completedAt) || byPos(a, b); });
    return { open: open, done: done };
  }
  function starredView(S) {
    return allTasks(S).filter(function (t) { return t.starred && !t.completed && taskLive(S, t); }).sort(cmpStar);
  }

  // ---------------- labels ----------------
  var DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function timeLabel(t) {
    var p = t.split(':'), h = +p[0];
    return (h % 12 || 12) + ':' + p[1] + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function dateLabel(date, time) {
    var d = parseDate(date), t = today(), s;
    if (date === t) s = 'Today';
    else if (date === addDays(t, 1)) s = 'Tomorrow';
    else if (date === addDays(t, -1)) s = 'Yesterday';
    else s = DAY[d.getDay()] + ', ' + MON[d.getMonth()] + ' ' + d.getDate() + (d.getFullYear() !== parseDate(t).getFullYear() ? ', ' + d.getFullYear() : '');
    return time ? s + ', ' + timeLabel(time) : s;
  }
  function overdue(t) {
    if (!t.dueDate || t.completed) return false;
    var n = new Date(env.now());
    return t.dueDate < today() || (t.dueDate === today() && !!t.dueTime && t.dueTime < pad(n.getHours()) + ':' + pad(n.getMinutes()));
  }
  // The chip under a task's title: "Due tomorrow", "Due 3 days ago", "Due Sun, Jan 3".
  function deadlineLabel(d) {
    var days = Math.round((parseDate(d) - parseDate(today())) / 86400000);
    if (days < -1) return 'Due ' + -days + ' days ago';
    var s = dateLabel(d);
    return 'Due ' + (days >= -1 && days <= 1 ? s.toLowerCase() : s);
  }
  // Uncompleted tasks due over 30 days ago. A repeating task (or a parent whose completion would cascade onto one)
  // is left alone, since completing it would spawn the next instance. Subtasks of a picked parent go with it.
  function staleTasks(S, listId) {
    var limit = addDays(today(), -30);
    var open = allTasks(S).filter(function (t) { return t.listId === listId && taskLive(S, t) && !t.completed; });
    var old = open.filter(function (t) {
      return t.dueDate && t.dueDate < limit && !t.repeat && !children(S, t.id).some(function (c) { return !c.completed && c.repeat; });
    });
    var ids = {}; old.forEach(function (t) { ids[t.id] = true; });
    var roots = old.filter(function (t) { return !ids[t.parentId]; });
    var rootIds = {}; roots.forEach(function (t) { rootIds[t.id] = true; });
    return { roots: roots, count: open.filter(function (t) { return rootIds[t.id] || rootIds[t.parentId]; }).length };
  }
  // "Later today": the first full hour at least two hours from now, or null when that is already tomorrow.
  function laterToday() {
    var n = new Date(env.now()), d = new Date(n.getTime() + 2 * 3600000);
    if (d.getMinutes() || d.getSeconds() || d.getMilliseconds()) d = new Date(d.getTime() + 3600000);
    return ymd(d) === ymd(n) ? pad(d.getHours()) + ':00' : null;
  }
  function repeatLabel(r) {
    if (!r) return '';
    var unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
    var s = r.interval === 1 ? { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[r.freq] : 'Every ' + r.interval + ' ' + unit + 's';
    if (r.freq === 'weekly' && r.byDay && r.byDay.length) s += ' on ' + r.byDay.slice().sort().map(function (d) { return DAY[d]; }).join(', ');
    if (r.end.type === 'date') s += ', until ' + dateLabel(r.end.date);
    if (r.end.type === 'count') s += ', ' + r.end.count + ' times';
    return s;
  }

  return { LIMITS: LIMITS, clampInterval: clampInterval, env: env, uuid: uuid, ymd: ymd, today: today, addDays: addDays, parseDate: parseDate, nextOccurrence: nextOccurrence,
    newState: newState, copyState: copyState, applyOp: applyOp, makeOp: makeOp, liveLists: liveLists, listView: listView,
    starredView: starredView, deadlineGroup: deadlineGroup, deadlineLabel: deadlineLabel, staleTasks: staleTasks, laterToday: laterToday, children: children, siblings: siblings, taskLive: taskLive, listLive: listLive, allTasks: allTasks,
    dateLabel: dateLabel, timeLabel: timeLabel, overdue: overdue, repeatLabel: repeatLabel, DAY: DAY, MON: MON, SORTS: Object.keys(SORTS) };
});
