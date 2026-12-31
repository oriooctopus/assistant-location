// Cycle UI: router, screens, sheets and event handling.
//
// Rendering model: every screen is a pure function of (store state + `ui` view state) that
// returns an HTML string; render() swaps it into #app. Input text lives in `ui.d` (updated on
// every keystroke) so a re-render never loses what was typed. Store changes re-render, except
// while a text field has focus (that would drop the caret and close the keyboard); the
// re-render is deferred to blur instead.
//
// All clicks go through one delegated listener keyed on data-a="name:arg" (see ACT). Markup and
// class names come from the approved mockups; nothing here invents visual styling.
(function () {
'use strict';
var C = CycleCore, St = CycleStore, S = St.S, M = Motion;
var app = document.getElementById('app');

// ---- view state --------------------------------------------------------------------------
var ui = {
  route: 'home', stack: [], sheet: null, d: {}, err: null, errTimer: 0,
  dirty: false, ready: false, cyc: null,
  mode: 'create', code: null,
  // todoSeg: the To-dos tab's segment ('todo' | 'rem'); remView: which Reminders list shows; fz: the Fights chart's zoomed day range
  // (fr: the Fights range preset '1w'|'1m'|'3m'|'1y'|'all'|'YYYY-MM'; fmenu: its menu is open)
  // {a, b} (null = everything); fpick: the day whose tooltip shows; notesOpen: the fight id whose collapsed notes list is open.
  // doneOpen: the To-dos Done section is expanded. Starts false on every launch so Open is all the tab shows; kept in memory only,
  // since remembering an open Done would bring back the long list this exists to hide.
  todoSeg: 'todo', remView: 'lib', fz: null, fr: '1m', fmenu: false, fpick: null, notesOpen: null, doneOpen: false,
  fcBusy: {}, fcFor: null, updPrev: 0, updShown: 30, updOpen: -1, clips: [], clipRetry: null, dhold: {}, ntier: 'esme', tip: false, nid: null, nedit: null, nfor: 'esme', sendId: null
};
// Minutes after submitting during which the author can still fix a to-do or a delivered ask, (the owner still sees Edited on the row).
// 15 is a guessed starting value (no measurement of how long typos take to notice); change it here only.
var EDIT_WINDOW_MIN = 15;

// ---- small helpers -----------------------------------------------------------------------
// Rows scheduled for a future time are invisible to every reader until then (C.isScheduled). Only these two tables
// carry scheduled rows; the sender's own view of them goes through scheduledRows().
var SCHED_TABLES = { items: 1, todos: 1 };
// Soft-deleted rows of these tables (an approved fight delete, an undone to-do event, an undone tapped break) are
// invisible everywhere through L(), so no screen, chart or count has to remember to skip them. fight_notes and
// the comment tables are NOT here: they keep a "Deleted" marker, so their screens read deleted rows on purpose.
var SOFT_TABLES = { fight_markers: 1, todo_events: 1, challenge_breaks: 1 };
function L(t) {
  var r = St.list(t);
  if (SOFT_TABLES[t]) r = r.filter(function (x) { return !x.deleted_at; });
  return SCHED_TABLES[t] ? r.filter(function (x) { return !C.isScheduled(x, now()); }) : r;
}
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
var KIND = { focus: 'Focus', kudos: 'Kudos', truth: 'Truth', ask: 'Ask' };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
// ---- challenge-day notes (the Esmeworld exercise log) --------------------------------------------------------------
// A note is plain text. Optional structure: first line = short summary; "## X" = section (Mental Health Exercise, Research
// notes, Check In, anything else); "### X" = one exercise card; a line that is wholly **bold** = a question, and the lines
// under it (until the next question or heading) = the answer; "• " / "- " = list item. Anything else is a plain line.
// Every shape degrades to plain paragraphs, so an old note or a hand-typed one still reads. All text is escaped here.
function noteInline(s) { return esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>'); }
// "Fake book · Day 6 · Some title": the old format listed exercise titles as plain lines; shown as small headings.
function noteTitleLine(s) { return s.indexOf(' · ') > 0 && s.length <= 90 && !/[.?!:]$/.test(s); }
function parseNote(note) {
  var lines = String(note == null ? '' : note).replace(/\r/g, '').split('\n');
  var structured = lines.some(function (l) { return /^##\s/.test(l.trim()); });
  var m = { summary: '', pre: [], sections: [], structured: structured };
  var sec = null, card = null, q = null, ex = null, para = false;
  function exHost() {
    if (ex) return ex;
    ex = { title: 'Mental Health Exercise', kind: 'ex', items: [], cards: [], research: null };
    m.sections.push(ex); return ex;
  }
  function target() { return card ? card.items : sec ? sec.items : m.pre; }
  lines.forEach(function (raw, i) {
    var l = raw.trim(), h;
    if (/^#|^\*\*/.test(l)) para = false;
    if (structured && !m.summary && i === 0 && l && !/^#/.test(l)) { m.summary = l; return; }
    if ((h = /^#{3,}\s+(.*)$/.exec(l))) {
      // A card always belongs to the exercise section, even when it follows "## Research notes".
      var host = sec && sec.kind !== 'research' ? sec : exHost();
      card = { title: h[1], items: [] }; host.cards.push(card); q = null; return;
    }
    if ((h = /^##\s+(.*)$/.exec(l))) {
      var t = h[1], kind = /research/i.test(t) ? 'research' : /check.?in/i.test(t) ? 'checkin' : /exercise/i.test(t) ? 'ex' : 'other';
      card = null; q = null;
      if (kind === 'research') { var e = exHost(); e.research = e.research || []; sec = { kind: 'research', items: e.research, cards: [] }; return; }
      if (kind === 'ex' && ex && !ex.cards.length && !ex.items.length) { sec = ex; ex.title = t; return; }
      sec = { title: t, kind: kind, items: [], cards: [] }; m.sections.push(sec);
      if (kind === 'ex' && !ex) ex = sec;
      return;
    }
    var qm = /^\*\*(.+)\*\*:?$/.exec(l);
    if (qm && qm[1].indexOf('**') < 0) {
      // Questions under "## Research notes" are the exercise's own questions (older notes put them there).
      if (sec && sec.kind === 'research' && !card) { sec = exHost(); }
      q = { q: qm[1], a: [] }; target().push(q); return;
    }
    // A blank line ends a paragraph; lines with no blank between them stay one paragraph (line breaks kept).
    if (!l) { para = false; return; }
    var li = /^(?:•|-)\s+(.*)$/.exec(l), list = q ? q.a : target(), last = list[list.length - 1];
    if (li) { list.push({ li: li[1] }); para = false; return; }
    if (para && last && last.p != null) { last.p += '\n' + l; return; }
    list.push({ p: l }); para = true;
  });
  return m;
}
// Every question in the note and how many have an answer.
function noteQs(m) {
  var all = [];
  function walk(items) { items.forEach(function (x) { if (x.q != null) all.push(x); }); }
  walk(m.pre); m.sections.forEach(function (s) { walk(s.items); s.cards.forEach(function (c) { walk(c.items); }); });
  return { total: all.length, answered: all.filter(function (x) { return x.a.length; }).length };
}
function noteCards(m) { return m.sections.reduce(function (n, s) { return n + s.cards.length; }, 0); }
// One-line summary for the day list: counted from the cards when there are any, else the note's own first line.
function noteSummary(note) {
  var m = parseNote(note), n = noteCards(m), ck = m.sections.some(function (s) { return s.kind === 'checkin'; });
  if (n) return n + (n === 1 ? ' exercise' : ' exercises') + (ck ? ' · Check In' : '');
  return m.summary || String(note || '').split('\n')[0];
}
// '' (no questions), 'in' (every question answered) or 'pend'.
function noteState(m) { var c = noteQs(m); return !c.total ? '' : c.answered === c.total ? 'in' : 'pend'; }
// ---- day-sheet marks: per person, any item of the reader (a research bullet, a question, an answer line, a plain line) can carry
// a comment and one emoji reaction (table challenge_day_marks); research bullets also have a seen toggle. An item's text is its key.
// A comment may be tied to words picked inside the item (a quote): its own row, id suffixed with the quote's hash.
// rdReg lists the items of the day sheet as last drawn, so every tap refers to them by index.
var rdReg = [], rdQr = [], rdQe = [];
// Five and the +: six cells is what fits on one line inside a research bullet.
var RD_EMO = ['❤️', '👍', '🙏', '💡', '😔'];
// Behind the +: more to pick from, and a field that takes any emoji from the keyboard.
var RD_MORE = ['👏', '💪', '🫂', '😊', '😢', '😮', '🤔', '🌱', '🤝', '😌', '💔', '😅', '😂'];
var RD_ALL = RD_EMO.concat(RD_MORE);
function dmHash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
// The whole-item rows (comment, seen, emoji) of an item; quote rows are kept apart.
function dmMarks(dayId, item) { return L('challenge_day_marks').filter(function (x) { return x.day_id === dayId && x.item === item && !x.quote; }); }
function dmQuotes(dayId, item) { return L('challenge_day_marks').filter(function (x) { return x.day_id === dayId && x.item === item && x.quote && x.comment; }); }
function dmMine(dayId, item) { return dmMarks(dayId, item).filter(function (x) { return x.by === St.me(); })[0]; }
function dmMineQ(dayId, item, q) { return L('challenge_day_marks').filter(function (x) { return x.day_id === dayId && x.item === item && x.quote === q && x.by === St.me(); })[0]; }
function rdUnseen(row) {
  var m = parseNote(row.note), n = 0, seen = {};
  L('challenge_day_marks').forEach(function (x) { if (x.day_id === row.id && x.by === St.me() && x.seen_at && !x.quote) seen[x.item] = true; });
  m.sections.forEach(function (s) { (s.research || []).forEach(function (x) { if (x.li != null && !seen[x.li]) n++; }); });
  return n;
}
// Reactions as small chips: one chip per emoji, "2" when both picked it, pink-edged when it is mine.
function rdChips(dayId, item) {
  var by = {}, order = [];
  dmMarks(dayId, item).forEach(function (x) {
    if (!x.emoji) return;
    if (!by[x.emoji]) { by[x.emoji] = { n: 0, me: false }; order.push(x.emoji); }
    by[x.emoji].n++; if (x.by === St.me()) by[x.emoji].me = true;
  });
  return order.map(function (e) { return '<span class="rdrc' + (by[e].me ? ' mine' : '') + '">' + e + (by[e].n > 1 ? '<b>' + by[e].n + '</b>' : '') + '</span>'; }).join('');
}
// The item's displayed characters (bold markers stripped) so quotes can be placed in them; a question has no inline bold.
function rdChars(item, bold) {
  var out = [], re = /\*\*([^*]+)\*\*/g, last = 0, m;
  function add(s, b) { for (var k = 0; k < s.length; k++) out.push({ c: s[k], b: b }); }
  if (!bold) { add(item, false); return out; }
  while ((m = re.exec(item))) { add(item.slice(last, m.index), false); add(m[1], true); last = m.index + m[0].length; }
  add(item.slice(last), false);
  return out;
}
// First occurrence of a quote (whitespace collapsed) in the displayed text: [start, end) char indexes, or null.
function rdLocate(chars, quote) {
  var norm = '', map = [], sp = false;
  chars.forEach(function (x, k) {
    if (/\s/.test(x.c)) { if (!sp && norm) { norm += ' '; map.push(k); } sp = true; } else { norm += x.c; map.push(k); sp = false; }
  });
  var at = norm.indexOf(quote);
  return at < 0 ? null : [map[at], map[at + quote.length - 1] + 1];
}
// The item's text as html: escaped, **bold**, and every located quote underlined (a run tapped shows its quotes' comments).
function rdTextHtml(i, item, bold, quotes) {
  var chars = rdChars(item, bold), tags = chars.map(function () { return []; }), lost = [];
  quotes.forEach(function (q) {
    var r = rdLocate(chars, q);
    if (!r) { lost.push(q); return; }
    for (var k = r[0]; k < r[1]; k++) tags[k].push(q);
  });
  var html = '', k = 0;
  while (k < chars.length) {
    var key = chars[k].b + '|' + tags[k].join('\u0001'), s = '';
    for (var j = k; j < chars.length && chars[j].b + '|' + tags[j].join('\u0001') === key; j++) s += chars[j].c;
    var h = esc(s).replace(/\n/g, '<br>');
    if (chars[k].b) h = '<strong>' + h + '</strong>';
    if (tags[k].length) h = '<span class="rdu" data-a="rdquote:' + (rdQr.push({ i: i, quotes: tags[k] }) - 1) + '">' + h + '</span>';
    html += h; k = j;
  }
  return { html: html, lost: lost };
}
// An item reads as plain text until tapped; tapping opens just that item (emoji row and comment box; research bullets also a seen toggle).
// Reactions and saved comments always show under it. kind: 'li' bullet, 'p' paragraph, 'q' question.
function rdItem(dayId, item, kind, research) {
  var i = rdReg.push({ day: dayId, item: item, research: !!research }) - 1, mine = dmMine(dayId, item), seen = !!(mine && mine.seen_at), open = ui.rdEdit === i;
  var qrows = dmQuotes(dayId, item), quotes = [];
  qrows.forEach(function (x) { if (quotes.indexOf(x.quote) < 0) quotes.push(x.quote); });
  var t = rdTextHtml(i, item, kind !== 'q', quotes), tapped = ui.rdQuote && ui.rdQuote.day === dayId && ui.rdQuote.item === item ? ui.rdQuote.quotes : [];
  var rows = dmMarks(dayId, item).filter(function (x) { return x.comment && !(open && !ui.rdEditQ && x === mine); }).concat(qrows.filter(function (x) {
    return !(open && ui.rdEditQ === x.quote && x.by === St.me()) && (t.lost.indexOf(x.quote) >= 0 || tapped.indexOf(x.quote) >= 0);
  })).sort(function (a, b) { return a.by === St.me() ? -1 : b.by === St.me() ? 1 : 0; });
  var cms = rows.map(function (x) {
    var q = x.quote && t.lost.indexOf(x.quote) >= 0 ? '“' + esc(x.quote) + '” ' : '';
    if (x.by !== St.me()) return '<p class="rdcm"><b>' + pnx(nameOf(x.by)) + '</b> ' + q + esc(x.comment) + '</p>';
    return '<p class="rdcm mine" data-a="' + (x.quote ? 'rdqedit:' + (rdQe.push({ i: i, quote: x.quote }) - 1) : 'rdopen:' + i) + '">' + q + esc(x.comment) + '</p>';
  }).join('');
  var txt = '<span data-a="rdopen:' + i + '" data-it="' + i + '">' + t.html + '</span>', chips = rdChips(dayId, item);
  var extras = (chips ? '<div class="rdrcs">' + chips + '</div>' : '') + cms, head;
  if (open) {
    var em = mine && mine.emoji;
    var ck = research ? '<span class="rdck' + (seen ? ' on' : '') + '" data-a="rdseen:' + i + '" role="checkbox" aria-checked="' + seen + '" aria-label="Seen"><i><svg viewBox="0 0 24 24"><path d="M6 12.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></i></span>' : '';
    var eb = function (cls, off) { return function (e, k) { return '<span class="' + cls + (em === e ? ' on' : '') + '" data-a="rdemoji:' + i + ':' + (k + off) + '" role="button" aria-pressed="' + (em === e) + '">' + e + '</span>'; }; };
    var cust = !!em && RD_EMO.indexOf(em) < 0;
    var row = '<div class="rdem" data-em="' + i + '"' + (ui.rdEm ? '' : ' hidden') + '>' + RD_EMO.map(eb('rdemb', 0)).join('') + '<span class="rdemm rdemc on" data-a="rdemoji:' + i + ':c" role="button" aria-pressed="true"' + (cust ? '' : ' hidden') + '>' + (cust ? esc(em) : '') + '</span><span class="rdemm rdemp" data-a="rdemore:' + i + '" role="button" aria-label="More"' + (cust ? ' hidden' : '') + '>+</span></div>'
      + '<div class="rdemx" data-ex="' + i + '" hidden>' + RD_MORE.map(eb('rdemm', RD_EMO.length)).join('') + '<input class="rdemin" data-e="' + i + '" aria-label="Any emoji" placeholder="⌨️" autocomplete="off" autocapitalize="off"></div>';
    var box = '<div class="rdcb2">' + (ui.rdEditQ ? '<p class="rdqq">“' + esc(ui.rdEditQ) + '”</p>' : '') + micTa('rdcmt', '', 'Comment', 'rdcsave:' + i) + '<div class="rdsv" data-a="rdcsave:' + i + '">Save</div></div>';
    extras = '<div class="rdrcs" data-rc="' + i + '">' + chips + rdAdd(i, ui.rdEm) + '</div>' + row + cms + box;
    head = kind === 'li' ? '<div class="rdbr">' + txt + ck + '</div>' : kind === 'q' ? '<p class="rdq">' + txt + '</p>' : '<p class="rdp">' + txt + '</p>';
  } else head = kind === 'li' ? txt : kind === 'q' ? '<p class="rdq">' + txt + '</p>' : '<p class="rdp">' + txt + '</p>';
  if (kind === 'li') return '<li class="rdb' + (open ? ' open' : '') + '">' + head + extras + '</li>';
  return extras ? '<div class="rdi' + (open ? ' open' : '') + '">' + head + extras + '</div>' : head;
}
function rdMarkNew(b, f) {
  var n = nowIso();
  St.insert('challenge_day_marks', Object.assign({ couple_id: S.couple.id, id: 'dm' + b.day + '-' + dmHash(b.item) + '-' + St.me(), day_id: b.day, item: b.item, by: St.me(), seen_at: null, comment: null, emoji: null, quote: null, created_at: n, updated_at: n }, f));
}
// Saves the open comment box's text (empty clears the comment). A whole-item comment on a research bullet also marks it seen.
function rdSaveOpen() {
  var b = rdReg[ui.rdEdit], q = ui.rdEditQ, mine = q ? dmMineQ(b.day, b.item, q) : dmMine(b.day, b.item), text = (ui.d.rdcmt || '').trim();
  if (mine) {
    if ((mine.comment || '') !== text) St.patch('challenge_day_marks', mine.id, !text ? { comment: null } : q || !b.research ? { comment: text } : { comment: text, seen_at: mine.seen_at || nowIso() });
  } else if (text) {
    rdMarkNew(b, q ? { id: 'dm' + b.day + '-' + dmHash(b.item) + '-' + St.me() + '-' + dmHash(q), quote: q, comment: text } : { comment: text, seen_at: b.research ? nowIso() : null });
  }
  draftSent(); ui.d.rdcmt = '';
}
// The emoji row stays folded behind this small face until asked for.
function rdAdd(i, open) {
  return '<span class="rdadd" data-a="rdreact:' + i + '" role="button" aria-label="React" aria-expanded="' + !!open + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="13" r="8"/><path d="M8 14.5c.8 1.2 1.8 1.8 3 1.8s2.2-.6 3-1.8M8.5 11h.01M13.5 11h.01M20 2v6M17 5h6"/></svg></span>';
}
// keep: a typed emoji always sets, it never toggles off. One outside the five takes the + slot; tapping it clears it and the + comes back.
function rdSetEmoji(i, e, keep) {
  var b = rdReg[i], mine = dmMine(b.day, b.item), on = keep || !(mine && mine.emoji === e), cur = on ? e : null, cust = !!cur && RD_EMO.indexOf(cur) < 0;
  if (mine) { if (mine.emoji !== cur) St.patch('challenge_day_marks', mine.id, { emoji: cur }); }
  else rdMarkNew(b, { emoji: e });
  document.querySelectorAll('[data-a^="rdemoji:' + i + ':"]').forEach(function (el) {
    if (el.classList.contains('rdemc')) { el.hidden = !cust; if (cust) el.textContent = cur; return; }
    var s = el.textContent === cur; el.classList.toggle('on', s); el.setAttribute('aria-pressed', s);
  });
  if (cust) document.querySelector('.rdemx[data-ex="' + i + '"]').hidden = true;
  document.querySelector('.rdemp[data-a="rdemore:' + i + '"]').hidden = cust;
  document.querySelector('.rdrcs[data-rc="' + i + '"]').innerHTML = rdChips(b.day, b.item) + rdAdd(i, ui.rdEm);
}
function rdCloseEdit() { ui.rdEdit = null; ui.rdEditQ = null; ui.rdEm = false; }
// dayId == null draws plain text (no marks). research: the items are the day's research bullets (they get the seen toggle).
function rdItems(items, dayId, research) {
  var out = [], ul = false;
  function close() { if (ul) { out.push('</ul>'); ul = false; } }
  items.forEach(function (x) {
    if (x.li != null) { if (!ul) { out.push('<ul class="rdul">'); ul = true; } out.push(dayId == null ? '<li>' + noteInline(x.li) + '</li>' : rdItem(dayId, x.li, 'li', research)); return; }
    close();
    if (x.p != null) {
      if (noteTitleLine(x.p) || dayId == null) { var html = x.p.split('\n').map(noteInline).join('<br>'); out.push(noteTitleLine(x.p) ? '<p class="rdh">' + html + '</p>' : '<p class="rdp">' + html + '</p>'); }
      else out.push(rdItem(dayId, x.p, 'p'));
      return;
    }
    out.push('<div class="rdqa">' + (dayId == null ? '<p class="rdq">' + esc(x.q) + '</p>' : rdItem(dayId, x.q, 'q')) + (x.a.length
      ? '<div class="rda">' + rdItems(x.a, dayId) + '</div>'
      : '<p class="rdpend">' + ic('hg') + 'Answer arrives later</p>') + '</div>');
  });
  close();
  return out.join('');
}
function rdCard(title, items, k, n, shut, dayId) {
  var qs = items.filter(function (x) { return x.q != null; }), done = qs.filter(function (x) { return x.a.length; }).length;
  var hd = title == null ? '' : '<div class="rdch" data-a="rdcard:' + k + '">' + (n ? '<span class="rdn">' + n + '</span>' : '') + '<p class="rdt">' + noteInline(title) + '</p>' + ic('down', 'rdcv') + '</div>';
  var sub = shut && qs.length ? '<p class="rdcs">' + (done === qs.length ? qs.length + (qs.length === 1 ? ' answer' : ' answers') : done + ' of ' + qs.length + ' answered') + '</p>' : '';
  return '<div class="rdcard' + (shut ? ' shut' : '') + '">' + hd + sub + (shut ? '' : '<div class="rdcb">' + rdItems(items, dayId) + '</div>') + '</div>';
}
// The day sheet's reading page. ui.rdShut holds the cards folded on this open (keys from rdCard).
function noteReader(note, dayId) {
  rdReg = []; rdQr = []; rdQe = [];
  var m = parseNote(note), shut = ui.rdShut || {}, out = [];
  if (!m.structured) return '<div class="rdcard"><div class="rdcb">' + (rdItems(m.pre, dayId) || '<p class="rdp">' + esc(note) + '</p>') + '</div></div>';
  if (m.pre.length) out.push('<div class="rdcard"><div class="rdcb">' + rdItems(m.pre, dayId) + '</div></div>');
  m.sections.forEach(function (s, si) {
    var body = [];
    if (s.kind === 'ex') {
      var r = s.research || [];
      body.push('<div class="rdres"><p class="lab">Research notes</p>' + (r.length ? rdItems(r, dayId, true) : '<p class="rdnone">No research notes this day</p>') + '</div>');
      var items = s.items, title = null;
      // Old single-exercise notes: "Day 1 · Topic" then its questions, with no ### card. Give it the card look.
      if (!s.cards.length && items.length && items[0].p != null && items.some(function (x) { return x.q != null; })) { title = items[0].p; items = items.slice(1); }
      if (items.length) body.push(rdCard(title, items, si + '-0', 0, title != null && shut[si + '-0'], dayId));
      var total = s.cards.length;
      s.cards.forEach(function (c, ci) { var k = si + '-' + (ci + 1); body.push(rdCard(c.title, c.items, k, total > 1 ? (ci + 1) + '/' + total : 0, shut[k], dayId)); });
    } else if (s.items.length || s.cards.length) {
      if (s.items.length) body.push(rdCard(null, s.items, si + '-0', 0, false, dayId));
      s.cards.forEach(function (c, ci) { var k = si + '-' + (ci + 1); body.push(rdCard(c.title, c.items, k, 0, shut[k], dayId)); });
    } else body.push('<p class="rdnone">Nothing here this day</p>');
    out.push('<section class="rdsec"><p class="lab">' + esc(s.title) + '</p>' + body.join('') + '</section>');
  });
  return out.join('');
}
function ic(id, cls) { return '<svg class="ic ' + (cls || '') + '"><use href="#' + id + '"/></svg>'; }
function now() { return Date.now(); }
function tz() { return S.couple.tz; }
function today() { return C.localDay(now(), tz()); }
function dayName(day) { return WD[C.dow(day)]; }
function fmtDay(day) { var p = day.split('-'); return dayName(day) + ' ' + (+p[2]) + ' ' + MON[+p[1] - 1]; }
function dueOf(day) { return C.dueInfo(day, today(), function (d) { return d <= C.addDays(today(), 6) ? dayName(d) : fmtDay(d); }); }
// A row whose insert was dead-lettered exists only on this phone; say so wherever it shows (its text is kept).
function ns(t, id) { return St.notSent(t, id) ? '<span class="ns">Not sent</span>' : ''; }
// A to-do's set time as rows show it: "Thu 7:00pm", with a trailing "?" while it is only proposed. '' when there is none.
// The time is a set slot, not a deadline (no late state), so it never takes the due colours.
function timeText(x) { return x.time_at ? fmtWhen(C.ms(x.time_at)) + (x.time_ok_at ? '' : '?') : ''; }
// Due and Time share one small line on a To-dos row; a proposed time has a dashed outline, an agreed one a solid pink one.
function dueTag(x) {
  var tm = x.time_at ? '<span class="tm' + (x.time_ok_at ? '' : ' pr') + '">' + timeText(x) + '</span>' : '';
  if (!x.due_date && !tm) return '';
  var d = x.due_date ? dueOf(x.due_date) : null;
  return '<small>' + (d ? '<span class="due ' + d.state + '">' + d.text + '</span>' : '') + tm + '</small>';
}
// Late and due-today to dos go first, oldest first; the rest keep their order. Without this a late one can sit under next week's.
// "Hot" = late or due today (tomorrow, which dueTag also colours, is not): the one rule for ordering, and for the Actions Today section.
function isHot(x) { return !!x.due_date && x.due_date <= today(); }
function urgentFirst(list) { var hot = isHot; return list.filter(hot).sort(function (a, b) { return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0; }).concat(list.filter(function (x) { return !hot(x); })); }
function fmtTime(ms) { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz() }).toLowerCase(); }
function dispPick(type, v) {
  if (!v) return 'Pick';
  if (type === 'datetime-local') return pAt(pMs(v));
  if (type !== 'time') return fmtDay(v);
  var h = +v.slice(0, 2); return (h % 12 || 12) + ':' + v.slice(3, 5) + (h < 12 ? ' am' : ' pm');
}
// Date fields are a pill showing the formatted value with the native input transparent over it,
// so the shown text never carries seconds or the platform's own layout.
function dpick(type, k, v, cls) {
  return '<label class="pick dp ' + (cls || '') + '"><span class="pv">' + esc(dispPick(type, v)) + '</span><input type="' + type + '"' + ' data-d="' + k + '" data-pt="' + type + '" value="' + esc(v) + '"></label>';
}
function clip(s, n) { return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; }
function num(n) { return n.toLocaleString('en-US'); }
function sg(n) { return n > 0 ? '+' + n : n < 0 ? '−' + (-n) : '0'; }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function pName() { var p = St.partner(); return p ? p.name : 'Partner'; }
// A name that may be long renders as one ellipsized run so it can never wrap a pill, segment or row.
function pnx(n) { return '<span class="pn">' + esc(n) + '</span>'; }
function pn() { return pnx(pName()); }
// Labelled list section. labelHtml is trusted markup. The label's spacing under the header comes from one rule in cycle.css (`.hd + section`).
function section(labelHtml, bodyHtml, cls) { return '<section class="list' + (cls ? ' ' + cls : '') + '"><p class="lab">' + labelHtml + '</p>' + bodyHtml + '</section>'; }
function nameOf(uid) { var m = S.members.filter(function (x) { return x.user_id === uid; })[0]; return m ? m.name : ''; }
function nowIso() { return new Date().toISOString(); }
// When something happened: a date and a time in the couple's zone, both defaulting to now. A pick in the future clamps to now.
function nowHm() { return new Date(now()).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }); }
// `def` (ms) replaces now as the unpicked default: a note added to an old fight defaults to the fight's own time, since
// "now" filed late versions days after the fight they describe (Oliver, 2026-11-08). whenRow and whenMs must get the same `def`.
function hmAt(ms) { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }); }
function whenRow(k, def) {
  return '<div class="frow wh"><span class="lab0">When</span>' + dpick('date', k + 'D', val(k + 'D', def == null ? today() : C.localDay(def, tz()))) + dpick('time', k + 'T', val(k + 'T', def == null ? nowHm() : hmAt(def))) + '</div>';
}
function whenMs(k, def) {
  var hm = val(k + 'T', def == null ? nowHm() : hmAt(def)).split(':');
  return Math.min(now(), C.zonedMs(val(k + 'D', def == null ? today() : C.localDay(def, tz())), +hm[0], +hm[1], tz()));
}
// The Add more / Add your version box: a Note defaults to one minute after the fight's latest live note (the fight's own
// time when it has none), so it files on the fight's day yet still lists below what is already there (notes sort by
// created_at; the fight time itself put a new version above hers). The extra minute is load-bearing: whenMs drops seconds.
// An Analysis is reflection written afterwards, so it keeps now. Capped at now by whenMs.
function noteDef(mk, kind) {
  if (kind === 'analysis') return null;
  return fightNotes(mk.id).reduce(function (m, n) { return n.deleted_at ? m : Math.max(m, C.ms(n.created_at) + 60000); }, C.ms(mk.at));
}
// "Fri 9:00am" within the coming week, else "Fri 30 Oct 9:00am".
function fmtWhen(at) {
  var d = C.localDay(at, tz()), t = fmtTime(at).replace(' ', '');
  return (C.dayDiff(today(), d) < 7 ? dayName(d) : fmtDay(d)) + ' ' + t;
}
// The sender's own scheduled rows: to dos they created (for me or for the partner).
function scheduledTodos() { return St.list('todos').filter(function (t) { return !t.deleted_at && t.created_by === St.me() && C.isScheduled(t, now()); }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); }); }
// "When" for a new to do: Now, or Later with a date and time (default tomorrow 9:00). Returns ms, or null for Now.
function laterRow(on, act) {
  return '<div class="frow"><span class="lab0">When</span>' + seg([['now', 'Now'], ['later', 'Later']], on ? 'later' : 'now', act) + '</div>' +
    (on ? '<div class="frow wh"><span class="lab0">At</span>' + dpick('date', 'schD', val('schD', C.addDays(today(), 1))) + dpick('time', 'schT', val('schT', '09:00')) + '</div>' : '');
}
function laterMs() {
  var hm = val('schT', '09:00').split(':');
  return C.zonedMs(val('schD', C.addDays(today(), 1)), +hm[0], +hm[1], tz());
}
function prefs() { return S.priv.prefs; }
function byDelivered(a, b) { return C.ms(b.delivered_at || b.created_at) - C.ms(a.delivered_at || a.created_at); }

function myItems() { return L('items').filter(function (i) { return i.sender_id === St.me() && !i.deleted_at; }); }
function heldItems() { return myItems().filter(function (i) { return i.status === 'held'; }).sort(function (a, b) { return C.ms(a.held_until) - C.ms(b.held_until); }); }
// Mine = I own it or it is for Both (one shared row, so it sits on both people's lists and never under the partner's rows).
function mineTodo(t) { return C.mineTodo(t, St.me()); }
function myTodos() { return L('todos').filter(function (t) { return mineTodo(t) && !t.deleted_at; }); }
// The pill / fact text for whose a to-do is: Both, You, or the owner's name.
function whoseTodo(t) { return t.shared ? 'Both' : t.owner_id === St.me() ? 'You' : pnx(nameOf(t.owner_id)); }
// Declined closes a to-do like done does, but is not done: no points, no repair, no done_at.
// My newest live done / tally event on a to-do. An event can only be undone by its author (DB guard), so on a to-do for
// Both the partner's tick has no Undo for me, while on an own to-do this is always the owner's.
function myEvent(t, kind) { return L('todo_events').filter(function (e) { return e.todo_id === t.id && e.user_id === St.me() && e.kind === kind && !e.deleted_at; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); })[0]; }
function closed(t) { return !!(t.done_at || t.declined_at); }
// Swipe-to-ignore is held back for a few seconds (the undo toast): until it fades the row is only hidden here, nothing is written.
var pendIgnore = null;
// A response to-do is declined; every other type is ignored. One helper so no render says the wrong word.
function declWord(t) { return t.type === 'response' ? 'Declined' : 'Ignored'; }
function declUndoWord(t) { return t.type === 'response' ? 'Undo decline' : 'Undo ignore'; }
function openTodos(list) { return list.filter(function (t) { return !closed(t) && !(pendIgnore && pendIgnore.id === t.id); }); }
function theirTodos() { return openTodos(L('todos').filter(function (x) { return !mineTodo(x) && !x.deleted_at; })); }
// Fights due their "Still fighting?" ask (Oliver only; dueAfter is empty for anyone else). Private: render only.
function afterRows(cls) {
  var due = St.dueAfter();
  return { n: due.length, html: due.map(function (mk) {
    var sub = 'Fight &middot; ' + dayName(C.localDay(C.ms(mk.at), tz())) + ' ' + fmtTime(C.ms(mk.at)).replace(' ', ''), a = 'data-a="aftopen:' + mk.id + '"';
    if (cls === 'nc') return '<div class="nc upck aftdue" ' + a + '><div class="mid"><p class="s">' + sub + '</p><p class="x">Still fighting?</p></div>' + ic('chevr', 'chv') + '</div>';
    return '<div class="td-row upck aftdue" ' + a + '><span class="om"></span><div class="tx"><p>Still fighting?</p><small>' + sub + '</small></div>' + ic('chevr', 'chv') + '</div>';
  }).join('') };
}
// One question at a time; only "not fighting" and then "warm" reaches the points.
function afterSheet() {
  var k = ui.sheet, x = '<span class="xb" data-a="sheet:close">&#x2715;</span></div>';
  if (k.step === 'fight') return sheet('t3 nf aft', '<div class="bsh"><h3>Still fighting?</h3>' + x + seg([['yes', 'Yes'], ['no', 'No']], '', 'aftfight'));
  if (k.step === 'warm') return sheet('t3 nf aft', '<div class="bsh"><h3>Warm with each other?</h3>' + x + seg([['yes', 'Yes'], ['no', 'No']], '', 'aftwarm'));
  return sheet('t3 nf aft', '<div class="bsh"><h3>Negative points</h3>' + x + '<div class="chips">' + [0, 1, 2, 3, 4, 5].map(function (n) {
    return '<span class="lk' + (k.pts === n ? ' on' : '') + '" data-a="aftpts:' + n + '">' + n + '</span>';
  }).join('') + '</div><div class="acts"><div class="save" data-a="aftsave">Save</div></div>');
}
// The fight page's section: any fight, due or not.
function afterHtml(mk) {
  if (!C.isInsightsUser(St.me()) || mk.deleted_at) return '';
  var a = S.priv.after[mk.id], next = C.afterNext(C.ms(mk.at), a, now()), text = 'Still fighting?';
  if (a && a.doneAt) text = a.points + ' negative point' + (a.points === 1 ? '' : 's');
  else if (a && a.log.length && next > now()) {
    var d = C.localDay(next, tz());
    text = (a.log[a.log.length - 1].ans === 'fighting' ? 'Still fighting' : 'Not warm') + ' &middot; again ' + dayName(d) + ' ' + fmtTime(next).replace(' ', '');
  }
  return '<section class="jm aftsec"><p class="lab">After the fight</p><div class="srow" data-a="aftopen:' + mk.id + '"><span>' + text + '</span>' + ic('chevr', 'sm chv') + '</div></section>';
}
function openAfter(id) {
  var a = S.priv.after[id], done = !!(a && a.doneAt);
  ui.sheet = { type: 'after', id: id, step: done ? 'points' : 'fight', pts: done ? a.points : null };
}

// Both lists' open counts, so an empty "For you" doesn't read as nothing to do; queued asks sit in the partner's list.
// A to-do for Both is on both lists, so it counts on each side of the header.
// Quick upsets whose check-in is due (never before the first hour is up, nor while snoozed), oldest first. Private: render only.
function dueUpsets() { return S.priv.upsets.filter(function (u) { var at = C.upsetNextCheck(u, tz()); return at != null && at <= now(); }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); }); }
function upsetRow(u, cls) {
  // A custom check-in's question is its title, so its short label is left out (Oliver, 2026-12-20: it just takes up space).
  var lg = C.ms(u.created_at), sub = (u.q ? 'Check in' : 'Upset') + ' &middot; ' + (u.short && !u.q ? esc(u.short) + ' &middot; ' : '') +(isToday(lg) ? fmtTime(lg).replace(' ', '') : fmtWhen(lg));
  if (cls === 'nc') return '<div class="nc upck" data-a="updetail:' + u.id + '"><div class="mid"><p class="s">' + sub + '</p><p class="x">' + esc(u.q || 'Still feeling this?') + '</p></div>' + ic('chevr', 'chv') + '</div>';
  return '<div class="td-row upck" data-a="updetail:' + u.id + '"><span class="om"></span><div class="tx"><p>' + esc(u.q || 'Still feeling this?') + '</p><small>' + sub + '</small></div>' + ic('chevr', 'chv') + '</div>';
}
// Two or more plain "Still feeling this?" asks due at once collapse into one row that opens the bulk sheet; a custom check-in (u.q)
// keeps its own row. Returns the rows' html and how many list items they are (the bulk row counts once).
// A custom check-in set for later: a pink card (bare time, question, bell) at the top of Home's To do; it opens the check-in detail.
function schedUpsets() { return S.priv.upsets.filter(function (u) { var at = C.upsetNextCheck(u, tz()); return u.q && at != null && at > now(); }).sort(function (a, b) { return C.upsetNextCheck(a, tz()) - C.upsetNextCheck(b, tz()); }); }
function schedRows() {
  var l = schedUpsets();
  return { n: l.length, html: l.map(function (u) { return '<div class="nc sch" data-a="updetail:' + u.id + '"><div class="mid"><p class="s">' + ckWhen(C.upsetNextCheck(u, tz())) + '</p><p class="x">' + esc(u.q) + '</p></div>' + ic('i-bell', 'chv') + '</div>'; }).join('') };
}
function upsetRows(cls) {
  var due = dueUpsets(), plain = due.filter(function (u) { return !u.q; }), bulk = plain.length > 1;
  var rows = due.filter(function (u) { return !bulk || u.q; }).map(function (u) { return upsetRow(u, cls); });
  if (bulk) {
    var sub = 'Upset &middot; ' + plain.length, t = 'Still feeling these?';
    rows.unshift(cls === 'nc' ? '<div class="nc upck" data-a="upbulk"><div class="mid"><p class="s">' + sub + '</p><p class="x">' + t + '</p></div>' + ic('chevr', 'chv') + '</div>'
      : '<div class="td-row upck" data-a="upbulk"><span class="om"></span><div class="tx"><p>' + t + '</p><small>' + sub + '</small></div>' + ic('chevr', 'chv') + '</div>');
  }
  return { html: rows.join(''), n: rows.length };
}
// A sheet row's name: the chat's few-word label, else the start of the dump (CSS ellipsis trims it), so rows read apart;
// a bare "Upset" on every row (Oliver, 2026-11-28) told him nothing. "Upset" only when there is no text at all.
function upBulkLabel(u) { return u.short || (u.dump || '').trim().split('\n')[0] || 'Upset'; }
function upBulkDue() { return dueUpsets().filter(function (u) { return !u.q; }); }
// The bulk sheet: each due upset with its own Still / Passed, plus both answers for all of them. An answered row leaves at once,
// so the last answer (one row or All) keeps an Undo; the sheet stays open on Undo alone after the final row is answered, else a
// mis-tapped "All passed" would close it with nothing left to take back.
function upBulkSheet() {
  var due = upBulkDue(), last = ui.sheet.last;
  if (!due.length && !last) return '';
  var rows = due.map(function (u) {
    var lg = C.ms(u.created_at);
    return '<div class="upbr"><div class="tx" data-a="upbopen:' + u.id + '"><p>' + esc(upBulkLabel(u)) + '</p><small>' + (isToday(lg) ? fmtTime(lg).replace(' ', '') : fmtWhen(lg)) + '</small></div>' +
      '<span class="chip" data-a="upb:' + u.id + ':still">Still</span><span class="chip" data-a="upb:' + u.id + ':passed">Passed</span></div>';
  }).join('');
  var undo = last ? '<div class="upbundo" data-a="upbundo">Undo</div>' : '';
  return sheet('t3 upb', '<div class="bsh"><h3>' + (due.length === 1 ? 'Still feeling this?' : 'Still feeling these?') + '</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="upbl">' + rows + '</div>' + undo +
    (due.length > 1 ? '<div class="pair"><span class="ghost" data-a="upball:still">All still</span><span class="save" data-a="upball:passed">All passed</span></div>' : ''));
}
function upBulkAns(ids, ans) {
  var at = nowIso(), done = ids.filter(function (id) { return St.upsetAnswer(id, ans, at); });
  if (done.length) { St.savePriv(); St.reschedule(); ui.sheet.last = { ids: done, ans: ans, at: at }; }
  render();
}
// Takes back exactly the answers upBulkAns wrote (matched on their shared timestamp), so the rows come back due.
function upBulkUndo() {
  var l = ui.sheet.last;
  l.ids.forEach(function (id) {
    var u = upById(id);
    u.checks = u.checks.filter(function (c) { return !(c.at === l.at && c.ans === l.ans); });
    u.log = u.log.filter(function (e) { return !(e.at === l.at && e.kind === l.ans); });
    u.updated_at = nowIso();
  });
  ui.sheet.last = null;
  St.savePriv(); St.reschedule(); render();
}
function todoCount() { return 'You ' + (openTodos(myTodos()).length + upsetRows('nc').n + St.dueAfter().length) + ' &middot; ' + esc(pName()) + ' ' + (theirTodos().length + openTodos(myTodos()).filter(function (t) { return t.shared; }).length + S.priv.queued.length); }
function ledger() {
  return C.computeLedger({ members: S.members, items: L('items'), todos: L('todos'), todo_events: L('todo_events'), fight_markers: L('fight_markers'), fight_ratings: L('fight_ratings'), redemptions: L('redemptions'), nudge_sends: L('nudge_sends'), nudge_awards: L('nudge_awards'), todo_nudges: L('todo_nudges'), todo_nudge_opens: L('todo_nudge_opens'), challenges: L('challenges'), challenge_breaks: L('challenge_breaks'), challenge_days: L('challenge_days') },
    { tz: tz(), now: now(), since: C.localDay(C.ms(S.couple.created_at), tz()) });
}
// Only the old fight truths hide their text behind a label; a fight ask carries its own title.
function fightTruth(i) { return i.origin === 'fight' && i.kind === 'truth'; }
function itemLabel(i) { return fightTruth(i) && i.response_type ? cap(i.response_type) : KIND[i.kind]; }
function itemTitle(i) { return fightTruth(i) ? itemLabel(i) : i.body; }

// ---- errors ---------------------------------------------------------------------------------
// Failures surface as a short pink line (and the console); a guarded action never leaves a rejected promise behind.
// Backend text is mapped to a plain label; anything unmapped shows by status class, never raw JSON.
var PLAIN = [
  [/invalid login credentials/i, 'Wrong email or password'],
  [/already registered|already been registered/i, 'Email already used'],
  [/password should be at least|weak password/i, 'Password too short'],
  [/unable to validate email|invalid format|valid email/i, 'Check the email'],
  [/email not confirmed/i, 'Confirm email first'],
  [/rate limit|too many/i, 'Wait a minute'],
  [/mic off/i, 'Mic off'],
  [/join_couple/, 'Wrong code'],
  [/unexpected reply/i, 'Unexpected reply'], // a 2xx that was not PostgREST's (captive portal, proxy): the write was NOT delivered
  [/failed to fetch|load failed|networkerror|internet connection|network request failed/i, 'No connection']
];
function plain(e, what) {
  var m = String((e && e.message) || e);
  for (var i = 0; i < PLAIN.length; i++) if (PLAIN[i][0].test(m)) return PLAIN[i][1];
  if (e && e.status >= 500) return 'Server error';
  if (e && (e.status === 401 || e.status === 403)) return 'Sign in again';
  if (e && e.status) return 'Couldn\'t ' + (what || 'save');
  return m.length <= 28 ? m : 'Couldn\'t ' + (what || 'save');
}
function showErr(msg) {
  ui.err = msg; render();
  clearTimeout(ui.errTimer); ui.errTimer = setTimeout(function () { ui.err = null; render(); }, 5000);
}
function guard(fn) {
  return function () {
    var args = arguments;
    return Promise.resolve().then(function () { return fn.apply(null, args); }).catch(function (e) { console.error('cycle action failed:', e); St.logErr('action', e); showErr(plain(e)); });
  };
}
// Work nobody tapped (on open, foreground, back online): it runs again by itself, so a failure never raises a bar. It is kept in
// Settings > Errors, except a plain lost connection, which would push the useful ones out of its 20 slots.
function quiet(fn) {
  return function () {
    var args = arguments;
    return Promise.resolve().then(function () { return fn.apply(null, args); }).catch(function (e) { console.error('cycle background work failed:', e); if (!St.lostLink(e)) St.logErr('background', e); });
  };
}
// A screen re-reading the box: with a saved copy already on screen a failure is quiet, with nothing to show it says so.
function reread(cached, fn) { return (cached ? quiet : guard)(fn)(); }
// Last line of defence: anything that escapes a guard still reaches the person instead of vanishing into the console.
// Logged too: these had no record at all, so a bar that kept coming back could not be traced from the phone.
window.addEventListener('error', function (e) { St.logErr('uncaught', e.error || e.message); showErr(plain(e.error || e.message)); });
window.addEventListener('unhandledrejection', function (e) { St.logErr('uncaught', e.reason); showErr(plain(e.reason)); });
// Shown when boot or a screen throws. Nothing here touches storage, so the person's data stays exactly as it was.
// A failed boot (home=false) means the stored data itself may be what will not load, so Retry alone would reload the same
// blob forever: Export hands the raw stored text out, and Sign out clears only the session (the data stays on disk, a
// later sign-in reads it again). Nothing on this screen ever wipes.
function errScreen(home) {
  return '<div class="phone p2"><div class="scr"><main class="errscreen"><h2>Something went wrong</h2><p>Your data is safe.</p>' +
    '<div class="save" data-a="retry">Retry</div>' + (home ? '<p class="ghost" data-a="gohome">Home</p>' : '<p class="ghost" data-a="bootexport">Export</p><p class="ghost" data-a="bootsignout">Sign out</p>') + '</main></div></div>';
}

// ---- layout pieces -------------------------------------------------------------------------------
// opts.band=false for screens whose mockup has no pink band (Log fight, Settings).
// Every screen gets the tab bar, active tab from the route; opts.tab=false only for modal flows (auth, editors, Week).
function phone(cls, inner, o) {
  o = o || {};
  if (inner.indexOf('class="vclip"') < 0 && ui.route !== 'deadletters') inner += clipsHtml(); // a kept clip shows Retry / Discard on whatever screen owns it
  var band = o.band === false ? '' : '<div class="band" aria-hidden="true"></div>';
  // Under a sheet only `own` shows: something he just did failed, or this phone could not save. It clears itself after 5 seconds, so
  // held back until the sheet closed it would never be seen. The standing notices (sync, not sent) wait: they covered the sheet.
  var up = o.sheet || ui.sheet, own = ui.err || S.persistError || S.journalError || S.clipsError;
  var dl = S.deadLetters.length, shown = own || (S.syncError && !St.syncBlip() && plain({ message: S.syncError, status: S.syncErrorStatus }, 'sync'));
  // Refused writes sit in S.deadLetters until the person reads/exports them; the bar opens that list when nothing more urgent shows.
  // Dismissing the not-sent bar hides it until a newer refused write arrives; the list stays reachable from More.
  var pill = S.notBacked && ui.route !== 'deadletters' && ui.route !== 'auth';
  // While the "not backed up" pill shows it already leads to the same list, so the bar would be a second, different count.
  var dlNew = dl && !pill && ui.route !== 'deadletters' && S.deadLetters[dl - 1].id !== localStorage.getItem('cycle.dlHid');
  var err = shown || (dlNew ? dl + (dl === 1 ? ' change' : ' changes') + ' not sent' : null), dlBar = !shown && dlNew;
  // Every bar has an X: it hides that exact message until it clears or changes (a later, different error shows again).
  if (!err) ui.errHid = null; else if (err === ui.errHid) err = null;
  ui.errShown = err; // what the X hides (actions only get their data-a argument, not the element)
  var off = !navigator.onLine || (S.outbox && S.outbox.length) ? '<span class="off' + (o.band === false ? ' nb' : '') + '">Offline</span>' : '';
  return '<div class="phone ' + cls + (o.tab === false ? ' nt' : '') + '"><div class="scr">' + band + off + (pill ? '<div class="nbk" data-a="deadletters" role="button">' + S.notBacked + ' not backed up</div>' : '') + '<div class="status"></div><main>' + inner + '</main></div>' + (o.pin || '') +
    (o.tab === false ? '' : tabbar(tabFor(ui.route))) + (o.sheet || '') + (ui.upd && String(ui.upd) !== localStorage.getItem('cycle.updHid') ? '<div class="updbar' + (ui.updIn ? ' in' : '') + '" data-a="upd" style="--t:-' + ((Date.now() - ui.updT) % 28800) + 'ms"><span><i class="udot"></i>New version</span><span class="ubtn">Install</span><span class="bx" data-a="updhide" aria-label="Dismiss"></span></div>' : '') + (err && (!up || own) ? '<div class="errbar' + (up ? ' top' : '') + (dlBar ? ' dlb' : '') + '" role="alert"' + (dlBar ? ' data-a="deadletters"' : '') + '>' + '<span>' + esc(err) + '</span><span class="bx" data-a="' + (dlBar ? 'dlhide' : 'errhide') + '" aria-label="Dismiss"></span></div>' : '') + '</div>';
}
function tabbar(active) {
  // Badge: open to-dos the partner created for me (what an Ask turns into).
  var n = openTodos(myTodos()).filter(function (t) { return t.created_by !== St.me() && t.type !== 'response'; }).length;
  function tab(id, icon, label, badge) {
    return '<span class="tab' + (active === id ? ' on' : '') + '" data-a="tab:' + id + '">' + ic(icon) + '<b>' + label + '</b>' + (badge ? '<i class="bdg">' + badge + '</i>' : '') + '</span>';
  }
  // Insights sits between Fights and Progress and exists only for Oliver's account (C.tabIds): Esme's bar never has it.
  var defs = { home: ['moon', 'Home'], todo: ['circ', 'To-dos', n], fights: ['i-fight', 'Fights'], insights: ['msg', 'Chat'], progress: ['bolt', 'Progress'] };
  return '<nav class="tabbar">' + C.tabIds(St.me()).map(function (id) { return tab(id, defs[id][0], defs[id][1], defs[id][2]); }).join('') + '</nav>';
}
// Which tab lights up for a route. Sub-screens light the tab they were reached from; More and its children belong to Home (gear).
var TAB_OF = { todo: 'todo', tododetail: 'todo', nudge: 'todo', nudgein: 'todo', fights: 'fights', fightdetail: 'fights', talkthrough: 'fights', progress: 'progress', insights: 'insights', inslist: 'insights', therlist: 'insights', therthread: 'insights', gems: 'insights', hot: 'insights', chips: 'insights', gemedit: 'insights', learned: 'insights', techs: 'insights', views: 'insights', therapy: 'insights', evals: 'insights', sims: 'insights', simdetail: 'insights', myrules: 'insights', reflect: 'insights', evaldetail: 'insights', viewpage: 'insights', techdetail: 'insights', techedit: 'insights', points: 'progress', strategy: 'progress', shop: 'progress', challenge: 'progress', newch: 'progress' };
function tabFor(r) { return TAB_OF[r] || 'home'; }
var BACK = { home: 'Home', upset: 'Check in', insights: 'Chat', inslist: 'Chats', therlist: 'Therapist', therthread: 'Therapist', gems: 'Gems', hot: 'Hot', chips: 'Chips', gemedit: 'Gem', learned: 'Learned', techs: 'Techniques', views: 'Views', therapy: 'Therapy', evals: 'Evals', sims: 'Sim', simdetail: 'Sim', myrules: 'Rules', reflect: 'Reflect', evaldetail: 'Eval', viewpage: 'View', techdetail: 'Technique', techedit: 'Edit', uppast: 'Past', upsetdetail: 'I\u2019m upset', todo: 'To-dos', fights: 'Fights', fightdetail: 'Fight', progress: 'Progress', more: 'More', cycle: 'Cycle', points: 'Points', strategy: 'How points get earned', shop: 'Shop', settings: 'Settings', nudge: 'Reminder', nudgedone: 'Done', recordings: 'Recordings', issues: 'Raise issue', issuenew: 'Raise issue', dropped: 'Dropped', updates: 'What\u2019s new' };
function backLabel() { var p = ui.stack[ui.stack.length - 1]; return BACK[p && p.route] || 'Home'; }
// Back returns to the scroll position the screen was left at (go() saves it on the stack entry).
function back(n) { // n screens up (default 1)
  n = n || 1;
  if (urlN >= n && window.history.state && window.history.state.n === urlN) { window.history.go(-n); return; } // popstate does the rest
  urlPush = false;
  var p; while (n-- > 0) p = ui.stack.pop();
  ui.route = p ? p.route : 'home'; ui.d = {}; ui.sheet = null; ui.shopEdit = false; render();
  var sc = document.querySelector('.scr'); if (sc && p && p.top) { sc.scrollTop = p.top; markScrolled(); }
}
// A detail screen whose row is gone (deleted from the other phone, stale link) must not throw: land on its parent tab.
function bounce(route) { urlPush = false; ui.stack = []; ui.route = route; ui.sheet = null; ui.d = {}; return SCREEN[route](); }
function go(route, extra) {
  chatFightCtx = null; // a chat hand-off lasts only until the next navigation; insfight sets it again after its own go
  var sc0 = document.querySelector('.scr');
  ui.stack.push({ route: ui.route, top: sc0 ? sc0.scrollTop : 0 });
  // Crossing into another tab (an upset's From row opens Chat): remember where the tab being left was, so its tab button returns there.
  if (tabFor(route) !== tabFor(ui.stack[ui.stack.length - 1].route)) tabSave(ui.stack.slice(0, -1), ui.stack[ui.stack.length - 1]);
  ui.route = route; ui.d = {}; ui.sheet = null; ui.ttEnd = null; ui.shopEdit = false;
  if (extra) Object.assign(ui, extra);
  render(); var sc = document.querySelector('.scr'); if (sc) sc.scrollTop = 0;
}
function tab(id) { chatFightCtx = null; ui.stack = []; ui.route = id; ui.d = {}; ui.sheet = null; ui.shopEdit = false; render(); }
// Tab bar memory. Each tab remembers its last screen (route, back stack, the ids that screen reads, scroll). Tapping another tab's
// button returns to that screen; tapping the button of the tab already showing goes to its root. Only the tab bar (ACT.tab) uses this:
// in-app links to a tab (Home tiles: ACT.tabroot, after saving a fight) still open its root through tab().
var tabMem = {};
function tabSave(stack, cur) {
  // Every id field any screen reads from ui (URL_KEYS is defined further down, so it is read here, not at load).
  var ids = {}; Object.keys(URL_KEYS).forEach(function (r) { Object.keys(URL_KEYS[r]).forEach(function (k) { ids[URL_KEYS[r][k]] = ui[URL_KEYS[r][k]]; }); });
  tabMem[tabFor(cur.route)] = { route: cur.route, stack: stack, top: cur.top, ids: ids };
}
function tabTap(id) {
  var cur = tabFor(ui.route), m = tabMem[id];
  // Chat's root is a fresh chat (the gems grid): the open chat lives in ui.insId, which tab() keeps, so the showing Chat button clears it.
  if (cur === id && id === 'insights') { ui.insId = null; ui.insGem = null; ui.insFor = null; ui.insMenu = false; ui.insEdit = null; }
  if (cur === id || !m) { delete tabMem[id]; if (cur !== id) { var sc0 = document.querySelector('.scr'); tabSave(ui.stack.slice(), { route: ui.route, top: sc0 ? sc0.scrollTop : 0 }); } return tab(id); }
  var sc = document.querySelector('.scr'); tabSave(ui.stack.slice(), { route: ui.route, top: sc ? sc.scrollTop : 0 });
  chatFightCtx = null; ui.d = {}; ui.sheet = null; ui.shopEdit = false; ui.insAt = null;
  ui.route = m.route; ui.stack = m.stack; Object.assign(ui, m.ids);
  insFollow = false; // a restored chat keeps its scroll instead of following to the newest message
  // Browser history holds the other tab's screens; back() would follow it (history.go) to them. Replace this entry and restart
  // the count so Back pops the restored in-app stack instead.
  urlN = 0; urlPush = false;
  render(); sc = document.querySelector('.scr'); if (sc) { sc.scrollTop = m.top; markScrolled(); }
}

// ---- URL route: a reload (or a pasted link) lands on the same screen ------------------------------
// The hash is "#/<route>?<k>=<v>" built from ui.route and the ids that route reads. history.state carries the in-app back stack, so a
// reload keeps the exact parent chain; a bare hash (a link, a fresh load) falls back to the route's parent. Every distinct screen is one
// history entry: browser back = in-app back.
var URL_KEYS = { fightdetail: { f: 'fightId' }, talkthrough: { f: 'fightId' }, tododetail: { t: 'todoId' }, challenge: { c: 'chId' }, insights: { i: 'insId', g: 'insGem' },
  viewpage: { v: 'viewId' }, evaldetail: { e: 'evId' }, simdetail: { s: 'simId' }, therthread: { h: 'therId' }, techdetail: { t: 'techId' }, techedit: { t: 'techEdit' }, gemedit: { g: 'gemEdit' }, upsetdetail: { u: 'upId' }, upset: { u: 'upId' },
  nudge: { n: 'nid' }, nudgein: { s: 'sendId' }, nudgenew: { n: 'nedit' }, todo: { s: 'todoSeg' }, issuenew: { y: 'itype' }, toask: { k: 'tokind' } };
// What go() resets besides the id when it opens these (so a restored screen starts like a tapped one). upSug is kept: back from a to-do form returns to the same Where it goes state (Retry).
var URL_RESET = { techedit: { techTags: null }, gemedit: { gemIcon: null, gemModel: undefined }, nudgenew: { nfor: 'esme' } };
var URL_PARENT = { updates: 'settings', dropped: 'more', settings: 'more', techdetail: 'techs', techedit: 'techs', gemedit: 'gems', viewpage: 'views', learned: 'insights', techs: 'insights', gems: 'insights', hot: 'insights', chips: 'insights', views: 'insights', therapy: 'insights', evals: 'insights', sims: 'insights', simdetail: 'sims', myrules: 'insights', reflect: 'insights', evaldetail: 'evals', inslist: 'insights', therlist: 'inslist', therthread: 'therlist',
  talkthrough: 'fightdetail', nudgenew: 'nudge', nudgedone: 'nudge', uppast: 'upset', upsetdetail: 'uppast', issuenew: 'issues', deadletters: 'settings', recordings: 'settings', strategy: 'progress', points: 'progress', shop: 'progress', week: 'progress' };
var urlPush = true, urlN = 0;
function routeHash() {
  var q = [], m = URL_KEYS[ui.route] || {};
  Object.keys(m).forEach(function (k) { var v = ui[m[k]]; if (v != null && v !== '') q.push(k + '=' + encodeURIComponent(v)); });
  return '#/' + ui.route + (q.length ? '?' + q.join('&') : '');
}
function syncUrl() {
  if (!location.hash && ui.route === 'home') return; // the first paint on Home leaves the address untouched
  var h = routeHash(); if (h === location.hash && urlPush) return; // an equal address only needs the replace that stores this entry's back stack
  if (urlPush) urlN++;
  window.history[urlPush ? 'pushState' : 'replaceState']({ stack: ui.stack.map(function (e) { return e.route; }), n: urlN }, '', h);
  urlPush = true;
}
// Applies a hash + stack to ui. Returns false for a hash that names no screen.
function urlApply(hash, stack) {
  var m = /^#\/([a-z]+)(?:\?(.*))?$/.exec(hash || ''); if (!m || !SCREEN[m[1]] || m[1] === 'auth' || m[1] === 'setup') return false;
  var route = m[1], keys = URL_KEYS[route] || {}, q = {}; (m[2] || '').split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
  ui.route = route; ui.d = {}; ui.sheet = null; ui.shopEdit = false; ui.ttEnd = null;
  Object.assign(ui, URL_RESET[route] || {});
  Object.keys(keys).forEach(function (k) { if (q[k] != null) ui[keys[k]] = q[k]; });
  if (!stack) { stack = []; for (var r = URL_PARENT[route] || tabFor(route); r && r !== route && stack.indexOf(r) < 0 && r !== 'home'; r = URL_PARENT[r] || tabFor(r)) stack.unshift(r); if (route !== 'home' && stack[0] !== 'home') stack.unshift('home'); }
  ui.stack = stack.map(function (r) { return { route: r, top: 0 }; });
  return true;
}
window.addEventListener('popstate', function (ev) {
  if (!ui.ready) return;
  var was = ui.stack.length, p = was ? ui.stack[was - 1] : null;
  urlPush = false;
  if (!urlApply(location.hash || '#/home', ev.state && ev.state.stack)) { urlPush = true; return; } // the first entry has no hash: back to it is Home
  urlN = ev.state && ev.state.n || 0;
  render();
  var sc = document.querySelector('.scr'); if (sc) { sc.scrollTop = p && ui.stack.length < was ? p.top : 0; markScrolled(); }
});

function hdBack(label) { return '<p class="txtbtn back" data-a="back">' + ic('chev', 'sm') + label + '</p>'; }
function ptsBack(label) { return '<p class="back" data-a="back"><svg><use href="#chev"/></svg>' + label + '</p>'; }
function val(k, def) { return ui.d[k] == null ? (def == null ? '' : def) : ui.d[k]; }
function inp(k, ph, extra) { return '<input class="inp" data-d="' + k + '" value="' + esc(val(k)) + '" placeholder="' + esc(ph || '') + '" ' + (extra || '') + '>'; }
function seg(items, cur, act, cls) {
  return '<div class="seg ' + (cls || '') + '">' + items.map(function (x) { return '<span class="' + (String(x[0]) === String(cur) ? 'on' : '') + '" data-a="' + act + ':' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>';
}
// ---- voice input (bridge speech.start records; speech.stop hands back the clip and St.transcribe sends it to the box) ----
// A single-line field with a mic at its right end (only where a native shell can listen).
// Done SENDS, in every app (Oliver, 2026-12-28, after the Ask box had left his words sitting unsent since it was built): `go` is the
// data-a of the field's submit button, which Done runs once the words are in the box. Only Insert leaves them there unsent.
// Every mic must say which it is: a `go`, or FILL. Leaving it out used to mean "never sends" and nobody noticed, so
// micBtn throws on it and WebPagesTests/test/cycle-voice-autosend.test.mjs reads every call.
// FILL is only for a form with more to choose after the words (who it is for, a type, a time) or with no submit at all.
var FILL = null;
function micField(k, ph, go) {
  var f = inp(k, ph).replace('class="inp"', 'class="inp fill"');
  if (!St.hasNative) return f;
  return '<div class="micw">' + f + micBtn(k, go) + '</div>';
}
function micBtn(k, go) {
  if (go === undefined) throw new Error('Mic ' + k + ' names no submit button and is not FILL');
  var on = ui.rec && ui.rec.field === k, busy = ui.busy === k;
  if (busy) return '<span class="mic busy" data-a="mic:' + k + '" role="progressbar" aria-label="Transcribing"><span class="spin"></span></span>';
  return '<span class="mic' + (on ? ' rec' : '') + '" data-a="mic:' + k + '"' + (go ? ' data-go="' + esc(go) + '"' : '') + ' role="button" aria-label="' + (on ? 'Stop' : 'Voice') + '">' + ic('mic') + '</span>';
}
// A multi-line field (textarea in its .ta box) with a mic: for every place a lot of text could be dictated. `cls` is the box's own classes.
function micTa(k, cls, ph, go) {
  var ta = '<textarea data-d="' + k + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>' + esc(val(k)) + '</textarea>';
  return '<div class="ta ' + cls + (St.hasNative ? ' micta' : '') + '">' + ta + (St.hasNative ? micBtn(k, go) : '') + '</div>';
}
// The fight detail's Save shows only while its note box has text (see fightDetail). Typing and dictation update the box without a
// re-render (that would drop the keyboard), so they call this to flip Save's `hidden` in place.
function isNoteKey(k) { return k === 'more' || k === 'qans' || k === 'vent' || k === 'upnote' || k === 'th_note' || k.indexOf('th_cm_') === 0; }
function noteSaveSync() {
  var ns = document.querySelector('[data-a="notesave"]');
  if (ns) ns.hidden = !val('more').trim();
  var vs = document.querySelector('[data-a="ventsave"]');
  if (vs) vs.hidden = !val('vent').trim();
  var us = document.querySelector('[data-a="upnotesave"]');
  if (us) us.hidden = !val('upnote').trim();
  var qs = document.querySelector('[data-a="qsave"]');
  if (qs) qs.hidden = !val('qans').trim();
  var ts = document.querySelector('[data-a^="thnote:"]');
  if (ts) ts.hidden = !val('th_note').trim();
  Array.prototype.forEach.call(document.querySelectorAll('[data-a^="thcm:"]'), function (el) { el.hidden = !val('th_cm_' + el.getAttribute('data-a').split('|')[1]).trim(); });
}
// Stops the live recording and KEEPS it: whatever interrupted (a Save, a spoken reply, a recorder error) never throws audio
// away, only the person's Cancel / Discard does. Nothing is submitted; the words go to the draft where the recording began.
async function stopRec() {
  var r = ui.rec; if (!r) return;
  ui.rec = null;
  await r.started;
  var to = r.field === 'talk' ? ui.talk && { field: ui.talk.field, key: ui.talk.dkey } : r.field === 'vm' ? { field: 'ins_msg', key: r.key } : r.key ? r : looseClipTarget() || r;
  await St.keepRecording({ field: to && to.field, key: to && to.key, dur: r.t0 ? Math.round((Date.now() - r.t0) / 1000) : null });
  quiet(recoverClips)(true); // not awaited: the upload must not hold up what interrupted
}
// While a field records, the whole screen is the recording: what was already typed, the full live transcript, the level and
// Cancel / Insert / Done (Insert only where Done would also submit). Voice mode and Talk have their own screens.
function recScreen() {
  var r = ui.rec;
  if (!r || r.field === 'talk' || r.field === 'vm') return '';
  function btn(a, cls, label) { return '<span class="rvb ' + cls + '" data-a="' + a + '" role="button">' + label + '</span>'; }
  return '<div class="recv" role="dialog" aria-label="Recording"><div class="rvh"><span class="rvt" data-rtime></span></div>' +
    '<div class="rvbody">' + (r.orig.trim() ? '<p class="rvtyped">' + esc(r.orig) + '</p>' : '') + '<p class="rvlive" data-live="' + r.field + '"' + (r.live ? '' : ' hidden') + '>' + esc(r.live || '') + '</p></div>' +
    '<div class="rvfoot">' + meterHtml() + '<div class="rvbar">' + btn('reccancel', 'ghost2', 'Cancel') + (r.go ? btn('recins', 'ghost2', 'Insert') : '') +
    btn('recdone', 'main', r.stopping ? '<span class="spin"></span>' : 'Done') + '</div></div></div>';
}
// The level bars and the "No sound" words. Both stay hidden until the shell sends a level (shell 6+): never a made-up one.
var LVL_BARS = 32, SOUND_DB = -45, QUIET_MS = 3000; // both guesses in dB (0 = full scale) and ms, not measured on his phone
function meterHtml() {
  return '<div class="meter"><span class="lvl" data-lvl hidden>' + new Array(LVL_BARS + 1).join('<i></i>') + '</span><span class="nosound" data-nosound hidden>No sound</span></div>';
}
// Every level the shell polls while recording: 0..1 over the last LVL_BARS polls, and when sound was last heard.
function hearLevel(db) {
  var r = ui.rec; if (!r) return;
  if (!r.hist) { r.hist = []; r.soundAt = Date.now(); }
  if (db > SOUND_DB) r.soundAt = Date.now();
  r.hist.push(Math.max(0, Math.min(1, (db - SOUND_DB) / -SOUND_DB * 1.5)));
  if (r.hist.length > LVL_BARS) r.hist.shift();
  livePaint();
}
// Done / Insert. A tap before the recorder has started waits for it (stopping it then would find nothing to stop).
async function recStop(submit) {
  var r = ui.rec; if (!r) return;
  r.stopping = true; render();
  await r.started;
  if (ui.rec === r) await finishRec(submit);
}
// Cancel: the field goes back to what it held before the mic. The shell (6+) keeps the audio 30 days.
async function recCancel() {
  var r = ui.rec; if (!r) return;
  var f = r.field, el = document.querySelector('[data-d="' + f + '"]');
  ui.d[f] = r.orig; if (el) el.value = r.orig; saveDraft(draftKey()); if (isNoteKey(f)) noteSaveSync();
  ui.rec = null; render();
  await r.started;
  if (!ui.rec) await St.native.speechCancel();
}
// Ends a field's recording and appends the transcript to it (Done, Insert, backgrounding). The mic shows .busy
// meanwhile. Appends to what the field holds NOW, so anything typed while the clip uploaded is kept. If the surface the mic
// belonged to left the screen meanwhile, the words go into that surface's saved draft instead (and are not submitted), so
// they are in its box when the person returns. The clip is also kept in kv until its words are placed (St.transcribe), so a
// page that dies mid-upload gets them back from recoverClips().
// `submit` (the mic tap) then runs the field's go action, if it has one and the transcript was not empty.
async function finishRec(submit) {
  var rec = ui.rec;
  if (!rec) return;
  var f = rec.field, key = rec.key, to = key ? rec : looseClipTarget() || rec, meta = { field: to.field, key: to.key, dur: rec.t0 ? Math.round((Date.now() - rec.t0) / 1000) : null };
  if (submit && key && rec.go) meta.go = rec.go; // kept with the clip: a tapped Retry finishes the send Done asked for
  ui.rec = null; ui.busy = f; render();
  var text;
  try { text = await St.transcribe(meta); } catch (e) { await clipFailed(meta); throw e; } finally { ui.busy = null; render(); }
  var el = document.querySelector('[data-d="' + f + '"]');
  var here = !!el && draftKey() === key;
  if (text) {
    if (here) {
      ui.d[f] = C.appendSpeech(ui.d[f] || '', text); el.value = ui.d[f];
      saveDraft(key); if (isNoteKey(f)) noteSaveSync(); render();
    } else if (to.key) addToDraft(to.key, to.field, text);
    else throw new Error('Nowhere to put the words'); // the clip stays kept
  }
  // The clip goes only once its words are on disk.
  if (meta.id) { try { await St.persistNow(); await St.clipDone(meta.id); } finally { St.clipRelease(meta.id); } }
  await refreshClips(); // a server that sent no receipt leaves the clip listed
  if (text && here && submit && rec.go) micSend(rec.go, key, f);
}
// Runs a dictated field's submit button. The surface is checked again because saving the clip took time: one he has left keeps the
// words as its draft. A missing button is a broken `go`, so it is thrown (shown as an error) and never leaves the words silently unsent.
function micSend(go, key, field) {
  if (draftKey() !== key || !document.querySelector('[data-d="' + field + '"]')) return;
  var b = document.querySelector('[data-a="' + go + '"]');
  if (!b) throw new Error('No submit button ' + go);
  b.click();
}
// Words for a surface that is not on screen: appended to its saved draft, which syncDraft seeds when it is next shown.
function addToDraft(key, field, text) {
  var dr = S.priv.drafts[key] || (S.priv.drafts[key] = { d: {}, ui: {} });
  var vc = field === 'vchg' && key.indexOf('fightdetail:') === 0 ? S.priv.viewChange[key.slice(12)] : null; // S.priv.viewChange is the stored value; the draft may have been spent by a note save
  dr.d[field] = C.appendSpeech(vc ? vc.text : dr.d[field] || '', text);
  if (key === ui.dkey) ui.d[field] = dr.d[field]; // that surface is showing: the next render must not save its old text back over this
  St.persist();
  if (field === 'vchg' && key.indexOf('fightdetail:') === 0) vcMirror(key.slice(12), dr.d[field]);
}
// Words nobody is there to send (the surface closed, or something interrupted the turn): saved in the field's draft, and only
// then is the clip let go.
async function lateWords(key, field, text, id) {
  addToDraft(key, field, text);
  render();
  try { await St.persistNow(); await St.clipDone(id); } finally { St.clipRelease(id); }
}
// Clips the page never got words back for (it died mid-upload, or the upload failed): transcribe and put them in their draft.
// ui.clips mirrors the kept clips whose upload is not running, so the fight detail can offer Retry / Discard for them.
async function refreshClips() { ui.clips = await St.strandedClips(); render(); }
var recovering = false;
// A kept clip whose upload threw is retried by itself while the page is open: one timer, 15s, 30s, 60s, 120s, then every 300s (base from CYCLE_CONFIG.clipRetryMs).
// A clip the box heard no words in (422) is not retried by the timer, only by Retry, boot, foreground and online.
var clipRetryTimer = null, clipRetryN = 0, emptyClips = {};
function clipRetryArm() {
  if (clipRetryTimer) clearTimeout(clipRetryTimer);
  var base = (window.CYCLE_CONFIG && window.CYCLE_CONFIG.clipRetryMs) || 15000;
  clipRetryTimer = setTimeout(function () { clipRetryTimer = null; quiet(recoverClips)(true); }, base * Math.min(Math.pow(2, clipRetryN), 20));
  clipRetryN++;
}
// A recording whose first upload failed, as it stopped: shown with Retry, and handed to the timer. Without the timer it would
// wait for a relaunch, foreground or `online`, and a box that is down while the phone has a connection raises none of them.
async function clipFailed(meta) {
  await refreshClips();
  if (meta.empty) emptyClips[meta.id] = true; else clipRetryArm();
}
// Where the words of a recording with no surface of its own go (a shell orphan, a restored one): the newest fight's note.
function newestFight() { var marks = L('fight_markers').slice().sort(function (a, b) { return C.ms(a.at) - C.ms(b.at); }); return marks[marks.length - 1]; }
// Reports to the box what this phone holds; anything the box turns out to lack is put back in the list and uploaded.
async function durableSweep() { if (await St.checkin()) await recoverClips(true); }
function looseClipTarget() { var last = newestFight(); return last ? { field: 'more', key: 'fightdetail:' + last.id } : null; }
async function recoverClips(auto) {
  if (recovering || ui.busy || !S.session) { if (auto) clipRetryArm(); return; }
  var done;
  recovering = new Promise(function (r) { done = r; });
  var thrown = false;
  try {
    // A clip the shell kept with no surface (the page died before saving it) goes to the newest fight's note draft.
    await St.importOrphans(looseClipTarget());
    var clips = await St.strandedClips();
    ui.clips = clips; render(); // shown as pending at once, not only when the upload gives up
    for (var i = 0; i < clips.length; i++) {
      var c = clips[i], text;
      if (auto && emptyClips[c.id]) continue;
      if (!St.clipTake(c.id)) continue; // a stop took it over since the list was read
      try {
      // Its words are saved and only the receipt is missing: upload again, insert nothing.
      if (c.placed) { try { await St.uploadClip(c); } catch (e) { thrown = true; St.logErr('voice clip', e); } St.clipRelease(c.id); continue; }
      try { text = (await St.uploadClip(c)).text; } catch (e) { thrown = true; St.logErr('voice clip', e); if (ui.clipRetry === c.id) showErr('Couldn\u2019t transcribe'); continue; } // a tapped Retry that fails says so
      if (!text) { emptyClips[c.id] = true; if (ui.clipRetry === c.id) showErr('No words heard'); continue; }
      delete emptyClips[c.id]; // kept: only Discard drops a clip with no words
      {
        var el = document.querySelector('[data-d="' + c.field + '"]'), shown = !!el && draftKey() === c.key;
        if (shown) { ui.d[c.field] = C.appendSpeech(ui.d[c.field] || '', text); el.value = ui.d[c.field]; saveDraft(c.key); render(); }
        else addToDraft(c.key, c.field, text);
      }
      await St.persistNow();
      await St.clipDone(c.id);
      // Only a Retry he tapped sends. The timer, a relaunch and coming back online fill the box: nobody is there to expect a send.
      if (shown && c.go && ui.clipRetry === c.id) micSend(c.go, c.key, c.field);
      } finally { St.clipLet(c.id); }
    }
  } finally {
    recovering = null;
    done();
    if (thrown) clipRetryArm(); else { if (clipRetryTimer) clearTimeout(clipRetryTimer); clipRetryTimer = null; clipRetryN = 0; }
    await refreshClips();
  }
}
// Retry / Discard for the clips of the draft on screen (a clip whose upload failed stays kept until one of them is chosen).
function clipsHtml() {
  var mine = ui.clips.filter(function (c) { return c.key === draftKey() && !c.placed; }); // placed ones are on the Not sent screen
  if (!mine.length) return '';
  return '<section class="vclip"><p class="lab">Voice note &middot; Not sent</p>' + mine.map(function (c) {
    var spin = ui.clipRetry === c.id;
    return '<p class="cm">' + clipLabel(c) + '</p><div class="pair"><span class="save' + (spin ? ' busy' : '') + '" data-a="clipretry:' + c.id + '">' + (spin ? '<span class="spin"></span>' : 'Retry') + '</span><span class="ghost" data-a="clipdrop:' + c.id + '">Discard</span></div>';
  }).join('') + '</section>';
}
// Name parts joined so that a line never ends on the separator.
function dotted(parts) { return parts.join(' \u00b7\u00a0'); }
// When a kept item was made: the time, after the day unless that is today. Never wraps inside.
function itemStamp(ms) { var day = C.localDay(ms, tz()); return dotted((day === today() ? [] : [fmtDay(day)]).concat(fmtTime(ms)).map(function (p) { return p.replace(/\s/g, '\u00a0'); })); }
// Bare "0:42 · 3:41pm": length when known (clips imported from the shell have none) and when it was recorded (the id starts with that time).
function clipTime(c) { return itemStamp(c.at || +String(c.id).split('-')[0]); }
function clipLabel(c) { return dotted((c.dur ? [durText(c.dur)] : []).concat(clipTime(c))); }
// A recording's name on the Not sent screen and its discard sheet: where it was recorded, then length and time, so he can tell which one he is discarding.
var CLIP_PLACE = { fight: 'New fight', insights: 'Ask', therapy: 'Therapy', newch: 'New challenge', todo: 'To-do', tododetail: 'To-do', note: 'Note', chlog: 'Challenge log', upset: 'Still upset', upsetdetail: 'Still upset', nudgenew: 'Nudge', nudgein: 'Nudge', talkthrough: 'Talk through', gripe: 'Complaint', ck: 'Check-in', still: 'Still upset', issuenew: 'Issue', toask: 'To ask' };
var CLIP_FIELD = { more: 'Note', vchg: 'What changed', vent: 'Vent', cmt: 'Comment' };
function clipPlace(c) {
  if (c.field === 'ins_msg') return 'Ask';
  var p = String(c.key || '').split(':');
  if (p[0] === 'fightdetail') {
    var mk = S.rows.fight_markers[p[1]];
    return dotted(['Fight' + (mk ? ' ' + fmtDay(C.localDay(C.ms(mk.at), tz())) : ''), CLIP_FIELD[c.field]].filter(Boolean));
  }
  return CLIP_PLACE[p[0]] || 'Voice note';
}
function clipName(c) { return dotted([clipPlace(c), clipLabel(c)]); }
// A typed entry's name: its first words, what kind of thing it is, and when.
var TABLE_KIND = { drafts: 'Draft', vents: 'Vent', fight_markers: 'Fight', fight_notes: 'Fight note', todos: 'To-do' };
function firstWords(v) {
  if (typeof v === 'string') return /^[0-9a-f-]{16,}$|^\d{4}-\d\d-\d\d/i.test(v) ? '' : v.trim();
  if (!v || typeof v !== 'object') return '';
  var keys = ['text', 'body', 'note', 'title'].filter(function (k) { return k in v; }).concat(Object.keys(v).filter(function (k) { return !/^(id|uid|by|at|d_at)$|_id$|_at$|_by$/.test(k); }));
  for (var i = 0; i < keys.length; i++) { var t = firstWords(v[keys[i]]); if (t) return t; }
  return '';
}
function typedName(table, value, at) {
  var t = firstWords(value);
  var parts = [t.length > 40 ? t.slice(0, 40).trim() + '\u2026' : t, TABLE_KIND[table] || table.replace(/_/g, ' '), at ? itemStamp(new Date(at).getTime()) : ''];
  return dotted(parts.filter(Boolean));
}
// Hands every refused write out (the icon sits on each refused row, the only rows it covers).
function exportBtn() { return '<span class="ibtn" data-a="dlexport" data-tip="Export" role="button" aria-label="Export"><svg class="ic" viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 12v7.5h14V12"/></svg></span>'; }
// One Not sent row: the name, then its controls as icons on the same line.
function nsRow(kind, name, controls, below) {
  return '<div class="card" data-kind="' + kind + '"><div class="nsr"><p class="nsl">' + esc(name) + '</p>' + controls + '</div>' + (below || '') + '</div>';
}
function clipRow(c) {
  var spin = ui.clipRetry === c.id, on = ui.playing === c.id;
  return nsRow('voice', clipName(c), ibtn('recplay:' + c.id, on ? 'i-stop' : 'i-play', on ? 'Stop' : 'Play') +
    (spin ? '<span class="ibtn" role="progressbar" aria-label="Retrying"><span class="spin"></span></span>' : ibtn('clipretry:' + c.id, 'i-regen', 'Retry')) +
    ibtn('clipdrop:' + c.id, 'i-trash', 'Discard'));
}
// The rows add up to the "N not backed up" pill: one row per item counted (S.items).
function notSentRows() {
  return S.items.map(function (it) {
    if (it.kind === 'voice') { var c = ui.clips.filter(function (x) { return x.id === it.id; })[0]; return c ? clipRow(c) : ''; }
    if (it.kind === 'missing') return nsRow('missing', dotted(['Voice note', 'Missing', 'No.\u00a0' + it.seq]), ibtn('lostdismiss:' + it.install + ':' + it.seq, 'i-x', 'Dismiss'));
    if (it.kind === 'pmissing') return nsRow('pmissing', dotted(['Entry', 'Missing', 'No.\u00a0' + it.seq]), ibtn('lostdismiss:priv:' + it.seq, 'i-x', 'Dismiss'));
    if (it.kind === 'priv') return nsRow('priv', typedName(it.path.split('/')[0], it.deleted ? 'Deleted' : it.value, it.at), '', it.why ? '<p class="meta">' + esc(it.why) + '</p>' : '');
    if (it.kind === 'outbox') return nsRow('outbox', typedName(it.op.table, it.op.row || it.op.patch, it.op.q), '');
    var d = it.entry;
    return nsRow('refused', typedName(d.entry.table, d.entry.row || d.entry.patch, d.at), exportBtn() + ibtn('dldismiss:' + d.id, 'i-x', 'Dismiss'),
      '<p class="meta">' + esc(d.entry.op) + ' &middot; ' + esc(d.error) + ' &middot; ' + noteStamp(new Date(d.at).getTime()) + '</p><pre>' + esc(JSON.stringify(d.entry.row || d.entry.patch, null, 1)) + '</pre>');
  }).join('');
}
// Recordings the server already has but whose words are not here yet: not counted, still retryable.
function heldRows() {
  var held = ui.clips.filter(function (c) { return c.held; });
  return held.length ? '<p class="lab">Not transcribed</p>' + held.map(clipRow).join('') : '';
}
function clipDropSheet() {
  var c = ui.clips.filter(function (x) { return x.id === ui.sheet.id; })[0];
  if (!c) return '';
  return sheet('cf', '<div class="bsh"><h3>Discard voice note?</h3><span class="x" data-a="sheet:close">&#x2715;</span></div><p class="ask">' + esc(clipName(c)) + '</p>' +
    '<div class="acts"><div class="save" data-a="clipdropgo:' + c.id + '">Discard</div><div class="ghost" data-a="sheet:close">Keep</div></div>');
}
function sheet(cls, inner, closeA) {
  return '<div class="sheetlayer"><div class="dim" data-a="' + (closeA || 'sheet:close') + '"></div><div class="bs ' + (cls || '') + '"><div class="grab"></div>' + inner + '</div></div>';
}

// ---- screens -------------------------------------------------------------------------------------
var SCREEN = {};

SCREEN.auth = function () {
  return phone('p2 au', '<header class="hd"><div><h2>Together</h2></div></header>' +
    '<section><p class="lab">Email</p><input class="inp" type="email" autocomplete="email" autocapitalize="none" data-d="email" value="' + esc(val('email')) + '"></section>' +
    '<section><p class="lab">Password<span class="lnk" data-a="pwshow">' + (ui.pwShow ? 'Hide' : 'Show') + '</span></p><input class="inp" type="' + (ui.pwShow ? 'text' : 'password') + '" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" data-d="password" value="' + esc(val('password')) + '"></section>' +
    '<div class="pair"><span class="save" data-a="signin">Sign in</span><span class="ghost" data-a="signup">Create account</span></div>', { tab: false });
};

SCREEN.setup = function () {
  if (ui.code) {
    return phone('p2 au', '<header class="hd"><div><h2>Invite code</h2></div></header>' +
      '<section><p class="lab">Code</p><p class="code" id="invite-code" style="--n:' + ui.code.length + '">' + esc(ui.code) + '</p>' +
      '<div class="pair two"><span class="ghost" id="copy-code" data-a="copycode">' + (ui.copied ? 'Copied' : 'Copy') + '</span><span class="ghost" data-a="sharecode">Share</span></div></section>' +
      '<div class="save" data-a="codedone">Continue</div>', { tab: false });
  }
  var c = ui.mode === 'create';
  return phone('p2 au', '<header class="hd"><div><h2>Couple</h2></div></header>' +
    seg([['create', 'Create'], ['join', 'Join']], ui.mode, 'mode') +
    '<section><p class="lab">Your name</p>' + inp('name') + '</section>' +
    (c ? '' : '<section><p class="lab">Code</p>' + inp('code', '', 'autocapitalize="characters" maxlength="12"') + '</section>') +
    '<div class="save" data-a="' + (c ? 'create' : 'join') + '">' + (c ? 'Create couple' : 'Join couple') + '</div>' +
    '<span class="ghost out" data-a="signout">Sign out</span>', { tab: false });
};

// Calm days in a row, from the shared fight markers (either partner's). Named on Home and Progress so the number is never bare.
// A level-1 fight (by my rating, else my partner's) does not end it; see C.breaksStreak.
function calm() {
  var me = St.me(), ratings = L('fight_ratings');
  var marks = L('fight_markers');
  function dayOf(m) { return C.localDay(C.ms(m.at), tz()); }
  var days = marks.filter(function (m) { return C.breaksStreak(m.id, me, ratings); }).map(dayOf);
  var small = marks.filter(function (m) { return !C.breaksStreak(m.id, me, ratings); }).map(dayOf);
  return C.calmStats(days, today(), C.localDay(C.ms(S.couple.created_at), tz()), small);
}
function addRow(label, a) { return '<div class="row r2" data-a="' + a + '"><p class="lb">' + label + '</p><p class="mt">' + ic('plus', 'sm') + '</p></div>'; }

function needCard(n) {
    if (n.type === 'ready') {
      return '<div class="nc pk" data-a="still:' + n.item.id + '"><div class="mid"><p class="s">Still send? &middot; ' + n.count + ' ready</p><p class="x">' + esc(itemTitle(n.item)) + '</p></div><span class="go">Send</span></div>';
    }
    if (n.type === 'approve') {
      var rw = S.rows.rewards[n.redemption.reward_id];
      return '<div class="nc pk tall"><div class="mid"><p class="s">' + pnx(nameOf(n.redemption.requested_by)) + '</p><p class="x">' + esc(rw ? rw.name : '') + ' &middot; ' + n.redemption.price + '</p></div><div class="two"><span class="go" data-a="approve:' + n.redemption.id + '">Approve</span><span class="go o" data-a="decline:' + n.redemption.id + '">Decline</span></div></div>';
    }
    if (n.type === 'fightdel') {
      var fd = C.localDay(C.ms(n.marker.at), tz());
      return '<div class="nc pk tall" data-a="openfight:' + n.marker.id + '"><div class="mid"><p class="s">' + pnx(nameOf(n.marker.logged_by)) + '</p><p class="x">Delete fight &middot; ' + dayName(fd) + ' ' + (+fd.slice(8)) + ' ' + MON[+fd.slice(5, 7) - 1] + '</p></div><div class="two"><span class="go" data-a="fightdelok:' + n.marker.id + '">Approve</span><span class="go o" data-a="fightdeldecl:' + n.marker.id + '">Decline</span></div></div>';
    }
    if (n.type === 'nudge') {
      return '<div class="nc pt" data-a="nudgein:' + n.send.id + '"><div class="mid"><p class="x">' + esc(n.send.body) + '</p></div>' + ic('chevr', 'chv') + '</div>';
    }
    if (n.type === 'week') return '<div class="nc" data-a="go:week"><div class="mid"><p class="x">Week</p><p class="s">' + sg(n.net) + '</p></div>' + ic('chevr', 'chv') + '</div>';
    // n.type === 'reply': a reply from the other person on one of the nudge threads.
    return '<div class="nc pt" data-a="replyopen:' + n.reply.send_id + '"><div class="mid"><p class="s">Reply</p><p class="x">' + esc(n.reply.body) + '</p></div>' + ic('chevr', 'chv') + '</div>';
}

SCREEN.home = function () {
  var t = today();
  var cards = C.needsYou({ me: St.me(), now: now(), tz: tz(), items: L('items'), redemptions: L('redemptions'), members: S.members,
    nudge_sends: L('nudge_sends'), nudge_replies: L('nudge_replies'), fight_markers: L('fight_markers'), fight_notes: L('fight_notes'), todos: L('todos') });
  // Week close appears from Sunday until acknowledged.
  var led = ledger(), week = null;
  if (C.dow(t) === 6 && prefs().weekSeen !== led.current.start) week = { type: 'week', net: led.current.net };
  // A to-do swiped away and still inside its Undo window is hidden here too (it is only written once the toast fades).
  var list = C.homeList({ me: St.me(), now: now(), today: t, todos: L('todos'), cards: cards, week: week }).filter(function (e) { return !(e.kind === 'todo' && pendIgnore && pendIgnore.id === e.todo.id); });
  var html = list.map(function (e) {
    if (e.kind === 'card') return needCard(e.card);
    var x = e.todo, d = x.due_date ? dueOf(x.due_date) : null, mk = x.fight_marker_id && S.rows.fight_markers[x.fight_marker_id];
    // A to do a fight produced names that fight, so ones like "Apologize" say which fight they belong to.
    var sub = mk ? 'Fight &middot; ' + fmtWhen(C.ms(mk.at)) + (d ? ' &middot; ' + d.text : '') : d ? d.text : x.time_at ? '' : 'To-do';
    // A set time leads the line ("Thu 7:00pm? · Due Sat"); the "To-do" filler only stands in when there is nothing else to say.
    if (x.time_at) sub = timeText(x) + (sub ? ' &middot; ' + sub : '');
    // Pending ping penalties on this to-do replace the sub line with a pink kicker.
    var pend = todoPenalties(x).filter(function (p) { return p.state === 'pending'; });
    if (pend.length) sub = pend.map(function (p) { return MINUS + p.pts + ' by ' + pAt(p.by, true); }).join(' &middot; ');
    // data-sw/data-todo: swipe left to ignore, the same gesture as on the To-dos tab (homeList only holds my own open to-dos).
    return '<div class="nc' + (d && d.state ? ' dc' : '') + '" data-sw="1" data-todo="' + x.id + '" data-a="tview:' + x.id + '"><div class="mid"><p class="s ' + (pend.length ? 'pen' : d ? d.state : '') + '">' + sub + '</p><p class="x">' + esc(x.title) + '</p></div>' + ic('chevr', 'chv') + '</div>';
  }).join('');
  // A quick upset whose check-in is due is a row at the top of the To do list, counted with it (private, never a stored to-do).
  var ar = afterRows('nc'), ur = upsetRows('nc'), sc = schedRows(), upRows = ar.html + sc.html + ur.html, nTodo = list.length + ar.n + ur.n + sc.n;
  var k = calm(), fr = fightRecs(), ph = C.phase(fr, now(), tz(), 14);
  var tiles = '<div class="tiles"><div class="tile2 big" data-a="tabroot:fights">' + (k.pips.length ? '<div class="pips">' + k.pips.map(function (f) { return '<i' + (f ? ' class="f"' : '') + '></i>'; }).join('') + '</div>' : '') + '<p class="s">Calm streak</p><span class="v">' + k.streak + ' <span class="u">' + (k.streak === 1 ? 'day' : 'days') + '</span></span></div>' +
    '<div class="tile2" data-a="tabroot:fights"><p class="s">Phase</p>' + (ph ? '<p class="v">' + ph.name + '</p><div class="bar"><i style="width:' + Math.min(100, Math.round(100 * ph.day / ph.len)) + '%"></i></div>' : '<p class="v">None</p>') + '</div>' +
    '<div class="tile2" data-a="tabroot:progress"><p class="s">This week</p><p class="v">' + sg(led.current.net) + '</p><p class="u mu">Balance ' + led.balance + '</p></div></div>';
  return phone('pts', '<header class="hd"><div class="ttl"><span class="mark"><svg><use href="#arwh"/></svg></span><div><h2>Home</h2><p class="dl">' + fmtDay(t) + '</p></div></div><span class="gear" data-a="go:more">' + ic('cog') + '</span></header>' + tiles +
    '<div class="nd"><p class="lab">To do' + (nTodo ? ' <em>&middot; ' + nTodo + '</em>' : '') + '</p>' + (upRows + html || '<p class="empty">None</p>') + '</div>',
    // How to add must be obvious on opening, so the adders sit outside the scroller, pinned above the tab bar at any list length.
    { sheet: ui.sheet && ui.sheet.type === 'upbulk' ? upBulkSheet() : '',
      pin: '<div class="rows pin"><div class="row r2 split"><span class="lb" role="button" data-a="upset">Check in' + ic('plus', 'sm') + '</span><span class="clk" role="button" aria-label="Schedule a check-in" data-a="ckhome">' + ic('i-clock') + '</span></div></div>' });
};

// The Points summary chip: muted "None" at 0/0, else pink "+earn / \u2212lose". The input listener refreshes it in place (setPtsChip).
function ptsChipTxt(s) { return s.pe || s.pm ? '+' + s.pe + ' / \u2212' + s.pm : 'None'; }
function ptsChipIn(s) { return ptsChipTxt(s) + ic('chevr'); }
function ptsChip(s) { return '<span class="chip ' + (s.pe || s.pm ? 'on2 sum' : 'mut') + (s.pts ? ' open' : '') + '" data-a="npts" data-pc aria-expanded="' + !!s.pts + '">' + ptsChipIn(s) + '</span>'; }
function setPtsChip() { var c = document.querySelector('[data-pc]'); if (c) { c.innerHTML = ptsChipIn(ui.sheet); c.className = 'chip ' + (ui.sheet.pe || ui.sheet.pm ? 'on2 sum' : 'mut') + (ui.sheet.pts ? ' open' : ''); } }

// Earn / Lose can also be typed (data-s writes ui.sheet in the input listener); Times stays tap-only.
function stepper(k) {
  var n = k === 'tgt' ? '<b>' + ui.sheet[k] + '</b>' : '<input class="stpn" inputmode="numeric" aria-label="Points" data-s="' + k + '" value="' + ui.sheet[k] + '">';
  return '<div class="stp"><span data-a="stp:' + k + ':-1"><svg class="ic sm"><path d="M6 12h12"/></svg></span>' + n + '<span data-a="stp:' + k + ':1">' + ic('plus', 'sm') + '</span></div>';
}

// A "Still send?" notification or card can outlive its item: the hold may have been delivered or dropped
// on another phone, or by this one. Only a still-held item may offer Send / Edit / Drop.
function stillHeld(id) { return C.isStillHeld(S.rows.items[id]); }
function stillSheet() {
  var i = L('items').filter(function (x) { return x.id === ui.sheet.id; })[0];
  if (!C.isStillHeld(i)) return '';
  // A held ask's Edit is not drawn here: it opens the shared newtodo sheet (ACT.edit), so Create and both Edits look alike.
  // Only other kinds (issues) edit in place here, with a body box and nothing else.
  var e = ui.sheet.edit;
  return sheet('cf', '<div class="bsh"><h3>Still send?</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    (i.origin === 'fight' ? '<p class="fm"><svg><use href="#fa"/></svg>Fight</p>' : '') +
    (e ? micTa('edit', '', '', 'editsave:' + i.id) : '<p class="ask">' + esc(i.body) + '</p>' + (i.kind === 'ask' ? tdDesc(i) : '')) +
    '<p class="to">To ' + (i.shared ? 'Both' : esc(nameOf(i.recipient_id))) + '</p>' +
    '<div class="acts"><div class="save' + (!e && i.origin === 'issue' && C.ms(i.held_until) > now() ? ' dis' : '') + '" data-a="' + (e ? 'editsave' : 'deliver') + ':' + i.id + '">' + (e ? 'Save' : 'Send') + '</div>' + (e ? '' : '<div class="ghost" data-a="edit:' + i.id + '">Edit</div>') + '<div class="tdrop" data-a="drop:' + i.id + '">Drop</div></div>');
}

// May the signed-in person still change this to do? Their own (owner = me) always, as before, and so is one for Both they
// created (it is theirs too; the DB guard lets a creator change every column but the immutable ones). A delivered ask they sent
// (owner = partner) only inside EDIT_WINDOW_MIN of delivery, so a typo can be fixed but a request cannot be quietly rewritten
// after the partner has read it. A response to do is made by the system from a fight and is never editable.
function canEditTodo(t) {
  return t.created_by === St.me() && t.type !== 'response' && (mineTodo(t) || C.inEditWindow(C.ms(t.created_at), now(), EDIT_WINDOW_MIN));
}
function tdDesc(x) { return x.description ? '<p class="tdd">' + esc(x.description) + '</p>' : ''; }
function lastNote(x) { var e = L('todo_events').filter(function (v) { return v.todo_id === x.id && v.note; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); })[0]; return e ? '<p class="tdd">' + esc(e.note) + '</p>' : ''; }
// Habit progress in its current day / week / month, goal-tracker style: dots for a small target, a bar for a big one.
function hprog(x) {
  if (!x.period || !x.target) return { bar: '', hv: x.tally };
  var n = C.habitCount(x, L('todo_events'), C.periodOf(x.period, today()), tz()), N = x.target;
  var dots = Array(Math.min(N, 12) + 1).join('x').split('').map(function (_, i) { return '<i' + (i < n ? '' : ' class="o"') + '></i>'; }).join('');
  return { bar: N <= 12 ? '<small>' + { day: 'Today', week: 'This week', month: 'This month' }[x.period] + '<span class="dt">' + dots + '</span></small>' : '<div class="pb"><i style="width:' + Math.min(100, Math.round(100 * n / N)) + '%"></i></div>', hv: n + '/' + N };
}
// Small pills under a to do's title: whose it is, and its kind when not a plain task.
var TYPE_TAG = { habit: 'Habit', response: 'Response' };
function edited(x) { return C.isEdited(x, L('todo_events'), St.me()) ? '<small class="ed">Edited</small>' : ''; }
function tags(x, noType) {
  return '<span class="tts"><span class="tt">' + whoseTodo(x) + '</span>' + (!noType && TYPE_TAG[x.type] ? '<span class="tt">' + TYPE_TAG[x.type] + '</span>' : '') + '</span>';
}
// The live fight a to do belongs to, or null (no link, or the fight was deleted).
function todoFight(x) { var mk = x.fight_marker_id && S.rows.fight_markers[x.fight_marker_id]; return mk && !mk.deleted_at ? mk : null; }
var DONE_SHOWN = 10; // Done rows shown before "All": a guess at a few days' worth, short enough that Open stays the first thing seen.
SCREEN.todo = function () {
  var rem = ui.todoSeg === 'rem';
  var sh = ui.sheet && ui.sheet.type === 'newtodo' ? newTodoSheet() : ui.sheet && ui.sheet.type === 'note' ? noteSheet() : ui.sheet && ui.sheet.type === 'decline' ? declineSheet() : ui.sheet && ui.sheet.type === 'still' ? stillSheet() : ui.sheet && ui.sheet.type === 'upbulk' ? upBulkSheet() : ui.sheet && ui.sheet.type === 'addpick' ? addPick() : ui.sheet && ui.sheet.type === 'after' ? afterSheet() : '';
  var seg2 = seg([['todo', 'To-dos'], ['rem', 'Reminders']], ui.todoSeg, 'todoseg');
  if (rem) {
    return phone('p2 nd', '<header class="hd"><div><h2>To-dos</h2></div><span class="plus" data-a="nudgenew">' + ic('plus') + '</span></header>' + seg2 + remBody(), { sheet: sh });
  }
  var held = heldItems(), sched = scheduledTodos(), paused = S.priv.paused;
  // One list: mine first (late and due-today at the top), then the partner's; the tag says whose.
  var mineL = urgentFirst(openTodos(myTodos())), theirs = urgentFirst(theirTodos());
  // Every row opens its view page (the Edit pill there is the author's only way into the edit sheet); the Done / +1
  // buttons inside a row carry their own data-a, and the click handler takes the closest one, so they never open it.
  // sub: the row sits under its fight's parent row, so the fight arrow and the Response tag would only repeat it.
  function row(x, sub) {
    var mine = mineTodo(x), habit = x.type === 'habit', h = habit && hprog(x), resp = x.type === 'response' && !sub;
    var btn = !mine ? '' : habit ? '<span class="p1b" data-a="tally:' + x.id + '">+1</span>' : (x.type === 'response' ? '<span class="done o" data-a="tdecline:' + x.id + '">Decline</span>' : '') + '<span class="done" data-a="done:' + x.id + '">Done</span>';
    return '<div class="td-row' + (sub ? ' sub' : '') + '"' + (mine && !closed(x) ? ' data-sw="1"' : '') + ' data-todo="' + x.id + '" data-a="tview:' + x.id + '"><span class="om">' + (resp ? '<svg><use href="#fa"/></svg>' : '') + '</span><div class="tx"><p>' + esc(x.title) + '</p>' + tdDesc(x) + (habit ? lastNote(x) + h.bar : dueTag(x)) + edited(x) + ns('todos', x.id) + tags(x, sub) + '</div>' + (habit ? '<span class="hv">' + h.hv + '</span>' : '') + btn + '</div>';
  }
  // A fight's open to dos (both people's) sit under one parent row naming the fight, at the place its first to do would take.
  var all = mineL.concat(theirs), shownFight = {};
  function rows(list) {
    return list.map(function (x) {
      var mk = todoFight(x);
      if (!mk) return row(x);
      if (shownFight[mk.id]) return '';
      shownFight[mk.id] = true;
      var d = C.localDay(C.ms(mk.at), tz()), text = fightSummary(mk);
      return '<div class="td-fg"><div class="td-row fgp" data-a="openfight:' + mk.id + '"><span class="om">' + ic('i-fight') + '</span><div class="tx">' + (text ? '<p>' + esc(text) + '</p>' : '') +
        '<small>Fight &middot; ' + dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1] + '</small></div>' + ic('chevr', 'chv') + '</div>' +
        all.filter(function (t) { return t.fight_marker_id === mk.id; }).map(function (t) { return row(t, true); }).join('') + '</div>';
    }).join('');
  }
  var heldHtml = held.length ? section('Held', held.map(function (i) {
    var rd = C.ms(i.held_until) <= now();
    return '<div class="td-row hrow2"><span class="om"><svg class="hold-ic"><use href="#hg"/></svg></span><p class="ht">' + esc(itemTitle(i)) + '</p><p class="hm2">To ' + (i.shared ? 'Both' : pn()) + '</p><div class="hact"><span class="cd">' + C.countdown(C.ms(i.held_until), now()) + '</span><span class="elink" data-a="still:' + i.id + '">' + (rd ? 'Send' : 'Edit') + '</span></div></div>';
  }).join(''), 'held') : '';
  // A scheduled row opens its page for its author only (Send now lives there); Pause and Cancel also sit on the row; Edit is in that page's header (three links truncated the time). canEditTodo
  // allows it: the edit window runs from created_at, which for a scheduled to do is its future delivery time.
  // The time is labelled (Sends / Shows) so a bare "Thu 9:00am" is not read as the creation time.
  var schedHtml = sched.length || paused.length ? section('Scheduled', sched.map(function (t) {
    return '<div class="td-row hrow2" data-a="tview:' + t.id + '"><span class="om"></span><p class="ht">' + esc(t.title) + '</p><p class="hm2">' + (t.shared ? 'Both ' : t.owner_id === St.me() ? 'Shows ' : 'Sends ') + fmtWhen(C.ms(t.created_at)) + '</p><div class="hact"><span class="elink" data-a="schedpause:' + t.id + '">Pause</span><span class="elink" data-a="schedcancel:' + t.id + '">Cancel</span></div></div>';
  }).join('') + paused.map(function (p) {
    return '<div class="td-row hrow2"><span class="om"></span><p class="ht">' + esc(p.f.title) + '</p><p class="hm2">Paused &middot; ' + (p.who === 'both' ? 'Both' : p.who === 'me' ? 'You' : pn()) + '</p><div class="hact"><span class="elink" data-a="schedresume:' + p.id + '">Resume</span><span class="elink" data-a="pausedcancel:' + p.id + '">Cancel</span></div></div>';
  }).join(''), 'held') : '';
  var open = afterRows('td-row').html + upsetRows('td-row').html + rows(mineL) + S.priv.queued.map(function (q) {
    return '<div class="td-row"><span class="om"></span><div class="tx"><p>' + esc(q.body) + '</p>' + tdDesc(q) + '<small>Queued</small><span class="tts"><span class="tt">' + (q.shared ? 'Both' : pn()) + '</span></span></div></div>';
  }).join('') + rows(theirs);
  var done = L('todos').filter(function (x) { return !x.deleted_at && closed(x); }).map(function (x) { return { at: C.ms(x.done_at || x.declined_at), todo: x }; });
  done.sort(function (a, b) { return b.at - a.at; });
  // Done is collapsed by default: only its label and count show, and tapping the label toggles the rows (and the
  // All / Fewer row past DONE_SHOWN). The chevron points right when closed, down when open.
  var doneRows = !ui.doneOpen ? '' : done.slice(0, ui.doneAll ? done.length : DONE_SHOWN).map(function (d) {
    var x = d.todo;
    return '<div class="td-row dn" data-a="tview:' + x.id + '"><span class="om"></span><div class="tx"><p>' + esc(x.title) + '</p>' + tags(x) + '</div><span class="hv">' + (x.declined_at ? declWord(x) : fmtShort(C.localDay(C.ms(x.done_at), tz()))) + '</span></div>';
  }).join('') + (done.length > DONE_SHOWN ? '<p class="empty" data-a="doneall">' + (ui.doneAll ? 'Fewer' : 'All') + '</p>' : '');
  var doneHtml = done.length ? section('<span class="dtg' + (ui.doneOpen ? ' on' : '') + '" data-a="doneopen">Done &middot; ' + done.length + ic('chevr') + '</span>', doneRows, 'ro2') : '';
  return phone('p2 td' + (held.length || sched.length || paused.length ? ' hl' : ''), '<header class="hd"><div><h2>To-dos</h2><p class="dl">' + todoCount() + '</p></div><span class="fight" data-a="addpick">Add</span></header>' + seg2 + heldHtml + schedHtml +
    section('Open', open || '<p class="empty">None</p>') + doneHtml, { sheet: sh });
};
// The Add picker: Task and Habit open the new-to-do sheet on that type (a challenge is created from Progress).
function addPick() {
  return sheet('ap', '<div class="bsh"><h3>New</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    [['newtodo:task', 'Task'], ['newtodo:habit', 'Habit']].map(function (o) { return '<div class="opt" data-a="' + o[0] + '">' + o[1] + ic('chevr', 'chv') + '</div>'; }).join(''));
}
function monDay(d) { return MON[+d.split('-')[1] - 1] + ' ' + +d.split('-')[2]; }
// Big status of a challenge, shared by the Actions cards: Day N, count/goal, Not started, Done or Failed.
function chStatus(c) { return c.breaks_on === 'goal' ? (!c.accepted ? 'Not started' : c.status === 'done' ? 'Done' : c.status === 'failed' ? 'Failed' : c.count + '/' + c.goal_days) : c.accepted ? 'Day ' + c.day : 'Not started'; }
function chCard(c) {
  var goal = c.breaks_on === 'goal', big = chStatus(c), me = c.for_user === St.me();
  var cap = goal ? '<div class="pb"><i style="width:' + Math.min(100, Math.round(100 * c.count / c.goal_days)) + '%"></i></div><div class="bt">To ' + monDay(c.deadline) + '</div>' : '<div class="bt">' + (me ? 'You' : pnx(nameOf(c.for_user))) + '</div>';
  return '<div class="ach' + (big === 'Not started' ? ' n' : '') + (me ? '' : ' o') + '" data-a="challenge:' + esc(c.id) + '"><p class="nm">' + esc(c.name) + '</p><p class="big">' + big + '</p>' + cap + '</div>';
}
function newTodoSheet() {
  var s = ui.sheet, t = s.edit && S.rows.todos[s.edit], editing = t || s.editItem, tgl = function (k, a) { return '<span class="tg' + (s[k] ? ' on' : '') + '" data-a="' + a + '"><i></i></span>'; };
  var notes = t ? L('todo_events').filter(function (e) { return e.todo_id === t.id && e.note; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); }).slice(0, 5) : [];
  return sheet('', '<div class="bsh"><h3>' + (editing ? 'Edit to do' : 'New to do') + '</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    inp('title', 'Title').replace('class="inp"', 'class="inp fill"') +
    micTa('desc', 'msg', 'Description (optional)', FILL) +
    '<div class="frow"><span class="lab0">For</span>' + seg([['me', 'You'], ['them', pn()], ['both', 'Both']], s.who, 'nfor', 'fr3') + '</div>' +
    '<div class="frow"><span class="lab0">Type</span>' + seg([['task', 'Task'], ['habit', 'Habit']], s.kind, 'nkind') + '</div>' +
    (s.kind !== 'habit' ? '<div class="frow"><span class="lab0">Due</span><span class="chip' + (val('due') ? '' : ' on') + '" data-a="nodue">None</span>' + dpick('date', 'due', val('due')) + '</div>' : '') +
    (s.kind === 'habit' ? '<div class="frow"><span class="lab0">Per</span>' + seg([['day', 'Day'], ['week', 'Week'], ['month', 'Month']], s.period, 'nper', 'hs') + '</div><div class="frow"><span class="lab0">Times</span>' + stepper('tgt') + '</div>' : '') +
    // Points start at 0/0. The chip summarises them and expands the Earn/Lose rows; save writes pe/pm either way.
    '<div class="frow' + (s.pts ? ' nb' : '') + '"><span class="lab0">Points</span>' + ptsChip(s) + '</div>' +
    (s.pts ? '<div class="frow nb"><span class="lab0">Earn</span>' + stepper('pe') + '</div><div class="frow"><span class="lab0">Lose</span>' + stepper('pm') + '</div>' : '') +
    '<div class="frow"><span class="lab0">Needs a note</span>' + tgl('nn', 'nnote') + '</div>' +
    (editing ? '' : laterRow(s.when === 'later', 'nwhen')) +
    (notes.length ? '<p class="lab">Log</p>' + notes.map(function (e) { return '<p class="tdd">' + esc(fmtDay(C.localDay(C.ms(e.at), tz()))) + ' &middot; ' + esc(e.note) + '</p>'; }).join('') : '') +
    (t ? '<div class="acts"><div class="save" data-a="savetodo">Save</div><div class="tdrop" data-a="tododel:' + t.id + '">Delete</div></div>' : '<div class="save" data-a="savetodo">Save</div>'));
}
// The view page of one to do: everything about it, the log, a Ping when it is the partner's, and a comment thread.
// Edit opens the same sheet as Create (with For), offered only to the creator (and never for a response to do).
function todoComments(id) { return L('todo_comments').filter(function (c) { return c.todo_id === id; }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); }); }
// One nudge per to do per sender per local day (the database cannot know the couple's day boundary, so the app checks).
function nudgedToday(id) {
  return L('todo_nudges').some(function (n) { return n.todo_id === id && n.sender_id === St.me() && !n.deleted_at && C.localDay(C.ms(n.created_at), tz()) === today(); });
}
// Same rule for a challenge ping: one per challenge per sender per local day.
function pingedToday(id) {
  return L('challenge_nudges').some(function (n) { return n.challenge_id === id && n.sender_id === St.me() && !n.deleted_at && C.localDay(C.ms(n.created_at), tz()) === today(); });
}
// ---- ping penalties ----------------------------------------------------------------------------------------
// A ping may carry two penalties (lose points if the owner has not opened the to-do by X / not done it by Y). The
// pending / avoided / applied state of each comes from C.pingPenalties, the same function the ledger uses, so the
// page, the Home kicker and the points can never disagree. Points convert to dollars at 3.33 points to the dollar.
var PEN_KEYS = { pOpen: 'pOpenAt', pDone: 'pDoneAt' };
var MINUS = '−';
function pDollar(pts) { var v = Math.round(pts / 3.33 * 100) / 100; return '$' + (v % 1 ? v.toFixed(2) : v); }
// "6:00pm" today, "Fri 9:00pm" otherwise; short drops ":00" ("6pm") for the Home kicker.
function pAt(ms, short) {
  var d = C.localDay(ms, tz()), t = fmtTime(ms).replace(' ', '');
  if (short) t = t.replace(':00', '');
  return d === today() ? t : dayName(d) + ' ' + t;
}
// The datetime-local value ("2026-11-13T18:00") in the couple's timezone, and back.
function pStr(ms) { return C.localDay(ms, tz()) + 'T' + hmAt(ms); }
function pMs(str) { var p = str.split('T'), h = p[1].split(':'); return C.zonedMs(p[0], +h[0], +h[1], tz()); }
// Defaults when a row is switched on: opened by 2 hours from now rounded up to the hour; done by 9pm on a future due date, else 9pm tomorrow.
function pDefaultMs(k, t) {
  if (k === 'pOpen') return Math.ceil((now() + 2 * 3600e3) / 3600e3) * 3600e3;
  var due = t.due_date ? C.zonedMs(t.due_date, 21, 0, tz()) : 0;
  return due > now() ? due : C.zonedMs(C.addDays(today(), 1), 21, 0, tz());
}
function todoPenalties(t) {
  var opens = L('todo_nudge_opens'), out = [];
  L('todo_nudges').filter(function (n) { return n.todo_id === t.id; }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); })
    .forEach(function (n) { C.pingPenalties(n, t, opens, now()).forEach(function (p) { if (p.state !== 'void') out.push(p); }); });
  return out;
}
function pingSheet(t) {
  function row(label, k) {
    var pts = ui.sheet[k];
    if (!pts) return '<div class="frow wrap2"><span class="lab0">' + label + '</span><span class="chip on" data-a="pon:' + k + '">None</span></div>';
    return '<div class="frow wrap2"><span class="lab0">' + label + '</span><div class="stp"><span data-a="pstp:' + k + ':-1"><svg class="ic sm"><path d="M6 12h12"/></svg></span>' +
      '<input class="stpn" inputmode="numeric" aria-label="Points" data-s="' + k + '" value="' + MINUS + pts + '"><span data-a="pstp:' + k + ':1">' + ic('plus', 'sm') + '</span></div>' +
      '<span class="pg"><span class="dollar" data-dol="' + k + '">' + pDollar(pts) + '</span>' + dpick('datetime-local', PEN_KEYS[k], val(PEN_KEYS[k]), 'sm') + '</span></div>';
  }
  return sheet('ts', '<div class="bsh"><h3>Ping</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    row('Not opened by', 'pOpen') + row('Not done by', 'pDone') + '<div class="save" data-a="tnudgego">Ping</div>');
}
// The owner opening a pinged to-do's page records it once per ping (todo_nudge_opens), at the phone's clock. Only while the
// open deadline is still ahead: a later open changes nothing, so it writes nothing. Called after render, never inside it.
function recordOpens(t) {
  if (t.owner_id !== St.me() || t.shared || t.deleted_at) return;
  var have = {};
  L('todo_nudge_opens').forEach(function (o) { have[o.nudge_id] = true; });
  L('todo_nudges').forEach(function (n) {
    if (n.todo_id !== t.id || n.deleted_at || !n.open_by || have[n.id] || now() >= C.ms(n.open_by)) return;
    var at = nowIso();
    St.insert('todo_nudge_opens', { id: St.uuid(), couple_id: S.couple.id, nudge_id: n.id, todo_id: t.id, opener_id: St.me(), opened_at: at, created_at: at, updated_at: at, deleted_at: null });
  });
}
// The to-do page's penalty rows: pending shows the amount, dollars and the deadline with a countdown; a settled one says avoided
// (and when the open / done happened) or applied.
function penaltyRows(t) {
  return todoPenalties(t).map(function (p) {
    var name = p.kind === 'open' ? 'Not opened' : 'Not done', amt = MINUS + p.pts + ' &middot; ' + pDollar(p.pts), v, sm;
    if (p.state === 'pending') { v = amt; var left = Math.max(1, Math.ceil((p.by - now()) / 60000)); sm = 'By ' + pAt(p.by) + (left < 1440 ? ' &middot; ' + C.durText(left) : ''); }
    else if (p.state === 'avoided') { v = 'Avoided'; sm = (p.kind === 'open' ? 'Opened ' : 'Done ') + pAt(p.at); }
    else { v = MINUS + p.pts + ' applied'; sm = name + ' by ' + pAt(p.by); }
    return '<div class="frow top"><span class="lab0">' + name + '</span><span class="val">' + v + '<small>' + sm + '</small></span></div>';
  }).join('');
}
// The to-do page's Time row (open to-dos only). No time: nothing here, the Schedule a time button sits in the action row. Otherwise the time, a state line, and the buttons for
// that state: proposed by me = Waiting on <name> with Change / Clear; proposed by them = Works / Other; agreed = Change / Clear.
function timeSection(t) {
  if (!C.timeOpen(t)) return '';
  var st = C.timeState(t, St.me()), id = t.id;
  if (st === 'none') return ''; // the bare Schedule a time button joins the to-do page's action row (tododetail)
  var tag = st === 'agreed' ? '<span class="tmst">Agreed</span>'
    : st === 'mine' ? '<span class="tmst pr">Waiting on ' + pn() + '</span>'
    : '<span class="tmst pr">' + pnx(nameOf(t.time_by)) + ' proposed</span>';
  var btns = st === 'theirs'
    ? '<div class="save" data-a="timeworks:' + id + '">Works</div><div class="ghost" data-a="timeopen:' + id + '">Other</div>'
    : '<div class="ghost" data-a="timeopen:' + id + '">Change</div><div class="ghost" data-a="timeclear:' + id + '">Clear</div>';
  return '<section class="list"><div class="frow"><span class="lab0">Time</span><span>' + fmtWhen(C.ms(t.time_at)) + '</span></div><div class="tmrow">' + tag + '</div><div class="tmb">' + btns + '</div></section>';
}
// Quick times offered in the Time sheet: tonight 8pm (while still ahead), tomorrow 7pm, the coming Saturday 10am. [label, ms].
function quickTimes() {
  var t = today(), tz_ = tz(), out = [], at;
  at = C.zonedMs(t, 20, 0, tz_); if (at > now()) out.push(['Tonight 8:00pm', at]);
  out.push(['Tomorrow 7:00pm', C.zonedMs(C.addDays(t, 1), 19, 0, tz_)]);
  var toSat = (5 - C.dow(t) + 7) % 7 || 7;
  out.push(['Sat 10:00am', C.zonedMs(C.addDays(t, toSat), 10, 0, tz_)]);
  return out;
}
// The Time sheet: quick times, a date and a time picker (starting at the current time, else tomorrow 7pm), one confirm.
// Set (agreed at once) only when nobody else is involved; every other to-do Proposes, so the label says which write happens.
function timeSheet(t) {
  var cur = t.time_at ? C.ms(t.time_at) : C.zonedMs(C.addDays(today(), 1), 19, 0, tz());
  var d = val('timeD', C.localDay(cur, tz())), hm = val('timeT', hmAt(cur));
  return sheet('', '<div class="bsh"><h3>Schedule a time</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    '<p class="tmd">If you need to do this together, pick a time that works for you both.</p>' +
    '<div class="chips">' + quickTimes().map(function (q) {
      var on = C.localDay(q[1], tz()) === d && hmAt(q[1]) === hm;
      return '<span class="chip' + (on ? ' on' : '') + '" data-a="timequick:' + q[1] + '">' + q[0] + '</span>';
    }).join('') + '</div>' +
    '<div class="frow wh"><span class="lab0">Pick</span>' + dpick('date', 'timeD', d) + dpick('time', 'timeT', hm) + '</div>' +
    '<div class="save" data-a="timego:' + t.id + '">' + (C.timeSolo(t, St.me()) ? 'Set' : 'Propose') + '</div>');
}
SCREEN.tododetail = function () {
  var t = S.rows.todos[ui.todoId];
  // The partner can delete it while this page is open (the 5s sync lands in the 15s repaint): fall back to the list.
  if (!t || t.deleted_at) return bounce('todo');
  // Not yet delivered: only its author may see it, with Send now and none of the actions of a live to-do.
  var sched = C.isScheduled(t, now());
  if (sched && t.created_by !== St.me()) return bounce('todo');
  var mineOwn = mineTodo(t), habit = t.type === 'habit', h = habit && hprog(t);
  var notes = L('todo_events').filter(function (e) { return e.todo_id === t.id && e.note; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); });
  function fr(l, v) { return '<div class="frow"><span class="lab0">' + l + '</span><span>' + v + '</span></div>'; }
  function dueFact(x) { var d = dueOf(x.due_date), hot = !closed(x) && d.state; return fmtDay(x.due_date) + (hot ? ' <span class="due ' + d.state + '">' + d.text + '</span>' : ''); }
  // A to-do for Both: who ticked it comes from the newest live 'done' event (the row itself only holds done_at).
  var dEv = t.shared && t.done_at ? L('todo_events').filter(function (e) { return e.todo_id === t.id && e.kind === 'done' && !e.deleted_at; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); })[0] : null;
  var doneBy = dEv ? (dEv.user_id === St.me() ? 'You' : pnx(nameOf(dEv.user_id))) : '';
  // From, For and Done share one small muted line above the description ("Esme → You · Done Tue 3 Nov"), so it reads as
  // metadata and not as another sentence of the description; on a to-do for Both the done part also names who ticked it.
  var dot = '<u>&middot;</u>';
  var who = '<section><p class="meta who"><b>' + (t.created_by === St.me() ? 'You' : pnx(nameOf(t.created_by))) + '</b><i>&rarr;</i><b>' + whoseTodo(t) + '</b>' +
    (t.done_at ? dot + 'Done ' + fmtDay(C.localDay(C.ms(t.done_at), tz())) + (doneBy ? dot + '<b>' + doneBy + '</b>' : '') : '') + '</p>' +
    (sched ? '<p class="meta schd">' + (mineOwn && !t.shared ? 'Shows ' : 'Sends ') + fmtWhen(C.ms(t.created_at)) + '</p>'
      : t.scheduled_at ? '<p class="meta schd">Scheduled ' + fmtDay(C.localDay(C.ms(t.scheduled_at), tz())) + ' &middot; ' + fmtTime(C.ms(t.scheduled_at)).replace(' ', '') + '</p>' : '') + '</section>';
  // Every miss the ledger books for this to-do (C.ledger, 'To do overdue'): earlier deals' misses from prior_misses, plus the
  // current due date once it has passed with the to-do open or done late. Without the current one the page showed only the
  // old -10 while the ledger had also taken the -50 (2026-11-24, "Sign the new agreement").
  var doneDay = t.done_at ? C.localDay(C.ms(t.done_at), tz()) : null;
  var misses = (t.prior_misses || []).map(function (p) { return { due_date: p.due_date, points: p.points }; });
  if (t.type !== 'response' && !habit && t.due_date && t.due_date < today() && (!doneDay || doneDay > t.due_date)) misses.push({ due_date: t.due_date, points: C.missPts(t) });
  var prior = misses.map(function (p) { return '<div class="frow"><span class="lab0">Missed ' + esc(fmtDay(p.due_date)) + '</span><span>' + MINUS + p.points + '</span></div>'; }).join('');
  var facts =
    (habit ? fr('Progress', h.hv + (t.period ? ' ' + { day: 'today', week: 'this week', month: 'this month' }[t.period] : '')) : t.due_date ? fr('Due', dueFact(t)) : '') +
    (t.type === 'response' || (!C.earnPts(t) && !C.missPts(t)) ? '' : fr('Earn', C.earnPts(t)) + fr('Lose', C.missPts(t))) + prior + (t.declined_at ? fr(declWord(t), fmtDay(C.localDay(C.ms(t.declined_at), tz()))) + (t.decline_note ? fr('Note', esc(t.decline_note)) : '') : '') + penaltyRows(t);
  var canDeal = t.created_by === St.me() && t.due_date && t.due_date < today() && !closed(t) && t.type !== 'response' && !habit;
  var sched_ = !sched && C.timeOpen(t) && C.timeState(t, St.me()) === 'none' ? '<div class="ghost w2" data-a="timeopen:' + t.id + '">Schedule a time</div>' : '';
  var deal = canDeal ? '<div class="ghost" data-a="redeal:' + t.id + '">New deal</div>' : '';
  // The creator of a to-do for the partner may tick it off from its page too (the DB lets the creator touch done_at only).
  var credTick = !mineOwn && t.created_by === St.me() && !sched && !habit && t.type !== 'response';
  var markDone = credTick && !closed(t) ? '<div class="save" data-a="done:' + t.id + '">Mark done</div>' : '';
  var undo = credTick && t.done_at && myEvent(t, 'done') ? '<div class="ghost" data-a="tundo:' + t.id + '">Undo done</div>' : mineOwn && habit && t.tally > 0 && myEvent(t, 'tally') ? '<div class="ghost" data-a="tundo:' + t.id + '">Undo tally</div>' : mineOwn && !habit && t.done_at && myEvent(t, 'done') ? '<div class="ghost" data-a="tundo:' + t.id + '">Undo done</div>' : mineOwn && t.declined_at ? '<div class="ghost" data-a="tundecline:' + t.id + '">' + declUndoWord(t) + '</div>' : '';
  var decline = mineOwn && t.type === 'response' && !closed(t) ? '<div class="ghost" data-a="tdecline:' + t.id + '">Decline</div>' : '';
  var canNudge = !mineOwn && !closed(t), nudged = nudgedToday(t.id);
  var nudge = canNudge ? '<div class="ghost' + (nudged ? ' dis' : '') + '"' + (nudged ? '' : ' data-a="tnudge:' + t.id + '"') + '>' + (nudged ? 'Pinged' : 'Ping') + '</div>' : '';
  var cm = todoComments(t.id);
  // A deleted comment stays as a marker, so a reply under it never reads as answering nothing.
  var thread = cm.map(function (c) {
    var del = c.author_id === St.me() && !c.deleted_at ? ' <span class="lnk" data-a="cmtdel:' + c.id + '">Delete</span>' : '';
    return '<div class="fn' + (c.deleted_at ? ' gone' : '') + '"><p class="meta">' + pnx(nameOf(c.author_id)) + ' &middot; ' + noteStamp(C.ms(c.created_at)) + ns('todo_comments', c.id).replace('<span', ' <span') + del + '</p><p>' + (c.deleted_at ? 'Deleted' : esc(c.body)) + '</p></div>';
  }).join('');
  var edit = canEditTodo(t) ? '<span class="fight" data-a="etodo:' + t.id + '">Edit</span>' : '';
  var sh = ui.sheet && ui.sheet.type === 'newtodo' ? newTodoSheet() : ui.sheet && ui.sheet.type === 'decline' ? declineSheet() : ui.sheet && ui.sheet.type === 'time' ? timeSheet(t) : ui.sheet && ui.sheet.type === 'ping' ? pingSheet(t) : ui.sheet && ui.sheet.type === 'redeal' ? redealSheet() : '';
  if (mineOwn) Promise.resolve().then(function () { recordOpens(t); });
  return phone('p2 tdd2', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>' + esc(t.title) + '</h2></div>' + edit + '</header>' + who +
    (t.description ? '<section><p class="tdd">' + esc(t.description) + '</p></section>' : '') +
    // No fact rows (a plain to-do with no due date or points) means no section, or its padding would leave a blank band.
    (facts || habit ? '<section class="list">' + facts + (habit ? h.bar : '') + '</section>' : '') +
    (sched ? '<section><div class="save" data-a="schednow:' + t.id + '">' + (mineOwn && !t.shared ? 'Show now' : 'Send now') + '</div></section>' : timeSection(t) +
    // Mark done is the one filled pill; every other action sits in one compact outlined row under it.
    (markDone || sched_ || deal || nudge || undo || decline ? '<section class="tact">' + markDone + (sched_ || deal || nudge || undo || decline ? '<div class="tacts">' + sched_ + deal + nudge + undo + decline + '</div>' : '') + '</section>' : '') +
    (notes.length ? section('Log', notes.map(function (e) { return '<p class="tdd">' + esc(fmtDay(C.localDay(C.ms(e.at), tz()))) + ' &middot; ' + esc(e.note) + '</p>'; }).join('')) : '') +
    section('Comments', (thread ? '<div class="fns">' + thread + '</div>' : '') + micTa('cmt', 'nt', 'Comment', 'tcomment:' + t.id) + '<div class="save" data-a="tcomment:' + t.id + '">Send</div>')),
    { sheet: sh });
};
function redealSheet() {
  var t = S.rows.todos[ui.sheet.id];
  if (!t || t.deleted_at) return '';
  return sheet('', '<div class="bsh"><h3>New deal</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    '<div class="frow"><span class="lab0">Due</span>' + dpick('date', 'rdD', val('rdD', C.addDays(today(), 1))) + '</div>' +
    '<div class="frow"><span class="lab0">Miss</span>' + stepper('pm') + '</div>' +
    '<div class="save" data-a="redealgo:' + t.id + '">Save</div>');
}
function noteSheet() {
  var t = S.rows.todos[ui.sheet.id];
  if (!t || t.deleted_at) return '';
  return sheet('', '<div class="bsh"><h3>' + esc(clip(t.title, 28)) + '</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    '<p class="lab">What did you do</p>' + micTa('note', 'msg', '', 'lognote') + '<div class="save" data-a="lognote">Log</div>');
}

function declineSheet() {
  var t = S.rows.todos[ui.sheet.id];
  if (!t || t.deleted_at) return '';
  return sheet('', '<div class="bsh"><h3>' + esc(clip(t.title, 28)) + '</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' +
    '<p class="lab">Note</p>' + micTa('dnote', 'msg', '', 'tdeclinego') + '<div class="save" data-a="tdeclinego">Decline</div>');
}

// Single-choice Yes/No chips for a Log fight question; tapping the selected chip clears it.
// `cur` and `pre` default to the form's own ui.d[k] and the yn action; the fight page passes the saved value and its own action.
function yn(k, cur, pre) {
  cur = arguments.length > 1 ? cur : ui.d[k]; pre = pre || 'yn:' + k + ':';
  return '<div class="tdc">' + [['yes', 'Yes'], ['no', 'No']].map(function (c) { return '<span class="chip' + (cur === c[0] ? ' on' : '') + '" data-a="' + pre + c[0] + '">' + c[1] + '</span>'; }).join('') + '</div>';
}
function ynVal(v) { return v === 'yes' ? true : v === 'no' ? false : null; }
function intensityArrows(i, action) {
  return [1, 2, 3, 4, 5].map(function (n) {
    return '<span' + (n === i ? ' class="sel"' : ' style="color:#5e5e5e"') + ' data-a="' + (action || 'int') + ':' + n + '"><svg><use href="#' + (n === i ? 'arwh' : 'arw') + '"/></svg><b>' + n + '</b></span>';
  }).join('');
}
function intensityPicker(i, action) {
  return '<section><p class="lab">Intensity</p><div class="arrows">' + intensityArrows(i, action) + '</div><div class="ends"><span>Low</span><span>High</span></div></section>';
}
// The shared hit questions, used by Log a fight (ui.d keys hit, hitN) and by the fight page, where `live` makes
// each tap save straight to the marker (fyn / fhitn) and `d` is read off the saved marker (see fightForm).
// There was a "not related to you" checkbox under a Yes; Oliver removed it 2026-11-10. hit_related stays in the schema and
// rows that already carry it still show it (C.hitText), but nothing in the app sets it any more.
// Esme is the one who may hit herself, so her questions are in the first person; the flag lives on her member row.
function hitFields(d, esme, live) {
  var A = live ? ['fyn:', 'fhitn:'] : ['yn:hit:', 'hitn:'];
  return '<p class="lab">' + (esme ? 'Did you hit yourself?' : 'Did she hit herself?') + '</p>' + yn('hit', d.hit, A[0]) +
    (d.hit === 'yes' ? '<div class="frow"><span class="lab0">How many times?</span><div class="stp"><span data-a="' + A[1] + '-1"><svg class="ic sm"><path d="M6 12h12"/></svg></span><b>' + (d.hitN === 0.5 ? '.5' : d.hitN || 1) + '</b><span data-a="' + A[1] + '1">' + ic('plus', 'sm') + '</span></div></div>' : '');
}
// Steps .5, 1, 2, 3...; .5 is a light hit. Shared by the Log a fight stepper and the fight page's.
function hitStep(n, a) { n = n || 1; return n === 0.5 ? (+a > 0 ? 1 : 0.5) : n === 1 && +a < 0 ? 0.5 : n + +a; }
// The texts around a fight. Every new fight asks for them (text_on); the box finds the stretch of WhatsApp messages around
// it, from the first to the point things calm down, and stores it on the marker. Either of us marks it right or wrong, or
// asks the box to look wider; a wrong span is left out of the summary.
// The message bubbles, shared by the fight page and Talk it through so both draw a span the same way.
// A long URL shows as its domain, so one link cannot fill the screen.
function txBody(body) {
  return String(body).split(/(https?:\/\/[^\s]+)/).map(function (x, i) {
    if (i % 2 === 0) return esc(x);
    var h; try { h = new URL(x).hostname.replace(/^www\./, ''); } catch (e) { h = x; }
    return '<span class="txu">' + esc(h) + '</span>';
  }).join('');
}
function textsList(t) {
  return '<div class="txl">' + t.map(function (m) {
    return '<div class="txm' + (m.by === St.me() ? ' me' : '') + '"><p>' + txBody(m.body) + '</p><span>' + fmtTime(C.ms(m.ts)) + '</span></div>';
  }).join('') + '</div>';
}
// The chat a fight was logged from (its Fight card): S.priv.chatFights maps the card's id to the marker, and the card's message
// sits in the on-device chat cache. Both are Oliver's private tier, so this is only ever found on his phone, never on Esme's.
// Returns the chat and the card message's index, or null (no chat source, or that chat is no longer cached here).
function fightChat(mk) {
  var start = Object.keys(S.priv.chatFights).filter(function (k) { return S.priv.chatFights[k] === mk.id; })[0];
  if (!start || !St.ins.ready()) return null;
  var hit = null;
  St.ins.convs().some(function (c) {
    var conv = St.ins.local(c.id), i = conv ? conv.messages.findIndex(function (m) { return m.fightStart && m.fightStart.id === start; }) : -1;
    if (i >= 0) hit = { conv: conv, i: i };
    return i >= 0;
  });
  return hit;
}
// What he told the chat, up to the reply that raised the Fight card, as bubbles like the texts. Only his own messages: the
// replies are the model's take, not what happened, and Open chat shows the whole thread.
function chatSrcRow(mk, src) {
  var said = src.conv.messages.slice(0, src.i + 1).filter(function (m) { return m.role === 'user' && (m.text || '').trim(); });
  var open = ui.chatSrcOpen === mk.id, last = said[said.length - 1];
  var list = open ? '<div class="txl">' + said.map(function (m) {
    return '<div class="txm me"><p>' + txBody(m.text) + '</p>' + (m.at ? '<span>' + fmtTime(C.ms(m.at)) + '</span>' : '') + '</div>';
  }).join('') + '</div><div class="chips ch"><span class="lk" data-a="insopen:' + src.conv.id + '">Open chat</span></div>' : '';
  return '<div class="srow" data-a="chatsrctoggle"><span>Chat &middot; ' + said.length + (said.length === 1 ? ' message' : ' messages') +
    (last && last.at ? ' &middot; ' + fmtTime(C.ms(last.at)) : '') + '</span>' + ic('chevr', 'sm chv' + (open ? ' up' : '')) + '</div>' + list;
}
// Where a fight's account came from, in one section: the chat it was logged from (his phone only) and the texts around it.
// Texts: every new fight asks for them (text_on); the box finds the stretch of WhatsApp messages around it, from the first
// to the point things calm down, and stores it on the marker. Either of us marks it right or wrong, or asks the box to look
// wider; a wrong span is left out of the summary.
function textsHtml(mk) {
  var me = mk.logged_by === St.me(), src = fightChat(mk);
  var chat = src ? chatSrcRow(mk, src) : '', tx = textsPart(mk, me);
  var find = function (t) { return tx.find ? ' <span class="lnk" data-a="txlook">' + t + '</span>' : ''; };
  if (!chat && !tx.body) return tx.find ? '<section><p class="lab">Texts' + find('Find') + '</p></section>' : '';
  return '<section class="txs"><p class="lab">' + (chat ? 'Source' + find('Find texts') : 'Texts') + '</p>' + chat + tx.body + '</section>';
}
// The texts half of the Source section: body is its row (or spinner / None found) with the verdict chips; find is the Find
// link (a flag) the logger gets on an old fight that never looked for texts.
function textsPart(mk, me) {
  if (!mk.text_on) return { body: '', find: me && fightEditable(mk) };
  var busy = mk.texts == null || (mk.texts_wider || 0) !== (mk.texts_grabbed_wider == null ? mk.texts_wider || 0 : mk.texts_grabbed_wider);
  if (busy) return { find: false, body: '<div class="txload" role="progressbar" aria-label="Finding texts"><span class="spin"></span><span>Finding texts</span></div>' };
  var t = mk.texts, v = mk.texts_verdict, wider = (mk.texts_wider || 0) < 4;
  var acts = '<div class="chips">' + (t.length ? '<span class="lk' + (v === 'right' ? ' on' : '') + '" data-a="txv:right">Right</span><span class="lk' + (v === 'wrong' ? ' on' : '') + '" data-a="txv:wrong">Wrong</span>' : '') +
    (wider ? '<span class="lk" data-a="txwider">Look wider</span>' : '') + '</div>';
  if (!t.length) return { find: false, body: '<p class="txmeta">No texts found</p>' + acts };
  var a = C.ms(t[0].ts), b = C.ms(t[t.length - 1].ts), da = C.localDay(a, tz()), db = C.localDay(b, tz());
  var range = fmtDay(da) + ' &middot; ' + fmtTime(a) + '&ndash;' + (db !== da ? fmtDay(db) + ' ' : '') + fmtTime(b);
  var open = ui.textsOpen === mk.id;
  return { find: false, body: '<div class="srow" data-a="txtoggle"><span>' + t.length + (t.length === 1 ? ' text' : ' texts') + ' &middot; ' + range + (v === 'wrong' ? ' &middot; Wrong' : '') + '</span>' +
    ic('chevr', 'sm chv' + (open ? ' up' : '')) + '</div>' + (open ? textsList(t) : '') + acts };
}
SCREEN.fight = function () {
  var d = ui.d, i = d.int || 3, chips = d.chips || {}, esme = St.myMember().hits_self;
  return phone('p2 s2', '<header class="hd"><div><h2>Log a fight</h2></div><span class="txtbtn" data-a="back">Cancel</span></header>' +
    intensityPicker(i, 'int') +
    // Esme is the one who may hit herself, so her questions are in the first person; the flag lives on her member row.
    '<section>' + hitFields(d, esme) + '</section>' +
    '<section><p class="lab">What happened' + talkLink('note') + '</p>' + micTa('note', 'nt', '', FILL) + whenRow('when') + '</section>' +
    '<section><p class="lab">Ask ' + pn() + ' to</p><div class="tdc">' + [['apologize', 'Apologize'], ['custom', 'Custom']].map(function (c) { return '<span class="chip' + (chips[c[0]] ? ' on' : '') + '" data-a="chip:' + c[0] + '">' + c[1] + '</span>'; }).join('') + '</div>' +
    (chips.custom ? '<p class="lab">Title</p>' + inp('customTitle') : '') + '</section>' +
    '<div class="save" data-a="fightsave">Save</div>', { band: false });
};

// Notes are append-only and shared: both people read the same time-ordered list and can only add.
// The Talk entry beside a note's label; only where a box url is configured. Analysis is shown verbatim as authored, so it has none.
function talkLink(field) { return St.canTalk ? ' <span class="lnk" data-a="talk:' + field + '">Talk</span>' : ''; }
function fightNotes(id) { return L('fight_notes').filter(function (n) { return n.fight_marker_id === id; }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); }); }
function noteStamp(ms) { return fmtDay(C.localDay(ms, tz())) + ' &middot; ' + fmtTime(ms); }
// Writes the server refused, shown as plain text with an export control and a per-entry Dismiss (the only way one is ever removed).
SCREEN.deadletters = function () {
  return phone('p2 dl', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Not sent</h2></div></header>' +
    '<div class="dlist">' + notSentRows() + heldRows() + '</div>');
};
// Every recording the shell kept in the last 30 days, newest first. Read from the shell each time the screen opens and held only
// in memory: this list stays on this phone.
async function keptLoad() {
  try { ui.kept = await St.native.speechKept(); } catch (e) { ui.kept = []; throw e; } finally { render(); }
}
var recAudio = null;
function recPlayStop() { if (recAudio) recAudio.pause(); ui.playing = null; }
async function recPlay(id) {
  var was = ui.playing;
  recPlayStop();
  if (was === id) return render();
  // Started inside the tap so iOS lets it play once the bytes arrive (same trick as voice mode).
  if (!recAudio) { recAudio = new Audio(); recAudio.onended = function () { if (recAudio.src === VM_SILENT) return; ui.playing = null; render(); }; } // the unlock clip can end before a long recording has been read
  recAudio.src = VM_SILENT; recAudio.play().catch(function (e) { St.logErr('recording unlock', e); });
  ui.playing = id; render();
  try {
    var got = ui.clips.filter(function (c) { return c.id === id; })[0] || await St.native.speechKeptRead(id); // a waiting clip has its audio here
    if (ui.playing !== id) return;
    recAudio.src = 'data:' + got.mime + ';base64,' + got.audio;
    await recAudio.play();
  } catch (e) { if (ui.playing === id) { ui.playing = null; render(); } throw e; }
}
async function recRestore(id) {
  var target = looseClipTarget(), rec = ui.kept.filter(function (k) { return k.id === id; })[0];
  if (!target) throw new Error('No fight yet');
  ui.restored[id] = 'busy'; render();
  try { await St.clipRestore(rec, target); } catch (e) { delete ui.restored[id]; render(); throw e; }
  ui.restored[id] = newestFight().id; render();
  quiet(recoverClips)(); // transcribes it into that note; a failure leaves it there with Retry / Discard
}
function durText(s) { s = Math.round(s); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
SCREEN.recordings = function () {
  var list = !ui.kept ? '<p class="rcwait" role="progressbar" aria-label="Loading"><span class="spin"></span></p>' : !ui.kept.length ? '<p class="empty">None</p>' : ui.kept.map(function (k) {
    var done = ui.restored[k.id];
    return '<div class="recrow"><div class="rcm"><p>' + fmtTime(k.at) + (k.seconds == null ? '' : ' &middot; ' + durText(k.seconds)) + '</p><small>' + esc(fmtDay(C.localDay(k.at, tz()))) + (k.why === 'canceled' ? ' &middot; Canceled' : '') + '</small></div>' +
      ibtn('recplay:' + esc(k.id), ui.playing === k.id ? 'i-stop' : 'i-play', ui.playing === k.id ? 'Stop' : 'Play') +
      (done === 'busy' ? '<span class="kc"><span class="spin"></span></span>' : done ? '<span class="kc on" data-a="openfight:' + esc(done) + '">Open</span>' : '<span class="kc" data-a="recrestore:' + esc(k.id) + '">Restore</span>') + '</div>';
  }).join('');
  return phone('p2 dl', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Recordings</h2></div></header><div class="reclist">' + list + '</div>');
};
// A fight's shared facts as chips: what the logger answered about a hit, and whether it was repaired. `editable` drops the hit
// chip because the fight page then shows that answer as its own live control (fightForm).
function fightChips(mk, editable) {
  var hit = !editable && C.hitText(mk, mk.logged_by === St.me() ? 'me' : nameOf(mk.logged_by));
  return (hit ? '<span class="rc">' + esc(hit) + '</span>' : '') + (mk.text_on && mk.texts && mk.texts.length && mk.texts_verdict !== 'wrong' ? '<span class="rc">Over text</span>' : '') + (mk.repaired_at ? '<span class="rc d">Repaired</span>' : '') +
    (mk.delete_requested_at ? '<span class="rc">Delete requested</span>' : mk.delete_declined_at ? '<span class="rc">Delete declined</span>' : '');
}
// The viewer's own intensity for a fight: their fight_ratings row, else (a fight rated before ratings were shared and not yet
// uploaded) the on-device record. null = I have not rated it.
function myRating(mk) {
  var r = S.rows.fight_ratings[mk.id + ':' + St.me()], rec = ownFight(mk);
  return r ? r.intensity : rec ? rec.intensity : null;
}
// Writes my rating through the offline outbox; the chart counts it for both of us.
function setRating(fightId, n) {
  var me = St.me();
  St.upsert('fight_ratings', { id: fightId + ':' + me, fight_marker_id: fightId, user_id: me, intensity: n, updated_at: nowIso() }, 'fight_marker_id,user_id');
}
// The logger's on-device record of the fight (its text and intensity predate shared ratings); the partner's fight has none.
function ownFight(mk) { return mk.logged_by === St.me() ? S.priv.fights.filter(function (f) { return f.id === mk.id; })[0] : null; }
// The logger can edit their own fight (time and hit answers) at any time while no delete is requested or done. There is
// no time window: a 15-minute one hid Edit, the only place the hit question lives, so a hit noticed hours later could
// not be recorded (2026-11-05). The server guard (cycle-tracker 20261105000001) enforces the same rules.
function fightEditable(mk) {
  return mk.logged_by === St.me() && !mk.deleted_at && !mk.delete_requested_at;
}
// The logger's own fight facts, edited in place on the fight page: every tap saves, the way intensity always did. This replaced an
// Edit sheet (2026-11-10): intensity changed on the page while hit and time needed Edit then Save, which made no sense.
// The time row is labelled Fight time because the Add more box below has its own When for the note.
function fightForm(mk) {
  var d = { hit: mk.hit_self === true ? 'yes' : mk.hit_self === false ? 'no' : null, hitN: mk.hit_count || 1 };
  return '<section>' + hitFields(d, St.myMember().hits_self, true) + '</section>' +
    '<section>' + whenRow('fw', C.ms(mk.at)).replace('>When<', '>Fight time<') + '</section>';
}
// Saves the changed marker fields from the fight page, re-checking editability: a delete request may have arrived from the other phone.
function patchFight(f) {
  var mk = S.rows.fight_markers[ui.fightId];
  if (!mk || !fightEditable(mk)) throw new Error('Fight is not editable');
  var ch = {};
  Object.keys(f).forEach(function (k) { if ((mk[k] == null ? null : mk[k]) !== f[k]) ch[k] = f[k]; });
  if (Object.keys(ch).length) St.patch('fight_markers', mk.id, ch);
  return mk;
}
function hmOf(ms) { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }); }
// A person's analysis shown word for word: author, paragraphs, then chips that open the earlier fights it points at.
// Pencil and trash at the right end of a note's meta line; the glyphs stay small, the 32px hit area is padding.
function noteActs(id) {
  return '<span class="ibs"><span class="ib" role="button" aria-label="Edit note" data-a="notedit:' + id + '">' + ic('pen') + '</span><span class="ib" role="button" aria-label="Delete note" data-a="notedel:' + id + '">' + ic('trash') + '</span></span>';
}
function analysisCard(n) {
  var del = n.author_id === St.me() ? noteActs(n.id) : '';
  var links = (n.linked_fight_ids || []).map(function (id) { return S.rows.fight_markers[id]; }).filter(function (m) { return m && !m.deleted_at; })
    .sort(function (x, y) { return C.ms(x.at) - C.ms(y.at); }).map(function (m) {
      var d = C.localDay(C.ms(m.at), tz());
      return '<span class="lk" data-a="openfight:' + m.id + '">Also ' + dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1] + ic('chevr', 'sm') + '</span>';
    }).join('');
  return '<div class="pcard"><p class="who nm"><span>' + pnx(nameOf(n.author_id)) + (n.edited_at ? ' &middot; Edited' : '') + '</span>' + del + '</p>' + n.body.split('\n').filter(function (l) { return l.trim(); }).map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') +
    (links ? '<div class="chips">' + links + '</div>' : '') + '</div>';
}
// The story beats with each analysis card after the beat the summarizer placed it by; analysis it did not place (written since,
// or deleted placement) goes after the last beat. Deleted analysis never shows.
function beatsHtml(mk, notes) {
  var an = {}; notes.filter(function (n) { return n.kind === 'analysis' && !n.deleted_at; }).forEach(function (n) { an[n.id] = n; });
  var placed = {};
  var out = mk.summary_beats.map(function (b) {
    var cards = (b.after || []).filter(function (id) { return an[id]; }).map(function (id) { placed[id] = 1; return analysisCard(an[id]); }).join('');
    return '<p class="bt"><b>' + esc(b.lead) + '.</b> ' + C.linkFights(b.text, mk, L('fight_markers'), tz(), esc) + '</p>' + cards;
  }).join('');
  return out + Object.keys(an).filter(function (id) { return !placed[id]; }).map(function (id) { return analysisCard(an[id]); }).join('');
}
// Earlier fights an analysis can point at, newest first.
function linkChoices(mk) {
  return L('fight_markers').filter(function (m) { return m.id !== mk.id && C.ms(m.at) < C.ms(mk.at); }).sort(function (x, y) { return C.ms(y.at) - C.ms(x.at); });
}
// ---- Vent -----------------------------------------------------------------------------------------------------------
// A vent is the author's outlet on a fight, hidden from the AI summary and never pushed. Who sees it is the author's pick:
// Just me (an on-device row in S.priv.vents, never uploaded), Tap to see (the partner gets a coal cover until they tap it) or
// Open (shown outright). Shared vents carry visible_at; the server's RLS withholds the row from the partner until then, so
// the client also never has one to show early. No editing; delete removes it from both phones (soft delete on the server).
var VENT_WHO = [['me', 'Just me'], ['tap', 'Tap to see'], ['open', 'Open']];
var VENT_FU = [['12', '12h'], ['24', '24h'], ['0', 'Off']];
var VENT_OUT = [['faded', 'Faded'], ['still', 'Still there'], ['grew', 'Grew'], ['acted', 'Acted on it']];
var VENT_DELAY = [['0', 'Now'], ['1h', '1h'], ['6h', '6h'], ['1d', '1d'], ['3d', '3d']];
var VENT_MS = { '0': 0, '1h': 36e5, '6h': 216e5, '1d': 864e5, '3d': 2592e5 };
// Embers: one canvas per Vent section, a few slow sparks rising off the cards' molten edges. render() replaces the whole DOM, so
// ventEmbers() runs after every swap: it cancels the previous loop and observer first (nothing accrues) and re-attaches to the new section.
// The loop only runs while the section is on screen and the tab is visible; reduced motion draws one still frame.
var emRaf = 0, emIO = null, emStop = null;
function ventEmbers() {
  if (emStop) { emStop(); emStop = null; }
  var host = document.querySelector('.vent'), cards = host ? host.querySelectorAll('.vt') : [];
  if (!host || !cards.length) return;
  var last = cards[cards.length - 1], W = host.clientWidth, H = last.offsetTop + last.offsetHeight;
  if (!W || !H) return;
  var c = document.createElement('canvas'); c.className = 'em'; host.appendChild(c);
  var dpr = Math.min(window.devicePixelRatio || 1, 2); c.width = W * dpr; c.height = H * dpr; c.style.height = H + 'px';
  var x = c.getContext('2d'); x.scale(dpr, dpr);
  var spr = document.createElement('canvas'); spr.width = spr.height = 16;
  var g = spr.getContext('2d'), gr = g.createRadialGradient(8, 8, 0, 8, 8, 8);
  gr.addColorStop(0, 'rgba(255,240,180,1)'); gr.addColorStop(.3, 'rgba(255,140,50,.8)'); gr.addColorStop(1, 'rgba(255,45,138,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 16, 16);
  var edges = [].map.call(cards, function (v) { return v.offsetTop + v.offsetHeight; });
  function rnd(a, b) { return a + Math.random() * (b - a); }
  // Sparse on purpose: a handful across the whole section, slow, dim. Long lives so they drift rather than dart.
  var n = Math.min(6, 2 + cards.length * 2), P = [];
  function mk(init) { var y0 = edges[(Math.random() * edges.length) | 0]; return { x: rnd(10, W - 10), y: init ? y0 - rnd(0, 50) : y0 - 2, vy: rnd(.12, .32), sw: rnd(.6, 1.4), ph: rnd(0, 6.28), s: rnd(3, 6), l: 0, max: rnd(260, 420) }; }
  for (var i = 0; i < n; i++) { var p = mk(true); p.l = rnd(0, p.max); P.push(p); }
  function draw() {
    x.clearRect(0, 0, W, H); x.globalCompositeOperation = 'lighter';
    P.forEach(function (p, i) {
      p.l++; p.y -= p.vy; p.x += Math.sin(p.l * .03 + p.ph) * .25 * p.sw;
      var t = p.l / p.max; if (t >= 1) { P[i] = mk(false); return; }
      x.globalAlpha = Math.sin(Math.PI * t) * .45; var sz = p.s * (1 - t * .6); x.drawImage(spr, p.x - sz / 2, p.y - sz / 2, sz, sz);
    });
  }
  if (window.matchMedia('(prefers-reduced-motion:reduce)').matches) { draw(); return; }
  var onScreen = true;
  function loop() { emRaf = 0; if (!onScreen || document.hidden) return; draw(); emRaf = requestAnimationFrame(loop); }
  function kick() { if (!emRaf && onScreen && !document.hidden) emRaf = requestAnimationFrame(loop); }
  emIO = new IntersectionObserver(function (es) { onScreen = es[es.length - 1].isIntersecting; kick(); });
  emIO.observe(host);
  document.addEventListener('visibilitychange', kick);
  emStop = function () { if (emRaf) cancelAnimationFrame(emRaf); emRaf = 0; emIO.disconnect(); emIO = null; document.removeEventListener('visibilitychange', kick); };
  kick();
}
function isToday(ms) { return C.localDay(ms, tz()) === C.localDay(now(), tz()); }
// Today's vents show just the time; older ones add the day.
function ventStamp(ms) { return (isToday(ms) ? '' : fmtDay(C.localDay(ms, tz())) + ' &middot; ') + fmtTime(ms); }
// The vents on a fight that this phone shows, oldest first: mine (private and shared, live) and the partner's that are due.
function fightVents(id) {
  var me = St.me(), t = now();
  var mine = S.priv.vents.filter(function (v) { return v.fight_marker_id === id; }).map(function (v) { return Object.assign({ author_id: me, who: 'me', visible_at: v.created_at }, v); });
  var shared = L('fight_vents').filter(function (v) { return v.fight_marker_id === id && !v.deleted_at && (v.author_id === me || C.ms(v.visible_at) <= t); }).map(function (v) { return Object.assign({ who: v.reveal }, v); });
  return mine.concat(shared).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); });
}
function ventTag(v) {
  if (v.who === 'me') return 'Just me';
  var at = C.ms(v.visible_at);
  if (at > now()) return 'Opens ' + (isToday(at) ? '' : dayName(C.localDay(at, tz())) + ' ') + fmtTime(at);
  return v.who === 'tap' ? 'Tap to see' : 'Open';
}
// Short date for a follow-up line: Nov 13.
function shortDay(ms) { var d = C.localDay(ms, tz()); return (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1]; }
// My follow-up on my own vent: the due time before it is due, the question once due, my answer after. Private tier only.
function ventFollowHtml(v) {
  var f = S.priv.ventFollow[v.id];
  if (!f) return '';
  var id = v.id, at = C.ms(f.at);
  if (f.done) {
    var out = VENT_OUT.filter(function (o) { return o[0] === f.done.outcome; })[0][1];
    return '<div class="vfu"><p class="meta nm"><span>' + out + ' &middot; ' + shortDay(C.ms(f.done.at)) + '</span><span class="lnk" role="button" data-a="vfredo:' + id + '">Redo</span></p>' + (f.done.text ? '<p class="vfn">' + esc(f.done.text) + '</p>' : '') + '</div>';
  }
  if (at > now()) return '<div class="vfu"><p class="meta">&rarr; ' + (isToday(at) ? '' : shortDay(at) + ' ') + fmtTime(at) + '</p></div>';
  var pick = ui.d['vfo-' + id];
  return '<div class="vfu dueq"><p class="lab">Follow up</p><div class="chips">' + VENT_OUT.map(function (o) { return '<span class="lk' + (pick === o[0] ? ' on' : '') + '" role="button" data-a="vfo:' + id + ':' + o[0] + '">' + o[1] + '</span>'; }).join('') + '</div>' +
    micTa('vft-' + id, 'nt', 'Notes', 'vfsave:' + id) + '<div class="save vfs' + (pick ? '' : ' dis') + '" data-a="vfsave:' + id + '">Save</div></div>';
}
function ventCard(v) {
  var mine = v.author_id === St.me();
  if (!mine && v.who === 'tap' && !S.priv.ventSeen[v.id]) {
    return '<div class="vt cov" role="button" data-a="ventshow:' + v.id + '"><div class="coal"></div><div class="coal b"></div><div class="glow"></div><p class="vc"><b>' + pnx(nameOf(v.author_id)) + ' vented</b><span>Tap to see</span></p><div class="edge"></div></div>';
  }
  var del = mine ? '<span class="ibs"><span class="ib" role="button" aria-label="Delete vent" data-a="ventdel:' + v.id + '">' + ic('trash') + '</span></span>' : '';
  return '<div class="vt" data-v="' + v.id + '"><p class="meta nm"><span>' + (mine ? 'You' : pnx(nameOf(v.author_id))) + ' &middot; ' + ventStamp(C.ms(v.created_at)) + (mine ? ' &middot; <i class="vtag">' + ventTag(v) + '</i>' : '') + ns('fight_vents', v.id).replace('<span', ' <span') + '</span>' + del + '</p><p>' + esc(v.body) + '</p>' + (mine ? ventFollowHtml(v) : '') + '<div class="edge"></div></div>';
}
// The fight's saved vents, under a Vent label; nothing when there are none. Writing one happens in Add more (Vent kind, see ventForm).
function ventSection(mk) {
  var vents = fightVents(mk.id);
  return vents.length ? '<section class="list vent"><p class="lab">Vent</p>' + vents.map(ventCard).join('') + '</section>' : '';
}
// The vent composer, drawn inside Add more when its Vent kind is picked. It sat in its own always-open section, which filled the
// fight screen with Who/Unlock/Follow up for a vent he had not started, and once folded behind a button it was unclear those
// settings were the vent's (2026-12-06). As a kind next to Note and Analysis the picked chip says what the settings belong to.
function ventForm() {
  var who = ui.d.vwho || 'tap', wait = ui.d.vwait || '0';
  return '<div class="vform"><p class="lab vl">Who</p>' + seg(VENT_WHO, who, 'vwho', 'ty') + (who === 'me' ? '' : '<p class="lab vl">Unlock</p>' + seg(VENT_DELAY, wait, 'vwait', 'ty')) +
    '<p class="lab vl">Follow up</p>' + seg(VENT_FU, ui.d.vfu || '24', 'vfu', 'ty') +
    micTa('vent', 'nt', '', 'ventsave') + '<div class="save vsv" data-a="ventsave"' + (val('vent').trim() ? '' : ' hidden') + '>Save</div></div>';
}
// My own vent by id, private or shared, or undefined once it is gone.
function ventById(id) {
  var p = S.priv.vents.filter(function (v) { return v.id === id; })[0], r = S.rows.fight_vents[id];
  return p || (r && r.author_id === St.me() && !r.deleted_at ? r : undefined);
}
function saveVent() {
  var body = (ui.d.vent || '').trim(), mk = S.rows.fight_markers[ui.fightId];
  if (!body) return;
  if (!mk) throw new Error('Fight is gone');
  var who = ui.d.vwho || 'tap', created = nowIso(), id = St.uuid(), fuH = +(ui.d.vfu || '24');
  if (who === 'me') {
    // Never St.insert: that queues an upload. A Just me vent exists only in the private tier.
    S.priv.vents.push({ id: id, fight_marker_id: mk.id, body: body, created_at: created });
    St.savePriv();
  } else {
    St.insert('fight_vents', { id: id, couple_id: S.couple.id, fight_marker_id: mk.id, author_id: St.me(), body: body, reveal: who,
      visible_at: new Date(Date.now() + VENT_MS[ui.d.vwait || '0']).toISOString(), created_at: created, updated_at: created, deleted_at: null });
  }
  // The follow-up lives only in the private tier, for shared vents too: nothing about it is in the fight_vents row above.
  if (fuH) { S.priv.ventFollow[id] = { at: new Date(Date.parse(created) + fuH * 3600000).toISOString(), hours: fuH, done: null }; St.savePriv(); }
  St.reschedule();
  draftSent(); ui.d.vent = ''; ui.d.fnkind = 'note'; render(); // saved: Add more goes back to Note, as a saved note does
}
// ---- I'm upset ---------------------------------------------------------------------------------------------
// A private four-step flow (Dump, Reminders, Turn it, Where it goes) that lives only in S.priv.upsets: never St.insert, never
// uploaded, never shown to the partner. The text is written onto the record as it is typed (see upWrite, called from saveDraft),
// so a crash or reload loses nothing. Hand-offs open the existing create screens; upCtx remembers which upset they came from.
var UP_STEPS = { dump: 'Dump', rem: 'Reminders', turn: 'Turn it', where: 'Where' };
var upCtx = null, upMade = null, chatFightCtx = null;
// Private history of the upset: [{at, kind}], kinds created / edited / fight / todo / issue / talk / done / answered.
function upLog(u, kind) { u.log.push({ at: nowIso(), kind: kind }); }
function upById(id) { return S.priv.upsets.filter(function (u) { return u.id === id; })[0]; }
// My own live Me reminders, pinned first then newest. Partner-tier reminders never appear here.
function upMeRems() { return S.priv.nudges.filter(live).sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || C.ms(b.created_at) - C.ms(a.created_at); }); }
function upSteps() { return upMeRems().length ? ['dump', 'rem', 'turn', 'where'] : ['dump', 'turn', 'where']; }
// A stored Reminders step whose reminders are gone resumes at Turn it.
function upStepOf(u) { return upSteps().indexOf(u.step) >= 0 ? u.step : 'turn'; }
// The record is created lazily (first typed word or Next), so opening the flow and leaving leaves nothing behind.
function upEnsure() {
  var u = upById(ui.upId);
  if (!u) {
    var n = nowIso();
    u = { id: ui.upId, created_at: n, updated_at: n, step: 'dump', dump: '', her: '', need: '', done_at: null, routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: null, hours: 24, done: null }, sug: null, log: [{ at: n, kind: 'created' }] };
    S.priv.upsets.push(u);
  }
  return u;
}
// Copies the typed fields onto the record (debounced persist, no emit: this runs on every keystroke). A field never seeded into
// ui.d is skipped, so an unseeded ui.d can never blank a saved record.
function upWrite() {
  var u = upById(ui.upId), k = 'upset:' + ui.upId, changed = false;
  ['dump', 'her', 'need'].forEach(function (f) {
    if (ui.d[f] == null || (u ? u[f] : '') === ui.d[f]) return;
    if (!u) { if (!ui.d[f]) return; u = upEnsure(); }
    u[f] = ui.d[f]; changed = true;
  });
  if (u && changed) {
    u.updated_at = nowIso();
    var last = u.log[u.log.length - 1];
    if (u.done_at && !(last.kind === 'edited' && C.ms(u.updated_at) - C.ms(last.at) < 600000)) upLog(u, 'edited');
  }
  // Words dictated while the screen was away arrive as a draft (addToDraft); they are on the record now, so the draft goes.
  if (S.priv.drafts[k]) { delete S.priv.drafts[k]; changed = true; St.privDelete('drafts/' + k); }
  if (changed) St.persist();
}
// The chat spotted him upset (answer.upsetStart, from a hidden <upset> block): a quick upset, check-ins on, made once per id.
// A reply within 3h of an open quick upset from the same chat is the same feeling: its text becomes a note on that upset and
// chatUpsets[id] holds that upset's id, so the reply's card opens it.
function insUpsetSync(conv) {
  var made = false;
  (conv ? conv.messages : []).forEach(function (m) {
    var s = m.upsetStart;
    if (!s || S.priv.chatUpsets[s.id]) return;
    made = true;
    var at = m.at || nowIso();
    if (s.q) { // a custom check-in: its own record, asked once at s.at (a past time asks at the next reschedule, as due)
      S.priv.chatUpsets[s.id] = true;
      if (!upById(s.id)) S.priv.upsets.push({ id: s.id, created_at: at, updated_at: at, step: 'dump', dump: s.text, short: s.short, q: s.q, firstAt: s.at, her: '', need: '', done_at: at, quick: true, checks: [], from: 'chat', conv: conv.id,
        routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: null, hours: 0, done: null }, sug: null, log: [{ at: at, kind: 'created' }, { at: at, kind: 'done' }] });
      return;
    }
    var open = S.priv.upsets.filter(function (u) { var d = C.ms(at) - C.ms(u.created_at); return u.conv === conv.id && u.quick && !C.upsetPassedAns(u) && d >= 0 && d <= 3 * 36e5; }).pop();
    if (open) {
      S.priv.chatUpsets[s.id] = open.id;
      (open.notes = open.notes || []).push({ at: at, text: s.text });
      open.log.push({ at: at, kind: 'note' }); open.updated_at = at;
      return;
    }
    S.priv.chatUpsets[s.id] = true;
    if (upById(s.id)) return;
    S.priv.upsets.push({ id: s.id, created_at: at, updated_at: at, step: 'dump', dump: s.text, short: s.short, her: '', need: '', done_at: at, quick: true, checks: [], from: 'chat', conv: conv.id,
      routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: null, hours: 0, done: null }, sug: null, log: [{ at: at, kind: 'created' }, { at: at, kind: 'done' }] });
  });
  if (made) { St.savePriv(); St.reschedule(); }
}
// The upset a hand-off screen came from, only while that upset is still on the back stack (tab() clears the stack and ends the hand-off).
function upHook(kind) {
  if (!upCtx || upCtx.kind !== kind || !ui.stack.some(function (e) { return e.route === 'upset'; })) return null;
  return upById(upCtx.id) || null;
}
function upProgress(steps, cur) {
  var ci = steps.indexOf(cur);
  return '<div class="tt-prog"><div class="tt-steps up' + steps.length + '">' + steps.map(function (s, i) {
    var on = i === ci, done = i < ci;
    return '<span class="tt-s' + (on ? ' tt-cur' : done ? ' tt-done' : '') + '"><b></b><span>' + (done ? ic('tck') : on ? '' : ic('tlk')) + (on ? (i + 1) + ' ' : '') + UP_STEPS[s] + '</span></span>';
  }).join('') + '</div></div>';
}
function upFoot(prev, nextLabel, nextAct) {
  return '<div class="tt-foot"><div class="pair">' + (prev ? '<span class="ghost" data-a="upprev">Back</span>' : '') + '<span class="save" data-a="' + nextAct + '">' + nextLabel + '</span></div></div>';
}
function upField(k) { return '<section class="tt-f">' + micTa(k, 'nt', '', 'upnext') + '</section>'; }
function upLab(k, label) { return '<section class="tt-f"><p class="lab"><span>' + label + '</span></p>' + micTa(k, 'nt', '', 'upnext') + '</section>'; }
// The suggestions live inside the To-do card: the spinner, the Retry and each suggested line with its accept and dismiss controls.
function upSugHtml(u) {
  var st = ui.upSug && ui.upSug.id === u.id ? ui.upSug.status : null;
  if (st === 'loading') return '<div class="ups"><span class="spin"></span><p class="upt">Suggesting</p></div>';
  if (st === 'err') return '<div class="ups"><p class="upt">Couldn&rsquo;t load</p><span class="lnk" role="button" data-a="upsug">Retry</span></div>';
  if (!u.sug) return '';
  return u.sug.todos.map(function (t, i) {
    if (u.sug.dismissed.indexOf(i) >= 0) return '';
    return '<div class="ups"><p class="upt">' + esc(t) + '</p><span class="upa" role="button" aria-label="Accept" data-a="upacc:' + i + '"><span class="upi">' + ic('tck') + '</span></span><span class="upa" role="button" aria-label="Dismiss" data-a="updis:' + i + '"><span class="upi">&#x2715;</span></span></div>';
  }).join('');
}
// One card per destination: the row (label, read-only preview of what it will carry, chevron or Done) plus whatever lives under it.
function upRow(label, act, state, preview, extra) {
  return '<div class="upc' + (state === 'dis' ? ' dis' : '') + '"><div class="upd"' + (state === 'dis' ? '' : ' data-a="' + act + '"') + ' role="button"><div class="mid"><p class="lb">' + label + '</p>' + (preview || '') + '</div>' +
    (state === 'done' ? '<span class="dn">' + ic('tck') + 'Done</span>' : ic('chevr', 'chv')) + '</div>' + (extra || '') + '</div>';
}
function upPv(label, text) { return '<p class="pv"><span class="pvl">' + label + '</span><span class="cl">' + esc(text) + '</span></p>'; }
function upWhereHtml(u) {
  var r = u.routed, partner = !!St.partner();
  var note = [u.her, u.need].filter(function (t) { return t && t.trim(); }).map(function (t) { return t.trim(); }).join('\n');
  var fightPv = (note ? upPv('Note', note) : '') + ((u.dump || '').trim() ? upPv('Vent', u.dump.trim()) : '');
  var todoLinks = r.todoIds.map(function (id) { var it = S.rows.items[id]; return '<span class="lnk upl" role="button" data-a="upopen:todo">' + esc(it ? it.body : 'To-do') + '</span>'; }).join('');
  var rows = upRow('Log fight', 'upfight', r.fightId ? 'done' : '', fightPv, r.fightId ? '<span class="lnk upl" role="button" data-a="upopen:fight">Open fight</span>' : '') +
    upRow('To-do for ' + pn(), 'uptodo', r.todoIds.length ? 'done' : partner ? '' : 'dis', '<span class="pvt">Send hold</span>', todoLinks + (partner ? upSugHtml(u) : '')) +
    upRow('Raise issue', 'upissue', r.issueId ? 'done' : partner ? '' : 'dis', (u.need || '').trim() ? upPv('Need', u.need.trim()) : '', r.issueId ? '<span class="lnk upl" role="button" data-a="upopen:issue">Open issue</span>' : '') +
    (!TT_ON ? '' : upRow('Talk it through', 'uptalk', r.talk ? 'done' : r.fightId && partner ? '' : 'dis', '', r.talk ? '<span class="lnk upl" role="button" data-a="upopen:talk">Open talk</span>' : '')) +
    upRow('Just keep it', 'upkeep', '');
  return section('Where it goes', rows) + section('Follow up', seg([['12', '12h'], ['24', '24h'], ['0', 'Off']], String(u.follow.hours), 'upfu', 'ty'));
}
SCREEN.upset = function () {
  upCtx = null; // back on the upset: any hand-off is over
  var u = upById(ui.upId), cur = u ? upStepOf(u) : 'dump', steps = upSteps();
  ['dump', 'her', 'need'].forEach(function (f) { if (ui.d[f] == null) ui.d[f] = u ? u[f] : ''; });
  var body;
  // Dump: Finish (quick finish, check-ins follow) beside Next (the full flow). Both look disabled while the dump is empty.
  if (cur === 'dump') body = upField('dump') + '<div class="tt-foot"><div class="pair"><span class="ghost' + (ui.d.dump.trim() ? '' : ' dis') + '" data-a="upnext">Next</span><span class="save' + (ui.d.dump.trim() ? '' : ' dis') + '" data-a="upquick">Finish</span></div></div>';
  else if (cur === 'rem') body = section('Your reminders', upMeRems().map(function (n) {
    return '<div class="upr"><p class="upt">' + esc(n.body) + '</p><p class="s">Me &middot; ' + shortDay(C.ms(n.created_at)) + '</p></div>';
  }).join('')) + upFoot(true, 'Next', 'upnext');
  else if (cur === 'turn') body = upLab('her', 'What&rsquo;s going on for ' + pnx(firstName(pName())) + '?') + upLab('need', 'What do I need?') + upFoot(true, 'Next', 'upnext');
  else body = upWhereHtml(u) + upFoot(true, 'Done', 'updone');
  var past = cur === 'dump' && S.priv.upsets.some(function (x) { return x.id !== ui.upId; }) ? '<span class="txtbtn" data-a="uppast">Past</span>' : '';
  var ds = u && !u.done_at ? 'Draft saved ' + fmtTime(C.ms(u.updated_at)).replace(/\s/g, '') : '&nbsp;';
  return phone('p2 nd ttk upk', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Check in</h2><p class="dl">' + ds + '</p></div>' + past + '</header>' + upProgress(steps, cur) + body, { tab: false });
};
function upDue(u) { return !!(u.done_at && u.follow.at && !u.follow.done && C.ms(u.follow.at) <= now()); }
// ---- quick-finish check-ins (see C.upsetNextCheck for the schedule) ----
// 24h "HH:MM" of a moment in the couple's timezone: the value the passed-time <input type="time"> shows and returns.
function hm24(ms) { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }); }
// Past-list chip for a quick upset: the lasted label once passed (pink outline under an hour), pink "Still on" until then; nothing for the full flow.
function upChip(u) {
  if (!u.quick || u.q) return '';
  var l = C.upsetLasted(u);
  if (!l) return '<span class="upchip on">Still on</span>';
  // Coarse buckets by the midpoint (the mockup's "<1h" / "1-3h"); the exact length is on the detail screen.
  var m = C.upsetMid(l), lb = m < 3600000 ? '<1h' : m < 3 * 3600000 ? '1-3h' : '3h+';
  return '<span class="upchip' + (lb === '<1h' ? ' pk' : '') + '">' + lb + '</span>';
}
// "Last 5 · 1h median" card: the median is over the passed ones among the last five quick upsets (exact length, else the range midpoint);
// bars run oldest to newest, an ongoing one is an outline. Absent until one has passed.
function upSummary(us) {
  var q = us.filter(function (u) { return u.quick && !u.q; }).slice(0, 5), done = q.filter(function (u) { return C.upsetLasted(u); });
  if (!done.length) return '';
  var bars = q.slice().reverse().map(function (u) {
    var l = C.upsetLasted(u);
    if (!l) return '<i class="on"></i>';
    var m = C.upsetMid(l);
    return '<i class="' + (m < 3600000 ? 'pk' : '') + '" style="height:' + Math.round(8 + 24 * Math.min(1, m / (4 * 3600000))) + 'px"></i>';
  }).join('');
  return '<div class="upr upsum"><p class="upsh">Last ' + q.length + ' &middot; ' + C.upsetMedianLabel(done.map(function (u) { return C.upsetMid(C.upsetLasted(u)); })) + ' median</p><div class="upbars">' + bars + '</div></div>';
}
SCREEN.uppast = function () {
  var us = S.priv.upsets.slice().sort(function (a, b) { return C.ms(b.created_at) - C.ms(a.created_at); });
  return phone('p2 nd ttk upk upps', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Past</h2></div></header>' + upSummary(us) + upList(us.map(function (u) {
    return '<div class="upr uprow" role="button" data-a="updetail:' + u.id + '"><div class="upm"><p class="upt cl2">' + esc((u.dump || '').trim() || 'Empty') + '</p><p class="s">' + ventStamp(C.ms(u.created_at)) + (u.done_at ? '' : ' &middot; Draft') + (upDue(u) ? '<span class="fp">Follow up</span>' : '') + '</p></div>' + upChip(u) + '</div>';
  }).join('') || '<p class="empty">None</p>', !!upSummary(us)), { tab: false });
};
// Past rows sit straight under the summary card (24px), else under the blank section label.
function upList(body, hasSum) { return hasSum ? '<section class="list">' + body + '</section>' : section('&nbsp;', body); }
// Timeline time: the clock time alone when it is the header's day, else a short weekday and the time.
function upStamp(ms, u) { var d = C.localDay(ms, tz()); return d === C.localDay(C.ms(u.created_at), tz()) ? fmtTime(ms) : dayName(d) + ' ' + fmtTime(ms); }
var UP_LOG = { created: 'Logged', still: 'Still on', passed: 'Passed', snoozed: 'Snoozed', edited: 'Edited', note: 'Added note', fight: 'Logged fight', todo: 'Sent to-do', issue: 'Raised issue', talk: 'Talk it through', done: 'Done', answered: 'Follow up answered' };
function upText(label, t) { return t && t.trim() ? '<section class="tt-f"><p class="lab"><span>' + label + '</span></p><p class="tt-body">' + esc(t) + '</p></section>' : ''; }
// Notes added after the fact (u.notes, oldest first), then an always-open box: adding to an upset is one tap into the field, no
// Edit screen. Save shows only while the box has text (noteSaveSync flips it without a re-render, which would drop the keyboard).
function upNotesHtml(u) {
  var list = (u.notes || []).map(function (n) { return '<div class="upnote"><p class="upts">' + upStamp(C.ms(n.at), u) + '</p><p>' + esc(n.text) + '</p></div>'; }).join('');
  return '<section class="upnotes"><p class="lab">Notes</p>' + list + micTa('upnote', 'nt', 'Add a note', 'upnotesave') +
    '<div class="save" data-a="upnotesave"' + (val('upnote').trim() ? '' : ' hidden') + '>Save note</div></section>';
}
function upFollowHtml(u) {
  var f = u.follow;
  if (!u.done_at || (!f.at && !f.done)) return '';
  if (f.done) {
    var out = VENT_OUT.filter(function (o) { return o[0] === f.done.outcome; })[0][1];
    return section('Follow up', '<p class="meta nm"><span>' + out + ' &middot; ' + shortDay(C.ms(f.done.at)) + '</span><span class="lnk" role="button" data-a="upredo">Redo</span></p>' + (f.done.text ? '<p class="tt-body">' + esc(f.done.text) + '</p>' : ''));
  }
  var at = C.ms(f.at);
  if (at > now()) return section('Follow up', '<p class="meta">&rarr; ' + (isToday(at) ? '' : shortDay(at) + ' ') + fmtTime(at) + '</p>');
  var pick = ui.d.upfo;
  return section('Follow up', '<div class="chips">' + VENT_OUT.map(function (o) { return '<span class="lk' + (pick === o[0] ? ' on' : '') + '" role="button" data-a="upfo:' + o[0] + '">' + o[1] + '</span>'; }).join('') + '</div>' +
    micTa('upft', 'nt', 'Notes', FILL) + '<p class="lab frl">Reminder for next time</p>' + micTa('upfr', 'nt', '', FILL) + '<div class="save' + (pick ? '' : ' dis') + '" data-a="upfsave">Save</div>');
}
// Where an upset came from: one the chat spotted (from: 'chat') names that chat and opens it. Upsets made before 38723b7 have no
// u.conv, so the chat is found by the reply that carried the upset (m.upsetStart.id === u.id) in this phone's cached chats.
// Upsets logged by hand carry no `from` and show no From row. The chat cache loads async; until then the row reads "Chat".
function upConvId(u) {
  var ready = St.ins.ready();
  if (!ready) { St.ins.cache().then(function () { render(); }); return u.conv || null; }
  return u.conv || (St.ins.convs().filter(function (c) {
    var l = St.ins.local(c.id); return l && l.messages.some(function (m) { return m.upsetStart && m.upsetStart.id === u.id; });
  })[0] || {}).id || null;
}
// The message of his that set it off: the user turn just before the reply carrying this upset. Quoted in From so he can see
// why the chat called it an upset. Null until the chat cache loads, or when that chat is not cached on this phone.
function upTrigger(u, cid) {
  var l = cid && St.ins.ready() && St.ins.local(cid);
  if (!l) return null;
  var i = l.messages.findIndex(function (m) { return m.upsetStart && m.upsetStart.id === u.id; });
  var prev = i > 0 ? l.messages[i - 1] : null;
  return prev && prev.role === 'user' ? prev.text : null;
}
function upFromHtml(u) {
  if (u.from !== 'chat') return '';
  var cid = upConvId(u);
  // The chat's time, never its title: a title names the chat's first topic, which reads as the upset's cause when it is not
  // (a chat that opened on another subject titled an unrelated upset, 2026-11-27).
  var at = C.ms(u.created_at), t = 'Chat &middot; ' + (isToday(at) ? fmtTime(at) : fmtWhen(at));
  var said = upTrigger(u, cid), q = said ? '<p class="upq">\u201c' + esc(said.length > 160 ? said.slice(0, 157).replace(/\s+\S*$/, '') + '\u2026' : said) + '\u201d</p>' : '';
  return section('From', cid ? '<div class="upr upg upfrom" role="button" data-a="upconv"><div class="upt">' + q + '<p class="upsrc">' + t + '</p></div>' + ic('chevr', 'chv') + '</div>' : '<p class="meta upfrom">' + t + '</p>');
}
SCREEN.upsetdetail = function () {
  var u = upById(ui.upId);
  if (!u) return bounce('home');
  var r = u.routed, links = [];
  function lk(act, t) { links.push('<div class="upr upg" role="button" data-a="' + act + '"><p class="upt">' + t + '</p>' + ic('chevr', 'chv') + '</div>'); }
  if (r.fightId && S.rows.fight_markers[r.fightId] && !S.rows.fight_markers[r.fightId].deleted_at) lk('upopen:fight', 'Fight');
  r.todoIds.forEach(function (id) { var it = S.rows.items[id]; lk('upopen:todo', esc(it ? it.body : 'To-do')); });
  if (r.issueId) lk('upopen:issue', 'Issue');
  if (TT_ON && r.talk) lk('upopen:talk', 'Talk it through');
  var sh = ui.sheet && ui.sheet.type === 'updel' ? sheet('t3 nf dq', '<div class="bsh"><h3>Delete?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts"><div class="save" data-a="updelok">Delete</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>')
    : ui.sheet && ui.sheet.type === 'upredo' ? sheet('t3 nf dq', '<div class="bsh"><h3>Redo follow up?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts"><div class="save" data-a="upredook">Redo</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>') : '';
  // One timeline: Logged / Still on / Passed / Edited (and the full flow's own steps). A quick upset's 'done' is the same moment as
  // Logged, so it is left out. Passed shows the time the person edited in (passedAt) and opens the time sheet.
  var pa = C.upsetPassedAns(u), lasted = u.quick && !u.q && C.upsetLasted(u);
  var hist = u.log.filter(function (e) { return !(u.quick && e.kind === 'done'); }).map(function (e) {
    var tap = u.quick && !u.q && e.kind === 'passed', at = tap && u.passedAt ? u.passedAt : e.at;
    return '<div class="uptl ' + (e.kind === 'passed' ? 'pk' : e.kind === 'still' ? 'wh' : '') + '"' + (tap ? ' role="button" data-a="uppsheet"' : '') + '><i></i><span class="upts">' + upStamp(C.ms(at), u) + '</span><span class="lb">' + (u.q && e.kind === 'passed' ? 'Done' : UP_LOG[e.kind]) + '</span>' + (tap ? ic('chevr', 'chv') : '') + '</div>';
  }).join('');
  if (ui.sheet && ui.sheet.type === 'uppsheet' && pa) {
    // Bounded between the last "still" (else the logged time) and the "passed" answer.
    var st = C.upsetStills(u), lo = C.ms(st.length ? st[st.length - 1].at : u.created_at);
    sh = sheet('t3 nf dq upsh2', '<div class="bsh"><h3>Passed around</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><input id="uptm" class="inp uptm" type="time" value="' + ui.sheet.val + '"><p class="upbnd">' + fmtTime(lo) + ' &ndash; ' + fmtTime(C.ms(pa.at)) + '</p><div class="acts"><div class="save" data-a="upptsave">Save</div></div>');
  }
  // Talk about it: a round chat button at the end of the top row (beside the answer pair, inside the Lasted card, or alone for the
  // full flow). Only the insights account has Chat (same gate as its tab), so for anyone else it is absent.
  var chat = !C.isInsightsUser(St.me()) ? '' : '<span class="upchatb" role="button" aria-label="Talk about it" data-a="upchat">' + ic('msg') + '</span>';
  var topCard = u.q && pa ? '' : !u.quick ? (chat ? '<div class="uptalkrow">' + chat + '</div>' : '') : lasted ? '<div class="upr uplast"><div><p class="lab">Lasted</p><p class="upbig">' + C.upsetLabel(lasted) + '</p></div>' + chat + '</div>'
    : u.q ? '<div class="pair upan"><span class="save" data-a="uppassed">Done</span>' + chat + '</div>'
    : '<div class="pair upan"><span class="ghost" data-a="upstill">Still feeling it</span><span class="save" data-a="uppassed">It passed</span>' + chat + '</div>';
  if (ui.sheet && ui.sheet.type === 'upsz') sh = upSnoozeSheet();
  return phone('p2 nd ttk upk updt', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Check in</h2><p class="dl">' + ventStamp(C.ms(u.created_at)) + (u.done_at ? '' : ' &middot; Draft') + '</p></div>' + (u.quick ? upSnoozeBtn(u) : '') + '</header>' + topCard +
    (u.q ? '<section class="tt-f"><p class="lab"><span>Question</span></p><p class="tt-body">' + esc(u.q) + '</p></section>' : '') + upText(u.q ? 'About' : 'Dump', u.dump) + upNotesHtml(u) + upText('What&rsquo;s going on for ' + pnx(firstName(pName())) + '?', u.her) + upText('What do I need?', u.need) +
    upFromHtml(u) + section('Went to', links.join('') || '<p class="empty">None</p>') + upFollowHtml(u) + section('History', hist) +
    '<div class="pair"><span class="ghost" data-a="upedit">Edit</span><span class="ghost" data-a="updel">Delete</span></div>', { tab: false, sheet: sh });
};
// Entering Where it goes with a non-empty need asks the box for to-do suggestions (answers cached on the upset, keyed by her+need,
// so re-entering does not refetch). The spinner and the Retry row are the only non-optimistic UI in the flow.
function upSuggest(force) {
  var u = upById(ui.upId);
  if (!u || !(u.need || '').trim() || !St.canTalk || !St.partner()) return;
  var key = JSON.stringify([u.her, u.need]);
  if (!force && u.sug && u.sug.key === key) return;
  if (ui.upSug && ui.upSug.id === u.id && ui.upSug.status === 'loading') return;
  ui.upSug = { id: u.id, status: 'loading' }; render();
  St.upsetSuggest({ her: u.her, need: u.need }).then(function (res) {
    var cur = upById(u.id);
    ui.upSug = null;
    if (cur) { cur.sug = { key: key, todos: res.todos, dismissed: [] }; St.savePriv(); } else render();
  }, function (e) { console.error('upset suggest failed:', e); ui.upSug = { id: u.id, status: 'err' }; render(); });
}
function upStep(dir) {
  var u = upEnsure(); upWrite();
  var s = upSteps(), i = s.indexOf(upStepOf(u)) + dir;
  u.step = s[Math.max(0, Math.min(s.length - 1, i))]; u.updated_at = nowIso();
  St.savePriv(); render();
  var sc = document.querySelector('.scr'); if (sc) sc.scrollTop = 0;
  if (u.step === 'where') upSuggest(false);
}
// Header button of a pending check-in: "Snooze" while due, else the next ask's time. Both open the Due-style sheet.
function upSnoozeBtn(u) {
  var at = C.upsetNextCheck(u, tz());
  if (at == null) return '';
  return '<span class="txtbtn upszb" data-a="upsz">' + (at > now() ? fmtWhen(at) : 'Snooze') + '</span>';
}
// The sheet: a bar with the draft time and how far off it is, a 4x3 grid that moves the draft, OK (only for a future time).
function upSnoozeSheet() {
  var d = ui.sheet.val, mins = Math.round((d - now()) / 60000);
  var rel = mins <= 0 ? 'Past' : 'in ' + (mins >= 1440 ? Math.round(mins / 1440) + 'd' : C.durText(mins));
  var grid = C.UP_SNOOZE_GRID.map(function (row, r) { return row.map(function (c, i) { return '<span role="button" data-a="upszp:' + r + ':' + i + '">' + c[0] + '</span>'; }).join(''); }).join('');
  return sheet('t3 nf dq upszs', '<div class="bsh"><h3>Snooze</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="upszw"><p class="upszbar"><span>' + fmtWhen(d) + '</span><em>' + rel + '</em></p><div class="upszg">' + grid + '</div></div><div class="acts"><div class="save' + (d > now() ? '' : ' dis') + '" data-a="upszok">OK</div></div>');
}
// A check-in answer on a quick upset (the notification buttons deliver the same thing through St.drainUpsetAnswers).
function upAns(ans) {
  var u = upById(ui.upId);
  if (!u || !u.quick) throw new Error('No quick upset to answer');
  if (St.upsetAnswer(u.id, ans, nowIso())) { St.savePriv(); St.reschedule(); }
  render();
}
// Done / Just keep it. Editing a finished upset keeps an answered follow-up as it is.
function upFinish(u) {
  var f = u.follow;
  if (!u.done_at) upLog(u, 'done');
  u.done_at = u.done_at || nowIso(); u.updated_at = nowIso();
  if (!f.done) f.at = f.hours ? new Date(Date.now() + f.hours * 3600000).toISOString() : null;
  St.savePriv(); St.reschedule(); tab('home');
}
// ---- Just me: Oliver's private check-in journal around a fight ---------------------------------------------------
// Drawn only once St.checkins has had a 200 (the box answers 404 to anyone but Oliver on his tailnet), so for Esme nothing renders,
// not even a label. Entries and the view-change text live in S.priv only (checkins[fightId], viewChange[fightId]): never St.insert,
// the outbox or Supabase; the only way off the phone is the owner-only PUT /backup. Typed and dictated text goes through the normal
// fight-page draft (ui.d.vchg) and is mirrored into S.priv.viewChange by vcMirror, so it survives reload and an off-screen transcript.
var vcTimer = 0;
function vcMirror(id, text) {
  var cur = S.priv.viewChange[id];
  if (!text.trim()) { if (cur) { delete S.priv.viewChange[id]; St.persist(); St.privDelete('viewChange/' + id); } return; }
  if (cur && cur.text === text) return;
  S.priv.viewChange[id] = { text: text, at: Date.now() };
  St.persist();
  clearTimeout(vcTimer); vcTimer = setTimeout(St.backup, 3000);
}
function justMeHtml(mk) {
  if (!S.priv.checkinOk) return '';
  var c = S.priv.checkins[mk.id], es = c ? c.entries : [], t = C.ms(mk.at);
  var scored = es.filter(function (e) { return e.kind === 'checkin' && typeof e.leaveScore === 'number'; });
  var before = scored.filter(function (e) { return C.ms(e.at) <= t; }).pop(), afters = scored.filter(function (e) { return C.ms(e.at) > t; });
  var after = afters[0], ad = after && C.localDay(C.ms(after.at), tz());
  var later = after ? afters.slice(1).filter(function (e) { return C.localDay(C.ms(e.at), tz()) === ad; }).map(function (e) { return e.leaveScore; }) : [];
  var leave = '<div class="jml"><span>Leave</span><span>' + (before ? before.leaveScore : '&ndash;') + ' &rarr; ' + (after ? [after.leaveScore].concat(later).join(', ') : '&ndash;') + '</span></div>';
  var notes = es.filter(function (e) { return (e.text || '').trim(); }), row = '';
  if (notes.length) {
    var da = C.localDay(C.ms(notes[0].at), tz()), db = C.localDay(C.ms(notes[notes.length - 1].at), tz());
    var open = ui.jmOpen === mk.id, list = '';
    if (open) {
      var split = false, div = '<div class="jmdiv"><span>Fight</span></div>';
      list = '<div class="fns">' + notes.map(function (e) {
        var ms = C.ms(e.at), h = '';
        if (!split && ms > t) { split = true; h = div; }
        return h + '<div class="fn"><p class="meta">' + fmtDay(C.localDay(ms, tz())) + ' &middot; ' + fmtTime(ms) + ' &middot; ' + (e.kind === 'checkin' ? 'Check-in' + (typeof e.leaveScore === 'number' ? ' ' + e.leaveScore : '') : 'Self note') + '</p><p>' + esc(e.text) + '</p></div>';
      }).join('') + (split ? '' : div) + '</div>';
    }
    row = '<div class="srow" data-a="jmtoggle"><span>' + notes.length + (notes.length === 1 ? ' note' : ' notes') + ' &middot; ' + fmtDay(da) + (db !== da ? ' &ndash; ' + fmtDay(db) : '') + '</span>' + ic('chevr', 'sm chv' + (open ? ' up' : '')) + '</div>' + list;
  }
  return '<section class="jm"><p class="lab">Just me</p>' + leave + row + '<p class="lab jmvl">View change</p>' + micTa('vchg', 'nt', '', FILL) + '</section>';
}
// Action items and Growth reminders: the to-do proposals this fight produced (read-only; Oliver reviews them in the to-do swiper). Same gate as Just me.
var FU_STATUS = { proposed: 'In swiper', confirmed: 'Added', dropped: 'Dropped' };
function followupsHtml(mk) {
  if (!S.priv.followupsOk) return '';
  var items = (S.priv.followups[mk.id] || {}).items || [];
  return [['action', 'Action items'], ['growth', 'Growth reminders']].map(function (k) {
    var rows = items.filter(function (i) { return i.kind === k[0]; });
    if (!rows.length) return '';
    return '<section class="list fup"><p class="lab">' + k[1] + '</p>' + rows.map(function (i) {
      return '<div class="fur"><div class="fut"><p>' + esc(i.title) + '</p>' + ((i.notes || '').trim() ? '<p class="meta">' + esc(i.notes) + '</p>' : '') + '</div><span class="fus">' + (FU_STATUS[i.status] || esc(i.status)) + '</span></div>';
    }).join('') + '</section>';
  }).join('');
}
// Oliver's private per-fight Context (the box's /insights/fight-context: what the chat and the texts told it about this fight). Kept only in
// S.priv.fightCtx[fightId] = { items } and on the box; never St.insert/patch. Owner-only: the box answers 403 to anyone else and only
// Oliver's account ever asks (C.isInsightsUser), so for her nothing is fetched, cached or drawn.
var FCTX_SRC = { chat: 'Chat', texts: 'Texts' };
function fctxItems(fightId) { var c = S.priv.fightCtx[fightId]; return c ? c.items : null; }
async function fctxLoad(fightId) {
  if (!C.isInsightsUser(St.me())) return;
  var first = fctxItems(fightId) == null;
  if (first) { ui.fcBusy[fightId] = true; render(); }
  try {
    var r = await St.ins.call('GET', '/insights/fight-context?fight=' + encodeURIComponent(fightId));
    S.priv.fightCtx[fightId] = { at: Date.now(), items: r.items }; St.savePriv();
  } catch (e) { if (!(e instanceof TypeError)) throw e; } // offline: the cached list stays
  finally { delete ui.fcBusy[fightId]; render(); }
}
function fctxSection(mk) {
  var items = fctxItems(mk.id), busy = ui.fcBusy[mk.id];
  if (!C.isInsightsUser(St.me()) || (!(items && items.length) && !busy)) return '';
  return '<section class="fcx"><p class="lab">Context' + (busy ? ' <span class="spin" role="progressbar" aria-label="Loading"></span>' : '') + '</p>' + (items || []).map(function (it) {
    var ms = C.ms(it.at);
    return '<div class="srow fcr" role="button" data-a="fcopen:' + it.id + '"><div><span class="fcm">' + fmtDay(C.localDay(ms, tz())) + ' &middot; ' + fmtTime(ms) + ' &middot; ' + (FCTX_SRC[it.source] || esc(it.source)) + '</span><span class="fct">' + esc(it.text) + '</span></div>' + ic('chevr', 'sm chv') + '</div>';
  }).join('') + '</section>';
}
// Edit or delete: the list changes on this frame, then the box's returned items replace it; a failure puts the old list back and throws to guard.
async function fctxApply(fightId, body, change) {
  var cache = S.priv.fightCtx[fightId], prev = cache.items;
  cache.items = change(prev); St.savePriv(); ui.sheet = null; ui.d = {}; render();
  try {
    var r = await St.ins.call('POST', '/insights/fight-context', Object.assign({ fight: fightId }, body));
    cache.items = r.items;
  } catch (e) { cache.items = prev; throw e; }
  finally { St.savePriv(); render(); }
}
function fctxEntry(id) { return (fctxItems(ui.fightId) || []).filter(function (it) { return it.id === id; })[0]; }
// ---- Just me: Oliver's own journal entries about a fight ----------------------------------------------------------
// Read only, from S.priv.fightJournal (St.fightJournal). With no entries, which is every caller but Oliver, nothing renders.
// The control is the date line at the TOP of an entry: it cannot be tapped from off screen, so collapsing a tall entry never throws
// him past it (a Less row under the text did). Each text is clamped by CSS; jrFit (after every render) undoes a clamp not worth a tap.
function journalHtml(mk) {
  var c = S.priv.fightJournal[mk.id];
  if (!c || !c.entries.length) return '';
  var open = ui.jrOpen || {};
  return section('Journal<span class="opt">Just me</span>', '<div class="fns">' + c.entries.map(function (e, i) {
    var ms = C.ms(e.at), on = !!open[e.key];
    return '<div class="fn' + (on ? ' open' : '') + '"><p class="meta jrh" data-a="jrmore:' + i + '" role="button" aria-label="' + (on ? 'Less' : 'More') + '"><span>' +
      fmtDay(C.localDay(ms, tz())) + ' &middot; ' + fmtTime(ms) + '</span>' + ic('chevr', 'sm chv' + (on ? ' up' : '')) + '</p><p class="jrt">' + esc(e.text) + '</p></div>';
  }).join('') + '</div>', 'jr');
}
// A clamp that would hide only a line or two shows the whole text instead, and the date line stops being a control.
function jrFit(fn) {
  var t = fn.querySelector('.jrt'), h = fn.querySelector('.jrh');
  if (fn.classList.contains('open') || t.scrollHeight - t.clientHeight >= 3 * parseFloat(getComputedStyle(t).lineHeight) - 1) return;
  fn.classList.add('full');
  ['data-a', 'role', 'aria-label'].forEach(function (a) { h.removeAttribute(a); });
  h.querySelector('.chv').remove();
}
// The height the journal section takes in the page, its flex gap included; 0 while there is none.
function jrSize() {
  var e = document.querySelector('.scr .jr');
  return e ? e.offsetHeight + parseFloat(getComputedStyle(e.parentElement).rowGap) : 0;
}
SCREEN.fightdetail = function () {
  var mk = S.rows.fight_markers[ui.fightId];
  // An approved delete (possibly from the other phone while this page is open) takes the fight off every screen.
  if (!mk || mk.deleted_at) return bounce('fights');
  var me = mk.logged_by === St.me(), notes = fightNotes(mk.id), mine = notes.some(function (n) { return n.author_id === St.me() && !n.deleted_at && n.kind !== 'analysis'; });
  if (S.priv.checkinOk && ui.d.vchg == null && S.priv.viewChange[mk.id]) ui.d.vchg = S.priv.viewChange[mk.id].text;
  var old = ownFight(mk);
  var oldNote = old && old.about ? '<div class="fn"><p class="meta">' + pnx(nameOf(mk.logged_by)) + ' &middot; ' + noteStamp(C.ms(mk.at)) + '</p><p>' + esc(old.about) + '</p></div>' : '';
  // A deleted note stays as a marker, so a reply under it never reads as answering nothing.
  var list = oldNote + notes.map(function (n) {
    var del = n.author_id === St.me() && !n.deleted_at ? noteActs(n.id) : '';
    return '<div class="fn' + (n.deleted_at ? ' gone' : '') + '"><p class="meta nm"><span>' + pnx(nameOf(n.author_id)) + ' &middot; ' + noteStamp(C.ms(n.created_at)) + (n.kind === 'analysis' && !n.deleted_at ? ' &middot; Analysis' : '') + (n.edited_at && !n.deleted_at ? ' &middot; Edited' : '') + ns('fight_notes', n.id).replace('<span', ' <span') + '</span>' + del + '</p><p>' + (n.deleted_at ? 'Deleted' : esc(n.body)) + '</p></div>';
  }).join('');
  var chips = fightChips(mk, fightEditable(mk)), gap = C.fightGap({ me: St.me(), marker: mk, notes: notes.filter(function (n) { return !n.deleted_at; }) });
  var hasBeats = !!(mk.summary_beats && mk.summary_beats.length), hidden = !!mk.summary_hidden_at;
  var live = notes.filter(function (n) { return !n.deleted_at; }).length + (oldNote ? 1 : 0);
  // The summary and its collapsed notes row; with no summary yet, or it hidden, the raw notes are the page.
  var story = '';
  if (hasBeats && !hidden) {
    story = '<section><p class="lab" style="margin-bottom:12px">Summary <span class="lnk" data-a="sumhide">Hide</span></p>' + beatsHtml(mk, notes) + '</section>';
  } else if (hasBeats) {
    story = '<section><p class="lab">Summary <span class="lnk" data-a="sumshow">Show</span></p></section>';
  }
  // The box's clarifying question goes to the logger only; once its answer is in text_note the question is spent.
  var asked = mk.text_on && mk.text_question && me && fightEditable(mk) && (mk.text_note || '').indexOf('Q: ' + mk.text_question + '\nA: ') < 0;
  var qHtml = asked ? '<section><p class="lab">Question</p><p style="margin-bottom:12px">' + esc(mk.text_question) + '</p>' + micTa('qans', 'nt', '', 'qsave') + '<div class="save" data-a="qsave"' + (val('qans').trim() ? '' : ' hidden') + '>Save</div></section>' : '';
  var gapHtml = gap ? '<section class="fgap"><p class="lab">Missing</p><p>' + esc(gap) + '</p></section>' : '';
  var collapsed = hasBeats && !hidden, open = ui.notesOpen === mk.id;
  var notesHtml = !list ? '' : collapsed
    ? '<div class="srow" data-a="notestoggle"><span>' + live + (live === 1 ? ' note' : ' notes') + '</span>' + ic('chevr', 'sm chv' + (open ? ' up' : '')) + '</div>' + (open ? '<section class="fns">' + list + '</section>' : '')
    : '<section class="fns">' + list + '</section>';
  // A vent draft with text reopens on the Vent kind (fnkind itself is not kept across a reload).
  var nkind = ui.d.fnkind === 'analysis' || ui.d.fnkind === 'vent' ? ui.d.fnkind : ui.d.fnkind !== 'note' && val('vent').trim() ? 'vent' : 'note';
  var picks = nkind === 'analysis' ? linkChoices(mk) : [];
  var linkRow = picks.length ? '<p class="lab" style="margin-top:14px">Link earlier fights</p><div class="chips">' + picks.map(function (m) {
    var d = C.localDay(C.ms(m.at), tz());
    return '<span class="lk' + ((ui.d.nlinks || {})[m.id] ? ' on' : '') + '" data-a="nlink:' + m.id + '">' + dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1] + '</span>';
  }).join('') + '</div>' : '';
  var sh = '';
  if (ui.sheet && ui.sheet.type === 'notedit' && S.rows.fight_notes[ui.sheet.id] && !S.rows.fight_notes[ui.sheet.id].deleted_at) {
    sh = sheet('t3', '<div class="bsh"><h3>Edit note</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div>' + micTa('nedit', 'nt', '', 'noteditsave') + '<div class="acts"><div class="save" data-a="noteditsave">Save</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'fcedit' && fctxEntry(ui.sheet.id)) {
    sh = sheet('t3', '<div class="bsh"><h3>Edit context</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div>' + micTa('fcedit', 'nt', '', 'fcsave') + '<div class="acts"><div class="save" data-a="fcsave">Save</div><div class="tdrop" data-a="fcdel">Delete</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'notedel' && S.rows.fight_notes[ui.sheet.id] && !S.rows.fight_notes[ui.sheet.id].deleted_at) {
    sh = sheet('t3 nf dq', '<div class="bsh"><h3>Delete note?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts"><div class="save" data-a="notedelok">Delete</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'ventdel' && ventById(ui.sheet.id)) {
    sh = sheet('t3 nf dq', '<div class="bsh"><h3>Delete vent?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts"><div class="save" data-a="ventdelok">Delete</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'vfredo' && S.priv.ventFollow[ui.sheet.id] && S.priv.ventFollow[ui.sheet.id].done) {
    sh = sheet('t3 nf dq', '<div class="bsh"><h3>Redo follow up?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts"><div class="save" data-a="vfredook">Redo</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'fightdel' && me && !mk.delete_requested_at) {
    sh = sheet('t3 nf dq', '<div class="bsh"><h3>Delete?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="ask">Ask ' + pn() + '</p><div class="acts"><div class="save" data-a="fightdelreq">Ask</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>');
  }
  var pending = mk.delete_requested_at && !me ? '<div class="pair"><span class="save" data-a="fightdelok:' + mk.id + '">Approve</span><span class="ghost" data-a="fightdeldecl:' + mk.id + '">Decline</span></div>' : '';
  var del = me && !mk.delete_requested_at ? '<div class="ghost" data-a="fightdelq">Delete</div>' : '';
  return phone('p2 fd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Fight</h2><p class="dl">' + noteStamp(C.ms(mk.at)) + (mk.backfilled ? ' &middot; Logged later' : '') + '</p></div></header>' +
    intensityPicker(myRating(mk), 'fightint') + (fightEditable(mk) ? fightForm(mk) : '') +
    (chips ? '<section class="meta2"><div class="rcs">' + chips + '</div></section>' : '') + ttCard(mk) +
    journalHtml(mk) + story + gapHtml + qHtml + textsHtml(mk) + fctxSection(mk) + afterHtml(mk) + justMeHtml(mk) + followupsHtml(mk) + notesHtml + ventSection(mk) + clipsHtml() +
    '<section><p class="lab">' + (ui.d.fq ? esc(ui.d.fq) : !me && !mine && !mk.backfilled ? 'Add your version' : 'Add more') + (nkind === 'note' ? talkLink('more') : '') + '</p>' + seg([['note', 'Note'], ['analysis', 'Analysis'], ['vent', 'Vent']], nkind, 'fnkind', 'ty') + (nkind === 'vent' ? ventForm() : micTa('more', 'nt', '', 'notesave') + linkRow + whenRow('mw', noteDef(mk, nkind))) + '</section>' +
    // Save shows only once the note box has text: pinned to the screen bottom, it covered the summary while Oliver read it
    // (2026-11-03), and with no text it only went back. The input handler toggles `hidden` as he types (a re-render would drop the keyboard).
    (nkind === 'vent' ? '' : '<div class="save" data-a="notesave"' + (val('more').trim() ? '' : ' hidden') + '>Save</div>') + pending + del, { sheet: sh || (ui.ttEnd ? ttEndSheet() : ui.ttInfo ? ttInfoSheet() : '') });
};

// ---- Talk it through ---------------------------------------------------------------------------------------
// The asynchronous, four-step talk about one fight (Side, Heard, Own up, Requests). Not to be confused with the voice "Talk" above
// (ui.talk / talk* functions), which is an unrelated feature: every identifier here is namespaced tt / talkthrough.
// Data: the append-only talkthrough_events table (see supabase/migrations/20261110000004_talkthrough.sql). RLS withholds the partner's
// step-1 and step-3 text until I finish that same step, so the rows this screen reads are already only what I may see. Step 1's text
// also becomes the person's fight note / analysis, but only once BOTH sides are in (ttMaterialize): writing the note straight away
// would show it to the partner through fight_notes' own RLS and defeat the hiding.
// On-device state lives in S.priv.tt (started, draft stamps, applied side events, typed-but-unsent request lines).
var TT_STEPS = ['Side', 'Heard', 'Own up', 'Requests'];
var TT_FIELDS = [['what', 'What happened for me', 'note', 'note'], ['about', 'What it\u2019s about for me', 'analysis', 'analysis']];
var TT_ON = !!window.__ttOn; // Talk it through is switched off for now: no entry card, no upset row, no screen. Tests set __ttOn.
function ttRows(id) { return L('talkthrough_events').filter(function (e) { return e.fight_marker_id === id; }); }
function ttPid() { return St.partner() ? St.partner().user_id : null; }
// What decides which talk screen is shown; render() records it, and the store listener compares it while the person is typing.
function ttSig() {
  var mk = ttMarker(); if (!mk) return '';
  var st = ttOf(mk);
  return [st.step, st.myTurn, st.partnerSideIn, st.theirHeard && st.theirHeard.id, st.myHeard && st.myHeard.id, st.myVerdict && st.myVerdict.id, st.theirVerdict && st.theirVerdict.id, !!(st.done[3][1]), st.ctl && st.ctl.id, st.started].join('|');
}
function ttOf(mk) { return C.ttState(ttRows(mk.id), St.me(), ttPid()); }
function ttShortDate(ms) { return fmtShort(C.localDay(ms, tz())); }
// Talk strings use the first word of the partner's display name (pName is the full name, which the non-talk screens show).
function ttName() { return firstName(pName()); }
function ttClock(ms) { return fmtTime(ms).replace(' ', ''); }
// "6:40pm" today, "10 Nov 6:40pm" otherwise.
function ttWhen(ms) { return (C.localDay(ms, tz()) === today() ? '' : ttShortDate(ms) + ' ') + ttClock(ms); }
// Who ended / skipped the talk, as the card line and banner say it: "You" for me, else the partner's first name.
function ttWho(ctl) { return ctl.author_id === St.me() ? 'You' : ttName(); }
// The line under the sorted card and banner: "<Name> marked this sorted · <time>" (own view: "You marked this sorted").
function ttSortedLine(st) { return ttWho(st.ctl) + ' marked this sorted &middot; ' + ttWhen(C.ms(st.ctl.created_at)); }
function ttMarker() { return S.rows.fight_markers[ui.fightId]; }
// My (undeleted) fight notes of one kind: the prefill for a step-1 field. A plain note's kind is 'note' (or unset).
function ttMine(mk, kind) { return fightNotes(mk.id).filter(function (n) { return n.author_id === St.me() && !n.deleted_at && (n.kind || 'note') === kind; }); }
// A field's starting text, remembered in ui.ttPre so "touched" means "differs from what the log already says". Seeded into ui.d
// (not just rendered) because dictation appends to ui.d[k]; a draft restored by syncDraft wins over the seed.
function ttSeed(k, v) { ui.ttPre[k] = v; if (ui.d[k] === undefined) ui.d[k] = v; }
function ttTouched(k) { return typeof ui.d[k] === 'string' && ui.d[k].trim() !== '' && ui.d[k] !== (ui.ttPre[k] || ''); }
// Newest of my own events on the current step, for "You sent yours <time>".
function ttSentAt(mk, step) {
  var kinds = { 1: ['side_done'], 2: ['heard', 'verdict'], 3: ['ownup_done'], 4: ['requests_done'] }[step], best = 0;
  ttRows(mk.id).forEach(function (e) { if (e.author_id === St.me() && kinds.indexOf(e.kind) >= 0) best = Math.max(best, C.ms(e.created_at)); });
  return best;
}
function ttDraftAt(mk) {
  var pre = 'talkthrough:' + mk.id + ':', best = 0, at = S.priv.tt.at;
  Object.keys(at).forEach(function (k) { if (k.indexOf(pre) === 0 && S.priv.drafts[k]) best = Math.max(best, at[k].ms); });
  return best;
}
// Stamps "Draft saved <time>" for the current screen. A draft that only holds prefilled text is not "saved": nothing was typed.
// Runs on every input event (after saveDraft) and at the top of the screen render (covers dictation, which does not fire input).
function ttStamp() {
  var k = draftKey(), at = S.priv.tt.at;
  if (!k || ui.route !== 'talkthrough') return;
  var dirty = Object.keys(ui.d).some(function (f) { return typeof ui.d[f] === 'string' && ui.d[f].trim() && ui.d[f] !== (ui.ttPre[f] || ''); });
  if (!dirty) { if (at[k]) { delete at[k]; St.persist(); } return; }
  var sig = JSON.stringify(ui.d);
  if (!at[k] || at[k].sig !== sig) { at[k] = { sig: sig, ms: Date.now() }; St.persist(); }
}
// Typing re-renders nothing (it would drop the keyboard), so each field's "Draft saved" / "Edited" strip flips in place.
function ttFieldSync(k) {
  var t = ttTouched(k);
  document.querySelectorAll('[data-ttds="' + k + '"]').forEach(function (el) { el.hidden = !t; });
  document.querySelectorAll('[data-ttedit="' + k + '"]').forEach(function (el) { el.hidden = !t; });
  document.querySelectorAll('[data-ttsrc="' + k + '"]').forEach(function (el) { el.hidden = t; });
}
function ttDs(k) { return '<span class="tt-ds save-t" data-ttds="' + k + '"' + (ttTouched(k) ? '' : ' hidden') + '>Draft saved</span>'; }
function ttLab(label, k) { return '<span class="tt-lh">' + label + '<span class="tt-q" data-a="tthelp:' + k + '" role="button" aria-label="About \u201c' + esc(label) + '\u201d"><i>?</i></span></span>'; }
// A labelled voice field. `go` is its submit button (see micField) or FILL, always stated. `pre` is the existing text it starts from; an edit of it shows the Edited strip with Undo.
function ttField(k, label, o) {
  var pre = o.pre != null, t = ttTouched(k);
  // o.help puts the circled ? right after the label text, inside the left group, so "Draft saved" stays at the right end of the row.
  return '<section class="tt-f"><p class="lab">' + (o.help ? ttLab(label, k) : label) + (o.noDs ? '' : ' ' + ttDs(k)) + '</p>' +
    (o.src ? '<p class="meta tt-src" data-ttsrc="' + k + '"' + (t ? ' hidden' : '') + '>' + o.src + '</p>' : '') +
    (pre && o.editNote ? '<p class="meta tt-src tt-ed" data-ttedit="' + k + '"' + (t ? '' : ' hidden') + '>Edited &middot; updates your note <span class="lnk" data-a="ttundo:' + k + '">Undo</span></p>' : '') +
    '<div class="' + (o.clamp ? 'tt-clamp' : '') + '">' + micTa(k, 'nt', '', o.go) + '</div></section>';
}
// `ended` (marked sorted): no step is current, so the bar does not say "2 Heard" is live right above the Sorted banner.
function ttProgress(step, ended) {
  return '<div class="tt-prog"><div class="tt-steps">' + TT_STEPS.map(function (n, i) {
    var cur = !ended && i + 1 === step, done = i + 1 < step;
    return '<span class="tt-s' + (cur ? ' tt-cur' : done ? ' tt-done' : '') + '"><b></b><span>' + (done ? ic('tck') : cur ? '' : ic('tlk')) + (cur ? (i + 1) + ' ' : '') + n + '</span></span>';
  }).join('') + '</div>' + '<span class="tt-q" data-a="ttinfo:how" role="button" aria-label="How this works"><i>?</i></span>' + '</div>';
}
// Entry card on the fight detail page.
function ttCard(mk) {
  if (!TT_ON || !St.partner() || mk.backfilled) return '';
  var st = ttOf(mk), began = st.started || S.priv.tt.started[mk.id];
  var head = '<div class="tt-h"><b>Talk it through</b><span class="tt-q" data-a="ttinfo:how" role="button" aria-label="How this works"><i>?</i></span></div>';
  var reason = function () { return st.ctl.body ? '<p class="meta tt-rs">' + esc(st.ctl.body) + '</p>' : ''; };
  if (st.ended) return '<section class="tt-card">' + head + '<div class="rcs"><span class="rc tt-sorted">Sorted</span></div><p class="tt-step">' + ttSortedLine(st) + '</p>' + reason() +
    '<div class="pair"><span class="ghost" data-a="ttgo:' + mk.id + '">Open</span><span class="ghost" data-a="ttreopen">Reopen</span></div></section>';
  if (st.skipped) return '<section class="tt-card">' + head + '<p class="tt-step">' + ttWho(st.ctl) + ' skipped this &middot; ' + ttWhen(C.ms(st.ctl.created_at)) + '</p>' + reason() +
    '<div class="ghost" data-a="ttstart:' + mk.id + '">Start anyway</div></section>';
  if (!began) return '<section class="tt-card">' + head + '<div class="save" data-a="ttstart:' + mk.id + '">Start</div><p class="tt-skip" data-a="ttend:skip" role="button">Skip this one</p></section>';
  if (st.step > 4) return '<section class="tt-card">' + head + '<p class="meta">Done</p></section>';
  var sent = ttSentAt(mk, st.step), draft = ttDraftAt(mk);
  var sub = st.myTurn ? (draft ? 'Draft saved ' + ttClock(draft) : '') : (sent ? 'You sent yours ' + ttClock(sent) : '');
  return '<section class="tt-card">' + head + '<p class="tt-step">Step ' + st.step + ' of 4 &middot; ' + TT_STEPS[st.step - 1] + '</p>' +
    '<div class="rcs"><span class="rc a">' + (st.myTurn ? 'Your turn' : esc(ttName()) + '\'s turn') + '</span></div>' + (sub ? '<p class="meta">' + sub + '</p>' : '') +
    // Always an entry button: on the partner's turn the waiting screen (what was written so far, the late "what they
    // missed" box) must stay reachable. It was rendered only on my turn, which left the talk unopenable while waiting.
    '<div class="' + (st.myTurn ? 'save' : 'ghost') + '" data-a="ttgo:' + mk.id + '">' + (st.myTurn ? 'Continue' : 'Open') + '</div></section>';
}
// Fights list chip.
function ttChip(mk) {
  if (!St.partner() || mk.backfilled) return '';
  var st = ttOf(mk);
  if (!(st.started || S.priv.tt.started[mk.id]) || st.step > 4 || st.ended) return '';
  return '<span class="rc a tt-chip">Talk &middot; step ' + st.step + ' of 4 &middot; ' + (st.myTurn ? 'your turn' : esc(ttName()) + '\'s turn') + '</span>';
}
// The partner's step-1 text as step 2 shows it: their existing notes ("From <name>'s note") plus what they wrote in the talk
// ("Written here"). A note a side event edits, or one a side event became, is dropped so nothing shows twice before or after
// both phones copy the sides into the notes (ttMaterialize gives the new note the event's own id).
function ttPartnerSide(mk) {
  var pid = ttPid(), evs = ttRows(mk.id).filter(function (e) { return e.kind === 'side' && e.author_id === pid; }), seen = {};
  evs.forEach(function (e) { seen[e.id] = 1; if (e.note_id) seen[e.note_id] = 1; });
  return '<section class="tt-f tt-ps"><h3>' + esc(ttName()) + '\'s side</h3>' + TT_FIELDS.map(function (f) {
    var items = fightNotes(mk.id).filter(function (n) { return n.author_id === pid && !n.deleted_at && (n.kind || 'note') === f[2] && !seen[n.id]; })
      .map(function (n) { return { ms: C.ms(n.created_at), src: 'From ' + esc(ttName()) + '\'s note', body: n.body }; })
      .concat(evs.filter(function (e) { return e.field === f[0]; }).map(function (e) { return { ms: C.ms(e.created_at), src: 'Written here', body: e.body }; }))
      .sort(function (a, b) { return a.ms - b.ms; });
    return '<p class="lab">' + f[1] + '</p>' + items.map(function (i) { return '<p class="meta tt-src">' + i.src + ' &middot; ' + ttShortDate(i.ms) + '</p><p class="tt-body">' + esc(i.body) + '</p>'; }).join('');
  }).join('') + '</section>';
}
// The partner's "My part", shown once both own-ups are in (the server only releases it after mine is in; this also waits for the marker).
function ttPartnerOwn(mk, st) {
  if (!(st.done[3][0] && st.done[3][1])) return '';
  var pid = ttPid(), items = ttRows(mk.id).filter(function (e) { return e.kind === 'ownup' && e.author_id === pid; });
  if (!items.length) return '';
  return '<section class="tt-f tt-ps"><h3>' + esc(ttName()) + '\'s part</h3>' + items.map(function (e) { return '<p class="tt-body">' + esc(e.body) + '</p>'; }).join('') + '</section>';
}
// The fight's texts as read-only context on steps 1 and 2. Same data and same bubbles as the fight page (textsList), and the same
// gate: whoever opens the fight sees mk.texts there, so whoever is in the talk sees them here (they live on the shared marker row;
// nothing is copied, sent or stored). Nothing renders until the box has found some. Collapsed by default, state in ui.ttTx.
function ttTexts(mk) {
  if (!mk.text_on || !mk.texts || !mk.texts.length) return '';
  return '<section class="tt-f txs tt-tx"><div class="srow" data-a="tttx" role="button" aria-expanded="' + !!ui.ttTx + '"><span>Texts &middot; ' + mk.texts.length + '</span>' +
    ic('chevr', 'sm chv' + (ui.ttTx ? ' up' : '')) + '</div>' + (ui.ttTx ? textsList(mk.texts) : '') + '</section>';
}
function ttStep1(mk, st) {
  var all = true, chip = st.partnerSideIn ? '<div class="tt-hid">' + ic('tlk') + '<span>' + esc(ttName()) + '\'s side is in &middot; new parts hidden until yours is</span></div>' : '';
  var fields = TT_FIELDS.map(function (f) {
    var k = 'ts_' + f[0], mine = ttMine(mk, f[3]), long = function (t) { return t.length > 280 || t.split('\n').length > 5; };
    if (mine.length === 0) { all = false; ttSeed(k, ''); return ttField(k, f[1], { go: FILL, help: f[0] === 'about' }); }
    if (mine.length === 1) {
      ttSeed(k, mine[0].body);
      return ttField(k, f[1], { go: FILL, help: f[0] === 'about', pre: mine[0].body, editNote: true, clamp: long(mine[0].body),
        src: 'From your ' + (f[2] === 'note' ? 'note' : 'analysis') + ' &middot; ' + ttShortDate(C.ms(mine[0].created_at)) });
    }
    // Several notes: read-only stack with times (editing one of many has no obvious target), and a field to add one more.
    ttSeed(k, '');
    if (ttTouched(k)) all = false;
    return '<section class="tt-f"><p class="lab">' + (f[0] === 'about' ? ttLab(f[1], k) : f[1]) + '</p><p class="meta tt-src">From your ' + (f[2] === 'note' ? 'notes' : 'analyses') + '</p>' +
      mine.map(function (n) { return '<p class="meta tt-src">' + noteStamp(C.ms(n.created_at)) + '</p><p class="tt-body' + (ui.ttAll[k] ? '' : ' tt-cl') + '">' + esc(n.body) + '</p>'; }).join('') +
      (mine.some(function (n) { return long(n.body); }) && !ui.ttAll[k] ? '<p class="meta"><span class="lnk" data-a="ttall:' + k + '">Show all</span></p>' : '') +
      '<p class="meta tt-src">Add ' + ttDs(k) + '</p>' + micTa(k, 'nt', '', FILL) + '</section>';
  }).join('');
  var untouched = all && !TT_FIELDS.some(function (f) { return ttTouched('ts_' + f[0]); });
  return chip + ttTexts(mk) + fields + '<div class="tt-foot"><div class="save" data-a="ttside">' + (untouched ? 'Use as my side' : 'Submit side') + '</div></div>';
}
// The verdict controls under the partner's "heard". Got it sends at once. Not quite sends nothing: it opens the "What <name> missed" box,
// because a bare Not quite left the partner with nothing to revise from (a live verdict was stored with no text). Send stays disabled
// until there is text. `later` = the clarification is added after an empty Not quite was already sent (no Cancel: nothing to go back to).
function ttVerdictBar(later) {
  if (!later && !ui.ttNQ && ui.ttSending !== 'nq') return '<div class="tt-foot"><div class="pair"><span class="save" data-a="ttverdict:got_it">Got it</span><span class="ghost" data-a="ttnq:open">Not quite</span></div></div>';
  var sending = ui.ttSending === 'nq', blank = !(ui.d.tv_note || '').trim();
  var send = '<span class="save' + (blank || sending ? ' dis' : '') + '" data-a="ttnqsend">' + (sending ? '<span class="spin" role="progressbar" aria-label="Sending"></span>' : 'Send') + '</span>';
  var box = ttField('tv_note', 'What ' + esc(ttName()) + ' missed', { noDs: false, go: 'ttnqsend' });
  // The late box (nothing to cancel back to) has its full-width Send right under it, not pinned: the box can sit screens below the footer.
  return later ? box + '<div class="tt-inl">' + send + '</div>' : box + '<div class="tt-foot"><div class="pair">' + send + '<span class="ghost' + (sending ? ' dis' : '') + '" data-a="ttnq:cancel">Cancel</span></div></div>';
}
// The partner's "heard" (what my verdict answers).
function ttTheirHeard(st) {
  return '<section class="tt-f tt-ps tt-hd"><h3>' + esc(ttName()) + ' heard</h3><p class="tt-body">' + esc(st.theirHeard.body) + '</p>' +
    (st.theirHeard.body2 ? '<p class="lab">What makes sense</p><p class="tt-body">' + esc(st.theirHeard.body2) + '</p>' : '') + '</section>';
}
function ttStep2(mk, st) {
  var out = ttPartnerSide(mk), mine = '', answer = '';
  var revise = st.revise;
  if (!st.myHeard || revise) {
    // A revise round starts with empty boxes (a prefill got a byte-identical re-send). An older build prefilled them, so a stored draft that
    // still equals my last sent text is that prefill, not something typed: drop it.
    if (revise) { if ((ui.d.th_heard || '').trim() === st.myHeard.body) delete ui.d.th_heard; if ((ui.d.th_sense || '').trim() === (st.myHeard.body2 || '')) delete ui.d.th_sense; }
    ttSeed('th_heard', ''); ttSeed('th_sense', '');
    mine = (revise ? '<section class="tt-f"><p class="lab">' + esc(ttName()) + (st.theirVerdict.body ? ' says you missed' : ' said not quite') + '</p>' + (st.theirVerdict.body ? '<p class="tt-body tt-miss">' + esc(st.theirVerdict.body) + '</p>' : '') + '</section>' +
      '<section class="tt-f tt-ps tt-prev"><p class="lab">You wrote</p><p class="tt-body">' + esc(st.myHeard.body) + '</p>' +
      (st.myHeard.body2 ? '<p class="lab">What makes sense</p><p class="tt-body">' + esc(st.myHeard.body2) + '</p>' : '') + '</section>' : '') +
      ttField('th_heard', 'What I heard', { go: FILL }) + ttField('th_sense', 'What makes sense', { go: FILL }) +
      '<div class="tt-wl" data-a="tthelp:argue" role="button"><span class="tt-q"><i>?</i></span>Why can\u2019t I argue?</div>' + // With the verdict bar also on screen (I owe both a heard and a Got it / Not quite), only that bar pins: two sticky footers stack at the
      // same spot and the bar covered this Send (seen on live data, 10 Nov 2026), so here it sits in flow under its own boxes.
      (st.theirHeard && !st.myVerdict ? '<div class="tt-inl"><div class="save" data-a="ttheard">Send</div></div>' : '<div class="tt-foot"><div class="save" data-a="ttheard">Send</div></div>');
  }
  if (st.theirHeard && !st.myVerdict) {
    ttSeed('tv_note', '');
    answer = ttTheirHeard(st) + ttVerdictBar(false);
    if (ui.ttNQ || ui.ttSending === 'nq') mine = ''; // one Send at a time: my form (its drafts stay in ui.d) returns on Cancel
  }
  return ttTexts(mk) + out + mine + answer;
}
function ttStep3(mk, st) {
  ttSeed('to_part', '');
  var chip = ttOtherIn(mk, 'ownup_done') && !st.done[3][0] ? '<div class="tt-hid">' + ic('tlk') + '<span>' + esc(ttName()) + '\'s is in &middot; hidden until yours is</span></div>' : '';
  return chip + ttField('to_part', 'My part', { go: 'ttown' }) + '<div class="tt-foot"><div class="save" data-a="ttown">Submit</div></div>';
}
function ttOtherIn(mk, kind) { return ttRows(mk.id).some(function (e) { return e.kind === kind && e.author_id === ttPid(); }); }
function ttStep4(mk) {
  var r = S.priv.tt.reqs[mk.id] || { next: [], decision: [] };
  ttSeed('tr_next', ''); ttSeed('tr_decision', '');
  return [['next', 'Next time'], ['decision', 'The decision']].map(function (l) {
    return '<section class="tt-f"><p class="lab">' + l[1] + '</p>' + r[l[0]].map(function (t, i) {
      return '<div class="tt-req"><span>' + esc(t) + '</span><span class="tt-x" data-a="ttreqdel:' + l[0] + ':' + i + '" role="button" aria-label="Remove">&#x2715;</span></div>';
    }).join('') + micTa('tr_' + l[0], 'nt', '', 'ttreq:' + l[0]) + '<div class="ghost" data-a="ttreq:' + l[0] + '">Add</div></section>';
  }).join('') + '<div class="tt-foot"><div class="save" data-a="ttreqs">Submit</div></div>';
}
SCREEN.talkthrough = function () {
  var mk = ttMarker();
  if (!mk) return bounce('fights');
  if (!TT_ON) return bounce('fightdetail');
  ui.ttPre = {}; ui.ttAll = ui.ttAll || {};
  var st = ttOf(mk), body; ui.ttSigSeen = ttSig();
  if (st.ended) body = ttEnded(mk, st);
  else if (st.step > 4) body = '<section class="tt-f"><p class="meta">Done</p></section>';
  else if (st.step === 1 && st.myTurn) body = ttStep1(mk, st);
  else if (st.step === 2 && st.myTurn) body = ttStep2(mk, st);
  else if (st.step === 3 && st.myTurn) body = ttStep3(mk, st);
  else if (st.step === 4 && st.myTurn) body = ttStep4(mk);
  else {
    var sent = ttSentAt(mk, st.step);
    body = (st.step <= 2 ? ttTexts(mk) : '') + (st.step === 2 ? ttPartnerSide(mk) : '') + '<section class="tt-f"><p class="lab">Waiting on ' + esc(ttName()) + '</p>' + (sent ? '<p class="meta">You sent yours ' + ttClock(sent) + '</p>' : '') + '</section>';
  }
  // An empty Not quite already went out and the partner has not revised: the same box lets the clarification follow as a newer verdict row
  // (ttState takes the latest verdict per heard row), so the partner's revise screen then shows it.
  if (st.step === 2 && !st.myTurn && st.myVerdict && st.myVerdict.verdict === 'not_quite' && !(st.myVerdict.body || '').trim()) { ttSeed('tv_note', ''); body += ttTheirHeard(st) + ttVerdictBar(true); }
  // While a verdict goes out the form stays up with its spinner, instead of flipping to Waiting before the server has it.
  if (ui.ttSending === 'nq' && st.step === 2 && !st.myTurn) body = ttTexts(mk) + ttPartnerSide(mk) + ttTheirHeard(st) + ttVerdictBar(false);
  if (st.step >= 4 && !st.ended) body = ttPartnerOwn(mk, st) + body;
  // "We sorted it" sits at the end of the content, above the pinned primary button (which is the body's last block), so the footer never covers it.
  if (!st.ended && st.step <= 4) {
    var endLink = '<p class="tt-end" data-a="ttend:sorted" role="button">We sorted it</p>', at = body.lastIndexOf('<div class="tt-foot">');
    body = at < 0 ? body + endLink : body.slice(0, at) + endLink + body.slice(at);
  }
  ttStamp();
  return phone('p2 nd ttk', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Talk it through</h2><p class="dl">' + noteStamp(C.ms(mk.at)) + '</p></div></header>' +
    ttProgress(st.step, st.ended) + body, { sheet: ui.ttEnd ? ttEndSheet() : ui.ttInfo ? ttInfoSheet() : ui.ttHelp ? ttHelpSheet() : '' });
};
// The talk screen once either person marked it sorted: a banner, then everything already written that THIS viewer may see (the rows
// are already RLS-filtered, and ending reveals nothing more), no inputs and no step actions, and one Reopen.
function ttEnded(mk, st) {
  var banner = '<section class="tt-f tt-ban"><p class="tt-body">' + ttSortedLine(st) + '</p>' + (st.ctl.body ? '<p class="meta tt-rs">' + esc(st.ctl.body) + '</p>' : '') + '</section>';
  var mine = function (kind, title) {
    var items = ttRows(mk.id).filter(function (e) { return e.kind === kind && e.author_id === St.me(); });
    return items.length ? '<section class="tt-f tt-ps"><h3>' + title + '</h3>' + items.map(function (e) { return '<p class="tt-body">' + esc(e.body) + '</p>'; }).join('') + '</section>' : '';
  };
  var myHeard = st.myHeard ? '<section class="tt-f tt-ps"><h3>You heard</h3><p class="tt-body">' + esc(st.myHeard.body) + '</p>' +
    (st.myHeard.body2 ? '<p class="lab">What makes sense</p><p class="tt-body">' + esc(st.myHeard.body2) + '</p>' : '') + '</section>' : '';
  // The partner's side shows only once I finished mine (the server withholds it before that); their part only once both are in.
  return banner + ttTexts(mk) + mine('side', 'Your side') + (st.done[1][0] ? ttPartnerSide(mk) : '') + myHeard + (st.theirHeard ? ttTheirHeard(st) : '') +
    mine('ownup', 'Your part') + ttPartnerOwn(mk, st) +
    '<div class="tt-foot"><div class="ghost" data-a="ttreopen">Reopen</div></div>';
}
// Reason chips offered by each sheet, in the mockup's order. Optional: none selected sends the event with no body.
var TT_REASONS = { skip: ['Nothing to talk through', 'Sorted in person', 'Not now'], sorted: ['Sorted in person', 'Sorted over text', 'Not needed now'] };
// The Skip this one / We sorted it sheet (ui.ttEnd = { kind, reason }). Its button shows a spinner until the write has gone out.
function ttEndSheet() {
  var k = ui.ttEnd.kind, sending = ui.ttSending === 'end', skip = k === 'skip';
  return sheet('tt-end-sh', '<div class="bsh"><h3>' + (skip ? 'Skip this one' : 'We sorted it') + '</h3><span class="xb" data-a="ttend:close">&#x2715;</span></div>' +
    '<p class="lab">Reason <span class="tt-ds">Optional</span></p><div class="chips">' + TT_REASONS[k].map(function (r, i) {
      return '<span class="lk' + (ui.ttEnd.reason === r ? ' on' : '') + '" data-a="ttreason:' + i + '">' + r + '</span>';
    }).join('') + '</div>' +
    '<div class="acts"><div class="save' + (sending ? ' dis' : '') + '" data-a="ttendgo">' + (sending ? '<span class="spin" role="progressbar" aria-label="Sending"></span>' : skip ? 'Skip' : 'Mark sorted') + '</div></div>', 'ttend:close');
}
// The small sheet behind the ? next to "What it's about for me". Reuses the shared sheet(); its close writes ui.ttHelp.
function ttHelpSheet() {
  var argue = ui.ttHelp === 'argue';
  var title = argue ? 'Why can\u2019t I argue?' : 'What it\u2019s about for me';
  var body = argue ?
    '<p class="tt-hb">This step is only for showing you heard them. Your disagreement already has a place: your own side in step 1 and your requests in step 4.</p>' +
    '<p class="tt-hb">\u201cWhat makes sense\u201d isn\u2019t agreeing. It means you can see why it felt that way to them, even if you think they\u2019re wrong.</p>' +
    '<p class="tt-hb">If they got your side wrong, tap Not quite and say what they missed.</p>' :
    '<p class="tt-hb">The deeper reason this fight mattered to you. Name the feeling, the need, or the old sore spot underneath, apart from what actually happened.</p>';
  return sheet('tt-help', '<div class="bsh"><h3>' + title + '</h3><span class="xb" data-a="tthelp:close">&#x2715;</span></div>' + body, 'tthelp:close');
}
// The one allowed explainer. Copy is the mockup's (mockup-cycle-talk.html), word for word.
function ttInfoSheet() {
  var how = '<p><b>1 &middot; Your side.</b> Each of you writes what happened for you and what it\'s about for you. New parts stay hidden until both are in.</p>' +
    '<p><b>One record.</b> Anything you already logged on the fight fills in your side. Edit it here and the fight log changes too. Write it here first and it shows on the fight.</p>' +
    '<p><b>2 &middot; What I heard.</b> Each of you writes what you heard and what makes sense about it. No answering points yet. The author taps Got it or Not quite.</p>' +
    '<p><b>3 &middot; Own up.</b> Each of you writes your part in how the fight went.</p>' +
    '<p><b>4 &middot; Requests.</b> One list for next time, one for the decision. Each becomes a to-do.</p>' +
    '<p><b>Your own time.</b> You don\'t do this together. Leave any time and your draft is kept.</p><p class="meta">For after a fight, once you\'re both calm.</p>';
  var why = '<p><b>From the Gottman Method.</b> This follows the \u201cAftermath of a Fight\u201d exercise that Gottman couples therapists use to work through a fight once you\'re both calm.</p>' +
    '<p><b>Two sides first.</b> Each of you says what happened for you. Both versions are valid, and you don\'t have to agree on the facts.</p>' +
    '<p><b>Hear before you answer.</b> Saying back what you heard, and what makes sense about it, is what lets the other person feel understood. People stop defending once they do.</p>' +
    '<p><b>Own your part.</b> Each of you names what you added to the fight, which takes the blame out of it.</p>' +
    '<p><b>One thing for next time.</b> It ends with a concrete request, so the same fight goes differently.</p>';
  return sheet('tt-info', '<div class="bsh"><h3>How this works</h3><span class="xb" data-a="ttinfo:close">&#x2715;</span></div>' +
    seg([['how', 'How'], ['why', 'Why']], ui.ttInfo, 'ttinfo', 'ty') + '<div class="tt-ib">' + (ui.ttInfo === 'why' ? why : how) + '</div>', 'ttinfo:close');
}
// Copies my own step-1 text into my fight notes / analyses once BOTH sides are in (before that it must stay invisible to the partner).
// Safe to run on any device, any number of times, because the decision comes from the server rows, never from a per-device flag:
//  - new text becomes a note whose id IS the side event's id, so "that note already exists" (even soft-deleted) means done;
//  - an edit of an existing note carries the note text it started from (body2) and is applied only while the note still has exactly
//    that text. Once applied, or once the note was changed any other way (a later edit on the fight page), it is never applied again,
//    so old talk text cannot overwrite a newer edit. No clock of any phone is compared.
// A write the server refuses is dead-lettered by the store and shown as not sent; nothing here marks it done in the meantime.
function ttMaterialize() {
  if (!S.priv || !S.priv.tt || !St.partner()) return;
  var me = St.me();
  L('fight_markers').forEach(function (mk) {
    var rows = ttRows(mk.id);
    if (!rows.length) return;
    var st = C.ttState(rows, me, ttPid());
    if (!(st.done[1][0] && st.done[1][1])) return;
    var notes = {};
    L('fight_notes').forEach(function (n) { notes[n.id] = n; });
    rows.filter(function (e) { return e.kind === 'side' && e.author_id === me; }).forEach(function (e) {
      if (e.note_id) {
        var n = notes[e.note_id];
        if (n && !n.deleted_at && n.body === e.body2) St.patch('fight_notes', e.note_id, { body: e.body });
      } else if (!notes[e.id]) {
        St.insert('fight_notes', Object.assign({ id: e.id, couple_id: S.couple.id, fight_marker_id: mk.id, author_id: me, body: e.body, created_at: e.created_at },
          e.field === 'about' ? { kind: 'analysis', linked_fight_ids: [] } : {}));
      }
    });
  });
}
function ttEvent(mk, kind, o) {
  var e = Object.assign({ id: St.uuid(), couple_id: S.couple.id, fight_marker_id: mk.id, author_id: St.me(), kind: kind, created_at: nowIso() }, o || {});
  St.insert('talkthrough_events', e);
  return e;
}

// ---- Fights tab ---------------------------------------------------------------------------------------------
// One dot per day that had fights, at the day's total intensity (each fight counts as my rating, else my partner's, else 1,
// shown as Unrated), and a thick line for the 7-day average. Dragging 3+ days zooms in and filters the list to that range;
// a shorter drag or a tap shows that day's tooltip. The chart never says whose rating a number is.
var FW = 342, FCL = 26, FCR = 8, FT1 = 28, FPH = 124, FH = 186; // viewBox width, left/right margin, top, plot height, total height
function fightDomain(totals) {
  var first = Object.keys(totals).sort()[0], end = today(), start = first && first < C.addDays(end, -13) ? first : C.addDays(end, -13), out = [];
  for (var d = start; d <= end; d = C.addDays(d, 1)) out.push(d);
  return out;
}
var FR_DAYS = { '1w': 7, '1m': 30, '3m': 91, '1y': 365 };
// The chosen range's first and last day: the last N days ending today, a calendar month, or the whole domain.
function fightRange(totals) {
  var all = fightDomain(totals), end = today();
  if (ui.fr === 'all') return { a: all[0], b: end };
  if (FR_DAYS[ui.fr]) return { a: C.addDays(end, 1 - FR_DAYS[ui.fr]), b: end };
  var a = ui.fr + '-01', b = C.addDays(C.addDays(ui.fr + '-28', 4).slice(0, 8) + '01', -1);
  return { a: a, b: b < end ? b : end };
}
function fightInRange(d, rg) { return d >= rg.a && d <= rg.b; }
// The days the chart is showing: the chosen range, narrowed to the drag zoom.
function fightView(totals) {
  var rg = fightRange(totals), out = [];
  for (var d = rg.a; d <= rg.b; d = C.addDays(d, 1)) out.push(d);
  return ui.fz ? out.filter(function (d) { return d >= ui.fz.a && d <= ui.fz.b; }) : out;
}
function fightMonthLabel(ym) { return MON[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4); }
// Calendar months from the current one back to the first fight's.
function fightMonths(totals) {
  var first = (Object.keys(totals).sort()[0] || today()).slice(0, 7), y = +today().slice(0, 4), m = +today().slice(5, 7), out = [];
  for (;;) { var ym = y + '-' + (m < 10 ? '0' : '') + m; out.push(ym); if (ym <= first) break; if (--m < 1) { m = 12; y--; } }
  return out;
}
function fightChipLabel() { return ui.fz ? 'Custom' : ui.fr.indexOf('-') > 0 ? fightMonthLabel(ui.fr) : ui.fr === 'all' ? 'All' : ui.fr.toUpperCase(); }
function fightLabel(d) { return MON[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8)); }
// The SVG for `days` (oldest first), with the drag selection {a, b} (indexes into days) or the tapped day's tooltip drawn on top.
function fightChartSvg(totals, days, drag, pick) {
  var n = days.length, pw = FW - FCL - FCR, cw = pw / n, o = '', mx = 0, i, v;
  var CX = function (k) { return FCL + (k + 0.5) * cw; };
  var sum = function (d) { return totals[d] ? totals[d].sum : 0; };
  days.forEach(function (d) { mx = Math.max(mx, sum(d), C.rollingAvg(totals, d)); });
  var ax = C.niceAxis(mx), Y = function (x) { return FT1 + (ax.top - x) / ax.top * FPH; };
  days.forEach(function (d, k) { if (C.dow(d) === 0) o += '<line class="wk" x1="' + CX(k) + '" x2="' + CX(k) + '" y1="' + (FT1 - 4) + '" y2="' + Y(0) + '"/>'; });
  for (v = 0; v <= ax.top; v += ax.step) o += '<line class="' + ((v / ax.step) % 2 ? 'gd' : 'gl') + '" x1="' + FCL + '" x2="' + (FW - FCR) + '" y1="' + Y(v) + '" y2="' + Y(v) + '"/><text class="ax" x="' + (FCL - 6) + '" y="' + (Y(v) + 4) + '" text-anchor="end">' + v + '</text>';
  var pts = []; days.forEach(function (d, k) { if (sum(d) > 0) pts.push(k); });
  // A thin dashed line joins the days that have fights; days without get no mark, so the baseline stays clean.
  pts.slice(1).forEach(function (k2, j) { var k1 = pts[j]; o += '<line class="ln" x1="' + CX(k1) + '" y1="' + Y(sum(days[k1])) + '" x2="' + CX(k2) + '" y2="' + Y(sum(days[k2])) + '" stroke-dasharray="2 3" opacity=".6"/>'; });
  var r = Math.max(2, Math.min(4.6, cw * 0.42));
  pts.forEach(function (k) { o += '<circle class="dot c" cx="' + CX(k) + '" cy="' + Y(sum(days[k])) + '" r="' + r + '"/>'; });
  o += '<path class="avg" d="' + days.map(function (d, k) { return (k ? 'L' : 'M') + CX(k) + ' ' + Y(C.rollingAvg(totals, d)); }).join('') + '"/>';
  var step = n <= 10 ? 2 : n <= 16 ? 3 : n <= 35 ? 7 : Math.max(14, Math.ceil(56 / cw / 7) * 7); // long spans: whole weeks, at least ~56 units between labels so they never overlap
  var prevX = null, prevW = 0; // every label sits centred on its tick (the first clamped inside the viewBox); one under 16 from the previous is dropped
  for (i = 0; i < n; i += step) {
    var lt = fightLabel(days[i]), lw = lt.length * 6.2, lx = Math.max(CX(i), lw / 2);
    if (prevX !== null && lx - prevX - (lw + prevW) / 2 < 16) continue;
    o += '<text class="ax" x="' + lx + '" y="' + (Y(0) + 26) + '" text-anchor="middle">' + lt + '</text>'; prevX = lx; prevW = lw;
  }
  if (drag) {
    var lo = Math.min(drag.a, drag.b), hi = Math.max(drag.a, drag.b), t = fightLabel(days[lo]) + ' \u2192 ' + fightLabel(days[hi]) + ' \u00b7 ' + (hi - lo + 1) + 'd';
    var w = 16 + t.length * 6.3, x = Math.max(2, Math.min(FCL + (lo + hi + 1) / 2 * cw - w / 2, FW - w - 2));
    o += '<rect class="sel" x="' + (FCL + lo * cw) + '" y="' + FT1 + '" width="' + ((hi - lo + 1) * cw) + '" height="' + (Y(0) - FT1 + 2) + '"/><rect class="chip" x="' + x + '" y="2" width="' + w + '" height="22" rx="6"/><text class="chipt" x="' + (x + w / 2) + '" y="17" text-anchor="middle">' + t + '</text>';
  } else if (pick != null && days[pick]) {
    var td = totals[days[pick]], tx = fightLabel(days[pick]) + (td ? ' \u00b7 ' + td.n + (td.n > 1 ? ' fights' : ' fight') + ' \u00b7 Total ' + td.sum + (td.unrated ? (td.unrated === td.n ? ' \u00b7 Unrated' : ' \u00b7 ' + td.unrated + ' unrated') : '') : ' \u00b7 No fights');
    var w2 = 16 + tx.length * 6.3, x2 = Math.max(2, Math.min(FCL + (pick + 0.5) * cw - w2 / 2, FW - w2 - 2));
    o += '<rect class="tip" x="' + x2 + '" y="2" width="' + w2 + '" height="22" rx="6"/><text class="tipt" x="' + (x2 + w2 / 2) + '" y="17" text-anchor="middle">' + tx + '</text>';
  }
  return '<svg class="zoomchart" viewBox="0 0 ' + FW + ' ' + FH + '" role="img" aria-label="Daily fight intensity total and 7-day average">' + o + '</svg>';
}
function fightTotals() { return C.dailyTotals(L('fight_markers'), St.me(), L('fight_ratings'), tz()); }
// The partner's member row, or null while the couple has only one member.
function partnerMember() { return S.members.filter(function (x) { return x.user_id !== St.me(); })[0] || null; }
// Per-viewer action chips: to-dos and "Add your side" ask for action (.rc.a), "Waiting" is passive.
function fightActionChips(mk) {
  var p = partnerMember();
  if (!p) return '';
  return C.fightActions({ me: St.me(), partner: p, marker: mk, notes: fightNotes(mk.id).filter(function (n) { return !n.deleted_at; }), todos: L('todos') }).map(function (a) {
    return a.kind === 'todo' ? '<span class="rc a" data-a="tview:' + a.id + '">' + esc(a.title) + '</span>'
      : a.kind === 'add' ? '<span class="rc a">Add your side</span>' : '<span class="rc">Waiting on ' + esc(a.name) + '</span>';
  }).join('');
}
// A fight's one-line gist: the shared summary, else the logger's own on-device text, else the first shared note.
function fightSummary(mk) {
  var rec = ownFight(mk), first = fightNotes(mk.id).filter(function (n) { return !n.deleted_at; })[0];
  return mk.summary || (rec && rec.about ? rec.about : first ? first.body : '');
}
// Bare tag on a fight logged after the fact (fight_markers.backfilled).
function later(mk) { return mk.backfilled ? '<span class="lt">Logged later</span>' : ''; }
function fightRow(mk) {
  var own = mk.logged_by === St.me(), rec = ownFight(mk), text = fightSummary(mk);
  var d = C.localDay(C.ms(mk.at), tz()), chips = fightActionChips(mk) + ttChip(mk);
  return '<div class="rf" data-a="openfight:' + mk.id + '"><div class="meta"><span>' + (own ? 'You' : pnx(nameOf(mk.logged_by))) + ' &middot; ' + dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1] + ' &middot; ' + fmtTime(C.ms(mk.at)) + '</span>' + (rec ? ix(rec.intensity) : '') + later(mk) + ns('fight_markers', mk.id) + '</div>' +
    (text ? '<p class="sm">' + esc(text) + '</p>' : '') + (chips ? '<div class="rcs">' + chips + '</div>' : '') + '</div>';
}
// ---- Insights: Oliver's private chat about the fights (server: cycle-server /insights, Oliver's uid only). Messages show the instant
// they are sent; the answer streams in under a spinner that lasts until the first token. A question with no answer yet (failed,
// offline, reload mid-wait) keeps a Retry, and the unsent draft lives in S.priv.drafts like every other field. Every tap (pin, model,
// version, edit, regenerate) changes the screen first; a box call that fails leaves the change and a visible Retry. ----
var INS_CHIPS = ['Check the WhatsApp'];
var INS_MODELS = [['fable', 'Fable'], ['opus', 'Opus'], ['quick', 'Quick'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
var insBusy = {}; // conversation ids waiting on an answer
var insTextsBusy = {}; // conversation ids whose mid-answer "Read texts" call is in flight (ui.insTexts: the idle toggle, sent with the next question)
var insStream = {}; // conversation id -> { text, regen }: the answer arriving now
var insAuto = {}; // conversation id -> {n: automatic retries used, timer, wait: one is pending, so the chat shows the spinner instead of Not answered}
var insFail = {}; // conversation id -> the POST body that failed, for Retry (an edit or regenerate has no stuck question to re-ask)
function insName(k) { var m = INS_MODELS.filter(function (x) { return x[0] === k; })[0]; return m ? m[1] : ''; }
function insModel(conv) { return (conv && conv.model) || ui.insNewModel || 'opus'; }
function insBoot() {
  if (!St.me() || !C.isInsightsUser(St.me())) throw new Error('Insights is not available for this account');
  if (!St.ins.ready()) { St.ins.cache().then(function () { render(); }); return false; }
  return true;
}
// One card under a reply for everything the chat did with his message: the items it logged to the review, the I'm upset
// follow-up it started (answer.upsetStart) and the clarifications it stored about him (answer.noted). All three usually restate
// the same message, so the card shows one text: the logged items, else the upset's text, else the note (clipped to two lines,
// since notes run long). The others appear only as tags. The upset's text is shown only when nothing was logged, since it restates the same
// message; the card opens the upset while that record still exists.
function insLogCard(m) {
  var lg = m.logged || [], up = m.upsetStart, nt = m.noted || [];
  if (!lg.length && !up && !nt.length) return '';
  var lines = lg.length ? lg : up ? [up.q ? 'Check in \u00b7 ' + (isToday(C.ms(up.at)) ? fmtTime(C.ms(up.at)).replace(' ', '') : fmtWhen(C.ms(up.at))) : up.text] : [], uid = up && (typeof S.priv.chatUpsets[up.id] === 'string' ? S.priv.chatUpsets[up.id] : up.id), tap = up && upById(uid);
  var kinds = (lg.length ? ['logged'] : []).concat(up ? ['up'] : [], nt.length ? ['noted'] : []);
  var names = { logged: 'Logged', up: up && up.q ? 'Check in' : 'Following up', noted: 'Noted' };
  nt = lines.length ? [] : nt.slice(0, 1);
  var badges = kinds.map(function (k) { return '<b class="' + k + '">' + ic(k === 'up' ? 'i-ring' : k === 'noted' ? 'i-note' : 'tck') + '</b>'; }).join('');
  return '<div class="inslog' + (up ? ' up' : '') + '" aria-label="' + kinds.map(function (k) { return names[k]; }).join(', ') + '"' + (tap ? ' role="button" data-a="updetail:' + uid + '"' : '') + '><i class="gl">' + badges + '</i><div>' +
    lines.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + nt.map(function (t) { return '<span class="nt">' + esc(t) + '</span>'; }).join('') + '</div>' + (tap ? ic('chevr', 'chv') : '') + '</div>';
}
// One row per context entry the chat saved while answering (answer.fightCtx: {id, fight, text}); the row opens that fight while it still exists here.
function insFightCtxRows(m) {
  return (m.fightCtx || []).map(function (c) {
    var mk = S.rows.fight_markers[c.fight], tap = mk && !mk.deleted_at;
    return '<div class="inslog" aria-label="Fight context"' + (tap ? ' role="button" data-a="openfight:' + c.fight + '"' : '') + '><i class="gl"><b class="logged">' + ic('i-fight') + '</b></i><div><span class="nt">' + esc(c.text) + '</span></div>' + (tap ? ic('chevr', 'chv') : '') + '</div>';
  }).join('');
}
// Under a message where he asked to discuss something with his therapist: the box (therapy.mjs) sets m.therapy = {state: pending|added|none, brief, item, title}.
// Pending shows the spinner until the brief is built; added opens the Therapy screen; none says plainly it did not make the brief.
function insTherapyCard(m) {
  var t = m.therapy; if (!t) return '';
  if (t.state === 'pending') return '<div class="inslog up" aria-label="Adding to therapy"><i class="gl"><i class="spin"></i></i><div><span>Adding to therapy\u2026</span></div></div>';
  var no = t.waiting ? 'Saved for therapy \u00b7 no session booked' : 'Not added to therapy';
  if (t.state === 'none') return '<div class="inslog" aria-label="' + no + '"><i class="gl"><b class="noted">' + ic('i-note') + '</b></i><div><span>' + no + '</span></div></div>';
  var d = t.brief, rt = t.who === 'rita' ? 'Added for Rita' : t.who === 'both' ? 'Added for Irene and Rita' : '', to = rt || 'Added to therapy \u00b7 ' + dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1];
  return '<div class="inslog up" role="button" aria-label="' + (rt || 'Added to therapy') + '" data-a="insto:therapy"><i class="gl"><b class="up">' + ic('tck') + '</b></i><div><span>' + to + '</span><span class="nt">' + esc(t.title) + '</span></div>' + ic('chevr', 'chv') + '</div>';
}
// The box builds the brief after the answer (a model call); poll the chat until the message's card resolves, so the spinner never hangs.
function insTherapyWait(id, idx) {
  var end = Date.now() + 150000;
  (async function () {
    var t = { state: 'none' };
    while (Date.now() < end) {
      await new Promise(function (r) { setTimeout(r, 2000); });
      var c; try { c = await St.ins.peek(id); } catch (e) { if (e instanceof TypeError || e.offline) continue; throw e; }
      var bt = c && c.messages[idx] && c.messages[idx].therapy;
      if (bt && bt.state !== 'pending') { t = bt; break; }
    }
    var conv = St.ins.local(id); if (!conv || !conv.messages[idx]) return;
    conv.messages[idx].therapy = t; await St.ins.putLocal(conv); render();
  })().catch(function (e) { showErr(plain(e)); });
}
// The chat heard him describe a fight (answer.fightStart, from a hidden <fight> block): a card that opens the Log fight screen prefilled.
// Nothing is created until he saves that screen; S.priv.chatFights[start id] then holds the marker, so the card reads Fight logged and opens it.
function chatFightMarker(id) { var mk = S.rows.fight_markers[S.priv.chatFights[id]]; return mk && !mk.deleted_at ? mk : null; }
// His stated level: the answer's own, else a "Level N." the summary opens with (cards stored before the level attribute existed).
function fightLevel(f) { var n = f.level || +((/^level\s*([1-5])\b/i.exec(f.text || '') || [])[1]); return n >= 1 && n <= 5 ? n : 0; }
// Finished = dismissed, the hit question answered, or he has written a live note (not an analysis) on it.
function chatFightFinished(f, mk) {
  return !!(S.priv.chatFightDone[f.id] || mk.hit_self != null || fightNotes(mk.id).some(function (n) { return !n.deleted_at && n.kind !== 'analysis' && n.author_id === St.me(); }));
}
// A reply that says to log the fight (log=1 with his level) creates the marker at once: the shared row and his rating only. The summary is
// never saved as a note (fight notes reach her immediately); the card then reads Finish fight logging. Idempotent through chatFights, and
// only for a fresh answer (the question was asked in the last 15 minutes), never history.
function insFightSync(conv) {
  var made = false;
  (conv ? conv.messages : []).forEach(function (m, i) {
    var f = m.fightStart;
    if (!f || !f.log || !fightLevel(f) || S.priv.chatFights[f.id]) return;
    var u = conv.messages[i - 1], at = C.ms((u && u.role === 'user' && u.at) || m.at || nowIso());
    if (Date.now() - at > 15 * 60000) return;
    var id = St.uuid(), lv = fightLevel(f);
    St.insert('fight_markers', fightMarkerRow(id, Math.min(at, Date.now()), null));
    setRating(id, lv);
    S.priv.fights.push({ id: id, at: Math.min(at, Date.now()), logged_at: Date.now(), intensity: lv });
    S.priv.chatFights[f.id] = id; made = true;
  });
  if (made) St.savePriv();
}
function insFightCard(m) {
  var f = m.fightStart; if (!f) return '';
  var mk = chatFightMarker(f.id), fin = mk && chatFightFinished(f, mk), label = !mk ? 'Log new fight' : fin ? 'Fight logged' : 'Finish fight logging';
  return '<div class="inslog up" role="button" aria-label="' + label + '" data-a="insfight:' + f.id + '"><i class="gl"><b class="up">' + ic(fin ? 'tck' : 'i-fight') + '</b></i><div>' +
    '<span>' + label + '</span>' + (fin ? '' : '<span class="nt">' + esc(f.q || f.text) + '</span>') + '</div>' +
    (mk && !fin ? '<span class="insx" role="button" aria-label="Dismiss" data-a="insfightdone:' + f.id + '">' + ic('i-x') + '</span>' : ic('chevr', 'chv')) + '</div>';
}
// One chip per chat (answer.ventNudge, set by the box on a calm reply when unanswered vents are waiting): opens the Therapy screen on them.
function insVentCard(m) {
  var v = m.ventNudge; if (!v) return '';
  return '<div class="inslog up vn" role="button" aria-label="Reply to vents" data-a="insvent:' + v.brief + '"><i class="gl"><b class="noted">' + ic('i-note') + '</b></i><div><span>Reply to ' + v.n + (v.n === 1 ? ' vent' : ' vents') + '</span></div>' + ic('chevr', 'chv') + '</div>';
}
// The chat suggests a later check-in (answer.checkinOffer, from a hidden <checkin> block): a chip that opens a sheet with the question, preset
// times and a typed "when". Nothing exists until he picks a time; S.priv.chatCkOffers[offer id] then holds the custom check-in's id (the same
// record insUpsetSync makes for a requested check-in), so the chip reads Check in · <time> and opens it.
function ckId() { return crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
function ckWhen(at) { return isToday(at) ? fmtTime(at).replace(' ', '') : fmtWhen(at); }
function insCkCard(m) {
  var o = m.checkinOffer; if (!o) return '';
  var uid = S.priv.chatCkOffers[o.id], u = typeof uid === 'string' && upById(uid);
  if (u) return '<div class="inslog up" role="button" aria-label="Check in" data-a="updetail:' + uid + '"><i class="gl"><b class="up">' + ic('i-ring') + '</b></i><div><span>Check in \u00b7 ' + ckWhen(C.ms(u.snooze ? u.snooze.until : u.firstAt)) + '</span></div>' + ic('chevr', 'chv') + '</div>';
  return '<div class="inslog up" role="button" aria-label="Schedule check-in" data-a="insck:' + o.id + '"><i class="gl"><b class="up">' + ic('i-ring') + '</b></i><div><span>Schedule check-in</span><span class="nt">' + esc(o.q) + '</span></div>' + ic('chevr', 'chv') + '</div>';
}
// Due-style time picking: chips nudge a pending time, the readout shows it live, Date/Time pickers refine it, Set schedules it.
var CK_CHIPS = [['9:30', 'AM', 9, 30], ['12:00', 'PM', 12, 0], ['6:30', 'PM', 18, 30], ['10:00', 'PM', 22, 0], ['+10', 'min', 6e5], ['+1', 'hr', 36e5], ['+3', 'hr', 108e5], ['+1', 'day', 864e5], ['-10', 'min', -6e5], ['-1', 'hr', -36e5], ['-3', 'hr', -108e5], ['-1', 'day', -864e5]];
var CK_H = 34, CK_R = 76, CK_STEP = 24.7 * Math.PI / 180, CK_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], CK_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function ckClock(ms) { var d = new Date(ms), h = d.getHours(); return (h % 12 || 12) + ':' + ('0' + d.getMinutes()).slice(-2) + ' ' + (h < 12 ? 'AM' : 'PM'); }
function ckNote(ms) {
  var diff = ms - now(), a = Math.abs(diff), s;
  if (a < 6e4) return 'Now';
  if (a < 36e5) s = Math.floor(a / 6e4) + ' min'; else if (a < 864e5) s = Math.floor(a / 36e5) + ' hr'; else { var n = Math.floor(a / 864e5); s = n + (n === 1 ? ' day' : ' days'); }
  return diff > 0 ? 'In ' + s : s + ' ago';
}
function ckReadInner(ms) { var d = new Date(ms); return CK_DOW[d.getDay()] + ', ' + CK_MON[d.getMonth()] + ' ' + d.getDate() + (d.getFullYear() === new Date(now()).getFullYear() ? '' : ', ' + d.getFullYear()) + ' at ' + ckClock(ms) + ' <span class="nt">' + ckNote(ms) + '</span>'; }
function ckChip(i) {
  var k = ui.sheet, c = CK_CHIPS[i], d = new Date(k.at);
  if (i < 4) { d.setHours(c[2], c[3], 0, 0); if (d.getTime() <= now() && d.toDateString() === new Date(now()).toDateString()) d.setDate(d.getDate() + 1); k.at = d.getTime(); } else k.at += c[2];
}
function ckWheel(w, items, loop) {
  var data = loop ? items.concat(items, items) : items;
  return '<div class="ckwh" data-w="' + w + '"><div class="pad"></div>' + data.map(function (t, i) { return '<div data-i="' + i + '"><span>' + t + '</span></div>'; }).join('') + '<div class="pad"></div></div>';
}
function ckDrum(e) {
  var c = e.scrollTop / CK_H, rows = e.children;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]; if (r.classList.contains('pad')) continue;
    var d = +r.getAttribute('data-i') - c, a = Math.min(Math.abs(d) * CK_STEP, Math.PI / 2), t = r.firstChild;
    t.style.transform = 'translateY(' + (CK_R * Math.sin(a) * (d < 0 ? -1 : 1) - d * CK_H) + 'px) scale(' + Math.cos(a) * (1 + 0.15 * Math.max(0, 1 - Math.abs(d))) + ')';
    t.style.opacity = Math.max(0, 1 - 0.3 * Math.abs(d));
  }
}
function ckIdx(w, ms) { var d = new Date(ms); return w === 'h' ? d.getHours() % 12 : w === 'm' ? Math.round(d.getMinutes() / 5) % 12 : d.getHours() >= 12 ? 1 : 0; }
function ckN(w) { return w === 'p' ? 2 : 12; }
function ckInit() {
  var k = ui.sheet; if (!k || k.type !== 'ck') return;
  document.querySelectorAll('.bs.ck .ckwh').forEach(function (e) { var w = e.getAttribute('data-w'); e.scrollTop = (ckIdx(w, k.at) + (w === 'p' ? 0 : ckN(w))) * CK_H; ckDrum(e); });
}
function ckRefresh() {
  var k = ui.sheet, r = document.querySelector('.bs.ck .ckrd');
  if (r) { r.innerHTML = ckReadInner(k.at); r.classList.toggle('past', k.at <= now()); }
}
function ckCommit(e) {
  var k = ui.sheet; if (!k || k.type !== 'ck' || !e.isConnected) return;
  var w = e.getAttribute('data-w'), n = ckN(w), loop = w !== 'p', off = loop ? n : 0, i = Math.round(e.scrollTop / CK_H), real = ((i - off) % n + n) % n;
  if (loop && (i < n / 2 || i >= n * 2.5)) e.scrollTop = (real + off) * CK_H;
  if (real === ckIdx(w, k.at)) return;
  var d = new Date(k.at), h = d.getHours();
  if (w === 'h') d.setHours(real + 12 * (h >= 12 ? 1 : 0)); else if (w === 'm') d.setMinutes(real * 5); else d.setHours(h % 12 + 12 * real);
  d.setSeconds(0, 0); k.at = d.getTime(); ckRefresh();
}
function ckPicker(k) {
  var d = new Date(k.at), seg = '<div class="ckseg"><span class="' + (k.view === 'date' ? 'on' : '') + '" role="button" data-a="ckview:date">' + CK_MON[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() + '</span><span class="' + (k.view === 'time' ? 'on' : '') + '" role="button" data-a="ckview:time">' + ckClock(k.at) + '</span></div>';
  if (k.view === 'time') return seg + '<div class="ckwheels">' + ckWheel('h', ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'], 1) + ckWheel('m', ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'], 1) + ckWheel('p', ['AM', 'PM'], 0) + '</div>';
  var y = Math.floor(k.mon / 12), m = k.mon % 12, first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate(), cells = '';
  for (var i = 0; i < first; i++) cells += '<span></span>';
  for (var j = 1; j <= days; j++) cells += '<span class="dy' + (y === d.getFullYear() && m === d.getMonth() && j === d.getDate() ? ' on' : '') + '" role="button" data-a="ckday:' + j + '">' + j + '</span>';
  return seg + '<div class="ckcal"><div class="ckmh"><b>' + ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m] + ' ' + y + '</b><span role="button" aria-label="Previous month" data-a="ckmon:-1">\u2039</span><span role="button" aria-label="Next month" data-a="ckmon:1">\u203a</span></div>' +
    '<div class="ckdow">' + CK_DOW.map(function (x) { return '<span>' + x.toUpperCase() + '</span>'; }).join('') + '</div><div class="ckdg">' + cells + '</div></div>';
}
function ckSheet() {
  var k = ui.sheet, busy = !!k.busy;
  return sheet('ck', '<div class="bsh"><h3>Schedule check-in</h3><span class="xb" data-a="sheet:close" role="button" aria-label="Close">' + ic('i-x') + '</span></div>' +
    '<div class="ta micta ckq"><textarea data-d="ck_q" rows="2" placeholder="Question" aria-label="Question">' + esc(val('ck_q')) + '</textarea>' + (St.hasNative ? micBtn('ck_q', FILL) : '') + '</div>' +
    '<div class="ckrd' + (k.at <= now() ? ' past' : '') + '" role="button" aria-label="Pick date and time" data-a="ckview:toggle">' + ckReadInner(k.at) + '</div>' +
    (k.view === 'quick' ? '<div class="ckgrid">' + CK_CHIPS.map(function (c, i) { return '<span role="button" aria-label="' + c[0] + ' ' + c[1] + '" data-a="ckchip:' + i + '">' + c[0] + '<small>' + c[1] + '</small></span>'; }).join('') + '</div>' : ckPicker(k)) +
    '<div class="ckw"><input class="inp" data-d="ck_when" value="' + esc(val('ck_when')) + '" placeholder="or type when: friday 6pm" aria-label="When"><span class="ckuse' + (busy ? ' busy' : '') + '" role="button" data-a="ckgo">' + (busy ? '<span class="spin" role="progressbar" aria-label="Reading the time"></span>' : 'Use') + '</span></div>' +
    '<div class="cksw' + (k.nag === false ? '' : ' on') + '" role="switch" aria-checked="' + (k.nag === false ? 'false' : 'true') + '" aria-label="Keep asking" data-a="cknag">' + ic('i-bell') + '<span>Keep asking</span><i class="cktg"></i></div>' +
    (k.err ? '<p class="ckerr" role="alert">' + esc(k.err) + '</p>' : '') +
    '<span class="save" role="button" data-a="ckset">Set</span>');
}
// Makes the custom check-in at atMs (a past time asks at the next reschedule, as due) and ties the chip to it.
function ckSet(atMs) {
  var k = ui.sheet, conv = k.offer ? St.ins.local(ui.insId) : null, q = (val('ck_q') || '').trim();
  if (!q) { k.err = 'Add a question'; return render(); }
  var at = nowIso(), id = ckId(), firstAt = new Date(atMs).toISOString();
  var u = { id: id, created_at: at, updated_at: at, step: 'dump', dump: q, short: conv ? (conv.title || 'Chat').slice(0, 60) : q.slice(0, 60), q: q.slice(0, 140), firstAt: firstAt, her: '', need: '', done_at: at, quick: true, checks: [], from: conv ? 'chat' : 'home',
    routed: { fightId: null, todoIds: [], issueId: null, talk: false }, follow: { at: null, hours: 0, done: null }, sug: null, log: [{ at: at, kind: 'created' }, { at: at, kind: 'done' }] };
  if (conv) u.conv = conv.id;
  if (k.nag === false) u.nag = false;
  S.priv.upsets.push(u);
  if (k.offer) S.priv.chatCkOffers[k.offer] = id;
  draftSent(); // while the sheet still names the surface: Home's ck:home draft is spent
  St.savePriv(); St.reschedule();
  ui.sheet = null; ui.d = {}; render();
}
// Messages typed while an answer streams (or kept when he stopped it), per chat in the persisted x store so a server refresh of the chat cannot drop them.
function insQ(id) { return (St.ins.x('queue') || {})[id] || { held: false, items: [] }; }
function insQSet(id, q) { var all = Object.assign({}, St.ins.x('queue')); if (q.items.length) all[id] = q; else delete all[id]; return St.ins.setX('queue', all); }
function insQHtml(id) {
  var q = insQ(id), tag = q.held ? 'Held' : 'Queued';
  return q.items.map(function (it) {
    if (ui.insQEdit === it.id) return '<div class="im u ed q">' + '<textarea data-d="ins_qedit" rows="2" aria-label="Edit">' + esc(val('ins_qedit', it.text)) + '</textarea><div class="ia"><span class="txtbtn" data-a="insqedit:-1">Cancel</span><span class="txtbtn" data-a="insqsave:' + it.id + '">Save</span></div></div>';
    return '<div class="im u q" role="button" data-a="insqedit:' + it.id + '"><span class="qtag">' + tag + '</span><span class="qx" data-a="insqdel:' + it.id + '" role="button" aria-label="Delete">' + ic('i-x') + '</span><div>' + esc(it.text).replace(/\n/g, '<br>') + '</div></div>';
  }).join('') + (q.items.length > 1 ? '<div class="ia u qa"><span class="txtbtn" data-a="insqcombine">Combine</span></div>' : '');
}
// Sends the first queued item as a normal question; it leaves the queue only once insAsk has saved it in the chat.
// Interject: text sent while an answer streams (queue empty and not held, a normal question, online) goes into the running answer instead of the queue.
// It shows at once as an add bubble under the question (m.adds, persisted with the chat like any message) and the box is told afterwards.
// Any failure (box says nothing running / too late / a regenerate, or the network) takes the add back off whichever message holds it and puts the
// typed words on the queue instead, so they are never lost; the answer may have finished meanwhile, hence the search by add id.
function insInterject(id, text, conv, m) {
  var add = { id: St.ins.newId(), text: text, at: new Date().toISOString() };
  (m.adds = m.adds || []).push(add);
  var saved = draftMoved(function () { return St.ins.putLocal(conv); });
  render(); insScroll();
  // Not returned from the ACT: the action lock would be held for the POST and drop the next Send.
  saved.then(function () { return St.ins.interject(id, add.id, text); }).catch(function () { return insInterjectFail(id, add); }).catch(function (e) { showErr(plain(e)); });
}
function insInterjectFail(id, add) {
  var c = St.ins.local(id), q = insQ(id);
  if (c) c.messages.forEach(function (x) { if (x.adds) x.adds = x.adds.filter(function (a) { return a.id !== add.id; }); if (x.adds && !x.adds.length) delete x.adds; });
  return Promise.all([c ? St.ins.putLocal(c) : null, insQSet(id, { held: q.held, items: q.items.concat([{ id: St.ins.newId(), text: add.text }]) })]).then(function () { render(); insScroll(); if (!insBusy[id]) return insDrain(id); });
}
function insDrain(id) {
  var q = insQ(id); if (q.held || !q.items.length || ui.insId !== id || insBusy[id]) return;
  var it = q.items[0];
  return insAsk(it.text, false, false, { queued: true, saved: function () { var c = insQ(id); return insQSet(id, { held: c.held, items: c.items.filter(function (x) { return x.id !== it.id; }) }); } });
}
function insCanSend() { var busy = !!insBusy[ui.insId]; return !!(ui.d.ins_msg || '').trim() || (!busy && (!!ui.insImgs.length || !!insQ(ui.insId).items.length)); }
// ---- Feedback on an answer (bottom sheet): overall vote + note, then one up/down + note per item of the answer (items come from the box and
// are cached on the message). Votes live in ui.fbs / ui.d until Send; Send paints the dots first and reconciles with the box. ----
function fbDots(m, i) {
  var f = m.fbd; if (!f || !m.items) return '';
  return '<span class="fbdots" data-a="insfbo:' + i + '" role="button" aria-label="Feedback">' + m.items.map(function (it) {
    var v = f.items && f.items[it.id] || {};
    return '<i class="' + (v.p === '+' ? 'l' : v.p === '-' ? 'd' : '') + (v.note ? ' n' : '') + '"></i>';
  }).join('') + '</span>';
}
function fbSeg(p, act, cls) {
  return '<span class="fbseg ' + cls + '"><span class="u' + (p === '+' ? ' on' : '') + '" data-a="' + act + ':+" role="button" aria-label="Good">' + ic('i-up') + '</span><span class="dn' + (p === '-' ? ' on' : '') + '" data-a="' + act + ':-" role="button" aria-label="Bad">' + ic('i-down') + '</span></span>';
}
function fbItemRow(it) {
  var f = ui.fbs, note = val('fbi_' + it.id), open = f.open === it.id;
  return '<div class="fbi' + (f.v[it.id] === '-' ? ' d' : '') + '"><span class="tx">' + esc(it.label) + '</span><span class="fbpen' + (note || open ? ' on' : '') + '" data-a="fbpen:' + it.id + '" role="button" aria-label="Note">' + ic('pen') + '</span>' + fbSeg(f.v[it.id], 'fbiv:' + it.id, 'sm') + '</div>' +
    (open ? '<div class="fbnote"><textarea data-d="fbi_' + it.id + '" rows="2" placeholder="Note" aria-label="Note">' + esc(note) + '</textarea></div>' : note ? '<div class="fbq" data-a="fbpen:' + it.id + '">' + esc(note) + '</div>' : '');
}
function fbSheet() {
  var f = ui.fbs, c = St.ins.local(ui.insId), m = c && c.messages[f.i]; if (!m) return '';
  var body;
  if (f.err) body = '<div class="fbl err" data-a="fbretry"><span>Couldn’t load</span><span class="txtbtn">Retry</span></div>';
  else if (!f.items) body = '<div class="fbl"><i class="spin"></i></div>';
  else {
    var grp = function (kind, label) { var xs = f.items.filter(function (x) { return x.kind === kind; }); return xs.length ? '<div class="gl">' + label + '</div>' + xs.map(fbItemRow).join('') : ''; };
    body = grp('advice', 'Advice') + grp('style', 'Style');
  }
  var past = !!m.fbd;
  return sheet('fbs', '<div class="bsh"><h3>Feedback</h3>' + fbSeg(f.p, 'fbov', '') + '<span class="xb" data-a="sheet:close" role="button" aria-label="Close">' + ic('i-x') + '</span></div>' +
    '<div class="fbnb"><textarea data-d="fb_note" rows="2" placeholder="Note" aria-label="Note">' + esc(val('fb_note')) + '</textarea>' + (St.hasNative ? micBtn('fb_note', FILL) : '') + '</div>' +
    '<div class="fbbody" id="fbbody">' + body + '</div>' +
    '<div class="acts">' + (past ? '<span class="ghost" data-a="fbclear" role="button">Clear</span>' : '') + '<span class="save" data-a="fbsend" role="button">' + (past ? 'Update' : 'Send') + '</span></div>');
}
function fbLoad() {
  var f = ui.fbs, id = ui.insId, i = f.i; f.err = false;
  return St.ins.call('POST', '/insights/feedback/items', { conversation_id: id, index: i }).then(function (r) {
    var c = St.ins.local(id); if (c && c.messages[i]) { c.messages[i].items = r.items; return St.ins.putLocal(c).then(function () { return r; }); }
    return r;
  }).then(function (r) {
    if (ui.fbs !== f) return;
    f.items = r.items; render();
  }, function (e) {
    console.error('cycle feedback items failed:', e); St.logErr('action', e);
    if (ui.fbs === f) { f.err = true; render(); }
  });
}
// Opens the sheet on this frame with the saved votes (a past vote) or the tapped thumb; the items come from the message's cache or the box.
function fbOpen(i, p) {
  var c = St.ins.local(ui.insId), m = c && c.messages[i]; if (!m) return;
  var d = m.fbd || { p: m.fb || null, note: '', items: {} };
  ui.fbs = { i: i, p: p == null ? d.p : p, v: {}, open: null, items: m.items || null, err: false };
  ui.d = { fb_note: d.note || '' };
  (m.items || []).forEach(function (it) { var x = (d.items || {})[it.id]; if (x) { ui.fbs.v[it.id] = x.p; ui.d['fbi_' + it.id] = x.note || ''; } });
  ui.sheet = { type: 'fbs' }; render();
  if (!ui.fbs.items) return fbLoad();
}
function fbCollect() {
  var f = ui.fbs, items = {};
  (f.items || []).forEach(function (it) { var p = f.v[it.id] || null, note = (ui.d['fbi_' + it.id] || '').trim(); if (p || note) items[it.id] = { p: p, note: note }; });
  return { p: f.p || null, note: (ui.d.fb_note || '').trim(), items: items };
}
function fbPost(id, i, st) { return insTry('Couldn’t send', function () { return St.ins.call('POST', '/insights/feedback', { conversation_id: id, index: i, polarity: st.p, note: st.note || undefined, items: st.items }); }); }
function fbSave(clear) {
  var f = ui.fbs, id = ui.insId, c = St.ins.local(id); if (!c || !c.messages[f.i]) return;
  var st = clear ? { p: null, note: '', items: {} } : fbCollect(), m = c.messages[f.i], empty = !st.p && !st.note && !Object.keys(st.items).length;
  if (empty) { delete m.fbd; delete m.fb; } else { m.fbd = st; m.fb = st.p || undefined; if (f.items) m.items = f.items; }
  ui.sheet = null; ui.d = {}; ui.insMore = f.i;
  return St.ins.putLocal(c).then(function () { render(); return fbPost(id, f.i, st); });
}
// m.adds (messages he sent while this question was being answered) render as their own bubbles right under the question; its edit/copy row stays on the question alone.
function insMsgHtml(m, i, msgs, busy, regen) {
  if (m.role === 'user') {
    var ths = insBubbleThumbs(m, i);
    if (ui.insEdit === i) return '<div class="im u ed">' + ths + '<textarea data-d="ins_edit" rows="2" aria-label="Edit">' + esc(val('ins_edit', m.text)) + '</textarea><div class="ia"><span class="txtbtn" data-a="insedit:-1">Cancel</span><span class="txtbtn" data-a="inseditsend:' + i + '">Send</span></div></div>';
    var nx = msgs[i + 1], lg = nx && ((nx.logged && nx.logged.length) || nx.upsetStart);
    return '<div class="im u' + (lg ? ' lgd' : '') + '">' + (lg ? '<span class="lgbadge" aria-label="Logged">' + ic('tck') + '</span>' : '') + ths + (m.text ? (ths ? '<div class="tx">' : '<div>') + esc(m.text).replace(/\n/g, '<br>') + '</div>' : '') + '</div>' + (m.adds || []).map(function (a) { return '<div class="im u add">' + esc(a.text).replace(/\n/g, '<br>') + '</div>'; }).join('') + (busy ? '' : '<div class="ia u">' + ibtn('insedit:' + i, 'pen', 'Edit') + (m.text ? jrnlBtn(i, true) : '') + '</div>') + insTherapyCard(m);
  }
  var last = i === msgs.length - 1;
  if (busy && regen && last) return ''; // its replacement is streaming in below; the old text comes back as version 1/2 when it finishes
  var vn = m.vers ? m.vers.length : 1, sel = m.sel || 0;
  // The thumb whose feedback sheet is open is lit too, so the sheet reads as belonging to that vote before it is sent.
  var fbHere = ui.sheet && ui.sheet.type === 'fbs' && ui.fbs.i === i;
  var fbOn = function (p) { return fbHere ? ui.fbs.p === p : m.fb === p; };
  var open = ui.insMore === i || fbHere || ui.insCopied === i;
  var row = '<div class="ia">' +
    (m.model ? '<span class="ml">' + insName(m.model) + '</span>' : '') + (m.stopped ? '<span class="ml stp">Stopped</span>' : '') +
    (vn > 1 ? '<span class="vs"><span class="txtbtn' + (sel ? '' : ' dis') + '" data-a="insver:' + i + ':' + (sel - 1) + '" role="button" aria-label="Previous version">‹</span>' + (sel + 1) + '/' + vn + '<span class="txtbtn' + (sel < vn - 1 ? '' : ' dis') + '" data-a="insver:' + i + ':' + (sel + 1) + '" role="button" aria-label="Next version">›</span></span>' : '') +
    ibtn('inscopy:' + i, ui.insCopied === i ? 'tck' : 'i-copy', ui.insCopied === i ? 'Copied' : 'Copy', false, 'Copy') +
    (!busy && !m.views && insViewable(m.text) ? ibtn('insview:' + i, 'i-views', 'Save as view') : '') +
    (last && !busy ? ibtn('insregen', 'i-regen', 'Regenerate') : '') +
    (!busy && !m.research && !m.research_job ? ibtn('insdeeper:' + i, 'i-deeper', 'Go deeper') : '') +
    ibtn('insfb:' + i + ':+', 'i-up', 'Good', fbOn('+')) + ibtn('insfb:' + i + ':-', 'i-down', 'Bad', fbOn('-')) + fbDots(m, i) + '</div>';
  return (m.thought ? '<div class="thw">' + insThoughtHtml(m.thought, (ui.insTh || {})['T' + ui.insId + '.' + i], 'insth:T' + ui.insId + '.' + i, 'm' + ui.insId + '.' + i + '.') + '</div>' : '') + '<div class="aiw"><div class="im a' + (m.mode === 'upset' ? ' up' : '') + (CycleBlocks.hasBlocks(m.text) ? ' hasbk' : '') + '">' + insBody(m.text, i, sel, m.bstate, false) + '</div>' +
    '<span class="more' + (open ? ' on' : '') + '" data-a="insmore:' + i + '" role="button" aria-label="More" aria-expanded="' + open + '">' + ic('i-more') + '</span></div>' +
    (open ? row : '') + insWebRow(m.web) + insLogCard(m) + insFightCtxRows(m) + insFightCard(m) + insCkCard(m) + insVentCard(m) +
    insJobHtml(m, i) + insViewChips(m, last);
}
// ---- "From the web": what a background search on the box adds under an answer (msg.web, one per answer version). The row is patched in
// place: a render() here would take the keyboard from under his typing. Polled while the open chat has a search running, so it also
// arrives after he left and came back or reopened the app. ----
function insWebInner(w) {
  if (w.status === 'searching') return '<div class="iws"><i class="spin"></i><span>Searching the web</span></div>';
  if (w.status === 'failed') return '<div class="iws"><span>Web search failed</span><span class="txtbtn" data-a="inswebretry:' + w.id + '" role="button">Retry</span></div>';
  if (w.status !== 'done') return '';
  return '<div class="iwl">From the web</div>' + w.items.map(function (x) {
    return '<div class="iwi"><div>' + esc(x.text) + '</div><div class="iwm">' + esc(x.strength) + '</div><span class="iwa" role="link" data-a="weblink:' + esc(x.url) + '">' + esc(new URL(x.url).hostname.replace(/^www\./, '')) + ' \u2197</span></div>';
  }).join('');
}
function insWebRow(w) { return w ? '<div class="iweb" data-web="' + esc(w.id) + '">' + insWebInner(w) + '</div>' : ''; }
// Every place a chat keeps a search: the shown answer and each of its versions.
function insWebAll(c) { return ((c && c.messages) || []).reduce(function (a, m) { return a.concat([m], m.vers || []).filter(function (x) { return x.web; }); }, []); }
// Puts search `id` in state `next` everywhere it is kept and on screen. Text above what he is reading may grow without moving it.
function insWebSet(chat, id, next) {
  var c = St.ins.local(chat); insWebAll(c).forEach(function (x) { if (x.web.id === id) x.web = next; });
  var el = ui.route === 'insights' && ui.insId === chat && app.querySelector('[data-web="' + id + '"]');
  if (el) {
    var sc = el.closest('.scr'), was = el.getBoundingClientRect().bottom, above = was <= sc.getBoundingClientRect().top;
    el.setAttribute('data-web', next.id); el.innerHTML = insWebInner(next);
    if (above) sc.scrollTop += el.getBoundingClientRect().bottom - was;
  }
  return St.ins.putLocal(c);
}
var insWebT = null;
function insWebPoll() {
  var chat = ui.insId, c = chat && St.ins.local(chat);
  if (insWebT || !insWebAll(c).some(function (x) { return x.web.status === 'searching'; })) return;
  insWebT = setTimeout(quiet(async function () {
    try {
      if (ui.route !== 'insights' || ui.insId !== chat || navigator.onLine === false) return;
      var got = insWebAll(await St.ins.peek(chat));
      for (var x of insWebAll(St.ins.local(chat))) {
        if (x.web.status !== 'searching' || x.web.retrying) continue;
        var now = got.find(function (y) { return y.web.id === x.web.id; });
        if (now && now.web.status !== 'searching') await insWebSet(chat, x.web.id, now.web);
      }
    } finally { insWebT = null; if (ui.route === 'insights') insWebPoll(); }
  }), (window.CYCLE_CONFIG && window.CYCLE_CONFIG.insWebMs) || 4000);
}
// ---- Chat as journal (Oliver-only): each of his messages can be saved as a tweet (star). The book button (save to journal, kind ':j')
// was removed 2026-12-21: only journal -> Together matters to him, not the reverse. The ':j' kind stays in jrnlBtn/the handler/the queue
// so a journal save queued before the removal still drains instead of sitting in St.ins forever. Saved state paints on the tap and
// lives in St.ins x.jrnl = {saved: {key: 1}, q: [{key,text,tweet,ts}]}; the queue is written before any network call, drained oldest
// first (online, foreground, boot, the tap) and an entry leaves it only after the box answers 2xx. The key is stable per message+kind, so
// every resend is the same /drop idempotency key and a replay after a lost response files nothing twice. No unsave. ----
function jrnl() { return St.ins.x('jrnl') || { saved: {}, q: [] }; }
function jrnlKey(i, tweet) { return 'jr-' + ui.insId + '-' + i + (tweet ? '-t' : '-j'); }
function jrnlBtn(i, tweet) {
  var on = !!jrnl().saved[jrnlKey(i, tweet)], what = tweet ? 'tweet' : 'journal';
  return ibtn('jrnl:' + i + ':' + (tweet ? 't' : 'j'), tweet ? 'i-star' : 'i-book', on ? 'Saved ' + (tweet ? 'as tweet' : 'to journal') : 'Save ' + (tweet ? 'as tweet' : 'to journal'), on, on ? 'Saved' : tweet ? 'Save as tweet' : 'Save to journal');
}
var jrnlBusy = false;
function jrnlFlush() {
  if (jrnlBusy || !St.me() || !C.isInsightsUser(St.me()) || navigator.onLine === false) return Promise.resolve();
  if (!St.ins.ready()) return St.ins.cache().then(jrnlFlush); // boot/foreground before he has opened Chat: load the cache that holds the queue
  var q = jrnl().q; if (!q.length) return Promise.resolve();
  jrnlBusy = true;
  return insTry('Couldn\u2019t save to journal', jrnlDrain).finally(function () { jrnlBusy = false; });
}
async function jrnlDrain() {
  for (var e; (e = jrnl().q[0]);) {
    await St.ins.call('POST', '/insights/journal', e);
    var j = jrnl(); await St.ins.setX('jrnl', { saved: j.saved, q: j.q.filter(function (x) { return x.key !== e.key; }) });
  }
}
// Live dictation text (cycleNative.speechText sends the WHOLE transcript so far, many times a second), the level and the timer:
// shown by patching elements in place, never render() (a full render per token would drop the keyboard/caret and thrash layout,
// see insPaint). Display only; the transcript still comes from St.transcribe.
function livePaint() {
  var r = ui.rec; if (!r) return;
  readScroll();
  var text = r.live || '';
  app.querySelectorAll('[data-live="' + r.field + '"]').forEach(function (el) { if (el.textContent !== text) el.textContent = text; el.hidden = !text; });
  var t = app.querySelector('[data-rtime]');
  if (t) { var s = Math.floor((Date.now() - r.t0) / 1000); t.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  if (r.hist) {
    app.querySelectorAll('[data-lvl]').forEach(function (m) {
      m.hidden = false;
      var off = LVL_BARS - r.hist.length;
      for (var i = 0; i < LVL_BARS; i++) m.children[i].style.height = 4 + Math.round((r.hist[i - off] || 0) * 36) + 'px';
    });
    var quiet = Date.now() - r.soundAt >= QUIET_MS;
    app.querySelectorAll('[data-nosound]').forEach(function (n) { n.hidden = !quiet; });
    app.querySelectorAll('.mic.rec,.tkmic.rec').forEach(function (m) { m.style.setProperty('--lvl', r.hist[r.hist.length - 1]); });
  }
  // Keep the newest words in view, unless he scrolled up to read (readScroll). Only when the words or the room for them changed.
  var sc = recScroller();
  if (!sc) return;
  if (!r.unpinned && (sc !== r.sc || text !== r.scText || sc.clientHeight !== r.scH)) sc.scrollTop = sc.scrollHeight;
  r.sc = sc; r.scText = text; r.scH = sc.clientHeight;
}
function recScroller() { return app.querySelector('.rvbody') || (ui.rec.live && app.querySelector('.scr')); }
// Where he has scrolled to, read before anything moves the text (a scroll event can come too late, after the text was moved back).
function readScroll() {
  var r = ui.rec, e = r && r.sc;
  if (!e || !e.isConnected || e.clientHeight !== r.scH) return;
  r.unpinned = e.scrollHeight - e.scrollTop - e.clientHeight > 8; r.top = e.scrollTop;
}
// The timer and "No sound" move on even when the shell says nothing.
setInterval(function () { if (ui.rec) livePaint(); }, 250);
// Icon button under a message. data-tip is the long-press label (see the tip block); aria-label is the name.
function ibtn(act, icon, label, on, tip) { return '<span class="ibtn' + (on ? ' on' : '') + '" data-a="' + act + '" data-tip="' + (tip || label) + '" role="button" aria-label="' + label + '">' + ic(icon) + '</span>'; }
// Photos on a sent message: thumbs (tap opens the full photo).
function insBubbleThumbs(m, i) {
  return m.images && m.images.length ? '<div class="ths">' + m.images.map(function (im, j) { return '<span class="th" data-a="insimg:' + i + ':' + j + '" role="button" aria-label="Photo"><img alt="" src="data:image/jpeg;base64,' + im.thumb + '"></span>'; }).join('') + '</div>' : '';
}
// Photos in the composer: thumbs with a remove button; a spinner tile while picked photos are being shrunk.
function insDraftThumbs() {
  var h = (ui.insImgs || []).map(function (im, j) { return '<span class="th"><img alt="" src="data:image/jpeg;base64,' + im.thumb + '"><span class="thrm" data-a="insimgx:' + j + '" role="button" aria-label="Remove photo">' + ic('i-x') + '</span></span>'; }).join('');
  if (ui.insImgBusy) h += '<span class="th ld" role="progressbar" aria-label="Loading photo"><i class="spin"></i></span>';
  return h ? '<div class="insph">' + h + '</div>' : '';
}
// An answer's text -> true when it holds at least one chart, stats, table or timeline that names a dataset (what a view can hold).
function insViewable(text) {
  if (!CycleBlocks.hasBlocks(text)) return false;
  return CycleBlocks.split(text, false).some(function (sg) {
    if (sg.k !== 'block') return false; var v = CycleBlocks.validate(sg.raw); if (!v.ok) return false; var b = v.block;
    return (b.type === 'chart' || b.type === 'table' || b.type === 'timeline') && !!b.dataset || b.type === 'stats' && (b.tiles || []).every(function (t) { return !!t.dataset; });
  });
}
// Under an answer: the view it made or saved (tappable) and any reason a view was not made.
function insViewChips(m, last) {
  return (m.views || []).map(function (v) {
    return '<div class="im vlk' + (v.pending ? ' dis' : '') + '"' + (v.pending ? '' : ' data-a="viewopen:' + v.id + '"') + '><span>' + (v.saved ? 'Saved' : v.updated ? 'Updated' : 'Made it') + ': ' + esc(v.title) + '</span>' + (v.pending ? '<i class="spin"></i>' : ic('chev', 'sm')) + '</div>';
  }).join('') + (m.view_errors || []).map(function (e) { return '<div class="im err"' + (last ? ' data-a="insregen"' : '') + '><span>' + esc(e) + '</span>' + (last ? '<span class="txtbtn">Retry</span>' : '') + '</div>'; }).join('');
}
// Deep research (box: research.mjs). A message that started a job shows its state under it: spinner + Cancel while it runs, Retry when it
// failed, was cancelled, or never started. The finished result arrives as its own message. Unknown status (not fetched yet) reads as running.
var insJobs = {}; // job id -> { status, error }
function insJobHtml(m, i) {
  if (m.research_failed) return '<div class="im err" data-a="insdeeper:' + i + '"><span>Research didn\u2019t start</span><span class="txtbtn">Retry</span></div>';
  if (!m.research) return '';
  var j = insJobs[m.research], st = j ? j.status : 'running';
  if (st === 'running') return '<div class="im rj"><i class="spin"></i><span>Researching</span>' + (m.research === 'pending' ? '' : '<span class="txtbtn" data-a="insjobx:' + m.research + '">Cancel</span>') + '</div>';
  if (st === 'failed' || st === 'cancelled') return '<div class="im err" data-a="insjobr:' + m.research + '"><span>' + (st === 'failed' ? 'Research failed' : 'Cancelled') + '</span><span class="txtbtn">Retry</span></div>';
  return '';
}
// While the open chat has a running job, ask the box for the jobs every 5s; a job that finished adds its result message (re-read the chat).
// The box's job list for a chat -> insJobs. A message whose job id the box no longer has (files gone, other box) would read "Researching" forever: it becomes failed, so it shows Retry.
function insJobsMerge(c, jobs) {
  jobs.forEach(function (j) { insJobs[j.id] = j; });
  c.messages.forEach(function (m) { if (m.research && m.research !== 'pending' && !jobs.some(function (j) { return j.id === m.research; })) insJobs[m.research] = { id: m.research, status: 'failed', gone: true }; });
}
function insJobPoll() {
  var id = ui.insId, c = id && St.ins.local(id); clearTimeout(ui.insJT);
  if (!c || c.local || !c.messages.some(function (m) { return m.research && m.research !== 'pending' && !(insJobs[m.research] && insJobs[m.research].status !== 'running'); })) return;
  ui.insJT = setTimeout(guard(function () {
    if (ui.route !== 'insights' || ui.insId !== id || navigator.onLine === false) return;
    return St.ins.jobs(id).then(function (r) {
      var finished = false;
      r.jobs.forEach(function (j) { var was = insJobs[j.id]; if (j.status === 'done' && !(was && was.status === 'done')) finished = true; });
      insJobsMerge(c, r.jobs);
      var done = finished && !insBusy[id] ? St.ins.refreshOne(id) : Promise.resolve();
      return done.then(function () { render(); if (finished) insScroll(); });
    });
  }), 5000);
}
function insRedoHtml() { return ui.insRedo ? '<div class="im err" data-a="insredo"><span>' + esc(ui.insRedo.msg) + '</span><span class="txtbtn">Retry</span></div>' : ''; }
// An answer's text -> html: markdown plus generative-UI blocks (cycle-blocks.js). Datasets load once a block on screen needs them.
function insBody(text, mi, ver, state, streaming) {
  // While streaming, a [phrase][^n] shows as the plain phrase and a marker not yet closed is held back.
  if (streaming) text = text.replace(/\[([^\[\]]+)\]\[\^\d+\]/g, '$1').replace(/\[[^\]\n]*(\](\[\^?\d*)?)?$/, '').replace(/\s*<(example|why|remember|options)(?:\s[^>]*)?>(?![\s\S]*<\/\1>)[\s\S]*$/, '').replace(/<options\s[^>]*$/, '').replace(/<\/?(e(x(a(m(p(l(e)?)?)?)?)?)?|w(h(y)?)?|r(e(m(e(m(b(e(r)?)?)?)?)?)?)?|o(p(t(i(o(n(s)?)?)?)?)?)?)?$/, '');
  text = text.replace(/([.!?]["”’)]?)[ \t]+(\*\*[^*\n]{1,40}:\*\*)/g, '$1\n\n$2'); // a bold 'Label:' after a sentence starts its own paragraph
  var xp = insXpSplit(text);
  return insChips(insBodyRaw(xp.text, mi, ver, state, streaming), xp.panels, mi);
}
// <example>..</example>, <why>..</why>, <remember>..</remember> and <options label="..">..</options> after a point: the point stays short, a chip ("Example", "Why", the options label) opens the block below it.
// Each block becomes a token in the text (so markdown never sees the tag) and is put back as chip + panel after the markdown is rendered.
function insXpSplit(text) {
  var panels = [];
  text = text.replace(/\s*<(example|why|remember|options)(?:\s+label="([^"]*)")?>([\s\S]*?)<\/\1>/g, function (m, kind, label, body) { panels.push({ kind: kind, label: label, body: body.trim() }); return '\u27e6' + (panels.length - 1) + '\u27e7'; }); // no space: the chip's margin is the gap
  return { text: text, panels: panels };
}
// The Remember chip's panel: one line per affirmation from the answer itself (the server writes his full Me nudges list, the picked one first, marked).
function insRememberList(body) {
  var lines = String(body).split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  return '<ul class="remlist">' + lines.map(function (b, i) { return '<li' + (i ? '' : ' class="rpick"') + '>' + esc(b) + '</li>'; }).join('') + '</ul>';
}
// Every p / li gets one chip row directly under its own text: its Example/Why/Remember/options chips in reading order, then "Source(s)" when
// a [^n] marker in it has a saved source. Open panels sit below the row in chip order. `key` namespaces the open-state keys (panels nest one level).
function insChips(html, panels, mi, key) {
  key = key || '';
  var optAt = {}; panels.forEach(function (p, j) { if (p.kind === 'options' && p.label) optAt[p.label.trim().toLowerCase()] = j; });
  var c = St.ins.local(ui.insId), src = mi >= 0 && c && c.messages[mi] && c.messages[mi].sources || [], open = ui.insXp || {}, bi = 0;
  html = html.replace(/\[([^\[\]]+)\]\[\^(\d+)\]/g, '$1[^$2]'); // [phrase][^n]: the phrase stays plain text
  return html.replace(/<(p|li)>([\s\S]*?)(<\/p>|<\/li>|<ul[ >]|<ol[ >])/g, function (m, tag, body, end) {
    var chips = [], pans = [], ns = [];
    body = body.replace(/\u27e6(\d+)\u27e7/g, function (t, k) {
      var p = panels[+k], on = !!open[mi + ':' + key + k], label = p.kind === 'why' ? 'Why' : p.kind === 'remember' ? 'Remember' : p.kind === 'options' ? esc(p.label || 'Options') : 'Example';
      chips.push('<span class="xchip' + (on ? ' on' : '') + '" role="button" aria-expanded="' + on + '" data-a="xp:' + mi + ':' + key + k + '">' + label + ic('chev', 'sm') + '</span>');
      if (on) pans.push('<div class="xpn ' + p.kind + '">' + (p.kind === 'remember' ? insRememberList(p.body) : p.kind === 'options' ? insOptLinks(insChips(C.mdToHtml(p.body), [], mi, 'p' + k), optAt, +k, mi) : insChips(C.mdToHtml(p.body), [], mi, 'p' + k)) + '</div>');
      return '';
    }).replace(/\s*\[\^(\d+)\]/g, function (t, n) { if (src.some(function (x) { return x.n === +n; }) && ns.indexOf(+n) < 0) ns.push(+n); return ''; });
    if (ns.length) {
      var sk = 's' + key + bi++, on = !!open[mi + ':' + sk];
      chips.push('<span class="xchip' + (on ? ' on' : '') + '" role="button" aria-expanded="' + on + '" data-a="xp:' + mi + ':' + sk + '">' + (ns.length > 1 ? 'Sources' : 'Source') + ic('chev', 'sm') + '</span>');
      if (on) pans.push('<div class="xpn source">' + ns.map(function (n) { return insSourceHtml(src.filter(function (x) { return x.n === n; })[0]); }).join('') + '</div>');
    }
    var row = chips.length ? '<div class="xrow">' + chips.join('') + '</div>' + pans.join('') : '';
    return end === '</p>' ? '<p>' + body + '</p>' + row : '<' + tag + '>' + body + row + end;
  });
}
// A bullet in an options panel that names another options chip of the same answer ("Make her feel better") opens that chip.
// An options bullet that names another options chip in the same answer becomes a link that opens it. The label may sit
// inside a longer sentence ("There are ways to get closure and trust yourself without it" opens "Get closure"), matched
// on word boundaries so "calm" never opens "Calm down"; an exact match wins, else the longest label found.
function insOptLinks(html, optAt, self, mi) {
  html = notsLast(html);
  var labels = Object.keys(optAt).sort(function (a, b) { return b.length - a.length; });
  var found = function (t) {
    if (optAt[t] != null) return optAt[t];
    for (var i = 0; i < labels.length; i++) {
      var at = t.indexOf(labels[i]), end = at + labels[i].length;
      if (at >= 0 && !/\w/.test(t.charAt(at - 1)) && !/\w/.test(t.charAt(end))) return optAt[labels[i]];
    }
    return null;
  };
  return html.replace(/<li>([^<]+)<\/li>/g, function (m, t) {
    var j = found(t.trim().toLowerCase());
    return j == null || j === self ? m : '<li><span class="xlink" role="button" data-a="xpgo:' + mi + ':' + j + '">' + t + ' \u2192</span></li>';
  });
}
function insBodyRaw(text, mi, ver, state, streaming) {
  if (!CycleBlocks.hasBlocks(text)) return C.mdToHtml(text);
  var ds = St.ins.dsCached();
  if (CycleBlocks.needsDatasets(text)) insDatasets();
  return CycleBlocks.html(text, { md: C.mdToHtml, ds: ds && ds.datasets, dsError: ui.insDsErr || null, today: today(), mi: mi, ver: ver, state: state, sel: ui.bkSel, tab: ui.bkTab, err: ui.bkErr, streaming: streaming });
}
// A source's panel entry: label, file, and the source's context with the excerpt marked.
// The source's real text as formatted markdown: headings, nested bullets, bold, paragraphs; frontmatter dropped, [[wikilinks]] plain.
// Every rendered line or item that overlaps the excerpt (character range [a, b) of ctx) is highlighted whole.
function citeMd(ctx, a, b) {
  var fm = ctx.match(/^---\n[\s\S]*?\n---[ \t]*(\n|$)/), skip = fm ? fm[0].length : 0, h = [], st = [], pos = 0;
  var inl = function (t) {
    return esc(t.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<i>$2</i>');
  };
  var closeAll = function () { while (st.length) { h.push('</li></ul>'); st.pop(); } };
  ctx.split('\n').forEach(function (line) {
    var start = pos, end = pos + line.length; pos = end + 1;
    if (start < skip || !line.trim()) { if (!line.trim()) closeAll(); return; }
    var hl = a < 0 || (start < b && end > a), cls = hl ? ' class="hl"' : '';
    var li = line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/), hd = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (li) {
      var ind = li[1].replace(/\t/g, '    ').length;
      while (st.length && st[st.length - 1] > ind) { h.push('</li></ul>'); st.pop(); }
      if (st.length && st[st.length - 1] === ind) h.push('</li>'); else { h.push('<ul>'); st.push(ind); }
      h.push('<li' + cls + '>' + inl(li[2]));
      return;
    }
    closeAll();
    h.push(hd ? '<h5' + cls + '>' + inl(hd[1]) + '</h5>' : '<p' + cls + '>' + inl(line.trim()) + '</p>');
  });
  closeAll();
  return h.join('');
}
function insSourceHtml(x) {
  var ctx = x.context || x.excerpt, at = ctx.indexOf(x.excerpt);
  return '<div class="srcit"><b>' + esc(x.label || x.file) + '</b><span class="cf">' + esc(x.file) + (x.verified ? '' : ' &middot; unverified') + '</span><div class="cq">' + citeMd(ctx, at, at + x.excerpt.length) + '</div></div>';
}
// Datasets: show the cached copy at once, fetch a fresh one once per opening of the screen and after each answer (a new fight changes them).
function insDatasets(force) {
  if (!force && ui.insDsReq) return;
  ui.insDsReq = true; ui.insDsErr = null; ui.insDsFail = false;
  guard(function () { return St.ins.datasets().then(function () { render(); }, function (e) { console.error('cycle insights datasets failed:', e); St.logErr('action', e); ui.insDsFail = true; if (!St.ins.dsCached()) ui.insDsErr = e.message; render(); }); })();
}
// The wait: spinner, what it is doing right now (the newest tool step, or the headline of the newest thinking paragraph), elapsed time,
// step count and the steps before. Once text streams it collapses to one "Thought 42s · 9 steps" line above the bubble that expands
// to the full list.
function insSecs(s) { return Math.max(0, Math.round(((s.tdone || Date.now()) - s.t0) / 1000)); }
function insStepN(n) { return n + (n === 1 ? ' step' : ' steps'); }
// One ordered log per answer: tool steps and thoughts in arrival order. Thinking deltas append to the current thought; a blank line
// starts a new one (a lone **title** line stays with the paragraph after it). A thought's headline is its **bold** title, else its
// first finished sentence; the full text sits behind a tap. The log is saved on the answer as `thought: {secs, items}`.
var INS_TITLE = /^\*\*[^*\n]+\*\*$/;
function insLogAdd(run, k, text) {
  var it = run.items, l = it[it.length - 1];
  if (k === 'think') {
    if (!l || l.k !== 'think') { l = { k: 'think', text: '' }; it.push(l); }
    l.text += text;
    var out = [];
    l.text.split(/\n\s*\n|\n(?=\*\*)/).forEach(function (p) { var q = out[out.length - 1]; if (q != null && INS_TITLE.test(q.trim())) out[out.length - 1] = q + '\n\n' + p; else out.push(p); });
    it.splice.apply(it, [it.length - 1, 1].concat(out.map(function (t) { return { k: 'think', text: t }; })));
  } else if (k === 'note' && l && l.k === 'note') l.text = text;
  else it.push({ k: k, text: text });
}
function insHead(t) {
  var p = t.trim().split(/\n\s*\n/)[0], m = p.match(/^\*\*(.+?)\*\*/) || p.match(/^([\s\S]*?[.!?:])(?=\s|$)/);
  return m ? m[1].replace(/\*\*/g, '').replace(/\s+/g, ' ').replace(/[.:]$/, '') : '';
}
function insShown(x) { return x.k !== 'think' || !!x.text.trim(); }
function insCount(items) { return items.filter(insShown).length; }
// The header keeps only a path's last part ("Reading Personal/Esme/Fight log.md" -> "Reading Fight log.md"): the folders filled the
// two lines and cut the file name, the part that says what it is reading. The list below keeps the full step text.
// While a thought is still mid first sentence the header keeps the headline of the thought before it.
function insNow(s) {
  var l = s.items[s.items.length - 1];
  if (l && l.k !== 'think') return l.text.replace(/[^\s“”]*\//g, '');
  for (var i = s.items.length - 1; i >= 0; i--) { var x = s.items[i], h = x.k === 'think' ? insHead(x.text) : x.text.replace(/[^\s“”]*\//g, ''); if (h) return h; }
  return 'Thinking';
}
function insWaitMeta(s) { var n = insCount(s.items); return insSecs(s) + 's' + (n ? ' · ' + insStepN(n) : ''); }
// The items (only those at indices `only`, when given) as one list; thought rows are a one-line headline with a chevron, the tap opens the full text. `pfx` keys the open state.
function insItemsHtml(items, pfx, only) {
  var th = ui.insTh || {};
  return '<ul class="thl">' + items.map(function (x, i) {
    if (!insShown(x) || (only && only.indexOf(i) < 0)) return '';
    if (x.k !== 'think') return '<li>' + esc(x.text) + '</li>';
    var t = x.text.trim(), k = pfx + i, on = th[k];
    return '<li class="thr' + (on ? ' open' : '') + '"><div class="thrh" data-a="insth:' + k + '" role="button" aria-expanded="' + !!on + '"><span class="thh1">' + esc(insHead(t) || t.split('\n')[0]) + '</span>' + ic('chev', 'sm') + '</div>' + (on ? '<div class="thfull">' + esc((t.replace(/^\s*\*\*.+?\*\*\s*/, '') || t).replace(/\*\*/g, '')) + '</div>' : '') + '</li>';
  }).join('') + '</ul>';
}
// "Thought 18s · 3 steps" row; open it for the list.
function insThoughtHtml(th, open, act, pfx) {
  var n = insCount(th.items);
  return '<div class="thc' + (open ? ' open' : '') + '" data-a="' + act + '" role="button" aria-expanded="' + !!open + '">Thought ' + th.secs + 's' + (n ? ' · ' + insStepN(n) : '') + ic('chev', 'sm') + '</div>' +
    (open ? '<div class="thx">' + insItemsHtml(th.items, pfx) + '</div>' : '');
}
function insStreamHtml(s) {
  var n = s.items.length;
  if (!s.text) return '<div class="stw"><div class="im a ld st thk"><div class="thh" data-a="insthk" role="button"><i class="spin"></i><span class="thel">' + esc(insNow(s)) + '</span><span class="thn">' + insWaitMeta(s) + '</span></div>' +
    insItemsHtml(s.items, 'L', s.open ? null : s.items.map(function (x, i) { return insShown(x) ? i : -1; }).filter(function (i) { return i >= 0; }).slice(-4, -1)) + '</div></div>';
  return '<div class="stw">' + (n ? insThoughtHtml({ secs: insSecs(s), items: s.items }, s.open, 'insthk', 'L') : '') + '<div class="im a st' + (CycleBlocks.hasBlocks(s.text) ? ' hasbk' : '') + '">' + insBody(s.text, -1, 0, null, true) + '</div></div>';
}
// Whether a streaming answer keeps the chat pinned to its bottom. It is decided by what the reader does, never re-guessed per token:
// the old per-paint "within 80px of the bottom?" check yanked a reader back down when their drag had not yet cleared 80px before the
// next token, and setting scrollTop also killed iOS momentum mid-flick. So: a finger on the chat stops following at once, and every
// scroll the reader makes re-decides it from where they ended up (back at the bottom = follow again). insPaint's own jump to the bottom
// fires a scroll event too, which simply re-confirms following.
var insFollow = true, insTouch = false;
function insAtBottom(sc) { return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 24; }
// Listeners sit on document (capture) because render() replaces .scr; touch/scroll events do not bubble out of it otherwise.
document.addEventListener('touchstart', function (e) { if (e.target.closest && e.target.closest('.scr')) { insTouch = true; insFollow = false; } }, { capture: true, passive: true });
document.addEventListener('touchend', function () { insTouch = false; var sc = document.querySelector('.scr'); if (sc) insFollow = insAtBottom(sc); }, { capture: true, passive: true });
document.addEventListener('touchcancel', function () { insTouch = false; }, { capture: true, passive: true });
document.addEventListener('scroll', function (e) { var sc = e.target; if (!insTouch && sc.classList && sc.classList.contains('scr')) insFollow = insAtBottom(sc); }, { capture: true, passive: true });
// New text paints into the bubble in place: a full render() per token would drop the keyboard and the scroll position.
function insPaint(id) {
  var s = insStream[id], el = ui.insId === id && document.querySelector('.stw'); if (!s || !el) return;
  el.outerHTML = insStreamHtml(s);
  var sc = document.querySelector('.scr'); if (sc && insFollow && !insTouch) sc.scrollTop = sc.scrollHeight;
}
SCREEN.insights = function () {
  if (!ui.insId) ui.insId = St.ins.newId();
  var ready = insBoot(); if (ready) insX(['gems', 'followup', 'techniques']);
  var conv = ready ? St.ins.local(ui.insId) : null, msgs = conv ? conv.messages : [], busy = !!insBusy[ui.insId], st = insStream[ui.insId];
  // Re-read the server copy once per opening of a saved chat: another device or an answer that arrived after a timeout.
  // A chat the box lists but this phone never cached (made elsewhere, or reached from the "Research ready" push) is fetched on open; without
  // this it showed the empty-state until a reload. An id not in the list is a brand-new chat and has nothing to fetch.
  var listed = !conv && ui.insId && St.ins.convs().some(function (x) { return x.id === ui.insId; });
  if (ready && (conv ? !conv.local : listed) && ui.insFor !== ui.insId && navigator.onLine !== false && !busy) { ui.insFor = ui.insId; ui.insDsReq = false; reread(conv, function () { return St.ins.refreshOne(ui.insId).then(function () { var lc = St.ins.local(ui.insId); insUpsetSync(lc); insFightSync(lc); render(); insScroll(); }); }); }
  if (ready && conv) insWebPoll();
  if (ready && conv) { if (ui.insJobsFor !== ui.insId && !conv.local && navigator.onLine !== false) { ui.insJobsFor = ui.insId; quiet(function () { return St.ins.jobs(ui.insId).then(function (r) { insJobsMerge(conv, r.jobs); render(); }); })(); } insJobPoll(); }
  var last = msgs[msgs.length - 1], stuck = !busy && !insFail[ui.insId] && last && last.role === 'user';
  if (ready && stuck && !insAuto[ui.insId] && insAutoDelays().length && navigator.onLine !== false) quiet(function () { return insStuckOpen(ui.insId); })(); // opened on a question the box never answered: look once, retry once
  var waiting = !busy && insAuto[ui.insId] && insAuto[ui.insId].wait;
  // A picked gem on an empty chat replaces the grid with that gem as selected, so the tap visibly does something.
  var pick = ready && !msgs.length ? gemById(conv ? conv.gem : ui.insGem) : null;
  var body = msgs.length || busy ? '<div class="ins">' + followCard() + msgs.map(function (m, i) { return insMsgHtml(m, i, msgs, busy, st && st.regen); }).join('') + (busy ? insStreamHtml(st) : waiting ? '<div class="stw"><div class="im a ld st thk"><div class="thh"><i class="spin"></i><span class="thel">Thinking</span></div></div></div>' : '') +
    ((stuck || insFail[ui.insId]) && !waiting ? '<div class="im err" data-a="insretry"><span>Not answered</span><span class="txtbtn">Retry</span></div>' : '') + insQHtml(ui.insId) + '</div>'
    : '<div class="ins empty">' + followCard() + (pick ? '<div class="gems gsel"><div class="gt on">' + ic(pick.icon) + '<b>' + esc(pick.name) + '</b><span class="gx" data-a="insgemx" role="button" aria-label="Clear gem">' + ic('i-x') + '</span></div></div>'
      : '') + insLinks(true) + '<div class="chips">' + INS_CHIPS.map(function (t, i) { return '<span class="chip ic2" data-a="inschip:' + i + '">' + esc(t) + '</span>'; }).join('') + '</div></div>';
  insImgSync();
  var has = insCanSend(), mdl = insModel(conv), gem = ready ? gemById(conv ? conv.gem : ui.insGem) : null;
  // Native shows voice mode AND Send side by side (Send last): typing does not re-render, so the Send state is toggled live by the input listener.
  // Full-height composer: the same draft field (data-d=ins_msg), so nothing typed is lost either way.
  if (ui.insExp) return phone('p2 insp', '<div class="insxw"><div class="insxh"><span class="insib" data-a="inscollapse" role="button" aria-label="Collapse">' + ic('i-collapse') + '</span>' +
    '<span class="insib ph" data-a="inspick" role="button" aria-label="Add photo">' + ic('i-photo') + '</span><span class="insgo' + (has ? '' : ' dis') + '" data-a="inssend" role="button" aria-label="Send">' + ic('i-send') + '</span></div>' + insDraftThumbs() +
    '<textarea class="insxt" data-d="ins_msg" placeholder="Ask" aria-label="Ask">' + esc(val('ins_msg')) + '</textarea></div>', { band: false });
  var menu = ui.insMenu ? '<div class="insmenu">' + INS_MODELS.map(function (x) { return '<span class="' + (x[0] === mdl ? 'on' : '') + '" data-a="insmodel:' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>' : '';
  // Reached by go() (an upset's From / Talk about it), not the tab: a Back pill pinned to the top, since the header scrolls away and
  return phone('p2 insp', '<header class="hd"><div><h2>' + esc(gem && !pick ? gem.name : 'Chat') + '</h2></div><span class="mdl" data-a="insmenu" role="button" aria-label="Model">' + insName(mdl) + '</span><span class="insib" data-a="insto:views" role="button" aria-label="Views">' + ic('i-views') + '</span><span class="insib" data-a="insto:gems" role="button" aria-label="Gems">' + ic('grip') + '</span><span class="insib" data-a="go:inslist" role="button" aria-label="Chats">' + ic('i-hist') + '</span><span class="insib" data-a="insnew" role="button" aria-label="New chat">' + ic('plus') + '</span></header>' + menu + insRedoHtml() + body +
    // A feedback note gets the whole screen above the keyboard: the Ask bar and the tab bar stacked over it hid its Send (2026-11-25).
    clipsHtml() + ('<div class="insbar">' + insDraftThumbs() + '<div class="insta"><textarea data-d="ins_msg" rows="1" placeholder="Ask" aria-label="Ask">' + esc(val('ins_msg')) + '</textarea><span class="insxb" data-a="insexpand" role="button" aria-label="Expand">' + ic('i-expand') + '</span></div><span class="insph-b" data-a="inspick" role="button" aria-label="Add photo">' + ic('i-photo') + '</span>' + insTextsBtn(busy) + (St.hasNative ? micBtn('ins_msg', 'inssend') : '') +
    (busy ? '<span class="insgo" data-a="insstop" role="button" aria-label="Stop"><svg class="ic" viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="2" style="fill:#0a0a0a;stroke:none"/></svg></span><span class="insgo' + (has ? '' : ' dis') + '" data-a="inssend" role="button" aria-label="Send">' + ic('i-send') + '</span>'
      : (St.hasNative ? '<span class="insgo vm" data-a="vmopen" role="button" aria-label="Voice mode">' + ic('wave') + '</span>' : '') + '<span class="insgo' + (has ? '' : ' dis') + '" data-a="inssend" role="button" aria-label="Send">' + ic('i-send') + '</span>') + '</div>'));
};
// "Read texts": idle it is a toggle for the next question; while an answer runs a tap refreshes the texts and tells the running model.
function insTextsBtn(busy) {
  if (busy && insTextsBusy[ui.insId]) return '<span class="insph-b txb busy" data-a="instexts" role="progressbar" aria-label="Read texts" title="Read texts"><span class="spin"></span></span>';
  return '<span class="insph-b txb' + (!busy && ui.insTexts ? ' on' : '') + '" data-a="instexts" role="button" aria-label="Read texts" title="Read texts">' + ic('msg') + '</span>';
}
// Pinned chats under their own label, then Today / Yesterday / Earlier by the last message.
function insGroups(rows) {
  var t = today(), y = C.addDays(t, -1), g = { Pinned: [], Today: [], Yesterday: [], Earlier: [] };
  rows.forEach(function (c) { var d = C.localDay(Date.parse(c.updated_at), tz()); g[c.pinned ? 'Pinned' : d === t ? 'Today' : d === y ? 'Yesterday' : 'Earlier'].push(c); });
  return ['Pinned', 'Today', 'Yesterday', 'Earlier'].filter(function (k) { return g[k].length; }).map(function (k) { return [k, g[k]]; });
}
function insRowHtml(c) {
  if (ui.insRen === c.id) return '<div class="row"><input class="inp fill" data-d="ins_ren" value="' + esc(val('ins_ren', c.title)) + '" aria-label="Rename"><span class="txtbtn" data-a="inssaveren:' + c.id + '">Save</span></div>';
  return '<div class="row insrow"><span class="grow" data-a="insopen:' + c.id + '">' + esc(c.title) + (c.snippet ? '<small>' + esc(c.snippet) + '</small>' : '') + '</span><span class="txtbtn" data-a="inspin:' + c.id + '">' + (c.pinned ? 'Unpin' : 'Pin') + '</span><span class="txtbtn" data-a="insren:' + c.id + '">Rename</span><span class="txtbtn" data-a="insdel:' + c.id + '">Delete</span></div>';
}
SCREEN.inslist = function () {
  var ready = insBoot();
  if (ready && ui.insListFor !== 1 && navigator.onLine !== false) { ui.insListFor = 1; reread(St.ins.convs().length, function () { return St.ins.refreshList().then(render); }); }
  var all = ready ? St.ins.convs() : [], q = (ui.d.ins_q || '').trim(), list = all;
  if (q) { // the box searches content too; until its answer arrives the titles filter at once
    var hit = ui.insHits && ui.insHits.q === q ? ui.insHits.rows : null;
    list = hit || all.filter(function (c) { return c.title.toLowerCase().indexOf(q.toLowerCase()) >= 0; });
  }
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Chats</h2></div></header>' + insRedoHtml() +
    '<div class="list"><div class="row"><span class="grow" data-a="therlist">Therapist</span></div></div>' +
    '<input class="inp" data-d="ins_q" value="' + esc(val('ins_q')) + '" placeholder="Search" aria-label="Search">' +
    (list.length ? insGroups(list).map(function (g) { return '<section><h3 class="insgh">' + g[0] + '</h3><div class="list">' + g[1].map(insRowHtml).join('') + '</div></section>'; }).join('') : '<p class="empty">None</p>'));
};
// ---- Esme's therapist's chats: read-only. The box keeps them apart from his own (/insights/therapist/*); this screen only reads. ----
// Paints the cached copy at once and refreshes once per opening; with nothing cached yet a spinner stands in.
SCREEN.therlist = function () {
  var ready = insBoot();
  if (ready && ui.therListFor !== 1 && navigator.onLine !== false) { ui.therListFor = 1; reread(St.ins.therConvs().length, function () { return St.ins.therRefreshList().then(function () { ui.therListDone = true; render(); }); }); }
  var rows = ready ? St.ins.therConvs() : [], loading = !ready || (!rows.length && !ui.therListDone && navigator.onLine !== false);
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Therapist</h2></div></header>' +
    (rows.length ? '<section><div class="list">' + rows.map(function (c) { return '<div class="row insrow"><span class="grow" data-a="therpen:' + c.id + '">' + esc(c.title) + '<small>' + esc(fmtWhen(Date.parse(c.updated_at))) + '</small></span></div>'; }).join('') + '</div></section>'
      : loading ? '<div class="im a ld"><i class="spin"></i></div>' : '<p class="empty">None</p>'));
};
SCREEN.therthread = function () {
  var ready = insBoot(), id = ui.therId, c = ready ? St.ins.therLocal(id) : null;
  if (ready && ui.therFor !== id && navigator.onLine !== false) { ui.therFor = id; reread(c, function () { return St.ins.therRefreshOne(id).then(render); }); }
  var row = ready && St.ins.therConvs().find(function (x) { return x.id === id; });
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Therapist</h2></div></header>' +
    '<p class="simt">' + esc(c ? c.title : row ? row.title : '') + '</p>' +
    (c ? '<div class="ins">' + c.messages.map(function (m, i) {
      return m.role === 'user' ? '<div class="im u"><small class="thwho">Therapist</small><div class="tx">' + esc(m.text) + '</div></div>'
        : '<div class="aiw"><div class="im a">' + insBody(m.text, -300 - i, 0, null, false) + '</div></div>';
    }).join('') + (c.busy ? '<div class="im a ld"><i class="spin"></i></div>' : '') + '</div>' : '<div class="im a ld"><i class="spin"></i></div>'));
};
// ---- Insights voice mode (Oliver-only): a Gemini-Live-style full screen drawn INSTEAD of the screen while ui.vm is set. His speech is
// recorded (shell silence event ends the turn, or a tap), kept as a clip until its words are placed (St.transcribe with meta, the same
// pipeline dictation uses), sent as an ordinary message in the open chat or gem, and the answer is spoken sentence by sentence while it
// streams in (box /insights/tts, Azure), ui blocks and markdown skipped. A tap on the glow interrupts the voice; when the answer ends the
// mic reopens by itself. ui.vm = {id, audio, turn, pos, q[], gen, playing, speaking, asking, busy, streamDone, mute, fail, shown, user, err}.
var VM_MIN = 24; // shortest chunk sent for speech: tiny ones sound choppy and cost a request each
var VM_SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
function vmProse(t) { return String(t).replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/, '').replace(/^\s*#{1,6}\s+/gm, '').replace(/[*_`>]/g, '').replace(/\n{2,}/g, '\n').trim(); }
function vmStopAudio(v) {
  v.gen++; v.q.forEach(function (it) { it.p.then(function (u) { if (u) URL.revokeObjectURL(u); }); }); v.q = [];
  v.audio.pause(); if (v.stop) v.stop(); v.speaking = false;
}
// New text of the answer arrived (or the whole answer, `final`): queue every finished sentence for speech.
function vmFeed(id, text, final) {
  var v = ui.vm; if (!v || v.id !== id || !v.asking || v.mute) return;
  var t = String(text).replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/, '');
  v.shown = t;
  if (v.pos > t.length) { vmStopAudio(v); v.pos = 0; } // the answer restarted
  for (;;) {
    var rest = t.slice(v.pos), re = /[.!?]+["'’)\]]*(?=\s)|\n+/g, m, end = -1;
    while ((m = re.exec(rest))) { if (m.index + m[0].length >= VM_MIN) { end = m.index + m[0].length; break; } }
    if (end < 0) { if (final && rest.trim()) end = rest.length; else break; }
    var chunk = rest.slice(0, end); v.pos += end;
    if (chunk.trim()) vmEnqueue(v, chunk);
  }
  render();
}
function vmEnqueue(v, chunk) {
  v.q.push({ p: St.ins.tts(chunk).then(function (b) { return b ? URL.createObjectURL(b) : null; }, function (e) { console.error('cycle voice speech failed:', e); St.logErr('vm tts', e); v.err = true; if (ui.vm === v) render(); return null; }) });
  vmPump(v);
}
async function vmPump(v) {
  if (v.playing) return;
  v.playing = true;
  try {
    while (ui.vm === v && v.q.length) {
      var it = v.q[0], gen = v.gen, url = await it.p;
      if (ui.vm !== v || v.gen !== gen) { if (url) URL.revokeObjectURL(url); continue; }
      v.q.shift();
      if (!url) continue;
      v.speaking = true; render();
      await new Promise(function (res) {
        var a = v.audio; v.stop = res; a.onended = res; a.onerror = function () { v.err = true; res(); };
        a.src = url; a.play().catch(function (e) { console.error('cycle voice play failed:', e); St.logErr('vm play', e); v.err = true; res(); });
      });
      URL.revokeObjectURL(url);
      if (v.gen === gen) v.speaking = false;
    }
  } finally { v.playing = false; if (ui.vm === v && v.q.length) vmPump(v); else vmAfter(v); }
}
// Nothing left to say and the answer is complete: reopen the mic (hands-free).
function vmAfter(v) {
  if (ui.vm !== v) return;
  if (v.streamDone && !v.q.length && !v.playing) { v.speaking = false; render(); if (!v.fail) guard(vmListen)(); }
}
async function vmListen() {
  var v = ui.vm;
  if (!v || !St.hasNative || v.busy || v.asking || v.playing || ui.rec || ui.busy || insBusy[v.id]) return;
  v.fail = null; ui.rec = { field: 'vm', key: draftKey(), t0: Date.now() }; render();
  try { await St.native.speechStart(); } catch (e) { ui.rec = null; render(); throw e; }
}
// A turn ends (shell silence, or a tap on the glow): stop, keep + transcribe the clip (the spinner shows meanwhile), send what he said.
async function vmEndTurn() {
  var v = ui.vm;
  if (!v || !(ui.rec && ui.rec.field === 'vm')) return;
  var meta = { field: 'ins_msg', key: draftKey(), dur: ui.rec.t0 ? Math.round((Date.now() - ui.rec.t0) / 1000) : null }, text, turn = ui.turn = {};
  ui.rec = null; v.busy = true; ui.busy = 'vm'; render();
  try { text = (await St.transcribe(meta)).trim(); } catch (e) { v.fail = 'clip'; await clipFailed(meta); throw e; } finally { ui.busy = null; v.busy = false; render(); }
  if (meta.dup) { render(); return; }
  if (turn.cut && text) { await lateWords(meta.key, 'ins_msg', text, meta.id); return; }
  if (ui.vm !== v) { if (text) return lateWords(meta.key, 'ins_msg', text, meta.id); if (meta.id) { try { await St.persistNow(); await St.clipDone(meta.id); } finally { St.clipRelease(meta.id); } } return; } // closed meanwhile: his words wait in the draft
  if (!text) { v.fail = 'clip'; await refreshClips(); throw new Error('No words heard'); }
  return vmSend(v, text, meta.id);
}
// Sends `text` as a message in the open chat. The clip is dropped only once the question is saved in the chat (insAsk's `saved`).
async function vmSend(v, text, clipId) {
  var saved = false;
  v.user = text; v.shown = ''; v.pos = 0; v.err = false; v.mute = false; v.streamDone = false; v.asking = true; v.fail = null; vmStopAudio(v); render();
  try {
    await insAsk(text, false, false, { vm: true, saved: function () { saved = true; return clipId ? St.clipDone(clipId) : null; } });
  } finally {
    if (clipId) St.clipRelease(clipId);
    v.asking = false; v.streamDone = true;
    if (ui.vm === v) { v.fail = !saved ? 'clip' : insFail[v.id] ? 'ask' : null; if (!saved) await refreshClips(); render(); vmAfter(v); }
  }
}
// Retry after a failure: 'clip' re-uploads the kept clip, 'ask' re-asks the saved question.
async function vmRetry() {
  var v = ui.vm; if (!v || !v.fail) return;
  if (v.fail === 'ask') { v.fail = null; v.asking = true; v.streamDone = false; v.shown = ''; v.pos = 0; v.mute = false; vmStopAudio(v); render(); try { await ACT.insretry(); } finally { v.asking = false; v.streamDone = true; if (ui.vm === v) { v.fail = insFail[v.id] ? 'ask' : null; render(); vmAfter(v); } } return; }
  var clips = await St.strandedClips(), c = clips.filter(function (x) { return x.field === 'ins_msg' && x.key === draftKey() && !x.placed; })[0];
  if (!c) { v.fail = null; render(); return vmListen(); }
  v.fail = null; v.busy = true; ui.busy = 'vm'; render();
  var text;
  try { text = (await St.uploadClip(c)).text.trim(); } catch (e) { v.fail = 'clip'; throw e; } finally { ui.busy = null; v.busy = false; render(); }
  if (!text) { v.fail = 'clip'; render(); throw new Error('No words heard'); } // the clip stays kept with Retry, as everywhere else
  return vmSend(v, text, c.id);
}
function vmInterrupt(v) {
  v.mute = true; vmStopAudio(v); render();
  if (v.streamDone) guard(vmListen)();
}
// Leave voice mode. A turn still being recorded becomes an ordinary dictated draft in the Ask box (never sent).
async function vmClose() {
  var v = ui.vm; if (!v) return;
  vmStopAudio(v); ui.vm = null;
  var rec = ui.rec && ui.rec.field === 'vm';
  if (rec) { ui.rec.field = 'ins_msg'; ui.rec.orig = ''; } // finishRec below ends it in this same tick
  render();
  if (rec) await finishRec(false);
}
function vmScreen() {
  var v = ui.vm, listening = ui.rec && ui.rec.field === 'vm', think = !v.fail && !v.speaking && !listening && (v.busy || v.asking);
  var st = v.speaking ? 'speaking' : think ? 'thinking' : listening ? 'listening' : 'idle';
  var reply = vmProse(v.shown);
  var body = (v.user ? '<p class="vmu">' + esc(v.user) + '</p>' : '') + '<p class="tkrep">' + esc(reply) + '</p>' + (v.err ? '<p class="vmu">Couldn’t speak</p>' : '') + (listening ? talkLive('vm') : '');
  var x = '<span class="tkb" data-a="vmx" role="button" aria-label="End"><svg class="ic"><path d="M6 6l12 12M18 6L6 18"/></svg></span>';
  var bar = v.fail ? '<div class="tkact"><span class="save" data-a="vmretry">Retry</span>' + x + '</div>'
    : '<div class="tkrow">' + (think ? '<span class="tkb tkmic busy" role="progressbar" aria-label="Thinking"><span class="spin"></span></span>' : '<span class="tksp"></span>') +
      '<span class="tkglow" data-a="vmglow" data-state="' + st + '" role="button" aria-label="Talk"></span>' + x + '</div>';
  return phone('p2 tk', body, { band: false, tab: false, pin: '<div class="tkbar">' + (listening ? meterHtml() : '') + bar + '</div>' });
}
// The words of the turn being spoken, at the end of the screen so the newest stay in view (livePaint).
function talkLive(field) { return '<p class="vmu live" data-live="' + field + '"' + (ui.rec.live ? '' : ' hidden') + '>' + esc(ui.rec.live || '') + '</p>'; }
// ---- Insights Batch A: gems (preset chats), what the box has learned, and technique experiments. All Oliver-only like the chat
// (insBoot throws for anyone else). Every edit changes the cached list first; the box call follows through insTry with a Retry. ----
var GEM_ICONS = ['i-fight', 'i-moon', 'msg', 'hg', 'bolt', 'pin', 'cupid', 'tlk', 'tck', 'pen', 'mic', 'cog', 'us', 'i-hist'];
var TECH_STATUS = [['untried', 'Untried'], ['trying', 'Trying'], ['works', 'Works'], ['mixed', 'Mixed'], ['doesnt', 'Doesn’t work']];
var TECH_TAGS = ['mid-fight', 'after-fight', 'money', 'scheduled-talk', 'requests', 'taking-space', 'rumination', 'general'];
var TRIAL_STATUS = { try: 'trying', works: 'works', doesnt: 'doesnt', mixed: 'mixed', reset: 'untried' };
var INS_X = { therapy: '/insights/therapy', views: '/insights/views', gems: '/insights/gems', techniques: '/insights/techniques', rules: '/insights/rules', lessons: '/insights/lessons', changelog: '/insights/changelog', text: '/insights/rita', chips: '/insights/chips', chiphist: '/insights/chips/history', followup: '/insights/followup' };
// Paints the cached copy at once and re-reads the box once per opening of a page (insto clears the flags).
function insX(keys) {
  ui.insXFor = ui.insXFor || {};
  keys.forEach(function (k) {
    if (ui.insXFor[k] || navigator.onLine === false) return;
    ui.insXFor[k] = 1;
    reread(St.ins.x(k), function () { return St.ins.loadX(k, INS_X[k]).then(function () { render(); }); });
  });
}
function xs(k) { return St.ins.x(k) || []; }
function insDay(iso) { var d = C.localDay(Date.parse(iso), tz()); return dayName(d) + ' ' + (+d.slice(8)) + ' ' + MON[+d.slice(5, 7) - 1]; }
function gemById(id) { return xs('gems').filter(function (g) { return g.id === id; })[0] || null; }
function gemTile(g, ed) { return '<div class="gt" data-gem="' + g.id + '" data-a="insgem:' + g.id + '">' + (ed ? '<span class="gpen" data-a="gemedit:' + g.id + '" role="button" aria-label="Edit">' + ic('pen') + '</span>' : '') + ic(g.icon) + '<b>' + esc(g.name) + '</b></div>'; }
function insLinks(lead) { return '<div class="insmenu">' + (lead ? '<span class="hotb" data-a="insto:hot" role="button" aria-label="Hot">' + ic('i-flame') + '</span>' : '') + '<span data-a="insto:therapy">Therapy</span><span data-a="insto:evals">Evals</span><span data-a="insto:sims">Sim</span><span data-a="insto:myrules">Rules</span><span data-a="insto:chips">Chips</span><span class="' + (ui.insLinksOpen ? 'on' : '') + '" data-a="inslinks">More</span></div>' +
  (ui.insLinksOpen ? '<div class="insmenu"><span data-a="insto:reflect">Reflect</span><span data-a="insto:learned">Learned</span><span data-a="insto:techs">Techniques</span></div>' : ''); }
function followCard() {
  var f = St.ins.x('followup'); if (!f || ui.insFuHide === f.id) return '';
  var t = xs('techniques').filter(function (x) { return x.id === f.id; })[0];
  return '<div class="tfu"><span class="ful">Trying' + (Date.parse(f.since) ? ' · since ' + insDay(f.since) : '') + '</span><b>' + esc(f.name) + '</b>' + (t && t.how ? '<span class="fuh">' + esc(t.how) + '</span>' : '') +
    '<div class="fub"><span class="txtbtn" data-a="insfu:works">Worked</span><span class="txtbtn" data-a="insfu:mixed">Mixed</span><span class="txtbtn" data-a="insfu:doesnt">Didn’t</span></div></div>';
}
SCREEN.gems = function () {
  var ready = insBoot(); if (ready) insX(['gems']);
  var gs = ready ? xs('gems') : [];
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Gems</h2></div><span class="insib" data-a="gemedit:new" role="button" aria-label="New gem">' + ic('plus') + '</span></header>' + insRedoHtml() + insLinks() +
    '<div class="gems ed">' + gs.map(function (g) { return gemTile(g, true); }).join('') + '</div>');
};
// Hot: private photo gallery. Navigation renders at once; each photo fills in from the box as it arrives (blobs cached in the store).
var HOT = { names: null, listErr: false, loading: false, url: {}, err: {}, busy: {} };
function hotLoad() {
  if (navigator.onLine === false && !HOT.names) { HOT.listErr = true; return; }
  if (!HOT.names && !HOT.loading && !HOT.listErr) {
    HOT.loading = true;
    St.ins.hot().then(function (n) { HOT.names = n; }, function (e) { console.error('hot list failed:', e); HOT.listErr = true; }).then(function () { HOT.loading = false; render(); });
  }
  (HOT.names || []).forEach(function (n) {
    if (HOT.url[n] || HOT.busy[n] || HOT.err[n]) return;
    HOT.busy[n] = true;
    St.ins.hotImage(n).then(function (u) { HOT.url[n] = u; }, function (e) { console.error('hot photo failed:', e); HOT.err[n] = true; }).then(function () { delete HOT.busy[n]; if (ui.route === 'hot') render(); });
  });
}
SCREEN.hot = function () {
  var ready = insBoot(); if (ready) hotLoad();
  var body = !ready || (!HOT.names && !HOT.listErr) ? '<div class="im a ld"><i class="spin"></i></div>'
    : HOT.listErr ? '<div class="im err" data-a="hotretry" role="button"><span>Couldn\u2019t load</span><span class="txtbtn">Retry</span></div>'
    : '<div class="hotg">' + HOT.names.map(function (n) {
      return HOT.url[n] ? '<img class="hotp" alt="" src="' + HOT.url[n] + '" data-a="hotview:' + n + '">'
        : HOT.err[n] ? '<div class="hotp hotph err" data-a="hotretry:' + n + '" role="button"><span>Couldn\u2019t load</span><span class="txtbtn">Retry</span></div>'
        : '<div class="hotp hotph"><i class="spin"></i></div>';
    }).join('') + '</div>';
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Hot</h2></div></header>' + insRedoHtml() + body);
};
SCREEN.gemedit = function () {
  var ready = insBoot(); if (ready) insX(['gems']);
  var id = ui.gemEdit, g = id === 'new' ? { name: '', icon: GEM_ICONS[0], instructions: '', files: [], model: null, history: [] } : gemById(id);
  if (!g) return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Gem</h2></div></header>' + '<p class="empty">None</p>');
  var icon = ui.gemIcon || g.icon, mdl = ui.gemModel === undefined ? g.model : ui.gemModel;
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>' + (id === 'new' ? 'New gem' : 'Gem') + '</h2></div><span class="txtbtn" data-a="gemsave">Save</span></header>' + insRedoHtml() +
    '<input class="inp" data-d="gem_name" value="' + esc(val('gem_name', g.name)) + '" placeholder="Name" aria-label="Name">' +
    '<div class="gicons">' + GEM_ICONS.map(function (i) { return '<span class="' + (i === icon ? 'on' : '') + '" data-a="gemicon:' + i + '" role="button" aria-label="' + i + '">' + ic(i) + '</span>'; }).join('') + '</div>' +
    '<textarea class="inp" data-d="gem_ins" rows="8" placeholder="Instructions" aria-label="Instructions">' + esc(val('gem_ins', g.instructions)) + '</textarea>' +
    '<textarea class="inp" data-d="gem_files" rows="3" placeholder="Notes to read, one path per line" aria-label="Notes">' + esc(val('gem_files', (g.files || []).join('\n'))) + '</textarea>' +
    '<div class="insmenu"><span class="' + (mdl ? '' : 'on') + '" data-a="gemmodel:">Default</span>' + INS_MODELS.map(function (x) { return '<span class="' + (x[0] === mdl ? 'on' : '') + '" data-a="gemmodel:' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>' +
    (id === 'new' ? '' : '<span class="txtbtn" data-a="gemdel:' + id + '">Delete</span><h3 class="insgh">History</h3><div class="list">' + (g.history || []).slice().reverse().map(histRow).join('') + '</div>'));
};
// ---- Views: saved pages of dataset blocks. The blocks name datasets only, so every opening paints the CURRENT numbers. ----
function thBrief(id) { return xs('therapy').filter(function (b) { return b.id === id; })[0] || null; }
function viewById(id) { return xs('views').filter(function (v) { return v.id === id; })[0] || null; }
function viewTile(v) { return '<div class="gt" data-view="' + v.id + '" data-a="viewopen:' + v.id + '">' + ic('i-views') + '<b>' + esc(v.title) + '</b></div>'; }
SCREEN.views = function () {
  var ready = insBoot(); if (ready) insX(['views']);
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Views</h2></div></header>' + insRedoHtml() +
    (ready && St.ins.x('views') && !xs('views').length ? '<p class="empty">None</p>' : '<div class="gems">' + (ready ? xs('views').map(viewTile).join('') : '') + '</div>'));
};
SCREEN.viewpage = function () {
  var ready = insBoot(); if (ready) insX(['views']);
  var v = ready ? viewById(ui.viewId) : null;
  if (!v) return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>View</h2></div></header>' + insRedoHtml() + (ready && St.ins.x('views') ? '<p class="empty">None</p>' : '<div class="im a ld"><i class="spin"></i></div>'));
  var ed = !!ui.viewEdit, n = v.blocks.length;
  var blocks = v.blocks.map(function (b, i) {
    var inner = insBody('```ui\n' + JSON.stringify(b) + '\n```', 'v' + i, 0, null, false);
    return '<div class="vblk" data-vb="' + i + '"><div class="im a hasbk">' + inner + '</div>' + (ed ? '<div class="ia"><span class="txtbtn' + (i ? '' : ' dis') + '" data-a="viewmove:' + i + ':-1">Up</span><span class="txtbtn' + (i < n - 1 ? '' : ' dis') + '" data-a="viewmove:' + i + ':1">Down</span><span class="txtbtn" data-a="viewblkdel:' + i + '">Delete</span></div>' : '') + '</div>';
  }).join('');
  var title = ui.viewRename ? '<input class="inp fill" data-d="view_name" value="' + esc(val('view_name', v.title)) + '" aria-label="Name"><span class="txtbtn" data-a="viewrenamesave">Save</span>' : '<h2>' + esc(v.title) + '</h2>';
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + title + '</div><span class="txtbtn" data-a="viewedit">' + (ed ? 'Done' : 'Edit') + '</span></header>' + insRedoHtml() +
    (ui.insDsFail ? '<div class="im err" data-a="viewretry"><span>Couldn’t refresh numbers</span><span class="txtbtn">Retry</span></div>' : '') +
    '<div class="vwb">' + blocks + '</div>' +
    (ed ? '<div class="ia"><span class="txtbtn" data-a="viewrename">Rename</span><span class="txtbtn" data-a="viewdel:' + v.id + '">Delete view</span></div>' : '') +
    '<h3 class="insgh">History</h3><div class="list">' + (v.history || []).slice().reverse().map(histRow).join('') + '</div>');
};
// One optimistic edit of a view: the cached copy changes first, the box call follows through insTry (Retry on failure).
function viewPatch(id, b, fail) {
  return St.ins.setX('views', xs('views').map(function (v) { return v.id === id ? Object.assign({}, v, b) : v; })).then(function () {
    render();
    return insTry(fail, function () { return St.ins.call('PATCH', '/insights/views/' + id, b).then(function (r) { return St.ins.setX('views', xs('views').map(function (v) { return v.id === id ? r.view : v; })).then(render); }); });
  });
}
function histRow(h) { return '<div class="row hist"><span class="grow">' + insDay(h.at) + ' &middot; ' + esc(h.what) + (h.changes ? '<small>' + Object.keys(h.changes).map(esc).join(', ') + '</small>' : '') + '</span></div>'; }
// ---- Therapy brief: Oliver's agenda for each Therapy session (box: server/therapy.mjs, Oliver-only like all of Insights). One screen at every
// width: B (phone, newest brief only) below 760px, G (a centred column of one collapsible block per date) above it, the difference is CSS.
// Every edit changes the cached brief first (thApply mirrors applyOp on the box), renders, then PATCHes through insTry (Retry on failure). ----
var TH_SECS = [['raise', 'To raise'], ['rita', 'For Rita'], ['vent', 'Vents'], ['since', 'Since last session'], ['last', 'Last session']];
var thPending = 0; // PATCHes in flight: a response only replaces the cache once none are pending, or it would undo a newer optimistic edit
function thLive(b, s) { return b.items.filter(function (i) { return i.section === s && !i.deleted; }); }
// Ticked items leave the list; "Show N discussed" brings a section's back, struck through.
function thShown(id, s) { return !!(ui.thShow && ui.thShow[id + '|' + s]); }
function thVisible(b, s) { return thLive(b, s).filter(function (i) { return !i.done || thShown(b.id, s); }); }
var thTst = null; // the Undo toast of the last tick
function thToastOff() { if (!thTst) return; clearTimeout(thTst.t); thTst.el.remove(); thTst = null; }
function thToast(id, item) {
  thToastOff();
  var el = document.createElement('div');
  el.className = 'ign-toast'; el.innerHTML = '<span>Discussed</span><b role="button">Undo</b>';
  el.querySelector('b').addEventListener('click', guard(function () { thToastOff(); return thPatch(id, { op: 'tick', item: item, done: false }); }));
  document.body.appendChild(el);
  thTst = { el: el, item: item, t: setTimeout(thToastOff, 5000) };
}
function thTime(iso) { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz() }); }
// Items stored before comments existed have no `comments` field; this is the one place the page reads it, so missing means empty.
function thComments(it) { return it.comments || []; }
// Mirrors applyOp in server/therapy.mjs on a deep copy of one brief.
function thApply(b, op) {
  var now = new Date().toISOString(), it = op.item ? b.items.filter(function (i) { return i.id === op.item; })[0] : null;
  if (op.op === 'tick') it.done = op.done;
  else if (op.op === 'edit') { if (op.title !== it.title || op.quote !== it.quote) { it.history.push({ at: now, kind: 'edit', from: { title: it.title, quote: it.quote } }); it.title = op.title; it.quote = op.quote; } }
  else if (op.op === 'delete') { it.history.push({ at: now, kind: 'delete', from: { title: it.title, quote: it.quote } }); it.deleted = true; }
  else if (op.op === 'add') b.items.push({ id: op.id, key: op.id, section: op.section, title: op.title, quote: '', at: now, chips: [], href: null, done: false, manual: true, deleted: false, history: [] });
  else if (op.op === 'move') {
    var same = b.items.filter(function (i) { return i.section === it.section && !i.deleted; }), to = same[same.indexOf(it) + op.dir];
    if (to) { var a = b.items.indexOf(it), c = b.items.indexOf(to); b.items[a] = to; b.items[c] = it; }
  }
  else if (op.op === 'note') b.notes.push({ id: op.id, text: op.text, at: now });
  else if (op.op === 'comment') it.comments = thComments(it).concat([{ id: op.id, text: op.text, at: now }]);
  else if (op.op === 'delcomment') it.comments = thComments(it).filter(function (c) { return c.id !== op.id; });
  else if (op.op === 'delnote') b.notes = b.notes.filter(function (n) { return n.id !== op.id; });
  else throw new Error('bad therapy op');
}
function thStore(bs) { bs.sort(function (a, b) { return a.id < b.id ? 1 : -1; }); return St.ins.setX('therapy', bs); }
function thPatch(id, op) {
  var bs = JSON.parse(JSON.stringify(xs('therapy'))); thApply(bs.filter(function (b) { return b.id === id; })[0], op);
  var saved = thStore(bs); render(); // the cache is set synchronously, so this paint already shows the edit
  thPending++;
  return saved.then(function () {
    return insTry('Couldn’t save', function () {
      // Reconcile to the box's copy only when no newer optimistic edit is still waiting (it would be undone for a moment otherwise).
      return St.ins.call('PATCH', '/insights/therapy/' + id, op).then(function (r) { if (thPending <= 1) return thStore(xs('therapy').filter(function (b) { return b.id !== id; }).concat([r.brief])).then(render); });
    });
  }).then(function () { thPending--; });
}
function thGen(id) {
  ui.thGen = true; render();
  return insTry('Couldn’t generate', function () {
    return St.ins.call('POST', '/insights/therapy/generate', id ? { id: id } : {}).then(function (r) { return thStore(xs('therapy').filter(function (b) { return b.id !== r.brief.id; }).concat([r.brief])); });
  }).then(function () { ui.thGen = false; render(); });
}
function thChip(c) {
  var cls = 'thc k-' + esc(c.kind); // k- prefix: bare tg/im/wa/gr/fd collide with global classes (.im is a chat bubble, .tg has its own layout)
  if (!c.href) return '<span class="' + cls + '">' + esc(c.label) + '</span>';
  if (c.href.charAt(0) === '#') return '<span class="' + cls + '" data-a="thlink:' + esc(c.href) + '" role="link">' + esc(c.label) + '</span>';
  return '<a class="' + cls + '" href="' + esc(c.href) + '" target="_blank" rel="noopener">' + esc(c.label) + '</a>';
}
// Replies he writes on a vent later, from a calmer state: the saved ones, then the box. Save shows only while the box has text (noteSaveSync).
function thCommentsHtml(b, it) {
  if (it.section !== 'vent') return '';
  var ref = b.id + '|' + it.id;
  return '<div class="thcms">' + thComments(it).map(function (c) { return '<div class="row insrow thcm"><span class="grow">' + esc(c.text) + '<small>' + insDay(c.at) + ' &middot; ' + thTime(c.at) + '</small></span><span class="insx" role="button" aria-label="Delete reply" data-a="thcmdel:' + ref + '|' + c.id + '">' + ic('i-x') + '</span></div>'; }).join('') +
    micTa('th_cm_' + it.id, 'nt', 'Reply', 'thcm:' + ref) + '<div class="save" data-a="thcm:' + ref + '"' + (val('th_cm_' + it.id).trim() ? '' : ' hidden') + '>Save</div></div>';
}
function thRow(b, it, secIdx, n) {
  var open = !!(ui.thOpen && ui.thOpen[it.id]), ed = ui.thEdit === it.id, ref = b.id + '|' + it.id, tickable = it.section === 'raise' || it.section === 'rita' || it.section === 'vent';
  var tk = tickable ? '<span class="thtk' + (it.done ? ' on' : '') + '" data-a="thtick:' + ref + '" role="checkbox" aria-checked="' + !!it.done + '" aria-label="Discussed">' + ic('tck') + '</span>' : '';
  var edits = it.history.filter(function (h) { return h.kind === 'edit'; });
  var body;
  if (ed) {
    body = '<input class="inp fill" data-d="th_title" value="' + esc(val('th_title', it.title)) + '" aria-label="Title"><textarea class="inp" data-d="th_quote" rows="4" aria-label="Text">' + esc(val('th_quote', it.quote)) + '</textarea>' +
      '<div class="thact"><span class="txtbtn" data-a="thsave:' + ref + '">Save</span><span class="txtbtn" data-a="thcancel">Cancel</span></div>';
  } else {
    body = (it.quote ? '<p class="thq">' + esc(it.quote) + '</p>' : '') + (it.chips.length ? '<div class="thcs">' + it.chips.map(thChip).join('') + '</div>' : '') +
      (edits.length ? '<p class="thwas">Was: ' + esc(edits[0].from.title) + '</p>' + edits.map(function (h) { return '<div class="row hist"><span class="grow">' + insDay(h.at) + ' &middot; Edited<small>' + esc(h.from.title) + '</small></span></div>'; }).join('') : '') +
      thCommentsHtml(b, it) +
      '<div class="thact"><span class="txtbtn" data-a="thedit:' + ref + '">Edit</span><span class="txtbtn" data-a="thdel:' + ref + '">Delete</span><span class="txtbtn' + (secIdx ? '' : ' dis') + '" data-a="thmove:' + ref + '|-1">Up</span><span class="txtbtn' + (secIdx < n - 1 ? '' : ' dis') + '" data-a="thmove:' + ref + '|1">Down</span></div>';
  }
  return '<div class="throw' + (it.done ? ' thdn' : '') + (open ? ' open' : '') + '" data-it="' + it.id + '"><div class="thhd">' + tk + '<div class="thti" data-a="thopen:' + it.id + '" role="button" aria-expanded="' + open + '"><b>' + esc(it.title) + '</b>' + (it.at ? '<small>' + insDay(it.at) + (thComments(it).length ? ' &middot; ' + thComments(it).length + (thComments(it).length === 1 ? ' reply' : ' replies') : '') + '</small>' : '') + '</div><span class="thch" data-a="thopen:' + it.id + '">' + ic('chev', 'sm') + '</span></div>' + (open ? '<div class="thbd">' + body + '</div>' : '') + '</div>';
}
function thBlock(b, cur) {
  var open = ui.thBlk && ui.thBlk[b.id] !== undefined ? ui.thBlk[b.id] : cur, raise = thLive(b, 'raise'), done = raise.filter(function (i) { return i.done; }).length;
  var secs = TH_SECS.map(function (s) {
    var all = thLive(b, s[0]), its = thVisible(b, s[0]), nd = all.filter(function (i) { return i.done; }).length;
    if (s[0] === 'rita' && !cur && !all.length) return ''; // the box keeps undiscussed Rita topics on the newest brief; older ones only show what was discussed
    var lk = s[0] === 'last' && b.last_link ? '<div class="thcs">' + thChip({ kind: 'gr', label: b.last_link.label, href: b.last_link.href }) + '</div>' : '';
    var fold = s[0] === 'vent', so = !fold || !!(ui.thVents && ui.thVents[b.id]); // Vents start closed on every brief
    var lab = fold ? '<p class="lab thfold' + (so ? ' open' : '') + '" data-a="thvents:' + b.id + '" role="button" aria-expanded="' + so + '"><span>' + s[1] + (all.length - nd ? ' &middot; ' + (all.length - nd) : '') + '</span><span class="thch">' + ic('chev', 'sm') + '</span></p>' : '<p class="lab">' + s[1] + '</p>';
    if (!so) return '<section class="thsec">' + lab + '</section>';
    return '<section class="thsec">' + lab + its.map(function (it, i) { return thRow(b, it, i, its.length); }).join('') + lk +
      (nd ? '<div class="thshow"><span class="lnk" data-a="thshow:' + b.id + '|' + s[0] + '" role="button">' + (thShown(b.id, s[0]) ? 'Hide discussed' : 'Show ' + nd + ' discussed') + '</span></div>' : '') +
      '<div class="thadd"><input class="inp fill" data-d="th_add_' + s[0] + '" value="' + esc(val('th_add_' + s[0])) + '" placeholder="Add item" aria-label="Add item"><span class="txtbtn" data-a="thadd:' + b.id + '|' + s[0] + '">Add</span></div></section>';
  }).join('');
  var notes = '<section class="thsec"><p class="lab">Notes</p>' + b.notes.map(function (n) { return '<div class="row insrow"><span class="grow">' + esc(n.text) + '<small>' + insDay(n.at) + '</small></span><span class="txtbtn" data-a="thnotedel:' + b.id + '|' + n.id + '">Delete</span></div>'; }).join('') +
    '' + micTa('th_note', 'nt', 'Add a note', 'thnote:' + b.id) + '<div class="save" data-a="thnote:' + b.id + '"' + (val('th_note').trim() ? '' : ' hidden') + '>Save note</div></section>';
  return '<div class="thblk' + (open ? ' open' : '') + (cur ? ' cur' : '') + '" data-brief="' + b.id + '"><div class="thsum" data-a="thblk:' + b.id + '" role="button" aria-expanded="' + open + '"><b>' + insDay(b.session.start) + ' &middot; ' + thTime(b.session.start) + '</b><small>' + done + ' of ' + raise.length + ' discussed</small></div>' +
    (open ? '<div class="thbody">' + secs + notes + '</div>' : '') + '</div>';
}
SCREEN.therapy = function () {
  var ready = insBoot(); if (ready) insX(['therapy']);
  var bs = ready ? xs('therapy') : [];
  if (ui.thFocus && thBrief(ui.thFocus)) { // from the chat's vent card: open the first vent still without a reply and bring it into view once painted
    var fb = ui.thFocus, fi = thLive(thBrief(fb), 'vent').filter(function (i) { return !thComments(i).length; })[0]; ui.thFocus = null;
    if (fi) { ui.thOpen = ui.thOpen || {}; ui.thOpen[fi.id] = true; ui.thVents = ui.thVents || {}; ui.thVents[fb] = true; if (fi.done) { ui.thShow = ui.thShow || {}; ui.thShow[fb + '|vent'] = true; } setTimeout(function () { var el = document.querySelector('[data-it="' + fi.id + '"]'); if (el) el.scrollIntoView({ block: 'center' }); }, 0); }
  }
  var b0 = bs[0], raise = b0 ? thLive(b0, 'raise') : [], done = raise.filter(function (i) { return i.done; }).length;
  var gen = '<span class="txtbtn thgen" data-a="thgen" role="button" aria-label="Regenerate">' + (ui.thGen ? '<i class="spin"></i>' : 'Regenerate') + '</span>';
  var prog = b0 ? '<div class="thprog"><div class="thbar"><i style="width:' + (raise.length ? Math.round(100 * done / raise.length) : 0) + '%"></i></div><span class="thpl">' + done + ' of ' + raise.length + ' discussed</span></div>' : '';
  var empty = ready && St.ins.x('therapy') && !bs.length ? '<p class="empty">None</p>' : (!ready || !St.ins.x('therapy') ? '<div class="im a ld"><i class="spin"></i></div>' : '');
  return phone('p2 insp thb', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Therapy brief</h2>' + (b0 ? '<p class="thdate">' + insDay(b0.session.start) + ' &middot; ' + thTime(b0.session.start) + '</p>' : '') + prog + '</div>' + gen + '</header>' + insRedoHtml() +
    '<div class="thlist">' + bs.map(function (b, i) { return thBlock(b, i === 0); }).join('') + empty + '</div>');
};
// ---- Learned: Rita's advice (read only), the rules the box learned, how they changed, and the raw lessons ----
function ruleRow(scope, r) {
  if (ui.ruleEdit === r.id) return '<div class="row"><input class="inp fill" data-d="rule_edit" value="' + esc(val('rule_edit', r.text)) + '" aria-label="Rule"><span class="txtbtn" data-a="rulesave:' + scope + '|' + r.id + '">Save</span></div>';
  return '<div class="row insrow"><span class="grow rt">' + esc(r.text) + '</span><span class="txtbtn" data-a="ruleedit:' + r.id + '">Edit</span><span class="txtbtn" data-a="ruledel:' + scope + '|' + r.id + '">Delete</span></div>';
}
function scopeName(s) { if (s === 'global') return 'Everywhere'; var g = gemById(s.slice(4)); return g ? g.name : 'Gem'; }
function opLine(o) { return (o.op === 'add' ? '+ ' : o.op === 'remove' ? '− ' : '~ ') + esc(o.after || o.before || ''); }
function logRow(c) {
  var undoable = c.kind !== 'rejected' && c.ops && c.ops.length && !c.reverted;
  return '<div class="lg' + (c.kind === 'rejected' ? ' rej' : '') + '"><div class="meta">' + insDay(c.at) + ' &middot; ' + esc(scopeName(c.scope)) + ' &middot; ' + esc(c.kind) + (c.reverted ? ' &middot; reverted' : '') + '</div>' +
    (c.reasoning ? '<p class="sm">' + esc(c.reasoning) + '</p>' : '') + (c.rejected ? '<p class="sm">' + esc(c.rejected) + '</p>' : '') +
    (c.ops || []).map(function (o) { return '<p class="op">' + opLine(o) + '</p>'; }).join('') + (undoable ? '<span class="txtbtn" data-a="logrev:' + c.id + '">Revert</span>' : '') + '</div>';
}
// Chips: generic lists, independent of any chat. "Good things about the relationship" is his live Me nudges in their own order, then the bullets of the
// guide chip of that label (merged here, no row of its own); then one row per other chip in the Situation guide's ## Chips section, in guide order
// ({label, body}: why line + bullets, served by the box).
var REM_LIST = 'Good things about the relationship';
function chipRem() { return ((S.priv && S.priv.nudges) || []).filter(function (n) { return live(n) && String(n.body || '').trim(); }); }
function isRem(c) { return c.label.trim().toLowerCase() === REM_LIST.toLowerCase(); }
function chipBullets(body) { return body.split('\n').filter(function (l) { return /^- /.test(l); }).map(function (l) { return l.slice(2).trimEnd(); }); }
// The "Nots" bullet always shows last in its list, wherever the guide has it (items added later go after it there).
function isNots(t) { return t.trim().toLowerCase() === 'nots'; }
function notsLast(html) { return html.replace(/(<li>\s*nots\s*<\/li>)((?:(?!<\/ul>)[\s\S])+)(?=<\/ul>)/gi, '$2$1'); }
function chipBulletHtml(bk, b) {
  if (ui.chipBulletEdit === bk) return '<div class="row"><input class="inp fill" data-d="chip_edit" value="' + esc(val('chip_edit', b)) + '" aria-label="Bullet"><span class="txtbtn" data-a="chipbsave:' + esc(bk) + '">Save</span></div>';
  return '<div class="row insrow"><span class="grow rt">' + esc(b) + '</span><span class="txtbtn" data-a="chipbedit:' + esc(bk) + '">Edit</span><span class="txtbtn" data-a="chipbdel:' + esc(bk) + '">Delete</span></div>';
}
function chipNewHtml(k) {
  return '<div class="row"><input class="inp fill" data-d="chipn:' + esc(k) + '" value="' + esc(val('chipn:' + k)) + '" placeholder="New" aria-label="New bullet"><span class="txtbtn" data-a="chipbadd:' + esc(k) + '">Add</span></div>';
}
// Edit view of Good things: his Me nudges (key "nudge||<id>", changed in the private store), then the guide chip's bullets, changed in the guide like
// any other chip. New goes to the guide chip, or becomes a Me nudge while the guide has no such chip.
function remEditHtml(c) {
  return chipRem().map(function (n) { return chipBulletHtml('nudge||' + n.id, n.body.trim().replace(/\s*\n\s*/g, ' ')); }).join('') +
    (c ? chipBlockHtml(encodeURIComponent(c.label.toLowerCase()), '', c, {}) : chipNewHtml('nudge|'));
}
// One Me nudge change from the Good things list. It is the same row the Me reminders show. The history stays in the private store: never the box's chip history.
function remChange(op, id, text) {
  var n = op === 'add' ? null : nudgeRow('me', id), before = n && n.body;
  S.priv.nudgeHist.unshift({ id: St.uuid(), at: nowIso(), sub: null, op: op, before: before, after: op === 'del' ? null : text });
  if (op === 'add') addMeNudge(text); else nPatch('me', id, op === 'del' ? { deleted_at: nowIso() } : { body: text });
  render();
}
// Edit view of one block (the chip itself, sid '', or one sub): a row per bullet, then the New row. A parent bullet that names a sub is the link to it: no Edit/Delete, it opens the sub's own block.
function chipBlockHtml(cid, sid, t, links) {
  var k = cid + '|' + sid;
  var rows = chipBullets(t.body).map(function (b, i) { return { b: b, i: i }; }); // i = place in the guide, which the box edits by
  return rows.filter(function (r) { return !isNots(r.b); }).concat(rows.filter(function (r) { return isNots(r.b); })).map(function (r) {
    var b = r.b, bk = k + '|' + r.i;
    var x = links[b.trim().toLowerCase()];
    if (x) { // the link to a sub: tapping it opens that sub's rows under it, as in the read view
      var sk = cid + '|' + encodeURIComponent(x.label.toLowerCase()), on = ui.chipSub === sk;
      return '<div class="subli"><span class="xlink" role="button" aria-expanded="' + on + '" data-a="chipsub:' + esc(sk) + '">' + esc(b) + (on ? ' \u2193' : ' \u2192') + '</span>' + (on ? '<div class="chipsub">' + chipBlockHtml(cid, encodeURIComponent(x.label.trim().toLowerCase()), x, {}) + '</div>' : '') + '</div>';
    }
    return chipBulletHtml(bk, b);
  }).join('') + chipNewHtml(k);
}
function chipEditHtml(cid, c) {
  var subs = {}; (c.subs || []).forEach(function (x) { subs[x.label.trim().toLowerCase()] = x; });
  return chipBlockHtml(cid, '', c, subs);
}
function chipHistHtml(row) {
  var l = xs('chiphist').filter(function (e) { return row.id === 'good' ? isRem({ label: e.chip }) : e.chip === row.name; });
  if (row.id === 'good') l = l.concat(S.priv.nudgeHist).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); });
  return '<div class="chipb">' + (l.length ? l.map(function (e) {
    return '<div class="lg"><div class="meta">' + insDay(e.at) + (e.sub ? ' &middot; ' + esc(e.sub) : '') + '</div>' + (e.before != null ? '<p class="op">\u2212 ' + esc(e.before) + '</p>' : '') + (e.after != null ? '<p class="op">+ ' + esc(e.after) + '</p>' : '') + '</div>';
  }).join('') : '<p class="empty">None</p>') + '</div>';
}
// One bullet change: the cached chips and history change first and the screen redraws, then the box is told; a 409 (the guide moved on) reloads the box's copy.
function chipChange(cid, sid, op, index, text) {
  var chips = St.ins.x('chips'), c = chips.filter(function (x) { return encodeURIComponent(x.label.toLowerCase()) === cid; })[0],
    sub = sid ? c.subs.filter(function (x) { return encodeURIComponent(x.label.trim().toLowerCase()) === sid; })[0] : null, t = sub || c,
    lines = t.body.split('\n'), at = lines.reduce(function (a, l, i) { if (/^- /.test(l)) a.push(i); return a; }, []),
    before = op === 'add' ? null : lines[at[index]].slice(2).trimEnd();
  if (op === 'add') lines.splice(at.length ? at[at.length - 1] + 1 : lines.length, 0, '- ' + text);
  else if (op === 'del') lines.splice(at[index], 1);
  else lines[at[index]] = '- ' + text;
  t.body = lines.join('\n');
  var body = { chip: c.label, sub: sub ? sub.label : null, op: op, index: op === 'add' ? undefined : index, text: op === 'del' ? undefined : text, before: before == null ? undefined : before };
  var hist = [{ id: 'tmp' + Date.now(), at: new Date().toISOString(), chip: c.label, sub: body.sub, op: op, before: before, after: op === 'del' ? null : text }].concat(xs('chiphist'));
  return St.ins.setX('chips', chips).then(function () { return St.ins.setX('chiphist', hist); }).then(function () {
    render();
    return insTry('Couldn’t save chip', function () {
      return St.ins.call('POST', '/insights/chips', body).then(function (r) { return St.ins.setX('chips', r.chips).then(function () { return St.ins.setX('chiphist', r.chiphist); }).then(render); }, function (e) {
        if (e.status !== 409) throw e;
        delete ui.insXFor.chips; delete ui.insXFor.chiphist; insX(['chips', 'chiphist']);
      });
    });
  });
}
function chipLists(all) {
  var rem = chipRem().map(function (n) { return n.body.trim(); }), out = [], good = all.filter(isRem)[0], ed = ui.chipEdit === 'good';
  all.forEach(function (c) {
    if (isRem(c)) c.body.split('\n').forEach(function (l) { if (/^\s*[-*]\s/.test(l)) rem.push(l.replace(/^\s*[-*]\s+/, '')); });
  });
  if (rem.length || good || ed) out.push({ id: 'good', name: REM_LIST, n: rem.length, edit: ed, html: ed ? remEditHtml(good) : '<ul class="remlist">' + rem.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>' });
  all.forEach(function (c) {
    if (isRem(c)) return;
    var id = encodeURIComponent(c.label.toLowerCase()), subs = {};
    if (ui.chipEdit === id) { out.push({ id: id, name: c.label, n: chipBullets(c.body).length, edit: true, html: chipEditHtml(id, c) }); return; }
    (c.subs || []).forEach(function (x) { subs[x.label.trim().toLowerCase()] = x; });
    // A bullet whose text equals a sub-chip's label opens that sub inline, under the bullet (instant, no network).
    var html = notsLast(C.mdToHtml(c.body)).replace(/<li>([^<]+)<\/li>/g, function (m, t) {
      var x = subs[t.trim().toLowerCase()]; if (!x) return m;
      var key = id + '|' + encodeURIComponent(x.label.toLowerCase()), on = ui.chipSub === key;
      return '<li class="subli"><span class="xlink" role="button" aria-expanded="' + on + '" data-a="chipsub:' + esc(key) + '">' + t + (on ? ' \u2193' : ' \u2192') + '</span>' + (on ? '<div class="chipsub">' + C.mdToHtml(x.body) + '</div>' : '') + '</li>';
    });
    out.push({ id: id, name: c.label, n: c.body.split('\n').filter(function (l) { return /^\s*(?:[-*]|\d+\.)\s/.test(l); }).length, html: html });
  });
  return out;
}
function chipRow(l) {
  var open = ui.chipOpen === l.id;
  return '<div class="chipr' + (open ? ' on' : '') + '"><div class="chiph" data-a="chipopen:' + esc(l.id) + '" role="button" aria-expanded="' + open + '"><b>' + esc(l.name) + '</b><small>' + l.n + '</small></div>' +
    (open ? '<div class="chipb">' + l.html + '<div class="chipf"><span class="txtbtn" data-a="chipedit:' + esc(l.id) + '">' + (l.edit ? 'Done' : 'Edit') + '</span><span class="txtbtn" data-a="chiphist:' + esc(l.id) + '">History</span></div></div>' + (ui.chipHist === l.id ? chipHistHtml(l) : '') : '') + '</div>';
}
SCREEN.chips = function () {
  var ready = insBoot(); if (ready) insX(['chips', 'chiphist']);
  var all = ready && St.ins.x('chips'), rows = chipLists(all || []);
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Chips</h2></div></header>' + insRedoHtml() +
    (!all ? '<div class="im a ld"><i class="spin"></i></div>' : rows.length ? '<div class="list">' + rows.map(chipRow).join('') + '</div>' : '<p class="empty">None</p>'));
};
SCREEN.learned = function () {
  var ready = insBoot(); if (ready) insX(['rules', 'changelog', 'lessons', 'text', 'gems']);
  var rules = (ready && St.ins.x('rules')) || {}, scopes = Object.keys(rules).filter(function (s) { return s === 'global' || rules[s].length; });
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Learned</h2></div></header>' + insRedoHtml() +
    '<h3 class="insgh" data-a="ritatog">Rita ' + (ui.ritaOpen ? '−' : '+') + '</h3>' + (ui.ritaOpen ? '<div class="rita">' + C.mdToHtml(St.ins.x('text') || '') + '</div>' : '') +
    scopes.map(function (s) {
      return '<section><h3 class="insgh">' + esc(scopeName(s)) + '</h3><div class="list">' + rules[s].map(function (r) { return ruleRow(s, r); }).join('') + (rules[s].length ? '' : '<p class="empty">None</p>') + '</div>' +
        (s === 'global' ? '<div class="row"><input class="inp fill" data-d="rule_new" value="' + esc(val('rule_new')) + '" placeholder="New rule" aria-label="New rule"><span class="txtbtn" data-a="ruleadd">Add</span></div>' : '') + '</section>';
    }).join('') +
    '<h3 class="insgh">Changes</h3>' + (xs('changelog').length ? xs('changelog').map(logRow).join('') : '<p class="empty">None</p>') +
    '<h3 class="insgh">Lessons</h3>' + (xs('lessons').length ? '<div class="list">' + xs('lessons').slice(0, 100).map(function (l) { return '<div class="row hist"><span class="grow">' + (l.polarity === '+' ? '+ ' : '− ') + esc(l.text) + '<small>' + insDay(l.at) + ' &middot; ' + esc(scopeName(l.scope)) + '</small></span></div>'; }).join('') + '</div>' : '<p class="empty">None</p>'));
};
// ---- Techniques ----
function statusName(s) { var m = TECH_STATUS.filter(function (x) { return x[0] === s; })[0]; return m ? m[1] : s; }
SCREEN.techs = function () {
  var ready = insBoot(); if (ready) insX(['techniques']);
  var fs = ui.techStatus, ft = ui.techTag, all = ready ? xs('techniques') : [];
  var list = all.filter(function (t) { return (!fs || t.status === fs) && (!ft || t.tags.indexOf(ft) >= 0); });
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Techniques</h2></div><span class="insib" data-a="techedit:new" role="button" aria-label="New technique">' + ic('plus') + '</span></header>' + insRedoHtml() +
    '<div class="insmenu techf"><span class="' + (fs ? '' : 'on') + '" data-a="techfs:">All</span>' + TECH_STATUS.map(function (x) { return '<span class="' + (fs === x[0] ? 'on' : '') + '" data-a="techfs:' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>' +
    '<div class="insmenu techf"><span class="' + (ft ? '' : 'on') + '" data-a="techft:">Any</span>' + TECH_TAGS.map(function (t) { return '<span class="' + (ft === t ? 'on' : '') + '" data-a="techft:' + t + '">' + t + '</span>'; }).join('') + '</div>' +
    (list.length ? '<div class="list techl">' + list.map(function (t) { return '<div class="row insrow" data-a="techopen:' + t.id + '"><span class="grow">' + esc(t.name) + '<small>' + esc(t.how) + '</small></span><span class="st st-' + t.status + '">' + statusName(t.status) + '</span></div>'; }).join('') + '</div>' : '<p class="empty">None</p>'));
};
SCREEN.techdetail = function () {
  var ready = insBoot(); if (ready) insX(['techniques']);
  var t = ready ? xs('techniques').filter(function (x) { return x.id === ui.techId; })[0] : null;
  if (!t) return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Technique</h2></div></header><p class="empty">None</p>');
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>' + esc(t.name) + '</h2></div><span class="txtbtn" data-a="techedit:' + t.id + '">Edit</span></header>' + insRedoHtml() +
    '<p>' + esc(t.how) + '</p><p class="meta">' + esc(t.source) + '</p><div class="insmenu">' + t.tags.map(function (g) { return '<span>' + esc(g) + '</span>'; }).join('') + '</div>' +
    '<p><span class="st st-' + t.status + '">' + statusName(t.status) + '</span></p>' +
    '<textarea class="inp" data-d="tech_note" rows="2" placeholder="Note" aria-label="Note">' + esc(val('tech_note')) + '</textarea>' +
    '<div class="insmenu"><span data-a="techtrial:try">Try</span><span data-a="techtrial:works">Worked</span><span data-a="techtrial:mixed">Mixed</span><span data-a="techtrial:doesnt">Didn’t work</span><span data-a="techtrial:reset">Reset</span></div>' +
    '<h3 class="insgh">Trials</h3>' + ((t.trials || []).length ? '<div class="list">' + t.trials.slice().reverse().map(function (r) { return '<div class="row hist"><span class="grow">' + insDay(r.at) + ' &middot; ' + esc(r.verdict) + (r.note ? '<small>' + esc(r.note) + '</small>' : '') + '</span></div>'; }).join('') + '</div>' : '<p class="empty">None</p>') +
    '<h3 class="insgh">History</h3><div class="list">' + (t.history || []).slice().reverse().map(histRow).join('') + '</div><span class="txtbtn" data-a="techdel:' + t.id + '">Delete</span>');
};
SCREEN.techedit = function () {
  var ready = insBoot(); if (ready) insX(['techniques']);
  var id = ui.techEdit, t = id === 'new' ? { name: '', how: '', source: '', tags: [] } : xs('techniques').filter(function (x) { return x.id === id; })[0];
  if (!t) return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Technique</h2></div></header><p class="empty">None</p>');
  var tags = ui.techTags || t.tags;
  return phone('p2 insp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>' + (id === 'new' ? 'New technique' : 'Edit') + '</h2></div><span class="txtbtn" data-a="techsave">Save</span></header>' + insRedoHtml() +
    '<input class="inp" data-d="tech_name" value="' + esc(val('tech_name', t.name)) + '" placeholder="Name" aria-label="Name">' +
    '<textarea class="inp" data-d="tech_how" rows="4" placeholder="How" aria-label="How">' + esc(val('tech_how', t.how)) + '</textarea>' +
    '<input class="inp" data-d="tech_src" value="' + esc(val('tech_src', t.source)) + '" placeholder="Source" aria-label="Source">' +
    '<div class="insmenu">' + TECH_TAGS.map(function (g) { return '<span class="' + (tags.indexOf(g) >= 0 ? 'on' : '') + '" data-a="techtag:' + g + '">' + g + '</span>'; }).join('') + '</div>');
};
// ---- Evals: scenarios Oliver curates for the Insights responder (box: server/insights-evals.mjs, Oliver-only). The cached list (St.ins.x('evals'))
// is the source of truth while typing: every keystroke edits the cached scenario in place, marks the changed keys in s._d, and a debounced
// flush (and blur) sends them. A failed send puts the keys back in _d and shows Retry, so typed text is never lost; a scenario created here
// carries _new until the box has accepted its POST (the client picks the id). The box's answer only updates history, never text. ----
var EV_STATUS = [['seed', 'Seed'], ['picked', 'Picked'], ['dropped', 'Dropped']];
var EV_CHIPS = ['Bad answer', 'Must include', 'Must avoid', 'Context', 'Notes'];
var evSt = {}; // id -> { timer, chain, fn }
function evList() { return xs('evals'); }
function evById(id) { return evList().filter(function (x) { return x.id === id; })[0] || null; }
function evDirty(s) { return s._new || (s._d && s._d.length); }
function evFit(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
// Server copy is the base; only the keys he changed locally (_d) are laid over it, so a context/field/history change made on the box
// (an import, another tab) shows up even when a local edit is pending. A pull in flight has no text yet and isn't on the box, so the
// context key counts as local while any item is busy. A scenario still unsent (_new), or being created right now, is local wholesale.
function evMerge(srv, loc) {
  if (!loc) return srv;
  if (loc._new) return loc;
  var keys = (loc._d || []).concat((evSt[loc.id] || {}).sent || []); // sent: keys in flight, which an older GET may not carry yet
  if (keys.indexOf('context') < 0 && evCtx(loc).some(function (c) { return (ui.evBusy || {})[c.id]; })) keys.push('context');
  keys.forEach(function (k) { srv[k] = loc[k]; });
  srv._d = (loc._d || []).slice();
  return srv;
}
// Reads the box list on every entry to the evals screens (a copy kept across an import or another device would go stale) and when the app
// comes back to the foreground; the cache paints meanwhile. evSeen is the route the last fetch was for: it resets whenever another screen shows.
var evSeen = null;
function evLoad() {
  ui.insXFor = ui.insXFor || {};
  if (evSeen !== ui.route) { evSeen = ui.route; delete ui.insXFor.evals; delete ui.insXFor.evderive; }
  if (ui.insXFor.evals || navigator.onLine === false) return;
  ui.insXFor.evals = 1;
  guard(function () {
    return St.ins.call('GET', '/insights/evals').then(function (r) {
      var local = {}; evList().forEach(function (x) { local[x.id] = x; });
      var out = r.scenarios.map(function (x) { return evMerge(x, local[x.id]); });
      evList().forEach(function (x) { if ((x._new || (evSt[x.id] || {}).sent) && !out.some(function (o) { return o.id === x.id; })) out.push(x); });
      return St.ins.setX('evals', out).then(function () { render(); out.forEach(function (x) { if (evDirty(x)) evFlush(x.id); }); });
    });
  })();
}
// His criteria for a good reply is the ONE field labelled Good answer; the box is on every scenario and counts as done like a rated candidate.
function evWritten(s) { return (s.fields || []).some(function (f) { return f.label === 'Good answer' && f.text.trim(); }); }
var EV_ANSWER = ['Good answer', 'Actual answer', 'Bad answer'];
var EV_CTX = { texts: 'Texts', ee: 'ee group', fight: 'Fight', turns: 'Earlier turns' };
function evIso(v) { return v ? new Date(v).toISOString() : ''; }
function evLocal(iso) { return iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''; }
function evCtx(s) { return s.context || (s.context = []); }
function evMark(s, key) { s._d = s._d || []; if (s._d.indexOf(key) < 0) s._d.push(key); }
function evSchedule(id, ms) { var st = evSt[id] = evSt[id] || {}; clearTimeout(st.timer); st.timer = setTimeout(function () { evFlush(id); }, ms); }
// k = "ev:<id>:title" | situation | message | source | "f.<fieldId>.label" | "f.<fieldId>.text"
function evTyped(k, v) {
  var p = k.split(':'), s = evById(p[1]); if (!s) return;
  var m = /^f\.(.+)\.(label|text)$/.exec(p[2]);
  var cm = /^c\.(.+)\.(text|from|to)$/.exec(p[2]);
  if (m) { var f = s.fields.filter(function (x) { return x.id === m[1]; })[0]; if (!f) return; f[m[2]] = v; if (m[2] === 'text') ui.evEdit = f.id; evMark(s, 'fields'); }
  else if (cm) { var c = evCtx(s).filter(function (x) { return x.id === cm[1]; })[0]; if (!c) return; c[cm[2]] = cm[2] === 'text' ? v : evIso(v); evMark(s, 'context'); }
  else if (/^(good|wrong)\./.test(p[2])) {
    var nt = s.notes = s.notes || { good: {}, wrong: {} }, kind = p[2].split('.')[0]; nt[kind] = nt[kind] || {};
    nt[kind][p[2].slice(kind.length + 1)] = v;
    evMark(s, 'notes');
  }
  else if (p[2] === 'tldr') { s.tldr = v; s.tldr_stale = false; evMark(s, 'tldr'); }
  else if (p[2] === 'at') { s.at = evIso(v); evMark(s, 'at'); }
  else { s[p[2]] = v; evMark(s, p[2]); }
  evSchedule(s.id, 600);
}
function evFlush(id) {
  var st = evSt[id] = evSt[id] || {}; clearTimeout(st.timer);
  st.fn = st.fn || function () { return evChain(id); };
  return insTry('Couldn’t save', st.fn);
}
function evFlushAll() { if (!St.ins.ready()) return; evList().forEach(function (s) { if (evDirty(s)) evFlush(s.id); }); }
// Sends run one after another per scenario. The catch only isolates this send from an earlier one that failed: that failure was already
// shown by its own insTry, and its keys are back in _d for this send to carry.
function evChain(id) { var st = evSt[id]; var p = (st.chain || Promise.resolve()).catch(function () {}).then(function () { return evSend(id); }); st.chain = p; return p; }
function evSend(id) {
  var s = evById(id); if (!s || !evDirty(s)) return Promise.resolve();
  var keys = s._d || [], isNew = !!s._new, body = {};
  if (isNew) body = { id: s.id, title: s.title, situation: s.situation, message: s.message, status: s.status, fields: s.fields, source: s.source, at: s.at || '', context: evCtxBody(s) };
  else keys.forEach(function (k) { body[k] = k === 'context' ? evCtxBody(s) : k === 'at' ? s.at || '' : s[k]; });
  s._d = []; s._new = false;
  var st = evSt[id] = evSt[id] || {}; st.sent = isNew ? ['title', 'situation', 'message', 'status', 'fields', 'source', 'at', 'context'] : keys; // in flight until the box answers
  return St.ins.setX('evals', evList()).then(function () {
    return St.ins.call(isNew ? 'POST' : 'PATCH', isNew ? '/insights/evals' : '/insights/evals/' + id, body);
  }).then(function (r) {
    var i = evList().findIndex(function (x) { return x.id === id; }); if (i < 0) return;
    evList()[i] = evMerge(r.scenario, evList()[i]); evSt[id].sent = null; // the saved copy is the base; edits typed while it was in flight stay on top
    return St.ins.setX('evals', evList()).then(render);
  }, function (e) {
    evSt[id].sent = null;
    var c = evById(id); if (c) { c._new = isNew; c._d = keys.concat((c._d || []).filter(function (k) { return keys.indexOf(k) < 0; })); St.ins.setX('evals', evList()); }
    throw e;
  });
}
// A pull in flight (ui.evBusy) has no text yet, so it is not sent; the client-only _file stays out of the body.
function evCtxBody(s) { return evCtx(s).filter(function (c) { return !(ui.evBusy || {})[c.id]; }).map(function (c) { return { id: c.id, kind: c.kind, label: c.label, from: c.from, to: c.to, text: c.text }; }); }
function evQuery(s, c) {
  if (c.kind === 'texts' || c.kind === 'ee') return { source: c.kind, from: c.from, to: c.to };
  if (c.kind === 'fight') return { source: 'fight', file: c._file };
  var m = /^chat (\S+)/.exec(s.source || ''); if (!m) throw new Error('No chat to pull turns from');
  return { source: 'turns', conv: m[1], message: s.message };
}
// Fills a context item from the box. The item shows its spinner at once; a failure leaves it empty with Retry and nothing typed is touched.
function evCtxRun(sid, cid) {
  return insTry('Couldn’t pull', function () {
    var s = evById(sid), c = s && evCtx(s).filter(function (x) { return x.id === cid; })[0]; if (!c) return Promise.resolve();
    ui.evBusy = ui.evBusy || {}; ui.evBusy[cid] = 1; render();
    return St.ins.call('POST', '/insights/evals/context', evQuery(s, c)).then(function (r) {
      delete ui.evBusy[cid]; c.text = r.text; evMark(s, 'context');
      if (r.at && !s.at) { s.at = r.at; evMark(s, 'at'); }
      render(); return evFlush(sid);
    }, function (e) { delete ui.evBusy[cid]; render(); throw e; });
  });
}
function evCtxAdd(kind, file, label) {
  var s = evById(ui.evId); if (!s) return;
  var to = s.at || new Date().toISOString(), win = kind === 'texts' || kind === 'ee';
  var c = { id: St.uuid(), kind: kind, label: kind === 'fight' ? label : EV_CTX[kind], from: win ? new Date(Date.parse(to) - 6 * 3600000).toISOString() : '', to: win ? to : '', text: '', _file: file };
  evCtx(s).push(c);
  return evCtxRun(s.id, c.id);
}
function evFeelOn() { return ui.evFeel != null ? ui.evFeel : localStorage.getItem('cycle.evfeel') === '1'; }
function evFeelTog(id) {
  var s = evById(id); if (!s) return;
  s.feel = !s.feel; s.feelBy = 'him'; evMark(s, 'feel'); render(); return evFlush(id);
}
function evStatus(id, status) {
  var s = evById(id); if (!s || s.status === status) return;
  s.status = status; evMark(s, 'status'); render(); return evFlush(id);
}
// ---- Best of 4: the box replays the advisor 4 ways (server/evals-curate.mjs); he taps the best one, or none, and says why. The cards carry no
// label of how each was made. A running job is polled so the spinner survives a reload. ----
var EV_LET = 'ABCD', evPollT = null;
function evRunning(s) { return !!(s.gen && s.gen.status === 'running'); }
function evPoll() {
  var d = ui.evDerive, busy = ui.evDeriving || (d && d.run && d.run.status === 'running') || evList().some(evRunning);
  if (!busy || evPollT || (ui.route !== 'evals' && ui.route !== 'evaldetail')) return;
  evPollT = setTimeout(function () { evPollT = null; ui.insXFor = ui.insXFor || {}; delete ui.insXFor.evals; delete ui.insXFor.evderive; render(); }, 2000);
}
function evDeriveLoad() {
  ui.insXFor = ui.insXFor || {};
  if (ui.insXFor.evderive || navigator.onLine === false) return;
  ui.insXFor.evderive = 1;
  guard(function () { return St.ins.call('GET', '/insights/evals/derive').then(function (r) { ui.evDerive = r; render(); }); })();
}
function evGen(id) {
  var s = evById(id); if (!s || evRunning(s)) return;
  s.gen = { status: 'running', done: 0, total: 4 }; render();
  return insTry('Couldn’t generate', function () {
    return St.ins.call('POST', '/insights/evals/' + id + '/generate', {}).then(function (r) {
      var l = evList(), i = l.findIndex(function (x) { return x.id === id; }); if (i >= 0) l[i] = evMerge(r.scenario, l[i]);
      return St.ins.setX('evals', l).then(render);
    }, function (e) { s.gen = null; render(); throw e; });
  });
}
// The tap shows its result at once (rating, tab label, status, reason box); the box answer only reconciles. Tapping the same rating again clears it.
function evRate(id, cid, r) {
  var s = evById(id); if (!s) return;
  var rt = s.ratings = s.ratings || {}, had = Object.keys(rt).length > 0;
  if (rt[cid] === r) delete rt[cid]; else rt[cid] = r;
  evMark(s, 'ratings');
  var has = Object.keys(rt).length > 0;
  if (has) s.status = 'picked'; else if (had && s.status === 'picked') s.status = 'seed';
  render();
  if (rt[cid] === 'bad') { var el = document.querySelector('[data-d="ev:' + id + ':wrong.' + cid + '"]'); if (el) el.focus(); }
  return evFlush(id);
}
// TL;DR: the box writes it lazily (one call when its inputs changed); his own edit stays.
function evTldr(id) {
  ui.evTl = ui.evTl || {}; if (ui.evTl[id]) return; ui.evTl[id] = 1;
  return insTry('Couldn’t write the TL;DR', function () {
    return St.ins.call('POST', '/insights/evals/' + id + '/tldr', {}).then(function (r) {
      var s = evById(id); if (!s) return;
      if ((s._d || []).indexOf('tldr') < 0) { s.tldr = r.scenario.tldr; s.tldr_stale = r.scenario.tldr_stale; }
      delete ui.evTl[id]; return St.ins.setX('evals', evList()).then(render);
    }, function (e) { ui.evTl[id] = 'failed'; render(); throw e; }); // stays set: no retry loop until the screen is reopened
  });
}
// The source chat up to the scenario's message, drawn by the Insights chat renderer (insMsgHtml); fetched once per open of the scenario. A chat-less scenario shows its stored Earlier turns the same way.
function evConvLoad(s) {
  ui.evConv = ui.evConv || {};
  if (ui.evConv[s.id] || navigator.onLine === false) return;
  ui.evConv[s.id] = { st: 'load' };
  guard(function () {
    return St.ins.call('GET', '/insights/evals/' + s.id + '/conversation').then(function (r) { ui.evConv[s.id] = { st: 'ok', messages: r.messages, index: r.index }; render(); }, function (e) { delete ui.evConv[s.id]; throw e; });
  })();
}
function evConvHtml(s) {
  if (!s.origin && !evCtx(s).some(function (c) { return c.kind === 'turns'; })) return '';
  evConvLoad(s);
  var c = (ui.evConv || {})[s.id], h = '<h3 class="insgh">Conversation' + (c && c.st === 'ok' && c.messages && c.messages.some(function (m) { return m.pick; }) ? '<small class="evpk"> with your pick</small>' : '') + '</h3>';
  if (!c || c.st !== 'ok') return h + '<div class="evconv" data-k="' + s.id + ':load"><div class="im a ld"><i class="spin"></i></div></div>';
  if (!c.messages) return '';
  var ms = c.messages;
  return h + '<div class="evconv ins" data-k="' + s.id + ':ok">' + ms.map(function (m, i) {
    return '<div class="evcm' + (i === c.index ? ' evat' : '') + (m.pick ? ' evpkd' : '') + '">' + insMsgHtml(m, i, ms, false, false) + '</div>';
  }).join('') + '</div>';
}
function evTldrBlock(s) {
  if (s.tldr_stale && !(s._d || []).some(function (k) { return k === 'tldr'; })) setTimeout(function () { evTldr(s.id); }, 0);
  return '<p class="evl">TL;DR</p>' + (s.tldr_stale && !s.tldr && (ui.evTl || {})[s.id] === 1 ? '<div class="im a ld"><i class="spin"></i></div>' : '<textarea class="inp evtldr" data-d="ev:' + s.id + ':tldr" rows="3" maxlength="2000" aria-label="TL;DR">' + esc(s.tldr || '') + '</textarea>');
}
function evGists(id) {
  return insTry('Couldn’t label the answers', function () {
    return St.ins.call('POST', '/insights/evals/' + id + '/gists', {}).then(function (r) {
      var s = evById(id); if (!s) return;
      r.scenario.cands.forEach(function (rc) { (s.cands || []).forEach(function (c) { if (c.id === rc.id) c.gist = rc.gist; }); });
      return St.ins.setX('evals', evList()).then(render);
    }, function (e) { delete ui.evGist[id]; throw e; });
  });
}
// The Pick from 4 tab: Generate/Regenerate, candidate tabs A-D, Good/Bad and the why fields.
function evCards(s) {
  var g = s.gen, c = s.cands || [], nt = s.notes || { good: {}, wrong: {} }, rt = s.ratings || {}, dk = function (w) { return 'ev:' + s.id + ':' + w; };
  var h = '<div class="evgen"><span class="mdl evimp" data-a="evgen:' + s.id + '" role="button">' + (evRunning(s) ? '<i class="spin"></i>' : '') + 'Generate 4</span>' +
    (evRunning(s) ? '<small>' + (g.done || 0) + '/' + (g.total || 4) + '</small>' : '') + (s.stale && !evRunning(s) ? '<small class="evstale">Earlier answer changed, regenerate</small>' : '') + (g && g.status === 'failed' ? '<small class="evfail">' + esc(g.error) + '</small>' : '') + '</div>';
  if (!c.length) return h;
  var ti = ui.evTab && ui.evTab[s.id] != null ? ui.evTab[s.id] : Math.max(0, c.findIndex(function (x) { return rt[x.id] === 'good'; }));
  if (ti >= c.length) ti = 0;
  if (c.some(function (x) { return !x.gist; }) && !(ui.evGist || (ui.evGist = {}))[s.id]) { ui.evGist[s.id] = 1; setTimeout(function () { evGists(s.id); }, 0); }
  h += '<div class="evtabs" role="tablist">' + c.map(function (x, i) {
    var r = rt[x.id];
    return '<span class="evtab' + (i === ti ? ' act' : '') + (r ? ' ' + r : '') + '" data-a="evtab:' + s.id + '|' + i + '" role="tab" aria-selected="' + (i === ti) + '"><b>' + EV_LET[i] + (r ? ' <i class="evm" aria-label="' + r + '">' + (r === 'good' ? '✓' : '✗') + '</i>' : '') + '</b><small>' + esc(x.gist || '') + '</small></span>';
  }).join('') + '</div>';
  h += '<div class="evcands">' + c.map(function (x, i) {
    if (i !== ti) return '';
    var r = rt[x.id], rb = function (w, label) { return '<span class="evrb ' + w + (r === w ? ' on' : '') + '" data-a="evrate:' + s.id + '|' + x.id + '|' + w + '" role="button" aria-pressed="' + (r === w) + '">' + label + '</span>'; };
    return '<div class="evcw"><div class="evcand' + (r ? ' ' + r : '') + '"><div class="evch"><b>' + EV_LET[i] + '</b><span class="evrbs">' + rb('good', 'Good') + rb('bad', 'Bad') + '</span></div><div class="evcb" data-fl="' + s.id + '|' + x.id + '">' + insBody(x.text, -10 - i, 0, null, false) + '</div></div>' + flgList(s, x.id) +
      (r === 'bad' ? '<input class="inp evwrong" data-d="' + dk('wrong.' + x.id) + '" value="' + esc((nt.wrong || {})[x.id] || '') + '" maxlength="8000" placeholder="What’s wrong with this one" aria-label="What’s wrong with ' + EV_LET[i] + '">' : '') +
      (r === 'good' ? '<input class="inp evwrong" data-d="' + dk('good.' + x.id) + '" value="' + esc((nt.good || {})[x.id] || '') + '" maxlength="8000" placeholder="Why good (optional)" aria-label="Why ' + EV_LET[i] + ' is good">' : '') + '</div>';
  }).join('') + '</div>';
  return h;
}
// The one answer block: Answer criteria | Pick from 4. The tab he picks sticks per scenario; both still count as done and the hidden tab keeps its data.
function evMode(s) {
  var m = (ui.evMode || {})[s.id] || localStorage.getItem('cycle.evmode.' + s.id);
  if (m === 'w' || m === 'p') return m;
  if (Object.keys(s.ratings || {}).length) return 'p';
  if (evWritten(s)) return 'w';
  return (s.cands || []).length ? 'p' : 'w';
}
function evAnswer(s, goodHtml) {
  var m = evMode(s), rt = s.ratings || {}, nG = Object.keys(rt).filter(function (k) { return rt[k] === 'good'; }).length, nB = Object.keys(rt).filter(function (k) { return rt[k] === 'bad'; }).length;
  var pk = evCards(s), wl = 'Answer criteria' + (evWritten(s) ? ' ✓' : ''), pl = 'Pick from 4' + (nG ? ' · ' + nG + ' good' : nB ? ' · ' + nB + ' bad' : '');
  return '<div class="seg evmode" role="tablist">' + [['w', wl], ['p', pl]].map(function (x) { return '<span class="' + (m === x[0] ? 'on' : '') + '" data-a="evmode:' + s.id + '|' + x[0] + '" role="tab" aria-selected="' + (m === x[0]) + '">' + x[1] + '</span>'; }).join('') + '</div>' +
    '<div class="evmw" data-mode="' + m + '">' + (m === 'w' ? goodHtml : pk) + '</div>';
}
// ---- Flag a span ("Didn't like this"): long-press a sentence of a rendered answer. Chat keeps it as message.flags (the box turns it into a lesson);
// evals keep it as scenario.critiques (the autosave path). The struck-through marker is painted from state after every render, so it shows offline.
var flgT = null, flgPos = null, flgHold = false;
function flgTarget(el) {
  var c = el.closest('[data-fl]');
  if (c) { var p = c.getAttribute('data-fl').split('|'); return { kind: 'ev', sid: p[0], target: p[1], el: c }; }
  c = el.closest('.aiw .im.a');
  var mo = c && c.closest('.aiw').querySelector('[data-a^="insmore:"]');
  return mo ? { kind: 'chat', i: +mo.getAttribute('data-a').split(':')[1], el: c } : null;
}
function flgCharAt(root, x, y) {
  var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), n, r = document.createRange();
  while ((n = w.nextNode())) for (var i = 0; i < n.length; i++) {
    r.setStart(n, i); r.setEnd(n, i + 1);
    for (var k = 0, rs = r.getClientRects(); k < rs.length; k++) if (x >= rs[k].left && x <= rs[k].right && y >= rs[k].top && y <= rs[k].bottom) return { n: n, o: i };
  }
  return null;
}
function flgSentence(root, x, y) {
  var hit = flgCharAt(root, x, y); if (!hit) return null; // (the app is user-select:none, which makes caretRangeFromPoint return null)
  var t = hit.n.textContent, o = hit.o, a = 0, z = t.length, re = /[.!?…]["”’')\]]*\s+/g, m;
  while ((m = re.exec(t))) { var e = m.index + m[0].length; if (e <= o) a = e; else { z = m.index + m[0].replace(/\s+$/, '').length; break; } }
  var q = t.slice(a, z).replace(/\s+/g, ' ').trim();
  return q.length >= 3 ? q : null;
}
function flgOpen(g, x, y) {
  var pt = document.elementFromPoint(x, y); g = pt && flgTarget(pt); if (!g) return; // re-resolved here: a render during the 500ms hold replaces the element the finger started on
  var q = flgSentence(g.el, x, y); delete g.el; if (!q) return;
  var c = St.ins.local(ui.insId);
  flgHold = true;
  ui.flag = Object.assign(g, { quote: q.slice(0, 500), rewrite: g.kind === 'chat' && !!c && g.i === c.messages.length - 1 && !insBusy[ui.insId] });
  delete ui.d.flag_reason; ui.sheet = { type: 'flag' }; render();
}
function flagSheet() {
  var f = ui.flag; if (!f) return '';
  return sheet('fbs flgs', '<div class="bsh"><h3>Didn’t like this</h3><span class="xb" data-a="sheet:close" role="button" aria-label="Close">' + ic('i-x') + '</span></div>' +
    '<div class="flq">' + esc(f.quote) + '</div><div class="fbnb"><textarea data-d="flag_reason" rows="2" maxlength="500" placeholder="Why (optional)" aria-label="Why">' + esc(val('flag_reason', '')) + '</textarea></div>' +
    '<div class="acts">' + (f.rewrite ? '<span class="ghost" data-a="flagsave:1" role="button">Save and rewrite</span>' : '') + '<span class="save" data-a="flagsave:0" role="button">Save</span></div>');
}
function flgSave(rewrite) {
  var f = ui.flag; if (!f) return;
  var reason = String(val('flag_reason', '')).trim(), id = 'f' + Date.now().toString(36), at = new Date().toISOString();
  ui.sheet = null; ui.flag = null; delete ui.d.flag_reason;
  if (f.kind === 'ev') {
    var s = evById(f.sid); if (!s) return render();
    s.critiques = (s.critiques || []).concat([{ id: id, target: f.target, quote: f.quote, reason: reason, at: at }]); evMark(s, 'critiques'); render(); return evSchedule(s.id, 0);
  }
  var cid = ui.insId, conv = St.ins.local(cid), m = conv && conv.messages[f.i]; if (!m) return render();
  (m.flags = m.flags || []).push({ id: id, quote: f.quote, reason: reason, at: at }); render();
  if (rewrite && navigator.onLine === false) { showErr('Offline'); rewrite = false; }
  return insTry('Couldn’t save the flag', function () {
    return St.ins.putLocal(conv).then(function () { return St.ins.call('PATCH', '/insights/conversations/' + cid, { flag: { index: f.i, quote: f.quote, reason: reason } }); }).then(function () {
      return rewrite ? insGo(cid, { conversation_id: cid, regenerate: true, critique: { quote: f.quote, reason: reason }, model: insModel(conv) }, true) : null;
    });
  });
}
function flgWrap(root, quote) {
  var re = new RegExp(quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), n;
  while ((n = w.nextNode())) {
    var m = re.exec(n.textContent); if (!m) continue;
    var r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
    var mk = document.createElement('mark'); mk.className = 'flg'; r.surroundContents(mk); return;
  }
}
function flgMarks() {
  var c = ui.insId && St.ins.local(ui.insId);
  document.querySelectorAll('.aiw').forEach(function (w) {
    var mo = w.querySelector('[data-a^="insmore:"]'), m = mo && c && c.messages[+mo.getAttribute('data-a').split(':')[1]], b = w.querySelector('.im.a');
    if (m && m.flags && b) m.flags.forEach(function (f) { flgWrap(b, f.quote); });
  });
  document.querySelectorAll('[data-fl]').forEach(function (el) {
    var p = el.getAttribute('data-fl').split('|'), s = evById(p[0]);
    if (s) (s.critiques || []).forEach(function (k) { if (k.target === p[1]) flgWrap(el, k.quote); });
  });
}
function flgList(s, target) {
  return (s.critiques || []).filter(function (k) { return k.target === target; }).map(function (k) {
    return '<div class="flr"><span>“' + esc(k.quote) + '”' + (k.reason ? ' ' + esc(k.reason) : '') + '</span><span class="txtbtn" data-a="evflgdel:' + s.id + '|' + k.id + '" role="button" aria-label="Remove flag">' + ic('i-x') + '</span></div>';
  }).join('');
}
document.addEventListener('touchstart', function (e) {
  clearTimeout(flgT); flgHold = false;
  if (e.touches.length !== 1 || ui.sheet || !e.target.closest) return;
  var t = e.touches[0], g = flgTarget(e.target); if (!g) return;
  flgPos = { x: t.clientX, y: t.clientY };
  flgT = setTimeout(guard(function () { flgOpen(g, flgPos.x, flgPos.y); }), 500);
}, { capture: true, passive: true });
document.addEventListener('touchmove', function (e) { var t = e.touches[0]; if (flgPos && t && Math.abs(t.clientX - flgPos.x) + Math.abs(t.clientY - flgPos.y) > 12) clearTimeout(flgT); }, { capture: true, passive: true });
['touchend', 'touchcancel'].forEach(function (n) { document.addEventListener(n, function () { clearTimeout(flgT); }, { capture: true, passive: true }); });
// The lift after a long press would tap whatever the sheet replaced (pick a card, open the editor, close the sheet).
document.addEventListener('click', function (e) { if (flgHold) { flgHold = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
document.addEventListener('contextmenu', function (e) { var g = e.target.closest && !ui.sheet && flgTarget(e.target); if (g) { e.preventDefault(); guard(function () { flgOpen(g, e.clientX, e.clientY); })(); } });
function evDerivePanel() {
  var d = ui.evDerive; if (!d) return '';
  var run = d.run, h = '<div class="evder"><div class="evgen"><span class="mdl evimp" data-a="evderive" role="button">' + (ui.evDeriving || (run && run.status === 'running') ? '<i class="spin"></i>' : '') + 'Derive rules</span>' + (d.needs > 0 ? '<small>Needs ' + d.needs + ' more rated or written</small>' : '') + '</div>';
  if (run && run.status === 'failed') h += '<p class="evfail">' + esc(run.error) + '</p>';
  if (run && run.status === 'done') {
    h += (run.agreement == null ? '' : '<p class="evl">Agreed on ' + Math.round(run.agreement * 100) + '% of ' + run.rated_candidates + ' rated answers' + (run.top_rate == null ? '' : '; its top choice was one of your Goods ' + Math.round(run.top_rate * 100) + '%') + '</p>') + (run.criteria_rate == null ? '' : '<p class="evl">Its top choice met your criteria ' + Math.round(run.criteria_rate * 100) + '% of ' + run.criteria_n + '</p>') +
      '<p class="evl">' + (run.alongside ? 'Saved as ' + esc(run.rulebook_file) + '; your edited note was left as it is' : 'Saved as ' + esc(run.rulebook_file)) + '</p>' +
      run.misses.map(function (m) { return '<div class="evmiss" data-a="evopen:' + m.id + '"><b>' + esc(m.title || 'Untitled') + '</b>' + m.wrong_labels.map(function (w) { return '<p>You: ' + w.human + ', grader: ' + w.grader + (w.why ? ' (' + esc(w.why) + ')' : '') + '</p>'; }).join('') + (m.top_ok === false ? '<p>Its top choice was not one of your Goods</p>' : '') + (m.written_ok === false ? '<p>Its top choice missed your written answer</p>' : '') + '<p>Grader: ' + esc(m.rationale) + '</p></div>'; }).join('') +
      (d.note ? '<span class="txtbtn" data-a="evnotetog">' + (ui.evNote ? 'Hide rulebook' : 'Show rulebook') + '</span>' + (ui.evNote ? '<div class="evnote">' + C.mdToHtml(d.note) + '</div>' : '') : '');
  }
  return h + '</div>';
}
function evRow(s) {
  var prev = (s.message || '').replace(/\s+/g, ' ').trim(), st = s.status, rv = Object.keys(s.ratings || {}).map(function (k) { return s.ratings[k]; }), ng = rv.filter(function (x) { return x === 'good'; }).length, nb = rv.length - ng;
  var btn = function (to, label) { return '<span class="evt" data-a="evstatus:' + s.id + '|' + to + '" role="button">' + label + '</span>'; };
  return '<div class="row insrow evrow" data-ev="' + s.id + '"><span class="grow" data-a="evopen:' + s.id + '">' + esc(s.title || 'Untitled') + (s.tldr ? '<small class="evtl">' + esc(s.tldr.split(/(?<=[.!?])\s/)[0]) + '</small>' : '') + '<small>' + esc(prev) + '</small>' + (rv.length || evWritten(s) ? '<small class="evrc">' + [evWritten(s) ? 'Criteria' : '', rv.length ? ng + ' good · ' + nb + ' bad' : ''].filter(Boolean).join(' · ') + '</small>' : '') + '</span>' + (evRunning(s) ? '<i class="spin evrs"></i>' : '') +
    (st !== 'picked' ? btn('picked', 'Pick') : '') + (st !== 'dropped' ? btn('dropped', 'Drop') : '') + '</div>';
}
// One block per source chat (he usually picks one eval per chat): the chat's title, how many of its evals are already picked, then its rows.
function evByConv(l, st, full) {
  var titles = {}; St.ins.convs().forEach(function (c) { titles[c.id] = c.title; });
  var groups = [], at = {};
  l.forEach(function (x) { var k = (x.origin && x.origin.conv) || ''; if (!(k in at)) { at[k] = groups.length; groups.push({ k: k, l: [] }); } groups[at[k]].l.push(x); });
  groups.sort(function (a, b) { return (a.k ? 0 : 1) - (b.k ? 0 : 1); }); // evals from no chat last
  return groups.map(function (g) {
    var picked = g.k && st !== 'picked' ? full.filter(function (x) { return x.status === 'picked' && x.origin && x.origin.conv === g.k; }).length : 0;
    var name = g.k ? titles[g.k] || (g.l[0].title || '').split(' \u00b7 ')[0] || 'Chat' : 'No chat';
    return '<div class="evcg" data-evconv="' + esc(g.k) + '"><h4>' + esc(name) + (picked ? ' <small>' + picked + ' picked</small>' : '') + '</h4><div class="list">' + g.l.map(evRow).join('') + '</div></div>';
  }).join('');
}
SCREEN.evals = function () {
  var ready = insBoot(); if (ready) { evLoad(); evDeriveLoad(); }
  var loaded = ready && St.ins.x('evals'), full = loaded ? evList().slice().sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; }) : [];
  // Feeling better filter (sticks in localStorage). Inside it the unanswered ones (nothing written, nothing rated) come first in each group.
  var nFeel = full.filter(function (x) { return x.feel; }).length, onFeel = evFeelOn(), answered = function (x) { return evWritten(x) || Object.keys(x.ratings || {}).length ? 1 : 0; };
  var all = onFeel ? full.filter(function (x) { return x.feel; }).sort(function (a, b) { return answered(a) - answered(b); }) : full;
  var filt = loaded ? '<div class="insmenu evchips evfilt" role="tablist"><span class="' + (onFeel ? '' : 'on') + '" data-a="evfeel:0" role="tab" aria-selected="' + !onFeel + '">All</span><span class="' + (onFeel ? 'on' : '') + '" data-a="evfeel:1" role="tab" aria-selected="' + onFeel + '">Feeling better (' + nFeel + ')</span></div>' : '';
  var grp = function (st) { return all.filter(function (x) { return x.status === st; }); };
  var sec = function (st, name, open) {
    var l = grp(st); if (!l.length) return '';
    return '<h3 class="insgh"' + (open ? '' : ' data-a="evdroptog"') + '>' + name + ' ' + l.length + (open ? '' : ui.evDrop ? ' −' : ' +') + '</h3>' + (open || ui.evDrop ? evByConv(l, st, full) : '');
  };
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Evals</h2></div><span class="mdl evimp" data-a="evimport" role="button">' + (ui.evImporting ? '<i class="spin"></i>' : '') + 'Import chats</span><span class="insib" data-a="evnew" role="button" aria-label="New">' + ic('plus') + '</span></header>' + insRedoHtml() + (loaded ? (evPoll(), evDerivePanel()) : '') +
    filt + (!loaded ? '<div class="im a ld"><i class="spin"></i></div>' : !all.length ? '<p class="empty">None</p>' : sec('picked', 'Picked', true) + sec('seed', 'Seeds', true) + sec('dropped', 'Dropped', false)));
};
// My rules + Reflect. Local copies paint at once; edits update the screen first and PATCH after (autosave on typing, flush on blur).
var MR = { rules: null, ref: null, tab: null, seen: null, t: {} };
function mrLoad() {
  if (MR.seen !== ui.route) { MR.seen = ui.route; MR.rules = ui.route === 'myrules' ? null : MR.rules; MR.ref = ui.route === 'reflect' ? null : MR.ref; MR.loading = false; }
  if (MR.loading || navigator.onLine === false) return;
  var isR = ui.route === 'myrules'; if (isR ? MR.rules : MR.ref) return;
  MR.loading = true;
  guard(function () { return (isR ? St.ins.call('GET', '/insights/suggestions').then(function (s) { MR.sug = s.suggestions; }) : Promise.resolve()).then(function () { return St.ins.call('GET', isR ? '/insights/my-rules' : '/insights/reflect'); }).then(function (r) { if (isR) MR.rules = r.rules; else { MR.ref = r; if (!MR.tab) MR.tab = r.tense ? 'calm' : 'tense'; if (r.pending) setTimeout(function () { MR.ref = null; MR.loading = false; if (ui.route === 'reflect') render(); }, 4000); } MR.loading = false; render(); }); })();
}
function mrSave(key, path, body) { clearTimeout(MR.t[key]); MR.t[key] = setTimeout(function () { delete MR.t[key]; guard(function () { return St.ins.call('PATCH', path, body); })(); }, 600); }
function mrTyped(k, el) {
  var p = k.split(':'); evFit(el);
  if (p[0] === 'rb') { var th = MR.ref.thoughts.filter(function (x) { return x.id === p[1]; })[0]; th.rebuttal = el.value; mrSave(k, '/insights/thoughts/' + p[1], { rebuttal: el.value }); return; }
  var r = MR.rules.filter(function (x) { return x.id === p[1]; })[0]; r[p[2]] = el.value;
  if (MR.fresh === p[1]) { clearTimeout(MR.t[k]); MR.t[k] = setTimeout(function () { delete MR.t[k]; if (!r.when.trim()) return; MR.fresh = null; guard(function () { return St.ins.call('POST', '/insights/my-rules', { id: r.id, when: r.when, remind: r.remind }); })(); }, 600); return; }
  clearTimeout(MR.t[k]); MR.t[k] = setTimeout(function () { delete MR.t[k]; guard(function () { var b = {}; b[p[2]] = r[p[2]]; return St.ins.call('PATCH', '/insights/my-rules/' + p[1], b); })(); }, 600);
}

function mrSrc(q) { const l = q.label || 'Chat', dated = !q.conv && /\d/.test(l); /* chat: exact time; other sources carry their date in the label (notes only a day) */ return esc(l) + (q.at && !dated ? ' \u00b7 ' + esc(q.conv || !q.label ? fmtWhen(q.at) : new Date(q.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })) : ''); }
function mrQuote(q) { return '<p class="mrq">' + (q.conv ? '<span class="txtbtn" data-a="insopen:' + q.conv + '">' + esc(q.text) + '</span>' : '<span class="mrqt">' + esc(q.text) + '</span>') + ' <small>' + mrSrc(q) + '</small></p>'; }
function mrSug() {
  var l = MR.sug || []; if (!l.length) return '';
  return '<h3 class="insgh">Suggested ' + l.length + '</h3>' + l.map(function (s) {
    var ed = MR.sugEdit === s.id, open = MR.sugOpen === s.id;
    return '<div class="mrrule mrsug" data-sug="' + s.id + '"><label>When</label>' + (ed ? '<textarea class="inp" rows="1" data-d="sg:' + s.id + ':when">' + esc(s.when) + '</textarea>' : '<p class="mrv">' + esc(s.when) + '</p>') +
      '<label>Remind me</label>' + (ed ? '<textarea class="inp" rows="2" data-d="sg:' + s.id + ':remind">' + esc(s.remind) + '</textarea>' : '<p class="mrv">' + esc(s.remind) + '</p>') +
      '<span class="txtbtn" data-a="mrbasis:' + s.id + '">Based on ' + (open ? '\u2212' : '+') + '</span>' +
      (open ? '<div class="mrbasis">' + (s.basis.tense.length ? '<label>Tense</label>' + s.basis.tense.map(mrQuote).join('') : '') + (s.basis.calm.length ? '<label>Calm</label>' + s.basis.calm.map(mrQuote).join('') : '') + '</div>' : '') +
      '<div class="mrmeta"><span class="txtbtn" data-a="mrsugno:' + s.id + '">Dismiss</span>' + (ed ? '' : '<span class="txtbtn" data-a="mrsugedit:' + s.id + '">Edit</span>') + '<span class="txtbtn mrok" data-a="mrsugok:' + s.id + '">Accept</span></div></div>';
  }).join('');
}
SCREEN.myrules = function () {
  var ready = insBoot(); if (ready) mrLoad();
  var l = ready && MR.rules;
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Rules</h2></div><span class="insib" data-a="mrnew" role="button" aria-label="New">' + ic('plus') + '</span></header>' + (l ? mrSug() + ((MR.sug || []).length ? '<h3 class="insgh">Rules ' + l.length + '</h3>' : '') : '') +
    (!l ? '<div class="im a ld"><i class="spin"></i></div>' : !l.length ? ((MR.sug || []).length ? '' : '<p class="empty">None</p>') : l.map(function (r) {
      return '<div class="mrrule" data-rule="' + r.id + '"><label>When</label><textarea class="inp" rows="1" data-d="mr:' + r.id + ':when">' + esc(r.when) + '</textarea><label>Remind me</label><textarea class="inp" rows="2" data-d="mr:' + r.id + ':remind">' + esc(r.remind) + '</textarea>' +
        '<div class="mrmeta"><small>' + esc((r.history[r.history.length - 1] || {}).change || '') + ' ' + esc(fmtWhen(r.updated_at)) + (r.history.length > 1 ? ' · ' + r.history.length + ' changes' : '') + '</small><span class="txtbtn" data-a="mrdel:' + r.id + '">Delete</span></div></div>';
    }).join('')));
};
SCREEN.reflect = function () {
  var ready = insBoot(); if (ready) mrLoad();
  var r = ready && MR.ref, tab = MR.tab || 'tense';
  var body = !r ? '<div class="im a ld"><i class="spin"></i></div>' : (function () {
    var l = r.thoughts.filter(function (x) { return x.tone === tab; });
    var head = tab === 'tense' ? (r.tense ? 'Tense now' : 'From your last tense stretch') : (r.tense ? 'From calm times' : 'Calm times');
    if (tab === 'tense' && !r.tense) { var last = {}; r.last_stretch_thoughts.forEach(function (i) { last[i] = 1; }); l = l.filter(function (x) { return last[x.id]; }); }
    return '<h3 class="insgh">' + head + ' ' + l.length + '</h3>' + (!l.length ? '<p class="empty">None</p>' : l.map(function (x) {
      return '<div class="mrth" data-thought="' + x.id + '"><p>' + esc(x.text) + '</p><small class="mrsrc">' + mrSrc(x) + '</small><textarea class="inp" rows="2" placeholder="Rebuttal" data-d="rb:' + x.id + '">' + esc(x.rebuttal) + '</textarea></div>';
    }).join('')) + (r.pending ? '<small class="mrpend">Reading ' + r.pending + ' older messages</small>' : '');
  })();
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Reflect</h2></div></header><div class="mrtabs"><span class="' + (tab === 'tense' ? 'on' : '') + '" data-a="mrtab:tense">Tense</span><span class="' + (tab === 'calm' ? 'on' : '') + '" data-a="mrtab:calm">Calm</span></div>' + body);
};
SCREEN.evaldetail = function () {
  var ready = insBoot(); if (ready) evLoad();
  var loaded = ready && St.ins.x('evals'), s = loaded ? evById(ui.evId) : null;
  if (!s) return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Eval</h2></div></header>' + (loaded ? '<p class="empty">None</p>' : '<div class="im a ld"><i class="spin"></i></div>'));
  var dk = function (w) { return 'ev:' + s.id + ':' + w; };
  var ta = function (w, label, v) { return '<p class="evl">' + label + '</p><textarea class="inp" data-d="' + dk(w) + '" rows="2" maxlength="8000" aria-label="' + label + '">' + esc(v) + '</textarea>'; };
  var fieldHtml = function (f, fi) {
    if (f.label === 'Good answer') { // no label row: the Your answer heading above is the only title
      return '<div class="evf evideal" data-f="' + f.id + '">' + (f.text.trim() && ui.evEdit !== f.id ?
        '<div class="evrend im a" data-fl="' + s.id + '|' + f.id + '" data-a="evedit:' + f.id + '">' + insBody(f.text, -20 - s.fields.indexOf(f), 0, null, false) + '</div>' + flgList(s, f.id) :
        '<textarea class="inp" data-d="' + dk('f.' + f.id + '.text') + '" rows="6" maxlength="8000" aria-label="Good answer">' + esc(f.text) + '</textarea>') + '</div>';
    }
    // Answer fields show as they look in chat (Example/Why chips, bullets); tapping the text opens the raw box, blur returns.
    if (EV_ANSWER.indexOf(f.label) >= 0 && f.text.trim() && ui.evEdit !== f.id) {
      return '<div class="evf" data-f="' + f.id + '"><div class="evfh"><input class="inp" data-d="' + dk('f.' + f.id + '.label') + '" value="' + esc(f.label) + '" maxlength="80" placeholder="Label" aria-label="Label"><span class="txtbtn" data-a="evedit:' + f.id + '">Edit</span><span class="txtbtn" data-a="evfdel:' + f.id + '">Delete</span></div>' +
        '<div class="evrend im a" data-fl="' + s.id + '|' + f.id + '" data-a="evedit:' + f.id + '">' + insBody(f.text, -20 - s.fields.indexOf(f), 0, null, false) + '</div>' + flgList(s, f.id) + '</div>';
    }
    return '<div class="evf" data-f="' + f.id + '"><div class="evfh"><input class="inp" data-d="' + dk('f.' + f.id + '.label') + '" value="' + esc(f.label) + '" maxlength="80" placeholder="Label" aria-label="Label"><span class="txtbtn" data-a="evfdel:' + f.id + '">Delete</span></div>' +
      '<textarea class="inp" data-d="' + dk('f.' + f.id + '.text') + '" rows="2" maxlength="8000"' + (f.label === 'Good answer' ? ' placeholder="What a good reply does"' : '') + ' aria-label="' + esc(f.label || 'Text') + '">' + esc(f.text) + '</textarea></div>';
  };
  // One Your answer section with the one Good answer box: after Message on an imported chat scenario (the one thing left to write), near the top otherwise.
  var mine = s.fields.filter(function (f) { return f.label === 'Good answer'; }), mineHtml = mine.map(fieldHtml).join('');
  var fields = s.fields.filter(function (f) { return f.label !== 'Good answer'; }).map(fieldHtml).join(''), imported = !!s.origin;
  var seg = '<div class="seg">' + EV_STATUS.map(function (x) { return '<span class="' + (s.status === x[0] ? 'on' : '') + '" data-a="evstatus:' + s.id + '|' + x[0] + '">' + x[1] + '</span>'; }).join('') + '</div>';
  var chips = '<div class="insmenu evchips">' + EV_CHIPS.map(function (c) { return '<span data-a="evfadd:' + c + '">' + c + '</span>'; }).join('') + '<span data-a="evfadd:">Custom</span></div>';
  var ctx = evCtx(s).filter(function (c) { return c.kind !== 'turns'; }).map(function (c) {
    var win = c.kind === 'texts' || c.kind === 'ee', busy = (ui.evBusy || {})[c.id];
    return '<div class="evf evc" data-c="' + c.id + '"><div class="evfh"><span class="evcl">' + esc(c.label) + '</span>' + (c.late ? '<span class="evlate">logged after your message</span>' : '') + '<span class="txtbtn" data-a="evcdel:' + c.id + '">Delete</span></div>' +
      (win ? '<div class="evw"><input type="datetime-local" class="inp" data-d="' + dk('c.' + c.id + '.from') + '" value="' + evLocal(c.from) + '" aria-label="From"><input type="datetime-local" class="inp" data-d="' + dk('c.' + c.id + '.to') + '" value="' + evLocal(c.to) + '" aria-label="To"><span class="txtbtn" data-a="evcpull:' + c.id + '">Pull</span></div>' : '') +
      (busy ? '<div class="im a ld"><i class="spin"></i></div>' : '<textarea class="inp evctx" data-d="' + dk('c.' + c.id + '.text') + '" rows="6" aria-label="' + esc(c.label) + '">' + esc(c.text) + '</textarea>') + '</div>';
  }).join('');
  var spin = '<i class="spin"></i>', fl = ui.evFights;
  var ctxBtns = '<div class="insmenu evchips"><span data-a="evcadd:texts">+ Texts</span><span data-a="evcadd:ee">+ ee group</span><span data-a="evcfights">+ Fight' + (fl === 'load' ? spin : '') + '</span><span data-a="evcadd:turns">+ Earlier turns</span></div>' +
    (Array.isArray(fl) ? (fl.length ? '<div class="insmenu evchips">' + fl.map(function (f) { return '<span data-a="evcfight:' + f.file + '">' + esc(f.label) + '</span>'; }).join('') + '</div>' : '<p class="empty">None</p>') : '');
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Eval</h2></div></header>' + insRedoHtml() +
    '<input class="inp" data-d="' + dk('title') + '" value="' + esc(s.title) + '" maxlength="200" placeholder="Title" aria-label="Title">' + '<div class="insmenu evchips evfeelrow"><span class="' + (s.feel ? 'on' : '') + '" data-a="evfeeltog:' + s.id + '" role="button" aria-pressed="' + !!s.feel + '">Feeling better' + (s.feel ? ' ✓' : '') + '</span></div>' + seg + (loaded ? evTldrBlock(s) : '') +
    (loaded ? evConvHtml(s) : '') + (imported ? ta('message', 'Message', s.message) : '') +
    (loaded ? (evPoll(), evAnswer(s, mineHtml)) : mineHtml) + '<p class="evl">At</p><input type="datetime-local" class="inp" data-d="' + dk('at') + '" value="' + evLocal(s.at) + '" aria-label="At">' +
    ta('situation', 'Situation', s.situation) + (imported ? '' : ta('message', 'Message', s.message)) + fields + '<p class="evl">Add field</p>' + chips +
    '<h3 class="insgh">Context</h3>' + ctx + ctxBtns +
    '<h3 class="insgh">History</h3><div class="list">' + (s.history || []).slice().reverse().map(function (h) { return '<div class="row hist"><span class="grow">' + insDay(h.at) + ' &middot; ' + esc(h.change) + '</span></div>'; }).join('') + '</div>' +
    '<span class="txtbtn evdel" data-a="evdel">' + (ui.evDelAsk ? 'Confirm delete' : 'Delete') + '</span>');
};
// Hold a gem tile to lift it, drag over another to swap, let go to save the order. The DOM moves while dragging (a render() would drop the
// lifted tile); the order is saved on release. The tile follows the finger through a transform measured from its natural slot.
(function () {
  var dg = null;
  function slots() { return Array.prototype.slice.call(document.querySelectorAll('.gems.ed .gt[data-gem]')); }
  function noScroll(e) { e.preventDefault(); }
  function end() { if (!dg) return; clearTimeout(dg.timer); document.removeEventListener('touchmove', noScroll); if (dg.live) dg.el.classList.remove('lift'); dg.el.style.transform = ''; dg = null; }
  app.addEventListener('pointerdown', function (e) {
    var t = e.target.closest && e.target.closest('.gems.ed .gt[data-gem]'); if (!t || e.target.closest('.gpen')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var r = t.getBoundingClientRect();
    dg = { el: t, live: false, x: e.clientX, y: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, pid: e.pointerId };
    dg.timer = setTimeout(function () { if (!dg) return; dg.live = true; t.classList.add('lift'); try { t.setPointerCapture(dg.pid); } catch (x) { /* capture is only a convenience */ } document.addEventListener('touchmove', noScroll, { passive: false }); }, 350);
  });
  app.addEventListener('pointermove', function (e) {
    if (!dg) return;
    if (!dg.live) { if (Math.abs(e.clientX - dg.x) > 8 || Math.abs(e.clientY - dg.y) > 8) end(); return; }
    var el = dg.el, over = slots().filter(function (s) { if (s === el) return false; var r = s.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; })[0];
    el.style.transform = '';
    if (over) { var before = !!(over.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING); el.parentNode.insertBefore(el, before ? over : over.nextSibling); }
    var n = el.getBoundingClientRect();
    el.style.transform = 'translate(' + (e.clientX - dg.ox - n.left) + 'px,' + (e.clientY - dg.oy - n.top) + 'px)';
  });
  app.addEventListener('pointerup', function () {
    if (!dg) return;
    var d = dg, ids = d.live ? slots().map(function (s) { return s.getAttribute('data-gem'); }) : null; end();
    if (!ids) return;
    ui.suppressClick = true; setTimeout(function () { ui.suppressClick = false; }, 60);
    gemOrder(ids);
  });
  app.addEventListener('pointercancel', end);
})();
function gemOrder(ids) {
  var by = {}; xs('gems').forEach(function (g) { by[g.id] = g; });
  St.ins.setX('gems', ids.map(function (i) { return by[i]; })).then(function () { render(); return insTry('Couldn’t save order', function () { return St.ins.call('PUT', '/insights/gems/order', { ids: ids }); }); });
}
function insFollowRefresh() { if (ui.insXFor) delete ui.insXFor.followup; insX(['followup']); }
// A trial verdict: the technique changes here first, the box answer replaces it.
function techTrial(id, verdict, note) {
  var t = xs('techniques').filter(function (x) { return x.id === id; })[0]; if (!t) return;
  t.status = TRIAL_STATUS[verdict]; (t.trials = t.trials || []).push({ at: new Date().toISOString(), verdict: verdict, note: note || '' });
  var f = St.ins.x('followup'); if (f && f.id === id && verdict !== 'try') St.ins.setX('followup', null);
  return St.ins.setX('techniques', xs('techniques')).then(function () {
    render();
    return insTry('Couldn’t save', function () { return St.ins.call('POST', '/insights/techniques/' + id + '/trial', { verdict: verdict, note: note || '' }).then(function (r) { var l = xs('techniques'); l[l.findIndex(function (x) { return x.id === id; })] = r.technique; return St.ins.setX('techniques', l).then(render); }); });
  });
}
function rulesReload() { delete ui.insXFor.rules; delete ui.insXFor.changelog; insX(['rules', 'changelog']); }
function ruleChange(scope, id, text) { // text null = delete
  var rules = St.ins.x('rules'), list = rules[scope];
  rules[scope] = text == null ? list.filter(function (r) { return r.id !== id; }) : list.map(function (r) { return r.id === id ? Object.assign({}, r, { text: text }) : r; });
  return St.ins.setX('rules', rules).then(function () {
    render();
    return insTry('Couldn’t save rule', function () { return St.ins.call(text == null ? 'DELETE' : 'PATCH', '/insights/rules/' + id + '?scope=' + encodeURIComponent(scope), text == null ? undefined : { text: text }).then(rulesReload); });
  });
}
function insSearch(v) {
  clearTimeout(ui.insQT);
  var q = v.trim(); if (!q) { ui.insHits = null; render(); return; }
  render(); // titles filter now
  ui.insQT = setTimeout(guard(function () {
    if (navigator.onLine === false) return;
    return St.ins.search(q).then(function (r) { ui.insHits = { q: q, rows: r.conversations }; render(); });
  }), 250);
}
// The technique id of block `bi` in an answer's text (the card's buttons carry only the block number).
function bkTechId(text, bi) { var seg = CycleBlocks.split(text, false).filter(function (s) { return s.k === 'block' && s.bi === bi; })[0], v = seg && CycleBlocks.validate(seg.raw); if (!v || !v.ok || v.block.type !== 'technique') throw new Error('Not a technique card'); return v.block.id; }
// Runs a box call after the screen already changed. A failure keeps the change and shows Retry, which runs the same call again.
function insTry(msg, fn) {
  return fn().then(function () { if (ui.insRedo && ui.insRedo.fn === fn) { ui.insRedo = null; render(); } }, function (e) {
    console.error('cycle insights action failed:', e); St.logErr('action', e); ui.insRedo = { msg: msg, fn: fn }; render();
  });
}
// Opens a chat at its newest message, or, while ui.insAt names an upset (opened from that upset's detail), at his message whose
// reply started that upset (the reply's card is the one that opens the upset). The card may not exist until the chat's server copy arrives;
// the refresh path calls insScroll again then. ui.insAt is cleared by insopen and by sending, which both want the bottom.
function insScroll() { requestAnimationFrame(function () {
  var sc = document.querySelector('.scr'); if (!sc || ui.route !== 'insights') return;
  var el = ui.insAt && document.querySelector('.inslog[data-a="updetail:' + ui.insAt + '"]');
  if (!el) { sc.scrollTop = sc.scrollHeight; return; }
  // His message that the reply answered: the last user bubble above the card. It goes near the top, below the status strip.
  var top = el.getBoundingClientRect().top;
  var mine = [].filter.call(document.querySelectorAll('.im.u'), function (m) { return m.getBoundingClientRect().top < top; }).pop() || el;
  // 28: his bubble's check badge pokes ~12px above it and needs ~16px clear of the status strip (.status, covered by .sc::before once scrolled).
  sc.scrollTop += mine.getBoundingClientRect().top - sc.getBoundingClientRect().top - document.querySelector('.status').offsetHeight - 28;
}); }
function insVer(m) { return { text: m.text, mode: m.mode, model: m.model, stopped: !!m.stopped, sources: m.sources, web: m.web }; }
// Streams one answer into chat `id`. The first token swaps the spinner for text; `done` saves the answer locally and frees the box at once
// (the title event can follow it by a few seconds). A failure keeps `p` so Retry can send it again.
async function insGo(id, p, regen) {
  var run = insStream[id] = { text: '', regen: !!regen, t0: Date.now(), items: [], open: false };
  ui.insTh = Object.keys(ui.insTh || {}).reduce(function (o, k) { if (k[0] !== 'L') o[k] = ui.insTh[k]; return o; }, {});
  run.tick = setInterval(function () { if (insStream[id] !== run || run.text) { clearInterval(run.tick); return; } var el = ui.insId === id && document.querySelector('.thk .thn'); if (el) el.textContent = insWaitMeta(run); }, 1000);
  insBusy[id] = true; delete insFail[id]; insAutoHold(id); ui.insMenu = false; insFollow = true; ui.insAt = null; // sending a question always starts at the bottom
  render(); insScroll();
  try {
    await St.ins.send(p, function (ev) {
      if (ev.t === 'title') { 
        // The title shows only in the chat list. A render() here replaced the Send button under a finger that was already down on it
        // (the title arrives seconds after `done`), and the tap was lost; so the open chat is never re-rendered for it.
        St.ins.renameLocal(id, ev.title).then(function () { if (ui.route === 'inslist') render(); }); return; }
      if (insStream[id] !== run) return;
      if (ev.t === 'step') {
        insLogAdd(run, ev.k, ev.text);
      } else if (ev.t === 'd' || ev.t === 'reset') {
        if (!run.text) run.tdone = Date.now();
        if (ev.t === 'd') run.text += ev.text; else run.text = ev.text;
        vmFeed(id, run.text, false);
      }
      else if (ev.t === 'done') {
        vmFeed(id, ev.answer, true);
        var conv = St.ins.local(id), at = new Date().toISOString(), nm = { role: 'assistant', text: ev.answer, mode: ev.mode, model: ev.model, stopped: !!ev.stopped, at: at };
        if (ev.research) { nm.research = ev.research; insJobs[ev.research] = { id: ev.research, status: 'running' }; } if (ev.research_failed) nm.research_failed = true; if (ev.views) nm.views = ev.views; if (ev.view_errors) nm.view_errors = ev.view_errors; if (ev.noted) nm.noted = ev.noted; if (ev.logged) nm.logged = ev.logged; if (ev.fightCtx) nm.fightCtx = ev.fightCtx; if (ev.upsetStart) nm.upsetStart = ev.upsetStart; if (ev.fightStart) nm.fightStart = ev.fightStart; if (ev.checkinOffer) nm.checkinOffer = ev.checkinOffer; if (ev.ventNudge) nm.ventNudge = ev.ventNudge; if (ev.sources) nm.sources = ev.sources; if (ev.web) nm.web = ev.web;
        if (insCount(run.items)) nm.thought = { secs: insSecs(run), items: run.items.filter(insShown).map(function (x) { return { k: x.k, text: x.text.trim() }; }) };
        insSpendImages(conv, ev.images);
        if (regen) { var old = conv.messages[conv.messages.length - 1]; nm.vers = (old.vers || [insVer(old)]).concat([insVer(nm)]); nm.sel = nm.vers.length - 1; conv.messages[conv.messages.length - 1] = nm; } else conv.messages.push(nm);
        conv.updated_at = at; conv.model = ev.model; delete conv.local; delete insBusy[id]; delete insStream[id]; delete insAuto[id]; clearInterval(run.tick);
        insUpsetSync(conv); insFightSync(conv);
        if (ev.therapy && !regen) { conv.messages[conv.messages.length - 2].therapy = { state: 'pending' }; insTherapyWait(id, conv.messages.length - 2); }
        St.ins.putLocal(conv).then(function () { render(); insScroll(); insFollowRefresh(); if (!ev.stopped) return insDrain(id); }).catch(function (e) { showErr(plain(e)); });
        ui.insDsReq = false; // fights may have changed: the next block on screen re-fetches the datasets
        return;
      } else return;
      insPaint(id);
    });
  } catch (e) {
    // The phone's stream died (backgrounded, LTE drop) or the box says this chat is still answering: the box keeps going and saves the answer, so wait for it.
    if (insStream[id] === run && !regen && p.edit_index == null && (e.offline || e.busy || e instanceof TypeError || e.name === 'AbortError')) return insRecover(id, p, run);
    clearInterval(run.tick);
    if (insStream[id] === run) { delete insBusy[id]; delete insStream[id]; insFail[id] = { p: p, regen: !!regen }; // A silent regenerate or edit may have run on the box, so only his tap re-sends it.
      if ((!e.status || e.status >= 500 || e.status === 429) && !(e.timeout && (regen || p.edit_index != null))) insAutoSchedule(id); }
    // A retry is pending (the spinner shows): log the failure, but no error bar contradicting it. Once the tries run out it throws as before.
    if (insAuto[id] && insAuto[id].wait && insFail[id]) { console.error('insights failed, retrying:', e); St.logErr('insights', e); render(); return; }
    render(); throw e;
  }
}
// The box's copy has an answer after the `n` messages this device holds.
function insAnswered(c, n) { return !!c && c.messages.length > n && c.messages[c.messages.length - 1].role === 'assistant'; }
// Adopts the box's copy (it has the answer) and clears the failure.
function insAdopt(id, c) {
  delete c.busy; delete insBusy[id]; delete insStream[id]; delete insFail[id]; delete insAuto[id];
  return St.ins.putLocal(c).then(function () { render(); insScroll(); insFollowRefresh(); });
}
// Keeps the spinner and polls the box's copy every 3s until the answer is there; Retry shows only if the box stops answering, or after the box's own timeout.
async function insRecover(id, p, run) {
  var n = St.ins.local(id).messages.length, end = Date.now() + 250000, c, silent = 0;
  while (Date.now() < end && insStream[id] === run) {
    await new Promise(function (r) { setTimeout(r, 3000); });
    if (insStream[id] !== run) return;
    // Three unanswered checks in a row: the link is stalled, so stop spinning and offer Retry.
    try { c = await St.ins.peek(id); silent = 0; } catch (e) { if (e.timeout && ++silent >= 3) break; if (e instanceof TypeError || e.offline) continue; throw e; }
    if (insAnswered(c, n)) { clearInterval(run.tick); return insAdopt(id, c); }
    if (!c || !c.busy) break;
  }
  clearInterval(run.tick);
  if (insStream[id] === run) { delete insBusy[id]; delete insStream[id]; insFail[id] = { p: p, regen: false }; insAutoSchedule(id); }
  render();
}
// Automatic retry of a question that failed: after 5s, 20s and 60s, three tries per failure streak (reset by an answer). While one is
// pending the chat shows the spinner; offline it waits for the connection (insAutoKick). After the third the chat shows Not answered + Retry.
function insAutoDelays() { return (window.CYCLE_CONFIG && window.CYCLE_CONFIG.insAutoDelays) || [5000, 20000, 60000]; }
// Sends chat `id`'s unanswered question again (the failed POST, or the stored last question), whichever chat is on screen. The box dedupes `retry` and answers 429 busy while it still runs.
function insRetryId(id) {
  var f = insFail[id];
  if (f) return insGo(id, Object.assign({}, f.p, f.regen || f.p.edit_index != null ? {} : { retry: true }), f.regen);
  var conv = St.ins.local(id), m = conv && conv.messages[conv.messages.length - 1];
  if (!m || m.role !== 'user' || insBusy[id]) return null;
  var imgs = (m.images || []).filter(function (x) { return x.data; });
  return insGo(id, Object.assign({ conversation_id: id, message: m.text, upset: !!m.upset, retry: true, model: insModel(conv), gem: conv.gem || undefined }, imgs.length ? { images: imgs.map(function (x) { return { data: x.data, thumb: x.thumb }; }) } : {}), false);
}
// insGo started (an automatic or a tapped retry, or a new question): any pending automatic retry is moot, its count stays.
function insAutoHold(id) { var a = insAuto[id]; if (a) { clearTimeout(a.timer); a.timer = null; a.wait = false; } }
function insAutoSchedule(id) {
  var a = insAuto[id] || (insAuto[id] = { n: 0 });
  clearTimeout(a.timer); a.timer = null; a.wait = a.n < insAutoDelays().length;
  if (a.wait) a.timer = setTimeout(function () { a.timer = null; insAutoFire(id); }, insAutoDelays()[a.n]);
}
function insAutoFire(id) {
  var a = insAuto[id];
  if (!a || !a.wait || insBusy[id]) return;
  if (navigator.onLine === false) return; // waits; insAutoKick runs it when the connection is back
  a.n++; a.wait = false;
  var p = insRetryId(id);
  if (!p) render();
  // A failed try is already recorded by insGo (Not answered, or the next scheduled try), so the rejection carries nothing more to show.
  if (p) p.catch(function (e) { showErr(plain(e)); }); // insGo only rejects when no further automatic try is scheduled
}
function insAutoKick() { Object.keys(insAuto).forEach(function (id) { var a = insAuto[id]; if (a.wait && !a.timer) insAutoFire(id); }); }
// A chat opened on a question with no answer: if the box has it, show it; if the box is idle, ask once more (no further automatic tries).
async function insStuckOpen(id) {
  var a = insAuto[id] = { n: insAutoDelays().length, wait: true };
  var n = St.ins.local(id).messages.length, c;
  try { c = await St.ins.peek(id); } catch (e) { a.wait = false; render(); if (e instanceof TypeError || e.offline) return; throw e; }
  if (insAnswered(c, n)) return insAdopt(id, c);
  a.wait = false;
  if (!c || c.busy || insBusy[id]) { render(); return; }
  var p = insRetryId(id);
  if (p) p.catch(function () {}); else render();
}
// Back in the foreground or online: a failed question the box answered meanwhile shows its answer, no Retry.
function insRecoverFailed() {
  insAutoKick();
  return Promise.all(Object.keys(insFail).map(function (id) {
    var n = St.ins.local(id).messages.length;
    return St.ins.peek(id).then(function (c) { if (insFail[id] && !insBusy[id] && insAnswered(c, n)) return insAdopt(id, c); }).catch(function (e) { if (!(e instanceof TypeError || e.offline)) throw e; });
  }));
}
// ---- Insights photos. Picked photos are part of the draft: kept in kv under their own key (not in S.priv, they are too big) so a reload keeps them. ----
var INS_MAX_IMG = 4;
function insImgKey() { return 'insimg.' + St.me() + '.' + (St.ins.local(ui.insId) ? ui.insId : 'new'); }
function insImgSave() { return St.kv.set(insImgKey(), ui.insImgs.length ? JSON.stringify(ui.insImgs) : ''); }
function insImgClear(k) { ui.insImgs = []; return St.kv.set(k, ''); }
// Loads the draft's photos once per chat shown; until they arrive the composer simply has none.
function insImgSync() {
  var k = insImgKey(); if (ui.insImgK === k) return;
  ui.insImgK = k; ui.insImgs = [];
  St.kv.get(k).then(function (v) { if (ui.insImgK !== k || !v || ui.insImgs.length) return; ui.insImgs = JSON.parse(v); render(); });
}
// The answer arrived: the photos are safe on the box, so the local message keeps only thumb + id.
function insSpendImages(conv, ids) {
  var u = conv.messages.slice().reverse().filter(function (x) { return x.role === 'user'; })[0];
  (u && u.images || []).forEach(function (im, j) { delete im.data; if (ids && ids[j]) im.id = ids[j]; });
}
// A picked file -> {data: <=1600px JPEG, thumb: 256px JPEG}, both base64 without the data: prefix. The bitmap is already upright (EXIF applied).
function insShrink(file) {
  return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bm) {
    function enc(max, q) {
      var k = Math.min(1, max / Math.max(bm.width, bm.height)), cv = document.createElement('canvas'), cx;
      cv.width = Math.round(bm.width * k); cv.height = Math.round(bm.height * k);
      cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bm, 0, 0, cv.width, cv.height);
      return cv.toDataURL('image/jpeg', q).split(',')[1];
    }
    var o = { data: enc(1600, 0.85), thumb: enc(256, 0.7) }; bm.close(); return o;
  });
}
// The file input lives outside the rendered screen: a re-render while the iOS picker is open would otherwise orphan it and lose the change event.
function insFile() {
  var f = document.getElementById('insfile');
  if (f) return f;
  f = document.createElement('input'); f.type = 'file'; f.id = 'insfile'; f.accept = 'image/*'; f.multiple = true; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(f);
  f.addEventListener('change', guard(async function () {
    var files = Array.prototype.slice.call(f.files, 0, Math.max(0, INS_MAX_IMG - ui.insImgs.length)); f.value = '';
    if (!files.length) return;
    var k = insImgKey(); ui.insImgBusy = (ui.insImgBusy || 0) + files.length; render();
    try {
      var got = await Promise.all(files.map(insShrink));
      if (insImgKey() === k) { ui.insImgs = ui.insImgs.concat(got).slice(0, INS_MAX_IMG); await insImgSave(); }
    } finally { ui.insImgBusy -= files.length; render(); }
  }));
  return f;
}
insFile();
// Sends one question. `retry` re-asks the stored last question (the box skips re-saving it). The question is in the local chat
// and the draft is spent before any network call, so a failure leaves the words in the chat with Retry, never lost.
var insAskLock = {};
async function insAsk(text, upset, retry, opts) {
  text = String(text || '').trim(); if (!insBoot()) return;
  // Photos: the composer's (Send only), or, on a retry, the ones the stored last question still carries in full.
  var imgs = retry ? ((insLast() || {}).images || []).filter(function (x) { return x.data; }) : opts && opts.imgs ? (ui.insImgs || []).slice() : [];
  if (!text && !imgs.length) return;
  var id = ui.insId, dk = draftKey(), ik = insImgKey();
  ui.insFor = id; // this device already holds the whole chat: no server re-read after the answer // before putLocal: it turns a 'new' chat into a stored one and changes the key
  if (insBusy[id] || insAskLock[id]) return;
  if (navigator.onLine === false) { showErr('Offline'); return; } // draft untouched: it stays in the box
  insAskLock[id] = true; // held until the draft is spent and the answer is running: a second submit (key repeat, double tap) must not send again
  var now = new Date().toISOString(), conv = St.ins.local(id), model = insModel(conv);
  if (!conv) conv = { id: id, title: text.replace(/\s+/g, ' ').slice(0, 60) || 'Photo', created_at: now, updated_at: now, messages: [], local: true, model: model, gem: ui.insGem || undefined };
  if (!retry) { conv.messages.push(Object.assign({ role: 'user', text: text, upset: !!upset, at: now }, imgs.length ? { images: imgs.map(function (x) { return { thumb: x.thumb, data: x.data }; }) } : {})); conv.updated_at = now; }
  try {
    await St.ins.putLocal(conv);
    if (!retry && !(opts && (opts.vm || opts.queued))) { draftSent(dk); ui.d.ins_msg = ''; if (opts && opts.imgs) insImgClear(ik); } // voice mode never touches what he typed in the box
    if (opts && opts.saved) await opts.saved();
  } finally { delete insAskLock[id]; } // insGo below marks the chat busy synchronously, so there is no gap for a second send
  var texts = !retry && ui.insTexts; ui.insTexts = false; // the button is spent by the question it was on
  return insGo(id, Object.assign({ conversation_id: id, message: text, upset: !!upset, retry: !!retry, model: model, gem: conv.gem || undefined }, texts ? { texts: true } : {}, imgs.length ? { images: imgs.map(function (x) { return { data: x.data, thumb: x.thumb }; }) } : {}), false);
}
// Edit: everything after the edited message goes (here at once, on the box with the same POST), then the new question runs.
async function insEditSend(i) {
  var id = ui.insId, conv = St.ins.local(id), m = conv && conv.messages[i], text = String(val('ins_edit', m && m.text)).trim();
  if (!m || m.role !== 'user' || (!text && !(m.images && m.images.length)) || insBusy[id]) return;
  if (navigator.onLine === false) { showErr('Offline'); return; }
  conv.messages = conv.messages.slice(0, i); conv.messages.push(Object.assign({ role: 'user', text: text, upset: !!m.upset, at: new Date().toISOString() }, m.images ? { images: m.images } : {})); // the box keeps the photos of an edited message
  ui.insEdit = null; delete ui.d.ins_edit;
  await St.ins.putLocal(conv);
  return insGo(id, { conversation_id: id, message: text, edit_index: i, model: insModel(conv) }, false);
}
function insRegen() {
  var id = ui.insId, conv = St.ins.local(id);
  if (!conv || insBusy[id] || !conv.messages.length || conv.messages[conv.messages.length - 1].role !== 'assistant') return;
  if (navigator.onLine === false) { showErr('Offline'); return; }
  return insGo(id, { conversation_id: id, regenerate: true, model: insModel(conv) }, true);
}
function insLast() { var c = St.ins.local(ui.insId), m = c && c.messages[c.messages.length - 1]; return m && m.role === 'user' ? m : null; }
SCREEN.fights = function () {
  var all = L('fight_markers').slice().sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); }), totals = fightTotals(), days = fightView(totals);
  var rg = fightRange(totals), shown = all.filter(function (m) { var d = C.localDay(C.ms(m.at), tz()); return fightInRange(d, ui.fz || rg); });
  var menu = ui.fmenu ? '<div class="fscrim" data-a="fmenu"></div><div class="fmenu">' + ['1w', '1m', '3m', '1y', 'all'].map(function (k) { return '<span class="mi' + (!ui.fz && ui.fr === k ? ' on' : '') + '" data-a="fr:' + k + '">' + (k === 'all' ? 'All' : k.toUpperCase()) + '</span>'; }).join('') + '<hr>' +
    fightMonths(totals).map(function (ym) { return '<span class="mi mo' + (!ui.fz && ui.fr === ym ? ' on' : '') + '" data-a="fr:' + ym + '">' + fightMonthLabel(ym) + '</span>'; }).join('') + '</div>' : '';
  var pick = ui.fpick ? days.indexOf(ui.fpick) : -1;
  return phone('p2 fl', '<header class="hd"><div><h2>Fights</h2><p class="dl">' + all.length + '</p></div><div class="hrng"><span class="hchip' + (ui.fmenu ? ' open' : '') + '" data-a="fmenu" role="button" aria-label="Range">' + fightChipLabel() + ic('chev', 'sm') + '</span><span class="plus" data-a="go:fight" role="button" aria-label="Log fight">' + ic('plus') + '</span>' + menu + '</div></header>' +
    '<div class="zrow"' + (ui.fz ? '' : ' style="display:none"') + '>' + (ui.fz ? '<span class="zc" data-a="fzreset">' + fightLabel(ui.fz.a) + ' &ndash; ' + fightLabel(ui.fz.b) + ' &#x2715;</span>' : '') + '</div>' +
    '<section class="cv fcv">' + fightChartSvg(totals, days, null, pick < 0 ? null : pick) + '</section>' +
    '<div class="leg"><span><i class="f1"></i>Daily total</span><span><i class="av"></i>7-day avg</span></div>' +
    (shown.length ? '<section><div class="list">' + shown.map(fightRow).join('') + '</div></section>' : '<p class="empty">None</p>'));
};
// Drag on the chart: the selection redraws only the SVG (a full render would drop the pointer capture); letting go commits it.
(function () {
  var drag = null;
  function idx(e, host, n) {
    var r = host.querySelector('svg').getBoundingClientRect(), vx = (e.clientX - r.left) / r.width * FW;
    return Math.max(0, Math.min(n - 1, Math.floor((vx - FCL) / (FW - FCL - FCR) * n)));
  }
  function ctx(e) { var host = e.target.closest && e.target.closest('.fcv'); if (!host || !host.querySelector('svg')) return null; var t = fightTotals(), days = fightView(t); return { host: host, t: t, days: days, n: days.length }; }
  // pointerdown only records where the touch started. Replacing the SVG under the finger at pointerdown (the old code) stopped
  // iOS from scrolling the page on a vertical swipe that began on the chart (real iPhone, 2026-11-03). The chart redraws only
  // once the move is clearly sideways; a mostly-vertical first move hands the gesture to the page scroll (touch-action:pan-y).
  app.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var c = ctx(e); if (!c) return;
    var i = idx(e, c.host, c.n); drag = { a: i, b: i, moved: false, live: false, x: e.clientX, y: e.clientY };
  });
  app.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var c = ctx(e); if (!c) return;
    if (!drag.live) {
      // 8px: below that a finger is still a tap (guessed, matches the usual touch slop).
      var dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
      if (dx < 8 && dy < 8) return;
      if (dy > dx) { drag = null; return; }
      drag.live = true; ui.fpick = null; c.host.setPointerCapture(e.pointerId);
    }
    var i = idx(e, c.host, c.n); if (i === drag.b) return;
    if (i !== drag.a) drag.moved = true; drag.b = i;
    c.host.innerHTML = fightChartSvg(c.t, c.days, drag, null);
  });
  app.addEventListener('pointerup', function (e) {
    if (!drag) return;
    var c = ctx(e), d = drag; drag = null; if (!c) return;
    if (!d.live) { ui.fpick = c.days[idx(e, c.host, c.n)]; render(); return; } // never moved past the slop: a tap on a day
    var lo = Math.min(d.a, d.b), hi = Math.max(d.a, d.b);
    // 3+ days zooms; anything shorter is a tap on a day and shows its tooltip.
    if (d.moved && hi - lo >= 2) { ui.fz = { a: c.days[lo], b: c.days[hi] }; ui.fpick = null; }
    else ui.fpick = c.days[idx(e, c.host, c.n)];
    render();
  });
  app.addEventListener('pointercancel', function () { if (drag) { drag = null; render(); } });
})();

// ---- Progress tab: points, the shop, challenges and the calm streak ------------------------------------------------
SCREEN.progress = function () {
  var led = ledger(), k = calm(), chs = led.challenges.filter(function (c) { return !c.archived; }), arch = led.challenges.filter(function (c) { return c.archived; });
  function fr(l, v) { return '<div class="frow"><span class="lab0">' + l + '</span><span>' + v + '</span></div>'; }
  return phone('p2 td s4 ur', '<header class="hd"><div><h2>Progress</h2></div></header>' +
    '<div class="sum" data-a="go:points"><div><p class="lab">Balance</p><p class="big">' + led.balance + '</p></div><div class="r"><p class="lab">This week</p><p class="big">' + sg(led.current.net) + '</p></div>' + ic('chevr', 'chv') + '</div>' +
    '<div class="srow" data-a="go:shop"><span>Shop</span>' + ic('chevr', 'sm') + '</div>' +
    section('Calm streak', fr('Now', k.streak + (k.streak === 1 ? ' day' : ' days')) + fr('Best', k.best + (k.best === 1 ? ' day' : ' days')) + fr('Last 28 days', k.last28 + ' calm'), 'ro2') +
    section('Challenges', chs.length ? '<div class="deck">' + chs.map(chCard).join('') + '</div>' : '<p class="empty">None</p>') +
    '<div class="srow" data-a="newch"><span>New challenge</span>' + ic('plus', 'sm') + '</div>' +
    (arch.length ? section('Archived', '<div class="deck">' + arch.map(chCard).join('') + '</div>') : ''));
};

// ---- More: what has no tab ---------------------------------------------------------------------------------------
SCREEN.more = function () {
  var truths = L('items').filter(function (i) { return i.kind === 'truth' && i.recipient_id === St.me() && i.status === 'delivered' && !i.deleted_at; }).sort(byDelivered).slice(0, 3);
  var tr = truths.length ? truths.map(function (i) {
    var hl = C.heldLabel(i);
    return '<div class="tru"><p>' + esc(i.body) + '</p><p class="hm">' + (hl ? '<svg><use href="#hg"/></svg>' + hl + ' &middot; ' : '') + pnx(nameOf(i.sender_id)) + ' &middot; ' + dayName(C.localDay(C.ms(i.delivered_at), tz())) + '</p></div>';
  }).join('') : '<p class="empty">None</p>';
  function row(label, a) { return '<div class="srow" data-a="' + a + '"><span>' + label + '</span>' + ic('chevr', 'sm') + '</div>'; }
  return phone('p2 s4 ur', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>More</h2></div></header>' +
    '<section><p class="lab">Truths</p>' + tr + '</section>' +
    row('Cycle', 'go:cycle') + row('Raise issue', 'go:issues') + row('Dropped', 'go:dropped') + row('Settings', 'go:settings') + (S.deadLetters.length || S.notBacked || ui.clips.length || S.items.length ? row('Not sent', 'go:deadletters') : ''));
};

// What's new: every entry of cycle-updates.js, newest first, 30 at a time (the sentinel loads the next 30), as a bulleted list under one
// date heading per local day. A heading prints only when the day differs from the previous entry's, counted over ALL entries rather than the
// rendered slice, so a day split by a chunk boundary is never headed twice. A "Seen" divider marks where the previous visit ended
// (ui.updPrev), possibly mid-day (the day's heading is not repeated after it); none when everything or nothing is new.
// An entry with `more` is tappable (one open at a time, ui.updOpen = its index in the full list) and shows that text under its line.
SCREEN.updates = function () {
  var all = window.CYCLE_UPDATES, prev = ui.updPrev;
  function day(u) { return C.localDay(C.ms(u.at), tz()); }
  var html = all.slice(0, ui.updShown).map(function (u, i) {
    var head = !i || day(u) !== day(all[i - 1]) ? '<p class="lab ud">' + fmtShort(day(u)) + '</p>' : '';
    var div = prev && i && C.ms(all[i - 1].at) > prev && C.ms(u.at) <= prev ? '<p class="lab sn">Seen ' + fmtShort(C.localDay(prev, tz())) + '</p>' : '';
    var open = u.more && ui.updOpen === i;
    return div + head + '<div class="ue' + (open ? ' on' : '') + '"' + (u.more ? ' data-a="updopen:' + i + '"' : '') + '><i class="bd"></i><div class="ub"><p>' + esc(u.text) + '</p>' +
      (open ? '<p class="um">' + esc(u.more) + '</p>' : '') + '</div>' + (u.more ? ic('chevr', 'ca') : '') + '</div>';
  }).join('');
  return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>What&rsquo;s new</h2></div></header><div class="ulist">' + html + '</div>' + (ui.updShown < all.length ? '<div id="updmore"></div>' : ''));
};
// Watches the sentinel under the What's new list; a render replaces it, so every render re-arms the observer.
var updIO = null;
function updObserve() {
  if (updIO) updIO.disconnect();
  var s = document.getElementById('updmore'); if (!s) return;
  updIO = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { ui.updShown += 30; render(); } }, { root: document.querySelector('.scr') });
  updIO.observe(s);
}

// Asks I dropped before they went out. Restore puts one back on hold, where it shows as "Still send?" again.
SCREEN.dropped = function () {
  var list = myItems().filter(function (i) { return i.status === 'dropped'; }).sort(function (a, b) { return C.ms(b.created_at) - C.ms(a.created_at); });
  return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Dropped</h2></div></header>' +
    (list.length ? '<div class="lst">' + list.map(function (i) {
      return '<div class="rem c"><div><p>' + esc(itemTitle(i)) + '</p><small>To ' + pn() + ' &middot; ' + fmtDay(C.localDay(C.ms(i.created_at), tz())) + '</small></div><div class="rt"><span class="lnk" data-a="restore:' + i.id + '">Restore</span></div></div>';
    }).join('') + '</div>' : '<p class="empty">None</p>'));
};

SCREEN.settings = function () {
  var hrs = [[0, 'None'], [60, '1h'], [120, '2h'], [720, '12h'], [1440, '24h']];
  var upd = C.updatesCount({ entries: window.CYCLE_UPDATES, seen: prefs().updatesSeen || 0 });
  function hold(kind) { return '<div class="hrw2"><span class="hl0">' + KIND[kind] + '</span>' + seg(hrs, C.holdMinutes(S.couple, kind), 'hold' + kind, 'h5') + '</div>'; }
  return phone('p2 s5 st', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Settings</h2></div></header>' +
    '<section class="grp"><p class="lab">Holds<span class="tag">Shared</span></p>' + hold('truth') + hold('ask') + '</section>' +
    (St.hasNative ? '<div class="srow" data-a="facelock"><span>Face ID</span><span class="val">' + (ui.lockOn ? 'On' : 'Off') + '</span></div>' : '') +
    '<div class="srow" data-a="go:updates"><span>What&rsquo;s new</span>' + (upd ? '<span class="val">' + upd + '</span>' : ic('chevr', 'sm')) + '</div>' +
    (ui.shell >= 6 ? '<div class="srow" data-a="go:recordings"><span>Recordings</span>' + ic('chevr', 'sm') + '</div>' : '') +
    '<div class="srow" data-a="export"><span>Export</span>' + ic('chevr', 'sm') + '</div>' +
    '<div class="srow" data-a="errlog"><span>Errors</span><span class="val">' + S.errLog.length + '</span></div>' +
    (ui.errOpen ? '<pre class="errlog" data-a="errcopy">' + (esc(St.errLogText()) || 'None') + '</pre>' : '') +
    '<span class="ghost out" data-a="signout">Sign out</span>');
};

// ---- points family --------------------------------------------------------------------------------
SCREEN.points = function () {
  var led = ledger(), days = {};
  Object.keys(led.weeks).forEach(function (w) { Object.keys(led.weeks[w].days).forEach(function (d) { days[d] = days[d] || []; days[d] = days[d].concat(led.weeks[w].days[d].lines); }); });
  led.spends.forEach(function (s) { var rw = S.rows.rewards[s.reward_id]; (days[s.day] = days[s.day] || []).push({ pts: s.pts, label: 'Redeemed', who: rw ? rw.name : '' }); });
  // Same-day lines arrive in member-iteration order, which differs per phone; sort so both
  // partners read an identical ledger.
  Object.keys(days).forEach(function (d) { days[d].sort(function (a, b) { return b.pts - a.pts || a.label.localeCompare(b.label) || String(a.who).localeCompare(String(b.who)); }); });
  var html = Object.keys(days).sort().reverse().map(function (d) {
    var net = days[d].reduce(function (a, l) { return a + l.pts; }, 0);
    return '<div class="day"><div class="dh"><p class="lab">' + fmtDay(d) + '</p><p class="s">' + sg(net) + '</p></div>' + days[d].map(function (l) {
      return '<div class="ln' + (l.pts < 0 ? ' ls' : '') + '"' + (l.fight ? ' data-a="openfight:' + l.fight + '"' : '') + '><span class="am">' + sg(l.pts) + '</span><p class="t">' + esc(l.label) + (l.who ? ' <span>&middot; ' + esc(l.who) + '</span>' : '') + '</p>' + (l.fight ? ic('chevr', 'chv') : '') + '</div>';
    }).join('') + '</div>';
  }).join('');
  return phone('pts', '<header class="hd"><div>' + ptsBack(backLabel()) + '<h2>Points</h2></div><span class="hbtns"><span class="qb" data-a="go:strategy" role="button" aria-label="How points get earned">?</span><span class="pillb" data-a="go:shop">Shop</span></span></header>' +
    '<div class="sum"><div><p class="lab">Balance</p><p class="big" id="balance">' + led.balance + '</p></div><div class="r"><p class="lab">This week</p><p class="big">' + sg(led.current.net) + '</p></div></div>' + '<div class="ledger">' + (html || '<p class="empty">None</p>') + '</div>');
};

// Mon-first weeks from the challenge's start week, at most the last five. A streak is one connected band: .s / .e round a run's ends within its row (so also at row wraps);
// a hit day is an empty dim cell; days before the start or after today are dots.
function challengeCal(c, today) {
  var byDay = {}; c.days.forEach(function (x) { byDay[x.d] = x; });
  var last = C.weekStart(today), first = C.addDays(last, -28), html = '<span></span>' + ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(function (w) { return '<span class="wk">' + w + '</span>'; }).join('');
  if (C.weekStart(c.start) > first) first = C.weekStart(c.start);
  for (var w = 0; w <= C.dayDiff(first, last) / 7; w++) {
    var ws = C.addDays(first, w * 7), run = [];
    for (var i = 0; i < 7; i++) run.push(byDay[C.addDays(ws, i)]);
    html += '<span class="wl">' + fmtShort(ws) + '</span>' + run.map(function (x, i) {
      var d = C.addDays(ws, i), t = d === today ? ' t' : '';
      if (!x) return '<span class="cx n' + t + '">&middot;</span>';
      if (!x.n) return '<span class="cx g k' + t + '"></span>';
      var s = i === 0 || !run[i - 1] || !run[i - 1].n, e = i === 6 || !run[i + 1] || !run[i + 1].n;
      return '<span class="cx b' + (s ? ' s' : '') + (e ? ' e' : '') + (x.bonus ? ' bn' : '') + t + '">' + x.n + '</span>';
    }).join('');
  }
  var m0 = MON[+first.split('-')[1] - 1], m1 = MON[+today.split('-')[1] - 1];
  return '<div><p class="lab">' + (m0 === m1 ? m0 : m0 + ' &ndash; ' + m1) + '</p><div class="ccal">' + html + '</div></div>';
}

SCREEN.newch = function () {
  var me = St.myMember(), pa = St.partner(), forId = val('chfor', pa.user_id), br = val('chbr', 'tap');
  function tile(m) { return '<div class="tile' + (forId === m.user_id ? ' on' : '') + '" data-a="chfor:' + m.user_id + '"><i>' + esc(m.name.charAt(0).toUpperCase()) + '</i>' + (m.user_id === me.user_id ? 'Me' : esc(m.name)) + '</div>'; }
  function row(k, l) { return '<div class="orow' + (br === k ? ' on' : '') + '" data-a="chbr:' + k + '"><span class="rd"></span><span class="t">' + l + '</span></div>'; }
  return phone('pts cdet', '<header class="hd"><div>' + ptsBack(backLabel()) + '<h2>New</h2></div></header>' +
    '<div><p class="lab">Name</p>' + inp('chname').replace('class="inp"', 'class="inp fill"') + '</div>' +
    '<div><p class="lab">For</p><div class="tiles">' + tile(pa) + tile(me) + '</div></div>' +
    '<div><p class="lab">Breaks on</p><div class="opt3">' + row('hit', 'Hit') + row('tap', 'Tap') + '</div></div>' +
    '<div class="pin"><div class="save' + (val('chname').trim() ? '' : ' dis') + '" id="chnew" data-a="chnew">Save</div></div>');
};

// A challenge's break row for today, live or (with live=true) only when live and mine. All rows incl. soft-deleted ones
// are read from S.rows so a deleted one can be revived in place: (challenge, day) is unique on the server.
function todayBreakRow(chId) {
  return Object.keys(S.rows.challenge_breaks).map(function (k) { return S.rows.challenge_breaks[k]; }).filter(function (b) { return b.challenge_id === chId && b.day === today(); })[0] || null;
}
function todayBreak(chId, mineOnly) {
  var b = todayBreakRow(chId);
  return b && !b.deleted_at && (!mineOnly || b.by === St.me()) ? b : null;
}
// A logged day in the goal challenge's list: date and the one-line summary, with whether the answers are in yet.
function logRowHtml(x) {
  var st = noteState(parseNote(x.note)), nw = rdUnseen(x);
  return '<div class="rdrow" data-a="chlogview:' + esc(x.id) + '"><div class="mid"><p class="rdl1"><b>' + dayName(x.day) + ' ' + fmtShort(x.day) + '</b><span>' + esc(noteSummary(x.note)) + '</span></p>' +
    (st || nw ? '<p class="s rdst' + (st === 'pend' ? ' pend' : '') + '">' + (st ? (st === 'in' ? 'Answers in' : 'Answers pending') : '') + (st && nw ? ' &middot; ' : '') + (nw ? '<span class="rdnw">' + nw + ' new</span>' : '') + '</p>' : '') + '</div>' + ic('chevr', 'chv') + '</div>';
}
function logViewHead(row) {
  var m = parseNote(row.note), st = noteState(m), sum = m.structured ? noteSummary(row.note) : '';
  return '<div class="bsh"><div class="rdhd"><h3>' + dayName(row.day) + ' ' + fmtShort(row.day) + '</h3>' + (sum || st ? '<p class="rdmeta">' + (sum ? '<span>' + esc(sum) + '</span>' : '') + (st ? '<span class="rdst' + (st === 'pend' ? ' pend' : '') + '">' + (st === 'in' ? 'Answers in' : 'Answers pending') + '</span>' : '') + '</p>' : '') + '</div><span class="xb" data-a="sheet:close">&#x2715;</span></div>';
}
// Past months of a repeating goal challenge: month, count/goal, signed points, newest first.
function pastMonths(c) {
  return c.past.length ? '<div class="rdlist">' + c.past.map(function (m) {
    return '<div class="rdrow"><div class="mid"><p class="rdl1"><b>' + MON[+m.month.split('-')[1] - 1] + ' ' + m.month.slice(0, 4) + '</b><span>' + m.count + '/' + m.goal + '</span></p><p class="s rdst' + (m.status === 'failed' ? ' pend' : '') + '">' + (m.status === 'done' ? 'Done' : m.status === 'failed' ? 'Failed' : 'Partial') + ' ' + sg(m.paid) + '</p></div></div>';
  }).join('') + '</div>' : '';
}
SCREEN.challenge = function () {
  var c = ledger().challenges.filter(function (x) { return x.id === ui.chId; })[0];
  if (!c) return bounce('progress');
  var tap = c.breaks_on === 'tap', goal = c.breaks_on === 'goal';
  var logRow = ui.sheet && ui.sheet.id ? S.rows.challenge_days[ui.sheet.id] : null;
  var sh = ui.sheet && ui.sheet.type === 'chlog' ? sheet('t3', '<div class="bsh"><h3>Log today</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="lab">Note</p>' + micField('chlognote', 'What did you do?', 'chlogsave') + '<div class="acts" style="margin-top:44px"><div class="save" data-a="chlogsave">Save</div></div>')
    : ui.sheet && ui.sheet.type === 'chlogview' && logRow ? sheet('t3 nlogview', logViewHead(logRow) + '<div class="rdbody" data-k="' + esc(logRow.id) + '">' + noteReader(logRow.note, logRow.id) + '</div>' + (c.for_user === St.me() || (c.for_user == null && logRow.by === St.me()) ? '<div class="acts"><div class="save" data-a="chlogedit:' + esc(logRow.id) + '">Edit</div></div>' : ''))
    : ui.sheet && ui.sheet.type === 'chlogedit' && logRow ? sheet('t3', '<div class="bsh"><h3>' + fmtShort(logRow.day) + '</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="lab">Note</p>' + micField('chlognote', 'What did you do?', 'chlogeditsave') + '<div class="acts" style="margin-top:44px"><div class="save" data-a="chlogeditsave">Save</div><div class="tdrop" data-a="chlogdelq">Delete</div></div>')
    : ui.sheet && ui.sheet.type === 'chlogdel' && logRow ? sheet('t3', '<div class="bsh"><h3>Delete ' + fmtShort(logRow.day) + '?</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><div class="acts" style="margin-top:44px"><div class="save" data-a="chlogdel">Delete</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>')
    : ui.sheet && ui.sheet.type === 'broke' ? sheet('t3', '<div class="bsh"><h3>Broke it</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="lab">Note</p>' + inp('brnote', 'Optional').replace('class="inp"', 'class="inp fill"') + '<div class="acts" style="margin-top:44px"><div class="save" data-a="brsave">Save</div></div>')
    : ui.sheet && ui.sheet.type === 'chedit' ? sheet('', '<div class="bsh"><h3>Edit</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="lab">Name</p>' + inp('chname').replace('class="inp"', 'class="inp fill"') + '<div class="acts"><div class="save" data-a="chsave">Save</div><div class="tdrop" data-a="charch">' + (c.archived ? 'Unarchive' : 'Archive') + '</div></div>') : '';
  function stat(l, v) { return '<div><p class="lab">' + l + '</p><p class="big">' + v + '</p></div>'; }
  var R = C.RULES, streakRule = today() < R.REBAL_DAY ? '+1, +2, +3&hellip; up to +' + R.STREAK_CAP + ' a day, plus +' + R.STREAK_WEEK_OLD + ' every week and +' + R.STREAK_MONTH + ' every month!' : '+1 a day in week 1, +2 in week 2&hellip; up to +' + R.STREAK_CAP + ' a day, plus +' + R.STREAK_MONTH + ' every 30 days';
  var rules = '<div class="rules"><p class="rule">' + streakRule + '</p>' + (tap ? '' : '<p class="rule">A hit: &minus;' + R.HIT_FIRST + ', then &minus;' + R.HIT_LATER + ' for each more that day. A .5 is half.</p>') + '</div>';
  var notes = L('challenge_days').filter(function (x) { return x.challenge_id === c.id && !x.deleted_at; }).sort(function (a, b) { return a.day < b.day ? 1 : -1; });
  function goalBody() { var open = c.opens <= today(); return '<p class="rule">' + esc(c.rule || '') + '</p>' + (c.accepted && open
    ? '<div class="four g">' + stat('Days', c.count + '/' + c.goal_days) + stat('Due', monDay(c.deadline)) + stat('Reward', sg(c.goal_earn)) + (c.repeat ? '' : stat('Miss', sg(-c.goal_miss))) + '</div>' + challengeCal(c, today()) + pastMonths(c) +
      (notes.length ? '<div class="rdlist">' + notes.map(logRowHtml).join('') + '</div>' : '') +
      (c.for_user === St.me() && c.status === 'active' && !c.logged_today ? '<div class="pin"><div class="save" data-a="chlog">Log today</div></div>' : '')
    : '<div class="four g">' + stat(open ? 'Days' : 'Starts', open ? '0/' + c.goal_days : monDay(c.opens)) + stat('Due', monDay(c.deadline)) + stat('Reward', sg(c.goal_earn)) + (c.repeat ? '' : stat('Miss', sg(-c.goal_miss))) + '</div>' + (c.accepted ? '' : c.for_user === St.me() ? '<div class="save" data-a="chaccept">Accept</div>' : '<p class="lab">Waiting for ' + esc(nameOf(c.for_user)) + '</p>')); }
  // Ping: only on the partner's challenge, until it is done or failed (not started counts). Pinned with Broke it when both show.
  // Today's break, if I tapped it: the one a mis-tap can be taken back from.
  var myBreak = todayBreak(c.id, true);
  var pinged = pingedToday(c.id), canPing = c.for_user !== St.me() && c.status !== 'done' && c.status !== 'failed';
  var pingBtn = canPing ? '<div class="ghost' + (pinged ? ' dis' : '') + '"' + (pinged ? '' : ' data-a="chping:' + c.id + '"') + '>' + (pinged ? 'Pinged' : 'Ping') + '</div>' : '';
  var pinger = pingBtn ? '<div class="pin">' + pingBtn + '</div>' : '';
  var body = goal ? goalBody() + pinger : c.accepted
    ? '<div class="four">' + stat('Day', c.day) + stat('Tonight', sg(c.tonight)) + stat('Best', c.best) + stat('Earned', c.earned) + '</div>' + challengeCal(c, today()) + rules + (tap && !c.broken_today ? '<div class="pin"><div class="ghost" data-a="broke">Broke it</div>' + pingBtn + '</div>' : tap && myBreak ? '<div class="pin"><div class="ghost" data-a="brundo">Undo break</div>' + pingBtn + '</div>' : pinger)
    : rules + (c.for_user === St.me() ? '<div class="save" data-a="chaccept">Accept</div>' : '<p class="lab">Waiting for ' + esc(nameOf(c.for_user)) + '</p>') + pinger;
  return phone('pts cdet', '<header class="hd"><div>' + ptsBack(backLabel()) + '<h2>' + esc(c.name) + '</h2></div><span class="pillb" data-a="chedit">Edit</span></header>' + body, { sheet: sh });
};

// How points get earned (screen key `strategy`): what earns and what costs, with live values from the rows and C.RULES; this month's points from the ledger lines.
SCREEN.strategy = function () {
  var led = ledger(), R = C.RULES, mo = led.today.slice(0, 7), cs = led.challenges.filter(function (c) { return !c.archived; });
  var goals = cs.filter(function (c) { return c.breaks_on === 'goal'; }), streaks = cs.filter(function (c) { return c.breaks_on !== 'goal' && c.accepted; });
  var work = {}, good = {}; goals.concat(led.challenges.filter(function (c) { return c.archived && c.breaks_on === 'goal'; })).forEach(function (c) { work[c.name] = true; });
  led.challenges.filter(function (c) { return c.breaks_on !== 'goal'; }).forEach(function (c) { good[c.name] = true; });
  ['Calm day', 'Week without a fight', 'Week without hitting', 'Month without hitting'].forEach(function (l) { good[l] = true; });
  var m = { work: 0, good: 0, other: 0, lost: 0 };
  Object.keys(led.weeks).forEach(function (w) { Object.keys(led.weeks[w].days).forEach(function (d) {
    if (d.slice(0, 7) !== mo) return;
    led.weeks[w].days[d].lines.forEach(function (l) { if (l.pts < 0) m.lost += l.pts; else if (work[l.label]) m.work += l.pts; else if (good[l.label]) m.good += l.pts; else m.other += l.pts; });
  }); });
  var top = L('rewards').filter(function (r) { return !r.archived; }).sort(function (a, b) { return b.price - a.price; })[0];
  function amt(n) { return n < 0 ? '−' + num(-n) : num(n); }
  function ln(v, t, r) { return '<div class="ln' + (v.charAt(0) === '−' ? ' ls' : '') + '"><span class="am">' + v + '</span><p class="t">' + t + '</p>' + (r ? '<span class="rt">' + r + '</span>' : '') + '</div>'; }
  function head(t, k) { return '<div class="dh"><p class="lab">' + t + '</p>' + (k ? '<span class="q" data-a="qtip:' + k + '"><b>?</b></span>' : '') + '</div>'; }
  function steps(vals, labels, cur, cls) {
    var mx = Math.max.apply(null, vals);
    return '<div class="stairs ' + cls + '">' + vals.map(function (v, i) {
      return '<div class="stp' + (cur === i + 1 ? ' on' : cur > i + 1 ? ' dn' : '') + '" data-step="' + (i + 1) + '" data-v="' + v + '"><span class="v">' + sg(v) + '</span><i style="height:' + Math.round(16 + 84 * v / mx) + 'px;--i:' + i + '"></i><span class="w">' + labels[i] + '</span></div>';
    }).join('') + '</div>';
  }
  var earned = m.work + m.good + m.other, out = -m.lost, tot = earned + out;
  var seg = function (v) { return tot > 0 ? Math.max(0, v) / tot * 100 : 0; };
  var hero = '<div class="hero"><p class="lab">Balance</p><p class="big" id="balance">' + amt(led.balance) + '</p></div>';
  var g0 = goals[0];
  var intro = '<p class="intro">How you earn points, how you lose them, and how far the big one is.</p>';
  var month = '<div class="day">' + head(MONTHS[+mo.slice(5) - 1] + ' so far', 'month') +
    '<p class="net" id="net">' + amt(earned + m.lost) + '</p>' +
    '<div class="mtr"><div class="mbar"><i class="w" style="width:' + seg(m.work) + '%"></i><i class="g" style="width:' + seg(m.good) + '%"></i><i class="o" style="width:' + seg(m.other) + '%"></i><i class="l" style="width:' + seg(out) + '%"></i></div></div>' +
    '<div class="ends"><span>In ' + sg(earned) + '</span><span>Out ' + sg(m.lost) + '</span></div>' +
    '<div class="vals"><div class="vr"><b class="sw w"></b><span>The work</span>' + (g0 ? '<em>' + (g0.count >= g0.goal_days ? 'paid' : (g0.goal_days - g0.count) + (g0.goal_days - g0.count === 1 ? ' day' : ' days') + ' to payday') + '</em>' : '') + '<strong>' + sg(m.work) + '</strong></div>' +
    '<div class="vr"><b class="sw g"></b><span>No fights, no hitting</span><strong>' + sg(m.good) + '</strong></div><div class="vr"><b class="sw o"></b><span>Extras</span><strong>' + sg(m.other) + '</strong></div>' +
    '<div class="vr"><b class="sw l"></b><span>Lost</span><strong>' + sg(m.lost) + '</strong></div></div></div>';
  var work$ = goals.map(function (c) {
    var dots = ''; for (var i = 0; i < c.goal_days; i++) dots += '<b class="dot' + (i < c.count ? ' on' : '') + '" style="--i:' + i + '"></b>';
    return '<div class="day goal">' + head('The work', 'work') + '<p class="gn">' + esc(c.name) + '<span>' + (c.count >= c.goal_days ? c.goal_days + ' done, paid' : c.count + ' down, ' + (c.goal_days - c.count) + ' to go') + '</span></p>' +
      '<div class="dots" data-on="' + Math.min(c.count, c.goal_days) + '">' + dots + '<span class="prize">' + sg(c.goal_earn) + '</span></div></div>';
  }).join('');
  var wk = [], wl = []; for (var w = 1; w <= R.STREAK_CAP; w++) { wk.push(w); wl.push(w === R.STREAK_CAP ? w + '+' : '' + w); }
  var stk = streaks.map(function (c) {
    var cur = c.day ? Math.min(Math.ceil(c.day / 7), R.STREAK_CAP) : 0, fin = c.day ? (c.day - 1) % 30 : 0;
    return '<div class="day">' + head('No hitting streak', 'hitting') + steps(wk, wl, cur, 'ten') +
      '<div class="mon"><div class="mtrk"><i style="width:' + fin / 30 * 100 + '%"></i></div><span class="prize">' + sg(R.STREAK_MONTH) + '<small>every 30 days</small></span></div></div>';
  }).join('');
  var fv = [], fl = [], fcur = led.freeStreak, top4 = R.FREE_WEEK_CAP / R.FREE_WEEK_STEP;
  for (var f = 1; f <= top4; f++) { fv.push(f * R.FREE_WEEK_STEP); fl.push(f === top4 ? f + '+' : '' + f); }
  var fcurW = fcur ? Math.min(Math.floor(fcur / 7) + 1, top4) : 0;
  var free = '<div class="day">' + head('Fight-free weeks', 'fights') + steps(fv, fl, fcurW, 'four4') + '</div>';
  var fights = Object.keys(R.FIGHT_COST).map(function (k, i) { return '<div class="fc" style="--k:' + i + ';--i:' + i + '"><b>' + sg(-R.FIGHT_COST[k]) + '</b><span>' + k + '</span></div>'; }).join('');
  var hits = [[-R.HIT_FIRST, 'First hit'], [-R.HIT_LATER, 'Later hit'], [-Math.ceil(R.HIT_FIRST / 2), 'Light hit']].map(function (h, i) { return '<div class="hc" style="--i:' + i + '"><b>' + sg(h[0]) + '</b><span>' + h[1] + '</span></div>'; }).join('');
  var lose = '<div class="day">' + head('What costs points', 'ouch') + '<div class="fights">' + fights + '</div><p class="rule">Hit</p><div class="hitc">' + hits + '</div></div>';
  var also = '<div class="day">' + head('Bonus bits', 'extras') + ln(sg(R.CALM_PAY), 'Calm day') + ln(sg(5), 'Repair within 48h') + ln(sg(1), 'Fight logged') + ln('', 'To-dos, habits', 'Per item') + '</div>';
  // The reward progress block is one function so a new design can replace it.
  function bigOne() {
    if (!top) return '';
    var pct = top.price > 0 ? Math.max(0, Math.min(1, led.balance / top.price)) * 100 : 0, two = /implant|breast|boob/i.test(top.name), cx = two ? [85, 257] : [171];
    var svg = cx.map(function (x, n) {
      return '<clipPath id="bo' + n + '"><circle cx="' + x + '" cy="75" r="70"/></clipPath><circle cx="' + x + '" cy="75" r="70" fill="#16161a"/><g clip-path="url(#bo' + n + ')"><rect class="g" x="' + (x - 70) + '" y="5" width="140" height="140" fill="#ff2e88" style="transform:scaleY(' + pct / 100 + ')"/></g><circle cx="' + x + '" cy="75" r="70" fill="none" stroke="#ff2e88" stroke-width="3"/>';
    }).join('') + '<rect x="127" y="55" width="88" height="40" rx="20" fill="#0a0a0a" stroke="#ff2e88" stroke-width="3"/><text x="171" y="83" text-anchor="middle" font-family="Archivo Black" font-size="22" fill="#fff">' + Math.round(pct) + '%</text>';
    return '<div class="day big1">' + head('The big one') + '<h3 class="bh">Funding in progress</h3><svg class="meter" data-pct="' + Math.round(pct) + '" data-circles="' + cx.length + '" viewBox="0 0 342 150" width="100%">' + svg + '</svg><div class="pend"><span>' + esc(top.name) + '</span><span>' + num(top.price) + '</span></div>' +
      '<div class="two"><div><div class="s">Balance</div><div class="bn">' + amt(led.balance) + '</div></div><div class="r"><div class="s">To go</div><div class="bn tg">' + num(Math.max(0, top.price - led.balance)) + '</div></div></div>' + (pct >= 100 ? '<div class="paid">Paid in full</div>' : '') + '</div>';
  }
  return phone('pts', '<header class="hd"><div>' + ptsBack(backLabel()) + '<h2 class="long">How points get earned</h2></div></header><div class="sv' + (lastKey.split('|')[0] === 'strategy' ? '' : ' play') + '">' + hero + intro + month + work$ + stk + free + also + lose + bigOne() + '</div>');
};

var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// The "?" sheet on the How points get earned screen: short text per section, values from RULES and the goal rows.
function strategyTipSheet() {
  var R = C.RULES, led = ledger(), goals = led.challenges.filter(function (c) { return !c.archived && c.breaks_on === 'goal'; }), g = goals[0], k = ui.sheet.k, title, body;
  var free = []; for (var f = 1; f * R.FREE_WEEK_STEP < R.FREE_WEEK_CAP; f++) free.push(sg(f * R.FREE_WEEK_STEP));
  if (k === 'month') { title = MONTHS[+led.today.slice(5, 7) - 1] + ' so far'; body = ['One bar for the month. The left side is what you\'ve earned, the striped part is what fights and hits took back. The number is what\'s left.' + (g ? ' The work pays out in one go the day you hit ' + g.goal_days + '.' : '')]; }
  else if (k === 'work') { title = 'The work'; body = goals.map(function (c) { return 'This is the big one. ' + c.goal_days + ' days of ' + esc(c.name) + (c.repeat ? ' in a month' : '') + ' = ' + sg(c.goal_earn) + '.' + (c.repeat ? ' Miss a few and you still get most of it: each missed day costs ' + R.MONTH_MISS + ' days\' worth. Do none and it\'s ' + sg(Math.round(c.goal_earn * (1 - R.MONTH_MISS))) + ', so don\'t do that. Fresh start every month.' : ''); }); }
  else if (k === 'hitting') { title = 'No hitting streak'; body = ['Every day without hitting pays, and it keeps going up. Week 1 is ' + sg(1) + ' a day, week 2 is ' + sg(2) + ', all the way to ' + sg(R.STREAK_CAP) + ' a day. 30 days in a row? That\'s ' + sg(R.STREAK_MONTH) + ' on top. A hit sends you back to week 1.']; }
  else if (k === 'fights') { title = 'Fight-free weeks'; body = ['A whole week without a fight pays ' + free[0] + '. Do it again: ' + free.slice(1).join('. Then ') + '. Then ' + sg(R.FREE_WEEK_CAP) + ' every week after that. A fight starts the count over. Calm days pay ' + sg(R.CALM_PAY) + ' each too.']; }
  else if (k === 'extras') { title = 'Bonus bits'; body = ['Small stuff adds up. To-dos and habits pay whatever they\'re worth.']; }
  else { title = 'What costs points'; body = ['Fights cost more the bigger they get. First hit of the day is ' + sg(-R.HIT_FIRST) + ', each one after is ' + sg(-R.HIT_LATER) + '. Light ones cost half.']; }
  return sheet('cf nf', '<div class="bsh"><h3>' + title + '</h3><span class="x" data-a="sheet:close">&#x2715;</span></div>' + body.map(function (t) { return '<p class="tipt">' + t + '</p>'; }).join(''));
}

SCREEN.shop = function () {
  var led = ledger(), pend = L('redemptions').filter(function (r) { return r.status === 'pending'; });
  var items = L('rewards').filter(function (r) { return !r.archived; }).sort(function (a, b) { return a.price - b.price; }).map(function (r) {
    var isP = pend.some(function (p) { return p.reward_id === r.id; });
    return '<div class="it' + (r.price > led.balance ? ' no' : '') + (ui.shopEdit ? ' ed' : '') + '" data-a="reward:' + r.id + '"><span class="rthumb">' + artSvg(r.art, 'row') + '</span><span class="nm">' + esc(r.name) + '</span><span class="pr">' + (isP ? 'Pending' : r.price) + '</span></div>';
  }).join('');
  var sh = '', rr = ui.sheet && S.rows.rewards[ui.sheet.id];
  if (ui.sheet && ui.sheet.type === 'redeem' && rr && !rr.archived) {
    var r = rr;
    sh = sheet('', '<div class="bsh"><h3>' + esc(r.name) + '</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div>' + '<div class="rart">' + artSvg(r.art, 'big') + '</div>' + '<p class="ask">Spend ' + r.price + '?</p><p class="to">' + led.balance + ' &rarr; ' + (led.balance - r.price) + '</p><div class="acts"><div class="save" data-a="redeem:' + r.id + '">Ask ' + pn() + '</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'editreward' && rr && !rr.archived) {
    sh = sheet('', '<div class="bsh"><h3>Edit</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div>' + '<p class="lab">Reward</p>' + inp('rname').replace('class="inp"', 'class="inp fill"') + '<div class="frow"><span class="lab0">Price</span><input class="inp" type="number" inputmode="numeric" min="0" data-d="rprice" value="' + esc(val('rprice')) + '"></div><div class="acts"><div class="save" data-a="savereward">Save</div><div class="tdrop" data-a="rewardarch:' + rr.id + '">Archive</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'redcancel' && S.rows.redemptions[ui.sheet.id] && S.rows.redemptions[ui.sheet.id].status === 'pending') {
    var cr = S.rows.rewards[S.rows.redemptions[ui.sheet.id].reward_id];
    sh = sheet('t3', '<div class="bsh"><h3>' + esc(cr ? cr.name : '') + '</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="ask">Cancel the ask?</p><div class="acts" style="margin-top:44px"><div class="save" data-a="redcancel:' + ui.sheet.id + '">Cancel ask</div><div class="tdrop" data-a="sheet:close">Keep</div></div>');
  } else if (ui.sheet && ui.sheet.type === 'addreward') {
    sh = sheet('', '<div class="bsh"><h3>Add</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div>' + '<p class="lab">Reward</p>' + inp('rname').replace('class="inp"', 'class="inp fill"') + '<div class="frow"><span class="lab0">Price</span><input class="inp" type="number" inputmode="numeric" min="0" data-d="rprice" value="' + esc(val('rprice')) + '"></div><div class="save" data-a="savereward">Save</div>');
  }
  return phone('pts', '<header class="hd"><div>' + ptsBack(backLabel()) + '<h2>Shop</h2></div><span class="bal" style="transform:translateY(-8px)">' + led.balance + '</span></header><div class="shop">' + items + '<div class="it add" data-a="addreward"><span class="nm">Add</span></div><div class="it add" data-a="shopedit"><span class="nm">' + (ui.shopEdit ? 'Done' : 'Edit') + '</span></div></div>', { sheet: sh });
};

SCREEN.week = function () {
  var led = ledger(), w = led.current, g = C.groupWeek(w);
  function lines(a) { return a.map(function (x) { return '<div class="cl"><span class="am">' + sg(x.pts) + '</span><span class="t">' + esc(x.label) + '</span></div>'; }).join(''); }
  return phone('pts wc k4', '<header class="hd"><div><h2>Week</h2><p class="dl">' + fmtDay(today()) + '</p></div><span class="gear" data-a="weekdone">&#x2715;</span></header>' +
    '<div class="card in"><p class="q">Week &middot; ' + sg(w.net) + '</p>' + (g.earned.length ? '<div class="grp"><p class="lab">Earned</p>' + lines(g.earned) + '</div>' : '') + (g.lost.length ? '<div class="grp"><p class="lab">Lost</p>' + lines(g.lost) + '</div>' : '') +
    '<div class="nb"><p class="lab">Balance</p><b>' + led.balance + '</b></div></div><div class="pair"><span class="save" data-a="weekshop">Shop</span><span class="ghost" data-a="weekdone">Done</span></div>', { tab: false });
};

// ---- Nudges ---------------------------------------------------------------------------------------------------
// Two tiers share one code path. 'esme' = the synced tables (author-only library, one send row per
// delivery, replies on a send). 'me' = the same row shapes held in S.priv, which never reaches Supabase:
// a Me send has recipient = me and no replies. Every helper takes the tier so no screen forks on it.
var TIP_TEXT = 'After 8 pm, it goes out tomorrow at 8 am.';
function live(n) { return !n.deleted_at && !n.archived_at; }
function isQueued(s) { return !s.deleted_at && C.ms(s.deliver_at) > now(); }
function nudgeTier(tier) {
  if (tier === 'me') return { nudges: S.priv.nudges, sends: S.priv.nudge_sends.filter(function (s) { return !s.deleted_at; }) };
  return { nudges: L('nudges').filter(function (n) { return n.author_id === St.me(); }), sends: L('nudge_sends').filter(function (s) { return s.sender_id === St.me() && !s.deleted_at; }) };
}
function nudgeRow(tier, id) { return tier === 'me' ? S.priv.nudges.filter(function (x) { return x.id === id; })[0] : S.rows.nudges[id]; }
function nPatch(tier, id, f) {
  if (tier === 'me') { Object.assign(nudgeRow('me', id), f, { updated_at: nowIso() }); St.savePriv(); } else St.patch('nudges', id, f);
}
function findSend(id) { return S.rows.nudge_sends[id] || S.priv.nudge_sends.filter(function (s) { return s.id === id; })[0]; }
function myTz() { return St.myMember().tz || S.couple.tz; }
// The recipient's clock decides what "8 am" means, so a partner in another zone still gets it at 8 am their time.
function recipientTz(tier) { var p = tier === 'me' ? null : St.partner(); return (p && p.tz) || myTz(); }
// True when sending right now would be deferred to tomorrow morning (the 8 pm rule).
function isLate(tier) { var n = now(); return C.deliverAt(n, myTz(), recipientTz(tier)) > n; }
// Writes the send row for a nudge. The body is a snapshot so a later library edit never rewrites what was sent.
// performance.now(), not Date: immune to a frozen/adjusted clock.
var SEND_LOCK_MS = 1000, sendAt = -SEND_LOCK_MS;
function sendLocked() { return performance.now() - sendAt < SEND_LOCK_MS; }
// Stamped only when a send really goes out, so opening the "Already sent" sheet never blocks tapping its confirm.
function lockSend() { sendAt = performance.now(); }
// Library card Send. The animation reads the button's rect, so it must start BEFORE the store write: St.insert re-renders
// synchronously, detaching the button, and a detached node's rect is 0,0 (the arrow was drawn in the top-left corner).
function sendNudge() {
  lockSend();
  var el = document.querySelector('.card .btn.f') || document.querySelector('.card .btn.o');
  M.play('send', el);
  doSend(ui.ntier, nudgeRow(ui.ntier, ui.nid)); ui.tip = false; render();
}
function doSend(tier, nudge) {
  var n = now(), at = C.deliverAt(n, myTz(), recipientTz(tier));
  var row = { id: St.uuid(), nudge_id: nudge.id, sender_id: St.me(), recipient_id: tier === 'me' ? St.me() : St.partner().user_id, body: nudge.body,
    deliver_at: new Date(at).toISOString(), opened_at: null, created_at: nowIso(), updated_at: nowIso(), deleted_at: null };
  if (tier === 'me') { S.priv.nudge_sends.push(row); St.savePriv(); St.reschedule(); }
  else { row.couple_id = S.couple.id; St.insert('nudge_sends', row); }
  return row;
}
function ago(ms) {
  var d = C.dayDiff(C.localDay(ms, tz()), today());
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
}
// withDeleted: the thread keeps a "Deleted" marker for a reply its author removed; counts and unread checks never see one.
function repliesFor(sendIds, withDeleted) {
  return L('nudge_replies').filter(function (r) { return sendIds[r.send_id] && (withDeleted || !r.deleted_at); }).sort(function (a, b) { return C.ms(a.created_at) - C.ms(b.created_at); });
}
function idSet(sends) { var o = {}; sends.forEach(function (s) { o[s.id] = true; }); return o; }
// Everything that was sent from one nudge, as the current user sees it: the sender's own sends, or for the
// recipient only the delivered ones (the server hides the rest anyway).
function sendsOfNudge(nudgeId) {
  return L('nudge_sends').filter(function (s) { return s.nudge_id === nudgeId && !s.deleted_at && (s.sender_id === St.me() || C.ms(s.deliver_at) <= now()); });
}
function markRead(sendIds) {
  repliesFor(sendIds).filter(function (r) { return r.author_id !== St.me() && !r.read_at; }).forEach(function (r) { St.patch('nudge_replies', r.id, { read_at: nowIso() }); });
}
// The award behind a done nudge (one per nudge: Done is offered once, and a done nudge leaves the library).
function awardOf(nudgeId) { return L('nudge_awards').filter(function (a) { return a.nudge_id === nudgeId && !a.deleted_at; })[0]; }
function fmtShort(day) { var p = day.split('-'); return (+p[2]) + ' ' + MON[+p[1] - 1]; }
// "10 of 30 paid . next 26 Nov" while paying out, "30 paid . 3 Sep" when complete, "10 of 30 paid . stopped" when cut.
function paidText(a) {
  var st = C.awardStatus(a, today(), tz());
  return (st.complete ? st.total + ' paid' : st.paid + ' of ' + st.total + ' paid') + (st.stopped ? ' \u00b7 stopped' : st.complete ? ' \u00b7 ' + fmtShort(st.last) : ' \u00b7 next ' + fmtShort(st.next));
}
// Row meta: sent/added/queued · reply count with a pink dot while any reply is unread.
function nudgeMeta(tier, n) {
  if (n.done_at) return paidText(awardOf(n.id));
  var ss = nudgeTier(tier).sends.filter(function (s) { return s.nudge_id === n.id; });
  var last = ss.filter(function (s) { return !isQueued(s); }).sort(function (a, b) { return C.ms(b.created_at) - C.ms(a.created_at); })[0];
  var what = ss.some(isQueued) ? 'queued' : last ? 'sent ' + ago(C.ms(last.created_at)) : 'added ' + ago(C.ms(n.created_at));
  var html = esc(what);
  if (tier === 'me') return html;
  var reps = repliesFor(idSet(ss));
  if (!reps.length) return html;
  var unread = reps.some(function (r) { return r.author_id !== St.me() && !r.read_at; });
  return html + ' · <span class="rcn">' + reps.length + (reps.length === 1 ? ' reply' : ' replies') + (unread ? '<i class="dotn"></i>' : '') + '</span>';
}

// The Reminders segment of the To-dos tab: saved library, what I sent, what I received, and archived ones.
var REM_VIEWS = [['lib', 'Saved'], ['sent', 'Sent'], ['recv', 'Received'], ['arch', 'Archived']];
function remBody() {
  var v = ui.remView, tabs = seg(REM_VIEWS, v, 'remview', 'h4');
  if (v === 'sent') {
    var sent = nudgeTier('esme').sends.map(function (s) { return { s: s, tier: 'esme' }; }).concat(nudgeTier('me').sends.map(function (s) { return { s: s, tier: 'me' }; }))
      .sort(function (a, b) { return C.ms(b.s.deliver_at) - C.ms(a.s.deliver_at); });
    return tabs + (sent.length ? '<div class="lst">' + sent.map(function (e) {
      var s = e.s, q = isQueued(s), reps = e.tier === 'esme' ? repliesFor(idSet([s])).length : 0;
      var meta = (e.tier === 'me' ? 'Me' : 'To ' + pn()) + ' &middot; ' + (q ? 'Queued ' : '') + fmtWhen(C.ms(s.deliver_at)) + (!q && s.opened_at ? ' &middot; Read' : '') + (reps ? ' &middot; ' + reps + (reps === 1 ? ' reply' : ' replies') : '');
      return '<div class="rem c' + (q ? ' t' : '') + '"' + (!q && nudgeRow(e.tier, s.nudge_id) ? ' data-a="sentopen:' + e.tier + ':' + s.nudge_id + '"' : '') + '><div><p>' + esc(s.body) + '</p><small>' + meta + '</small></div>' +
        (q ? '<div class="rt"><span class="lnk" data-a="sendcancel:' + e.tier + ':' + s.id + '">Cancel</span></div>' : '') + '</div>';
    }).join('') + '</div>' : '<p class="empty">None</p>');
  }
  if (v === 'recv') {
    var got = L('nudge_sends').filter(function (s) { return s.recipient_id === St.me() && s.sender_id !== St.me() && !s.deleted_at && C.ms(s.deliver_at) <= now(); })
      .sort(function (a, b) { return C.ms(b.deliver_at) - C.ms(a.deliver_at); });
    return tabs + (got.length ? '<div class="lst">' + got.map(function (s) {
      return '<div class="rem c" data-a="nudgein:' + s.id + '"><div><p>' + esc(s.body) + '</p><small>From ' + pnx(nameOf(s.sender_id)) + ' &middot; ' + fmtWhen(C.ms(s.deliver_at)) + (s.opened_at ? '' : ' &middot; New') + '</small></div></div>';
    }).join('') + '</div>' : '<p class="empty">None</p>');
  }
  if (v === 'arch') {
    var arch = [];
    ['esme', 'me'].forEach(function (t) { nudgeTier(t).nudges.filter(function (n) { return !n.deleted_at && n.archived_at; }).forEach(function (n) { arch.push({ n: n, tier: t }); }); });
    arch.sort(function (a, b) { return C.ms(b.n.archived_at) - C.ms(a.n.archived_at); });
    return tabs + (arch.length ? '<div class="lst">' + arch.map(function (e) {
      return '<div class="rem c"><div><p>' + esc(e.n.body) + '</p><small>' + (e.tier === 'me' ? 'Me' : pn()) + ' &middot; ' + ago(C.ms(e.n.archived_at)) + '</small></div><div class="rt"><span class="lnk" data-a="nudgerestore:' + e.tier + ':' + e.n.id + '">Restore</span></div></div>';
    }).join('') + '</div>' : '<p class="empty">None</p>');
  }
  var tier = ui.ntier, T = nudgeTier(tier), sec = C.sectionNudges(T.nudges, T.sends);
  function row(n, grip) {
    var q = T.sends.some(function (s) { return s.nudge_id === n.id && isQueued(s); });
    var right = (q ? '<span class="tmr">' + ic('moon', 'moon') + 'Tmrw</span>' : '') + (grip ? '<svg class="ic gr" data-a="noop" data-grip="1"><use href="#grip"/></svg>' : '');
    return '<div class="rem c' + (q ? ' t' : '') + '" data-nid="' + n.id + '" data-a="nudge:' + n.id + '"><div><p>' + esc(n.body) + '</p><small>' + nudgeMeta(tier, n) + '</small></div>' + (right ? '<div class="rt">' + right + '</div>' : '') + '</div>';
  }
  function group(label, list, key, grip) {
    return list.length ? '<div class="lst" data-sec="' + key + '"><p class="lab">' + label + '</p>' + list.map(function (n) { return row(n, grip); }).join('') + '</div>' : '';
  }
  var total = sec.pinned.length + sec.recent.length + sec.all.length + sec.done.length;
  return tabs + seg([['esme', pn()], ['me', 'Me']], tier, 'ntier') +
    (total ? group('Pinned', sec.pinned, 'pinned', true) + group('Recent', sec.recent, 'recent', false) + group('All', sec.all, 'all', true) + group('Done', sec.done, 'done', false) : '<p class="empty">None</p>');
}

function thread(sends) {
  // Replies grouped under the date their nudge went out; sends without replies are skipped.
  return sends.slice().sort(function (a, b) { return C.ms(a.deliver_at) - C.ms(b.deliver_at); }).map(function (s) {
    var reps = repliesFor(idSet([s]), true);
    if (!reps.length) return '';
    var p = C.localDay(C.ms(s.deliver_at), tz()).split('-');
    return '<p class="when">' + (+p[2]) + ' ' + MON[+p[1] - 1] + '</p>' + reps.map(function (r) {
      var mine = r.author_id === St.me();
      return '<div class="bub ' + (mine ? 'me' : 'her') + (r.deleted_at ? ' gone' : '') + '">' + (r.deleted_at ? 'Deleted' : esc(r.body)) + '<small>' + esc(mine ? 'You' : nameOf(r.author_id)) + ' · ' + fmtTime(C.ms(r.created_at)) + ns('nudge_replies', r.id).replace('<span', ' &middot; <span') + (mine && !r.deleted_at ? ' · <span class="lnk" data-a="repdel:' + r.id + '">Delete</span>' : '') + '</small></div>';
    }).join('');
  }).join('');
}
function replyBox() {
  return '<div class="cmp"><input class="in" data-d="reply" value="' + esc(val('reply')) + '" placeholder="Reply"><span class="go2" data-a="nreply">' + ic('up') + '</span></div>';
}
// Where a reply typed on the current screen goes: the opened send, or the latest delivered send of the open nudge.
function replyTarget() {
  if (ui.route === 'nudgein') return findSend(ui.sendId);
  return sendsOfNudge(ui.nid).filter(function (s) { return !isQueued(s); }).sort(function (a, b) { return C.ms(b.deliver_at) - C.ms(a.deliver_at); })[0];
}

// Library row opened: its actions (Send / Pin / Edit / Archive) above the reply thread and a reply box.
// Every live send of the open reminder, newest first: when it went out, and whether it is still queued or was opened.
function history(sends) {
  if (!sends.length) return '';
  return '<div><p class="lab">History</p><div class="lst dsch hist" style="gap:0">' + sends.slice().sort(function (a, b) { return C.ms(b.created_at) - C.ms(a.created_at); }).map(function (s) {
    var t = C.ms(s.created_at), st = isQueued(s) ? 'queued' : s.opened_at ? 'opened' : 'sent';
    return '<div class="rem c"><p>' + fmtShort(C.localDay(t, tz())) + ' \u00b7 ' + fmtTime(t) + '</p><p class="mu">' + st + '</p></div>';
  }).join('') + '</div></div>';
}
// The "Already sent" confirm guards a same-day double send only; a send from an earlier day goes straight out.
function sentToday(sends) { return sends.some(function (s) { return C.localDay(C.ms(s.created_at), tz()) === today(); }); }
SCREEN.nudge = function () {
  var tier = ui.ntier, n = nudgeRow(tier, ui.nid);
  if (!n) { ui.todoSeg = 'rem'; return bounce('todo'); }
  var sends = nudgeTier(tier).sends.filter(function (s) { return s.nudge_id === n.id; });
  var late = isLate(tier), shared = tier === 'esme', aw = n.done_at && awardOf(n.id);
  var thr = history(sends) + (shared ? '<div class="th">' + thread(sends) + '</div>' + (replyTarget() ? replyBox() : '') : '');
  var sh = ui.sheet && ui.sheet.type === 'resend' ? sheet('t3 nf dq', '<div class="bsh"><h3>Already sent</h3><span class="xb" data-a="sheet:close">&#x2715;</span></div><p class="ask">Send again?</p><div class="acts"><div class="save" data-a="nudgeresend">Send again</div><div class="tdrop" data-a="sheet:close">Cancel</div></div>') : '';
  if (aw) {
    // Done card: Send again is a normal send (8 pm rule applies) and the nudge stays in Done.
    var st = C.awardStatus(aw, today(), tz());
    return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Reminders</h2><p class="dl">' + (sends.length ? 'Sent ' + sends.length + (sends.length === 1 ? ' time' : ' times') : 'Not sent') + '</p></div></header>' +
      '<div class="card dn"><p class="q2">' + esc(n.body) + '</p><p class="meta">Done ' + fmtShort(C.localDay(C.ms(n.done_at), tz())) + ' \u00b7 ' + (st.complete ? st.total + ' paid' : st.paid + ' of ' + st.total + ' paid') + '</p>' +
      (late && ui.tip ? '<div class="tip">' + TIP_TEXT + '</div>' : '') +
      '<div class="row3"><span class="btn o" data-a="nudgesend">Send again' + (late ? '<span class="qm" data-a="tip">?</span>' : '') + '</span>' +
      (st.complete || st.stopped ? '' : '<span class="btn g bd" data-a="nudgestop">Stop the rest</span>') + '</div></div>' + thr, { sheet: sh });
  }
  return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Reminders</h2><p class="dl">' + (sends.length ? 'Sent ' + sends.length + (sends.length === 1 ? ' time' : ' times') : 'Not sent') + '</p></div></header>' +
    '<div class="card"><p class="q2">' + esc(n.body) + '</p>' + (n.pinned ? '<p class="meta">pinned</p>' : '') +
    (late && ui.tip ? '<div class="tip">' + TIP_TEXT + '</div>' : '') +
    '<span class="btn f" data-a="nudgesend">' + (late ? 'Send tomorrow<span class="qm" data-a="tip">?</span>' : 'Send') + '</span>' +
    '<div class="row3"><span class="btn o" data-a="nudgepin">' + (n.pinned ? 'Unpin' : 'Pin') + '</span><span class="btn o" data-a="nudgeedit">Edit</span></div>' +
    // Points only exist between the two of us: a Me nudge can be archived but never marked done.
    (shared ? '<div class="row3"><span class="btn o" data-a="nudgedone">Done</span><span class="btn g bd" data-a="nudgearchive">Archive</span></div>' : '<span class="btn g" data-a="nudgearchive">Archive</span>') + '</div>' + thr, { sheet: sh });
};

// ---- Done, with points ------------------------------------------------------------------------------
var PTS = [10, 20, 30, 50];
// Chosen points: a chip, or the Other input (positive integer only; anything else is null and blocks Mark done).
function donePts() { return ui.dother ? (/^[1-9]\d*$/.test((ui.d.dotherv || '').trim()) ? +ui.d.dotherv.trim() : null) : ui.dpts; }
function doneSched() {
  var pts = donePts();
  if (pts === null) return '';
  return C.splitPayout(pts, ui.dpay, today()).map(function (x, i, a) {
    return '<div class="rem c"><p>' + (x.day === today() ? 'Now' : fmtShort(x.day)) + '</p><p class="' + (i === 0 ? 'pk' : 'mu') + '">+' + x.points + '</p></div>';
  }).join('');
}
function doneBtn() { var p = donePts(); return '<span class="btn f' + (p === null ? ' dis' : '') + '" data-a="donemark">Mark done' + (p === null ? '' : ' \u00b7 ' + p) + '</span>'; }
SCREEN.nudgedone = function () {
  var n = nudgeRow('esme', ui.nid);
  if (!n) { ui.todoSeg = 'rem'; return bounce('todo'); }
  return phone('p2 nd', '<header class="hd"><div><h2>Done</h2></div><span class="txtbtn" data-a="back">Cancel</span></header>' +
    '<div class="card"><p class="q2">' + esc(n.body) + '</p></div>' +
    '<div><p class="lab">Points</p><div class="pchips">' + PTS.map(function (v) { return '<span class="pch' + (!ui.dother && ui.dpts === v ? ' on' : '') + '" data-a="donepts:' + v + '">' + v + '</span>'; }).join('') +
    '<span class="pch' + (ui.dother ? ' on' : '') + '" data-a="donepts:other">+ Other</span></div>' +
    (ui.dother ? '<input class="inp" inputmode="numeric" data-d="dotherv" value="' + esc(val('dotherv')) + '" placeholder="Points">' : '') + '</div>' +
    '<div><p class="lab">Pay out</p>' + seg([['now', 'All now'], ['3mo', 'Over 3 months']], ui.dpay, 'donepay') + '</div>' +
    '<div class="lst dsch" style="gap:0">' + doneSched() + '</div><div style="flex:1"></div><div class="dbtn">' + doneBtn() + '</div>', { tab: false });
};
// Typing in Other must not re-render (it would drop focus), so refresh just the schedule and button.
function doneRefresh() {
  var a = document.querySelector('.dsch'), b = document.querySelector('.dbtn');
  if (a) a.innerHTML = doneSched();
  if (b) b.innerHTML = doneBtn();
}

// A delivered nudge as its recipient sees it: the nudge, replies so far on every send of it, a reply box.
SCREEN.nudgein = function () {
  var s = findSend(ui.sendId), priv = !S.rows.nudge_sends[ui.sendId];
  if (!s) return bounce('home');
  var name = priv ? '' : nameOf(s.sender_id);
  return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>' + (priv ? 'Reminder' : 'From ' + pnx(name)) + '</h2><p class="dl">' + fmtDay(C.localDay(C.ms(s.deliver_at), tz())) + '</p></div></header>' +
    '<div class="card"><p class="quote">' + esc(s.body) + '</p></div>' +
    (priv ? '' : '<div class="th">' + thread(sendsOfNudge(s.nudge_id)) + '</div>' + replyBox()));
};

// Add / edit. Edit keeps the nudge in its tier, so For is only offered when creating.
SCREEN.nudgenew = function () {
  var edit = ui.nedit ? nudgeRow(ui.nfor, ui.nedit) : null;
  if (ui.nedit && !edit) { ui.todoSeg = 'rem'; return bounce('todo'); }
  if (edit && ui.d.nbody == null) ui.d.nbody = edit.body;
  // Both sends in both tiers, so the late rule follows the partner tier (the one that can be deferred to 8 am).
  var late = isLate(ui.nfor === 'both' ? 'esme' : ui.nfor);
  return phone('p2 nd', '<header class="hd"><div><h2>' + (edit ? 'Edit' : 'New') + '</h2><p class="dl">&nbsp;</p></div><span class="txtbtn" data-a="back">Cancel</span></header>' +
    micTa('nbody', 'msg', '', edit ? 'nudgesave' : FILL) +
    (edit ? '' : '<section><p class="lab">For</p>' + seg([['esme', pn()], ['me', 'Me'], ['both', 'Both']], ui.nfor, 'nudgefor') + '</section>') +
    (late && ui.tip && !edit ? '<div class="tip">' + TIP_TEXT + '</div>' : '') +
    // A new reminder has only Send. A separate Save-to-library button sat beside it and got tapped by mistake
    // (2026-11-06: Oliver's reminder to Esme was saved, never sent, and she never saw it). Editing keeps Save,
    // since an edit only changes the library text and never sends.
    (edit ? '<div class="save" data-a="nudgesave">Save</div>' :
      '<div class="save" data-a="nudgenewsend">' + (late ? 'Send tomorrow<span class="qm" data-a="tip">?</span>' : 'Send') + '</div>'), { tab: false });
};

// To the partner: one composer for both kinds. Do creates the same row the New to-do sheet makes for the partner (Task, no
// points, held like any ask); Read is a new reminder to the partner (library row plus send, as the Reminder screen did).
SCREEN.toask = function () {
  var read = ui.tokind === 'read', late = read && isLate('esme'), due = val('due');
  // Due shares the Do | Read row: an outlined "+ Due" until set, then a filled "Due <day>" with a clear cross. The native date
  // input sits invisibly over the chip body (as in dpick) so a tap opens the picker. Read keeps the chip's slot (hidden) so
  // the switch does not change width under the thumb.
  // Due slot: fixed 104px so the Do|Read toggle never changes width; unset is a 52px calendar button right-aligned in it, set widens to the full slot as a "30 Sep" pill with a clear cross.
  var chip = '<div class="dchip' + (due ? ' on' : '') + (read ? ' rdh' : '') + '"><div class="dib"><label class="dcb" aria-label="Due"><span class="pv">' + (due ? esc(fmtShort(due)) : '<svg class="dp" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>') + '</span><input type="date" data-d="due" data-pt="date" value="' + esc(due) + '"' + (read ? ' tabindex="-1"' : '') + '></label>' + (due ? '<span class="dx" data-a="nodue" role="button" aria-label="Clear due"><svg viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8"/></svg></span>' : '') + '</div></div>';
  return phone('p2 nd toa', '<header class="hd"><div><h2>To ' + pn() + '</h2><p class="dl">&nbsp;</p></div><span class="txtbtn" data-a="back">Cancel</span></header>' +
    micTa('nbody', 'msg', '', FILL) +
    '<section class="torow">' + seg([['do', 'Do'], ['read', 'Read']], ui.tokind, 'tokind', 'h4') + chip + '</section>' +
    (late && ui.tip ? '<div class="tip">' + TIP_TEXT + '</div>' : '') +
    '<div class="save" data-a="toasksend">' + (late ? 'Send tomorrow<span class="qm" data-a="tip">?</span>' : 'Send') + '</div>', { tab: false });
};

// ---- Raise issue ----------------------------------------------------------------------------------------------------
// An issue is an ask item (origin 'issue') held until 08:00 the next day and sent only when its sender confirms the
// "Still send?" card. Delivery turns it into a task to do for the partner, linked by item_id.
var ISSUE_TYPE = { apologize: 'Apologize', change: 'Change' };
function issueEntries() {
  var me = St.me();
  return L('items').filter(function (i) { return i.origin === 'issue' && !i.deleted_at && i.status !== 'dropped' && (i.sender_id === me || i.status === 'delivered'); })
    .map(function (i) {
      var t = L('todos').filter(function (x) { return x.item_id === i.id && !x.deleted_at; })[0];
      return { item: i, todo: t, mine: i.sender_id === me, open: i.status === 'held' || !!(t && !closed(t)) };
    });
}
SCREEN.issues = function () {
  var es = issueEntries();
  var held = es.filter(function (e) { return e.item.status === 'held'; }).sort(function (a, b) { return C.ms(a.item.held_until) - C.ms(b.item.held_until); });
  function sent(list, who) {
    list.sort(function (a, b) { return byDelivered(a.item, b.item); });
    return list.length ? list.map(function (e) {
      var d = C.localDay(C.ms(e.item.delivered_at), tz());
      return '<div class="td-row"' + (e.todo ? ' data-a="tview:' + e.todo.id + '"' : '') + '><span class="om"></span><div class="tx"><p>' + esc(e.item.body) + '</p><small>' + ISSUE_TYPE[e.item.response_type] + ' &middot; ' + who + ' &middot; ' + fmtDay(d) + ' &middot; ' + (e.todo && e.todo.declined_at ? declWord(e.todo) : e.todo && e.todo.done_at ? 'Done' : 'Open') + '</small></div></div>';
    }).join('') : '<p class="empty">None</p>';
  }
  var yours = es.filter(function (e) { return e.mine && e.item.status === 'delivered'; }), theirs = es.filter(function (e) { return !e.mine; });
  return phone('p2 nd', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Raise issue</h2></div><span class="plus" data-a="issuenew">' + ic('plus') + '</span></header>' +
    section('Held', held.length ? held.map(function (e) {
      var i = e.item;
      return '<div class="td-row hrow2" data-a="still:' + i.id + '"><span class="om"><svg class="hold-ic"><use href="#hg"/></svg></span><p class="ht">' + esc(i.body) + '</p><p class="hm2">' + ISSUE_TYPE[i.response_type] + ' &middot; To ' + pn() + '</p><div class="hact"><span class="cd">' + C.countdown(C.ms(i.held_until), now()) + '</span></div></div>';
    }).join('') : '<p class="empty">None</p>', 'held') +
    section('Yours', sent(yours, 'To ' + pn()), 'ro2') + section('From ' + pnx(pName()), sent(theirs, 'From ' + pn()), 'ro2')); // the Still send? sheet is appended by render() (sheetFor)
};
SCREEN.issuenew = function () {
  return phone('p2 nd', '<header class="hd"><div><h2>Raise issue</h2><p class="dl">&nbsp;</p></div><span class="txtbtn" data-a="back">Cancel</span></header>' +
    micTa('ibody', 'msg', 'What happened', FILL) +
    '<section>' + seg([['apologize', 'Apologize'], ['change', 'Change']], ui.itype, 'itype') + '</section>' +
    '<div class="save" data-a="issuesave">Hold until tomorrow</div>', { tab: false });
};

// Creates (or, when editing, updates) the nudge from the form in `tier` ('esme' | 'me'; an edit uses the opened row's tier).
// Returns the row so Send can follow. For Both the caller runs this once per tier, each with its own library row.
function saveNudge(tier) {
  var body = (ui.d.nbody || '').trim();
  if (!body) { M.play('jiggle', document.querySelector('.ta')); throw new Error('Message needed'); }
  if (ui.nedit) { nPatch(ui.nfor, ui.nedit, { body: body }); return nudgeRow(ui.nfor, ui.nedit); }
  if (tier === 'me') return addMeNudge(body);
  var row = newNudgeRow(nudgeTier(tier), body);
  row.couple_id = S.couple.id; row.author_id = St.me(); St.insert('nudges', row);
  return row;
}
function newNudgeRow(T, body) {
  return { id: St.uuid(), body: body, pinned: false, sort_order: T.nudges.reduce(function (m, n) { return Math.max(m, n.sort_order); }, -1) + 1,
    archived_at: null, created_at: nowIso(), updated_at: nowIso(), deleted_at: null };
}
// The one way a Me reminder is created (the Me editor and the upset follow-up both use it). Private tier: never St.insert.
function addMeNudge(body) {
  var row = newNudgeRow(nudgeTier('me'), body);
  S.priv.nudges.push(row); St.savePriv();
  return row;
}
// Opening a delivered nudge stamps opened_at (recipient only; the DB guard enforces it) and marks the
// other person's replies on that nudge read, which clears the sender's Needs-you card and the dot.
function openSend(id) {
  var s = findSend(id), priv = !S.rows.nudge_sends[id];
  if (s.recipient_id === St.me() && !s.opened_at) {
    if (priv) { s.opened_at = nowIso(); St.savePriv(); } else St.patch('nudge_sends', id, { opened_at: nowIso() });
  }
  if (!priv) markRead(idSet(sendsOfNudge(s.nudge_id)));
}

// ---- Cycle (private) screen -----------------------------------------------------------------------------
// Ring geometry and per-phase angles are measured from the approved mockup (degrees clockwise from top).
// Calming was added later and is not in the mockup: it and Cool split the mockup's Cool arc in half, with the same 8.6 degree gap.
var SEG = { Fight: [4.3, 31.7], Calming: [40.3, 89.3], Cool: [97.9, 146.9], Warm: [155.5, 283.7], Delicate: [292.3, 355.7] };
function pt(r, a) { var t = a * Math.PI / 180; return [173 + r * Math.sin(t), 143 - r * Math.cos(t)]; }
function ring(ph) {
  var out = '';
  Object.keys(SEG).forEach(function (n) {
    var a = SEG[n], p0 = pt(96, a[0]), p1 = pt(96, a[1]), mid = (a[0] + a[1]) / 2, lp = pt(122, mid), on = ph && ph.name === n;
    out += '<path d="M' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + 'A96 96 0 0 1 ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1) + '" fill="none" stroke="' + (on ? '#ff2e88' : '#3a3a3a') + '" stroke-width="20"/>' +
      '<text x="' + lp[0].toFixed(1) + '" y="' + lp[1].toFixed(1) + '" font-size="13" fill="' + (on ? '#ff2e88' : '#bdbdbd') + '"' + (lp[0] > 173 ? '' : ' text-anchor="end"') + ' dominant-baseline="middle" letter-spacing="1.3">' + n.toUpperCase() + '</text>';
  });
  var mk = '', mid = 'NONE', sub = '';
  if (ph) {
    var a = SEG[ph.name], since = ph.day - 1, f;
    f = ph.name === 'Fight' || ph.name === 'Calming' || ph.name === 'Cool' ? .5 : ph.name === 'Warm' ? (since - 3) / Math.max(1, ph.warmEnd - 3) : (since - ph.warmEnd) / Math.max(1, ph.len - ph.warmEnd);
    var m = pt(96, a[0] + (a[1] - a[0]) * Math.max(0, Math.min(1, f)));
    mk = '<circle cx="' + m[0].toFixed(1) + '" cy="' + m[1].toFixed(1) + '" r="15" fill="#fff" stroke="#0a0a0a" stroke-width="4"/>';
    mid = ph.name.toUpperCase(); sub = 'DAY ' + ph.day;
  }
  return '<svg class="chart" viewBox="2 14 342 248" width="342" height="248">' + out + mk + '<text class="ab" x="173" y="139" font-size="26" fill="#fff" text-anchor="middle">' + mid + '</text>' +
    '<text x="173" y="167" font-size="16" fill="#bdbdbd" text-anchor="middle" letter-spacing="1">' + sub + '</text></svg>';
}
function fightRecs() {
  return S.priv.fights.filter(function (f) { var mk = S.rows.fight_markers[f.id]; return mk && !mk.deleted_at; }).sort(function (a, b) { return b.at - a.at; });
}
// The logger's own words: the pre-sharing on-device text, else their first shared note.
function fightText(f) { var n = fightNotes(f.id).filter(function (x) { return x.author_id === St.me(); })[0]; return f.about || (n ? n.body : ''); }
function chipsFor(f) {
  var tds = L('todos').filter(function (t) { return t.fight_marker_id === f.id; }), out = '';
  var chk = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  tds.forEach(function (t) { out += '<span class="rc' + (t.done_at ? ' d' : '') + '">' + (t.done_at ? chk : '') + esc(t.title) + (t.declined_at ? ' &middot; ' + declWord(t) : '') + '</span>'; });
  var mk = S.rows.fight_markers[f.id], hit = mk && C.hitText(mk, 'me');
  if (hit) out += '<span class="rc">' + esc(hit) + '</span>';
  return out;
}
function ix(n) { var s = ''; for (var i = 1; i <= 5; i++) s += '<i' + (i <= n ? ' class="f"' : '') + '></i>'; return '<span class="ixw"><span class="ixl">Intensity</span><span class="ix">' + s + '</span></span>'; }
SCREEN.cycle = function () {
  var fights = fightRecs(), n = now(), t = today();
  var ph = C.phase(fights, n, tz(), 14);
  if (!ui.cyc) { var p = t.split('-'); ui.cyc = { y: +p[0], m: +p[1], sel: fights[0] ? C.localDay(fights[0].at, tz()) : null }; }
  var cy = ui.cyc, grid = C.monthGrid(cy.y, cy.m), byDay = {};
  fights.forEach(function (f) { var d = C.localDay(f.at, tz()); byDay[d] = Math.max(byDay[d] || 0, f.intensity); });
  var cells = '';
  for (var b = 0; b < grid.blanks; b++) cells += '<i></i>';
  grid.days.forEach(function (d) {
    var inten = byDay[d], h = inten ? 14 + 5 * inten : 0;
    cells += '<div class="d' + (inten ? ' f' : '') + (d === cy.sel ? ' sel' : '') + (d === t ? ' now' : '') + '" data-a="day:' + d + '"><span class="num">' + (+d.slice(8)) + '</span>' + (inten ? '<svg width="' + (h * 40 / 56).toFixed(1) + '" height="' + h + '" viewBox="0 0 40 56"><use href="#arw"/></svg>' : '') + '</div>';
  });
  // Every fight on the picked day, newest first (a day can hold several; showing one hid the rest).
  var det = fights.filter(function (f) { return C.localDay(f.at, tz()) === cy.sel; }).map(function (selF) {
    return '<section class="det" data-a="openfight:' + selF.id + '"><div class="meta"><span>' + dayName(cy.sel) + ' ' + (+cy.sel.slice(8)) + ' &middot; ' + fmtTime(selF.at) + '</span>' + ix(selF.intensity) + '</div><p>' + esc(fightText(selF)) + '</p><div class="rcs">' + chipsFor(selF) + '</div></section>';
  }).join('');
  var recent = fights.slice(0, 4).map(function (f) {
    var d = C.localDay(f.at, tz());
    return '<div class="rf" data-a="openfight:' + f.id + '"><div class="meta"><span>' + dayName(d) + ' ' + (+d.slice(8)) + ' &middot; ' + fmtTime(f.at) + '</span>' + ix(f.intensity) + '</div><p>' + esc(fightText(f)) + '</p><div class="rcs">' + chipsFor(f) + '</div></div>';
  }).join('');
  var last = fights[0];
  return phone('p2 cyc', '<header class="hd"><div>' + hdBack(backLabel()) + '<div class="hrow"><h2>Cycle</h2><span class="tag">Only you</span></div><p class="dl">' + fmtDay(t) + '</p></div></header>' +
    '<section class="ring">' + ring(ph) + '</section>' +
    '<section class="stats"><div><b>' + (ph && ph.avg != null ? ph.avg.toFixed(1) + ' d' : '—') + '</b><span>Avg cycle</span></div><div><b>' + (last ? dayName(C.localDay(last.at, tz())) + ' ' + fmtTime(last.at) : '—') + '</b><span>Last fight</span></div></section>' +
    '<section><div class="mon"><b>' + ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][cy.m - 1] + '</b><div class="nav"><span data-a="mon:-1">' + ic('chev') + '</span><span data-a="mon:1">' + ic('chevr') + '</span></div></div><div class="cal"><span class="wd">M</span><span class="wd">T</span><span class="wd">W</span><span class="wd">T</span><span class="wd">F</span><span class="wd">S</span><span class="wd">S</span>' + cells + '</div></section>' +
    det + (recent ? '<section><p class="lab h">Recent</p><div class="list">' + recent + '</div></section>' : '') + '<div class="endpad"></div>');
};

// ---- render ------------------------------------------------------------------------------------------------
function currentScreen() {
  if (!S.session) return 'auth';
  if (!S.couple || ui.code) return 'setup';
  return ui.route;
}
function sheetHtml() { return ''; }
var lastKey = '';
var lastView = ''; // render(): which view was drawn last, so the chat can tell it has just appeared
// Note boxes grow to fit their text instead of scrolling inside.
function fitNote(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
// Every textarea (they all come from micTa) opens up when tapped: `.grown` (cycle.css) lifts the clamp and sets a 5 line floor, and the
// height follows the content as it is typed, so nothing is ever clipped or scrolls inside the box. The class dies with the next render,
// which is the "until the screen re-renders or is left" rule; a render with the field still focused re-adds it via the focusin below.
// The Ask box: grows with its text up to 40% of the visible height, then scrolls inside; the expand button shows past 3 lines.
var INS_LH = 22, INS_PAD = 22;
function insFit(t) {
  var cap = Math.round((window.visualViewport ? window.visualViewport.height : window.innerHeight) * 0.4);
  t.style.height = 'auto'; var sh = t.scrollHeight;
  t.style.height = Math.min(sh, cap) + 'px'; t.style.overflowY = sh > cap ? 'auto' : 'hidden';
  var w = t.parentNode; if (w && w.classList) w.classList.toggle('xp', Math.round((sh - INS_PAD) / INS_LH) > 3);
}
function growTa(t) {
  // No revealCaret here: the chat box lives in the sticky .insbar pinned to .scr's bottom, so it is always on screen and scrolls its own
  // overflow. revealCaret saw its caret inside the 12px bottom margin on every key and scrolled the chat down, dragging a reader to the end.
  // A reader already at the bottom stays pinned when the box grows a line (scrollHeight grows, scrollTop would not follow).
  if (t.getAttribute('data-d') === 'ins_msg' && t.closest('.insbar')) {
    var sc = document.querySelector('.scr'), end = sc && insAtBottom(sc); insFit(t); if (end) sc.scrollTop = sc.scrollHeight; return;
  }
  t.classList.add('grown');
  t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px';
  revealCaret(t);
}
// Scrolls the scrolling element (.scr, or the sheet's .bs) so the caret's line sits above the pinned footer / keyboard. A growing box
// pushes the caret down the page, and the browser's own focus-reveal runs before the growth, so it has to be redone here.
// The caret's y comes from a hidden mirror of the box (same width and font) holding the text up to the caret, because a textarea
// exposes no caret rectangle. Both ends of the visible band are measured, never assumed: the footer's real height and the visual
// viewport (keyboard) bottom.
function revealCaret(t) {
  var sc = t.closest('.bs') || document.querySelector('.scr'); if (!sc) return;
  var cs = getComputedStyle(t), m = document.createElement('div'), mark = document.createElement('span');
  ['width', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'paddingRight', 'paddingLeft', 'boxSizing'].forEach(function (p) { m.style[p] = cs[p]; });
  m.style.cssText += ';position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:anywhere;top:0;left:-9999px';
  m.textContent = t.value.slice(0, t.selectionStart); mark.textContent = '\u200b'; m.appendChild(mark);
  document.body.appendChild(m);
  var lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4, y = t.getBoundingClientRect().top + mark.offsetTop;
  m.remove();
  var r = sc.getBoundingClientRect(), foot = document.querySelector('.tt-foot'), vv = window.visualViewport;
  var bottom = Math.min(r.bottom, vv ? vv.offsetTop + vv.height : r.bottom) - (foot && sc.contains(foot) ? foot.getBoundingClientRect().height : 0) - 12;
  var top = r.top + 12;
  if (y + lh > bottom) sc.scrollTop += y + lh - bottom; else if (y < top) sc.scrollTop -= top - y;
}
// ---- Drafts ------------------------------------------------------------------------------------------------------
// Navigating wipes ui.d in dozens of places (go, back, tab, sheet openers), so instead of guarding each one, typed text
// is copied here on every keystroke and render() restores it when its surface is next shown. Lives in S.priv: on-device,
// per-account, survives a kill, and never syncs to the partner, so half-written messages stay unseen until really sent.
// Only a successful save clears a draft (draftSent); closing with X keeps it, emptying the fields discards it.
// Auth and setup return null on purpose: a password must never be written to disk.
function draftKey() {
  var s = ui.sheet, name = currentScreen();
  if (name === 'auth' || name === 'setup') return null;
  if (ui.gripe) return 'gripe'; // the complaint sheet covers whatever screen is under it
  if (s) {
    if (s.type === 'newtodo') return s.editItem ? 'todoitem:' + s.editItem : 'todo:' + (s.edit || 'new'); // distinct from still:<id>, the issue body edit
    if (s.type === 'ck') return s.offer ? null : 'ck:home'; // Home's scheduler keeps its question; the chat offer seeds its own
    if (s.type === 'still') return s.edit ? 'still:' + s.id : null;
    if (s.type === 'note' || s.type === 'decline' || s.type === 'chlogedit' || s.type === 'chlogview') return s.type + ':' + s.id;
    if (s.type === 'chlog' || s.type === 'broke' || s.type === 'chedit') return s.type + ':' + ui.chId;
    if (s.type === 'editreward') return s.type + ':' + s.id;
    return s.type === 'addreward' ? 'addreward' : null; // the rest (pickers, confirms) have no text field
  }
  if (name === 'fight' || name === 'issuenew' || name === 'newch') return name;
  if (name === 'fightdetail') return name + ':' + ui.fightId;
  if (name === 'talkthrough') return ttMarker() ? name + ':' + ui.fightId + ':' + ttOf(ttMarker()).step : null; // one draft per step: a step's fields are gone once it is done
  if (name === 'tododetail') return name + ':' + ui.todoId;
  if (name === 'nudge') return name + ':' + ui.nid;
  if (name === 'nudgein') return name + ':' + ui.sendId;
  if (name === 'toask') return name;
  // One unsent question per saved chat; a chat not yet stored uses 'new' because its id is minted fresh on every load and a draft keyed by it would be orphaned by a reload.
  if (name === 'insights') return 'insights:' + (St.ins.ready() && St.ins.local(ui.insId) ? ui.insId : 'new');
  if (name === 'upset') return 'upset:' + ui.upId; // the text lives on the upset record, not in the draft (see upWrite)
  if (name === 'upsetdetail') return name + ':' + ui.upId;
  if (name === 'nudgenew') return name + ':' + (ui.nedit || 'new');
  if (name === 'therapy') return name; // unsent vent replies (th_cm_<item>) and the note box; the open rows ride along (DRAFT_UI)
  return null;
}
// Choices held outside ui.d. Without them a restored ask to the partner would come back as a note to self.
var DRAFT_UI = { 'nudgenew': ['nfor'], 'issuenew': ['itype'], 'therapy': ['thOpen', 'thBlk', 'thVents', 'thShow'] };
function saveDraft(k) {
  if (!k) return;
  if (k.indexOf('upset:') === 0) return upWrite();
  if (k.indexOf('fightdetail:') === 0 && typeof ui.d.vchg === 'string' && S.priv.checkinOk) vcMirror(k.slice(12), ui.d.vchg);
  if (ui.dhold[k] && !String(ui.d.ins_msg || '').trim()) return; // being saved elsewhere (draftMoved): the draft stays until that is done
  var all = S.priv.drafts, had = all[k];
  // Only strings count: a fight's default intensity or an untouched chip is not something typed.
  var has = Object.keys(ui.d).some(function (f) { return typeof ui.d[f] === 'string' && ui.d[f].trim(); });
  if (!has) { if (had) { delete all[k]; St.persist(); St.privDelete('drafts/' + k); } return; }
  var name = currentScreen(), dr = { d: ui.d, ui: {} };
  (DRAFT_UI[name] || []).forEach(function (f) { dr.ui[f] = ui[f]; });
  if (ui.sheet && ui.sheet.type === 'newtodo') dr.sheet = ui.sheet;
  var json = JSON.stringify(dr);
  if (had && JSON.stringify(had) === json) return; // render() calls this often; a write per repaint would be wasted
  all[k] = JSON.parse(json); // a copy: ui.d keeps changing, and aliasing it would make the comparison above always equal
  St.persist(); // not savePriv: its emit() re-renders, and this runs inside render()
}
// A save worked: the draft is spent. Call after validation, while ui.route / ui.sheet still name the surface.
function draftSent(k) { k = k || draftKey(); if (k && S.priv.drafts[k]) { delete S.priv.drafts[k]; St.persist(); St.privDelete('drafts/' + k); } }
// The message leaves the box on this frame but its draft is cleared only once `save` has written it elsewhere, so a
// page killed in between still has the words.
function draftMoved(save) {
  var k = draftKey(), raw = ui.d.ins_msg;
  saveDraft(k);
  ui.dhold[k] = true; ui.d.ins_msg = '';
  var saved = save();
  saved.then(function () { delete ui.dhold[k]; var dr = S.priv.drafts[k]; if (dr && dr.d.ins_msg === raw) draftSent(k); });
  return saved;
}
// A recording whose screen has gone (a notification, back, a closed sheet) is stopped; its words go to the draft it began in.
// Deferred: this is called from inside render().
function stopStrayRec() {
  var r = ui.rec;
  if (r && r.orig !== undefined && !r.stopping && r.key && draftKey() !== r.key) setTimeout(function () { if (ui.rec === r && !r.stopping && draftKey() !== r.key) guard(recStop)(false); });
}
// Runs at the top of render(). Same surface: keep an existing draft current (chips, steppers change without an input
// event). New surface: seed over whatever the opener put in ui.d, so an unsaved edit beats the row's stored text.
// Only emptying the fields discards a draft. A tab tap or a new chat swaps in a fresh empty ui.d on the same surface:
// that one is seeded from the draft, never saved over it.
function syncDraft() {
  stopStrayRec();
  var k = draftKey(), wiped = ui.d !== ui.dobj && !Object.keys(ui.d).some(function (f) { return typeof ui.d[f] === 'string' && ui.d[f].trim(); });
  if (k === ui.dkey && !wiped) { if (k && S.priv.drafts[k]) saveDraft(k); ui.dobj = ui.d; return; }
  ui.dkey = k;
  seedDraft(k);
  ui.dobj = ui.d;
}
function seedDraft(k) {
  var dr = k && S.priv.drafts[k];
  if (!dr) return;
  dr = JSON.parse(JSON.stringify(dr));
  ui.d = Object.assign({}, ui.d, dr.d);
  Object.assign(ui, dr.ui);
  if (dr.sheet) {
    // Keep the kind just tapped: Habit on the picker must not reopen as the drafted Task.
    var kind = ui.sheet.kind;
    Object.assign(ui.sheet, dr.sheet);
    ui.sheet.kind = kind;
  }
}

function render() {
  if (!ui.ready) return;
  if (ui.route !== 'myrules' && ui.route !== 'reflect') MR.seen = null; // leaving Rules/Reflect: the next opening reads the box again, never the copy from the last visit
  if (ui.route !== 'evals' && ui.route !== 'evaldetail') evSeen = null; // the next entry to an evals screen reads the box again
  if (thTst && ui.route !== 'therapy') thToastOff();
  if (pendIgnore && ui.route !== 'todo' && ui.route !== 'home') commitIgnore(true); // left the screens that swipe: never lose it
  syncDraft();
  // Oliver's private check-in section: refreshed once per opening of a fight page (the cache paints meanwhile). Esme's box answers 404 and nothing shows.
  if (currentScreen() !== 'fightdetail') ui.ckFor = null;
  else if (ui.ckFor !== ui.fightId && S.rows.fight_markers[ui.fightId]) { ui.ckFor = ui.fightId; quiet(St.checkins)(ui.fightId, new Date(C.ms(S.rows.fight_markers[ui.fightId].at)).toISOString()); guard(St.fightJournal)(ui.fightId); }
  if (currentScreen() !== 'fightdetail') ui.fuFor = null;
  else if (ui.fuFor !== ui.fightId && S.rows.fight_markers[ui.fightId]) { ui.fuFor = ui.fightId; quiet(St.followups)(ui.fightId); }
  // Box-delivered Me nudges ("Good things about the relationship"): fetched once per opening of Chips, also on foreground/online below. Esme's box answers 404 and nothing happens.
  if (currentScreen() !== 'chips') ui.nbFor = false;
  else if (!ui.nbFor) { ui.nbFor = true; quiet(St.nudgeInbox)(); }
  if (currentScreen() !== 'fightdetail') ui.fcFor = null;
  else if (ui.fcFor !== ui.fightId && S.rows.fight_markers[ui.fightId]) { ui.fcFor = ui.fightId; reread(fctxItems(ui.fightId), function () { return fctxLoad(ui.fightId); }); }
  var sc = document.querySelector('.scr'), top = sc ? sc.scrollTop : 0, name = currentScreen(), key = name + (ui.sheet ? 's' : '');
  // A tapped control must not close the keyboard: hand focus to the field's twin after the swap (else .scr grows and clamps scrollTop).
  var fa = document.activeElement, fk = typing() && (fa.getAttribute('data-d') || fa.getAttribute('data-t') || fa.getAttribute('data-s')), fs = fk && fa.selectionStart, fe = fk && fa.selectionEnd;
  var html;
  try {
    if (ui.talk && (ui.talk.route !== ui.route || ui.talk.fid !== talkFid())) { var gone = ui.talk; ui.talk = null; guard(talkHalt)(gone); } // a push moved the app elsewhere: keep the words, leave Talk
    if (ui.vm && ui.route !== 'insights') guard(vmClose)(); // a push moved the app elsewhere
    html = ui.talk ? talkScreen() : ui.vm ? vmScreen() : SCREEN[name]();
    // Sheets are rendered inside the owning screen (so they inherit its family CSS); screens that
    // host sheets read ui.sheet themselves. Everything else shows the sheet via the shared hook below.
    if (ui.notif && S.session) html = html.replace(/<\/div>$/, notifSheet() + '</div>');
    if (ui.gripe) html = html.replace(/<\/div>$/, gripeSheet() + '</div>');
    if (!ui.talk && ui.sheet && name !== 'todo' && name !== 'tododetail' && name !== 'shop' && name !== 'challenge') html = html.replace(/<\/div>$/, sheetFor() + '</div>');
    if (ui.rec) html = html.replace(/<\/div>$/, function () { return recScreen() + '</div>'; }); // a function: the transcript may hold "$"
  } catch (e) {
    // A screen that cannot draw (e.g. a row it expects is missing) must not blank the app or poison every later render.
    console.error('cycle screen failed:', name, e);
    html = errScreen(true);
  }
  var sb = document.querySelector('.sheetlayer .bs'), sbc = sb && sb.className, sbt = sb ? sb.scrollTop : 0;
  var rb = document.querySelector('.rdbody'), rbk = rb && rb.getAttribute('data-k'), rbt = rb ? rb.scrollTop : 0;
  // The open texts list scrolls inside .txl; the 15s repaint and every sync rebuild it, which threw the reader back to the first message.
  var tl = document.querySelector('.txl'), tlt = tl ? tl.scrollTop : 0;
  var ecv = document.querySelector('.evconv'), ecvk = ecv && ecv.getAttribute('data-k'), ecvt = ecv ? ecv.scrollTop : 0;
  readScroll();
  // The journal answer can arrive after he has scrolled on, and the section is inserted above what he is reading. Only new journal
  // data is compensated (a fresh cache object), never a More/Less tap.
  var jrData = name === 'fightdetail' ? S.priv.fightJournal[ui.fightId] : undefined, jrLate = sc && top > 0 && jrData !== ui.jrShown && lastKey.split('|')[0] === name;
  ui.jrShown = jrData;
  var jrWas = jrLate ? jrSize() : 0, jrEl = jrLate && sc.querySelector('.jr'), jrEnd = jrEl ? jrEl.getBoundingClientRect().bottom : null;
  app.innerHTML = html;
  // The Conversation panel opens on its last turn (the scenario's message); a repaint of the same loaded panel keeps wherever he scrolled to.
  var necv = document.querySelector('.evconv'); if (necv) necv.scrollTop = necv.getAttribute('data-k') === ecvk ? ecvt : necv.scrollHeight;
  var ntl = tl && document.querySelector('.txl'); if (ntl && lastKey.split('|')[0] === name) ntl.scrollTop = tlt;
  // The day reading sheet scrolls inside .rdbody; a sync or the 15s repaint must not throw the reader back to the top.
  var nrb = rbk && document.querySelector('.rdbody'); if (nrb && nrb.getAttribute('data-k') === rbk) nrb.scrollTop = rbt;
  // Something else opened while a field records (a push, a shake, back): the recording ends there and its words go to the draft of
  // the surface it began on (rec.key). Never dropped. After this render, because finishing renders again.
  var lr = ui.rec;
  if (lr && !lr.stopping && lr.field !== 'talk' && lr.field !== 'vm' && (lr.key !== draftKey() || !app.querySelector('[data-d="' + lr.field + '"]'))) Promise.resolve().then(guard(function () { return recStop(false); }));
  // Before scrollTop is restored below: a box still at its min height would make .scr too short and clamp it.
  app.querySelectorAll('.ta.nt textarea').forEach(fitNote);
  app.querySelectorAll('.insbar textarea').forEach(insFit);
  app.querySelectorAll('.evp textarea').forEach(evFit);
  app.querySelectorAll('.jr .fn').forEach(jrFit);
  flgMarks();
  var ns = document.querySelector('.scr');
  // The sheet scrolls itself (not .scr): the same sheet redrawn by a sync or the repaint keeps its place; a different one starts at the top.
  var nsb = sbc && document.querySelector('.sheetlayer .bs'); if (nsb && nsb.className === sbc && lastKey.split('|')[0] === name) nsb.scrollTop = sbt;
  var nf = fk && lastKey.split('|')[0] === name && document.querySelector('[data-d="' + fk + '"],[data-t="' + fk + '"],[data-s="' + fk + '"]');
  if (nf) { nf.focus({ preventScroll: true }); if (fs != null) nf.setSelectionRange(fs, fe); } // email inputs have no selection
  if (ns && lastKey.split('|')[0] === name) ns.scrollTop = top;
  // Keep what is under the section still, when that is on screen at all. At scrollTop 0 it inserts normally, so he sees it.
  var jrNow = jrLate && ns && ns.querySelector('.jr');
  if (jrNow && (jrEnd === null ? jrNow.getBoundingClientRect().top : jrEnd) < ns.getBoundingClientRect().bottom) ns.scrollTop = top + jrSize() - jrWas;
  if (ui.talk && ns && ui.talk.resetScroll) { ns.scrollTop = 0; ui.talk.resetScroll = false; } // a new reply starts at its top
  // The chat opens at its newest message whenever it newly appears: boot or relaunch, a tab switch, another chat, or voice mode closing.
  // Load-bearing: the restore above copies the PREVIOUS view's scrollTop, so closing voice mode (which the lock screen does) put the chat
  // at the voice screen's 0, its top, and that scroll also switched off insFollow for an answer still streaming.
  var view = ui.talk ? 'talk' : ui.vm ? 'vm' : name === 'insights' ? 'chat:' + ui.insId : name;
  if (ns && view !== lastView && view.indexOf('chat:') === 0) { ns.scrollTop = ns.scrollHeight; insFollow = true; }
  lastView = view;
  // Correct on a sim answer: the eval's Good answer box is below the fold, so land him on it ready to type. One-shot, applied on the first
  // render that has the box (the eval may still be loading on the render right after the tap).
  var gb = ui.evFocusGood && name === 'evaldetail' && document.querySelector('.evp textarea[aria-label="Good answer"]');
  if (gb) { ui.evFocusGood = false; gb.scrollIntoView({ block: 'center' }); gb.focus({ preventScroll: true }); }
  if (name !== 'evaldetail') ui.evFocusGood = false;
  // After the scroll restores above: the rebuilt transcript goes back to its newest words, or to where he had scrolled.
  var rv = ui.rec && ui.rec.unpinned && app.querySelector('.rvbody'); if (rv) rv.scrollTop = ui.rec.top;
  livePaint();
  if (currentScreen() !== 'recordings') { ui.keptFor = false; recPlayStop(); }
  else if (!ui.keptFor) { ui.keptFor = true; ui.kept = null; ui.restored = {}; guard(keptLoad)(); }
  ckInit();
  markScrolled();
  updObserve();
  ventEmbers();
  lastKey = name + '|' + (ui.sheet ? 1 : 0);
  if (name === ui.route) syncUrl();
}
// Once content scrolls, a solid strip covers the status area so nothing slides under the clock.
function markScrolled() { var sc = document.querySelector('.scr'), ph = document.querySelector('.phone'); if (sc && ph) ph.classList.toggle('sc', sc.scrollTop > 8); }
app.addEventListener('scroll', markScrolled, true);
app.addEventListener('scroll', function (ev) { var e = ev.target; if (e.classList && e.classList.contains('ckwh')) { ckDrum(e); clearTimeout(e._ckt); e._ckt = setTimeout(function () { ckCommit(e); }, 90); } }, true);
// Keyboard: the page itself never scrolls; the app column shrinks to the visual viewport so the pinned primary pill stays above the keys.
if (window.visualViewport) {
  var vv = window.visualViewport;
  // scroll only pins (iOS fires it while revealing the caret; reacting there made a feedback loop). resize reveals via .scr.scrollTop alone, since element.scrollIntoView also scrolls the window.
  var pin = function () { if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0); };
  var fit = function () {
    document.documentElement.style.setProperty('--vvh', vv.height + 'px'); pin();
    var a = document.activeElement, sc = document.querySelector('.scr');
    if (!typing() || !sc || !sc.contains(a)) return;
    var r = a.getBoundingClientRect(), v = sc.getBoundingClientRect();
    if (r.top < v.top) sc.scrollTop -= v.top - r.top + 12; else if (r.bottom > v.bottom) sc.scrollTop += r.bottom - v.bottom + 12;
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', pin);
}
// Notifications denied in iOS: shown on cold launch and on every foreground (never in the browser build).
function notifSheet() {
  return sheet('nf', '<div class="bsh"><h3>Notifications are off</h3><span class="xb" data-a="notifx">&#x2715;</span></div>' +
    '<div class="acts"><div class="save" data-a="notifset">Turn on</div><div class="tdrop" data-a="notifoff">Don&rsquo;t remind me</div></div>', 'notifx');
}
// ---- Complain (shake) ----------------------------------------------------------------------------------------------
// Esme shakes the phone: the shell snapshots the screen and calls cycleNative.shake(png). This sheet then takes her words
// (typed or dictated) and St.complain queues them with the screenshot and where she was; the box starts a Claude session
// for Oliver, which proposes a fix and waits for his OK. Esme only: Oliver files his own issues straight with Claude.
// Gated on the member name because the page has no other notion of who is who (the box knows Oliver's id; the page doesn't).
function canComplain() { return !!S.session && !!S.couple && firstName(nameOf(St.me())) === 'Esme'; }
function gripeSheet() {
  return sheet('t3 gp', '<div class="bsh"><h3>Complain</h3><span class="xb" data-a="gripex">&#x2715;</span></div>' +
    (ui.gripe.shot ? '<img class="gshot" alt="" src="' + ui.gripe.shot + '">' : '') +
    micTa('gripe', 'nt', 'What\u2019s wrong?', 'gripesend') +
    '<div class="acts"><div class="save" data-a="gripesend">' + (ui.gripe.busy ? '<span class="spin"></span>' : 'Send') + '</div></div>', 'gripex');
}
// Opening stashes the screen's own typed fields: ui.d is shared, and closing must hand them back untouched.
function openGripe(png) {
  if (!canComplain() || ui.gripe || ui.talk) return;
  ui.gripe = { shot: png ? 'data:image/png;base64,' + png : null, prevD: ui.d, route: ui.route };
  ui.d = {}; render();
}
function closeGripe() { var g = ui.gripe; ui.gripe = null; ui.d = g ? g.prevD : {}; render(); }
// What Claude needs to find the screen: the route stack, the ids it shows, and recent client errors.
function gripeContext() {
  return { route: ui.gripe.route, stack: ui.stack.map(function (x) { return x.route; }).join(' > '), fightId: ui.fightId || null, todoId: ui.todoId || null,
    chId: ui.chId || null, who: firstName(nameOf(St.me())), userAgent: navigator.userAgent, errors: St.errLogText().slice(-3000) };
}
function sentToast() {
  var el = document.createElement('div');
  el.className = 'ign-toast'; el.innerHTML = '<span>Sent</span>';
  document.body.appendChild(el);
  setTimeout(function () { el.classList.add('out'); setTimeout(function () { el.remove(); }, 400); }, 1800);
}
function notifKey() { return 'notifnag:' + St.me(); }
async function checkNotif() {
  if (!St.hasNative || !S.session) return;
  var status = await St.native.status();
  ui.notif = status === 'denied' && (await St.kv.get(notifKey())) !== '1';
  render();
}
// Blocking overlay for an install that can no longer work (see St.updateRequired). Its own element on <body>, outside #app, so
// render() never removes it and it covers every screen. A logged-out phone gets the install url only if one was cached while signed in.
async function showUpdateRequired() {
  if (document.getElementById('updreq')) return;
  var cached = S.session ? true : !!(await St.kv.get('installUrl'));
  if (document.getElementById('updreq')) return;
  var el = document.createElement('div');
  el.id = 'updreq';
  el.innerHTML = '<img src="apple-touch-icon.png" alt=""><h1>Update needed</h1><p>This version stopped working. Install the new one to keep going.</p>' +
    (cached ? '<span class="ubtn" role="button">Install</span>' : '<p>Ask Oliver for the install link.</p>') + '<p class="err" role="alert"></p>';
  var btn = el.querySelector('.ubtn');
  if (btn) btn.addEventListener('click', async function () {
    if (btn.classList.contains('busy')) return;
    btn.classList.add('busy'); btn.innerHTML = '<span class="spin"></span>'; el.querySelector('.err').textContent = '';
    try { await St.openInstall(); } catch (e) { el.querySelector('.err').textContent = plain(e); }
    btn.classList.remove('busy'); btn.textContent = 'Install';
  });
  document.body.appendChild(el);
}
// Runs the forced-update check (any screen, signed in or not), then the "New version" bar: a newer native build is on the
// install page (never for web-only changes) and the bar stays until the app is updated.
async function checkUpdate() {
  if (S.session && !ui.instCached) { ui.instCached = true; St.cacheInstallUrl().catch(function (e) { ui.instCached = false; console.error('cycle install url not cached:', e); }); }
  var req = await St.updateRequired();
  var el = document.getElementById('updreq');
  if (req) showUpdateRequired(); else if (el) el.remove();
  // The published native build number (or false): a dismissed bar returns only for a newer build than the one dismissed.
  var on = !!S.session && await St.nativeUpdateAvailable();
  if (on !== ui.upd) { ui.upd = on; ui.updIn = !!on; ui.updT = Date.now(); render(); ui.updIn = false; }
}
function sheetFor() { return ui.sheet.type === 'flag' ? flagSheet() : ui.sheet.type === 'fbs' ? fbSheet() : ui.sheet.type === 'qtip' ? strategyTipSheet() : ui.sheet.type === 'still' ? stillSheet() : ui.sheet.type === 'clipdrop' ? clipDropSheet() : ui.sheet.type === 'ck' ? ckSheet() : ui.sheet.type === 'after' ? afterSheet() : ''; }

// Re-render on store changes unless the user is typing.
function typing() { var a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'); }
window.addEventListener('online', function () { if (ui.ready) { render(); quiet(St.nudgeInbox)(); quiet(recoverClips)(); quiet(durableSweep)(); quiet(jrnlFlush)(); quiet(insRecoverFailed)(); } });
window.addEventListener('offline', function () { if (ui.ready) render(); });
St.on(function () {
  if (pendingRoute && ui.ready && S.session && S.couple) { var pr = pendingRoute; pendingRoute = null; guard(applyRoute)(pr); }
  if (S.priv && S.priv.queued.length && St.partner()) {
    try { flushQueued(); } catch (e) { console.error('cycle queued asks not sent:', e); showErr(plain(e)); }
  }
  if (ui.ready && S.priv) { try { ttMaterialize(); } catch (e) { console.error('cycle talk-it-through sides not copied:', e); showErr(plain(e)); } }
  if (!ui.ready) return;
  // Typing defers a render so the keyboard is not dropped, which left a talk screen stale while someone typed in it: the partner's
  // answer, or the next step, only showed after the box lost focus. A change of the talk's STATE (ttSig) is worth the re-render;
  // render() puts the typed text (ui.d) back and restores focus and caret, so nothing typed is lost.
  if (typing()) { if (ui.route === 'talkthrough' && ttSig() !== ui.ttSigSeen) render(); else ui.dirty = true; } else render(); });
document.addEventListener('focusout', function (e) {
  var k = e.target.getAttribute && e.target.getAttribute('data-d'); if (!k || k.indexOf('ev:') !== 0) return;
  evFlush(k.split(':')[1]);
  var m = /:f\.(.+)\.text$/.exec(k); if (m && ui.evEdit === m[1]) setTimeout(function () { var a = document.activeElement; if (ui.evEdit === m[1] && !(a && a.getAttribute && a.getAttribute('data-d') === k)) { ui.evEdit = null; render(); } }, 150); // Chrome also fires focusout when a repaint swaps the box out; render() has already put focus on its twin, so that is not a blur
});
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') evFlushAll();
  else if ((ui.route === 'evals' || ui.route === 'evaldetail') && St.ins.ready()) { delete (ui.insXFor || {}).evals; evLoad(); } // back in the foreground: re-read the box
});
document.addEventListener('focusout', function () { setTimeout(function () { if (ui.dirty && !typing()) { ui.dirty = false; render(); } }, 0); });
app.addEventListener('focusin', function (e) { if (e.target.tagName === 'TEXTAREA') growTa(e.target); });
// The any-emoji field: the first emoji typed becomes the reaction; anything else is dropped.
app.addEventListener('input', guard(function (e) {
  var i = e.target.getAttribute('data-e'); if (i == null) return;
  var m = e.target.value.match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/u);
  e.target.value = '';
  if (m && m[0].length <= 16) { e.target.blur(); rdSetEmoji(+i, m[0], true); }
}));
app.addEventListener('input', function (e) {
  var sk = e.target.getAttribute('data-s');
  // A typed points amount: digits only, empty counts as 0. No render, which would drop the keyboard.
  if (sk) {
    var dg = e.target.value.replace(/\D/g, '').slice(0, 4), pen = PEN_KEYS[sk]; // a penalty amount shows its minus sign
    var shown = pen && dg ? MINUS + dg : dg;
    if (shown !== e.target.value) e.target.value = shown;
    ui.sheet[sk] = +dg;
    if (pen) { var dl = document.querySelector('[data-dol="' + sk + '"]'); if (dl) dl.textContent = pDollar(+dg); } else setPtsChip();
    return;
  }
  var k = e.target.getAttribute('data-d'); if (!k) return;
  if (k.indexOf('sg:') === 0) { var q = k.split(':'); MR.sug.filter(function (x) { return x.id === q[1]; })[0][q[2]] = e.target.value; evFit(e.target); return; }
  if (k.indexOf('mr:') === 0 || k.indexOf('rb:') === 0) { mrTyped(k, e.target); return; }
  if (k.indexOf('sim:') === 0) { simTyped(k, e.target); return; }
  if (k.indexOf('ev:') === 0) { evTyped(k, e.target.value); if (e.target.tagName === 'TEXTAREA') evFit(e.target); return; } // eval text lives in the cached scenario, not in ui.d or a draft
  ui.d[k] = e.target.value;
  saveDraft(draftKey());
  if (ui.route === 'talkthrough') { ttStamp(); ttFieldSync(k); }
  if (ui.rec && ui.rec.field === k) guard(recStop)(false); // typing ends the recording; its words are appended to what was typed
  if (e.target.tagName === 'TEXTAREA') growTa(e.target);
  if (k === 'tv_note') { var qs = document.querySelector('[data-a="ttnqsend"]'); if (qs) qs.classList.toggle('dis', !e.target.value.trim()); }
  if (k === 'dotherv') doneRefresh();
  if (k === 'ins_q') insSearch(e.target.value);
  if (k === 'ins_msg') { var ig = document.querySelector('[data-a="inssend"]'); if (ig) ig.classList.toggle('dis', !(e.target.value.trim() || (!insBusy[ui.insId] && ((ui.insImgs || []).length || insQ(ui.insId).items.length)))); }
  if (k === 'dump') ['upnext', 'upquick'].forEach(function (a) { var un = document.querySelector('[data-a="' + a + '"]'); if (un) un.classList.toggle('dis', !e.target.value.trim()); });
  if (isNoteKey(k)) noteSaveSync();
  var nb = k === 'chname' && document.getElementById('chnew');
  if (nb) nb.classList.toggle('dis', !e.target.value.trim());
  var pt = e.target.getAttribute('data-pt');
  if (pt) e.target.previousElementSibling.textContent = dispPick(pt, e.target.value);
});

// The fight page's Fight time saves when the picker commits (change, not input: iOS fires input while the wheel spins).
// whenMs clamps a future pick to now. The on-device record keeps its time in step, as the intensity does.
app.addEventListener('change', guard(function (e) {
  // A typed penalty amount of 0 (or nothing) returns that Ping row to None.
  var sk = e.target.getAttribute('data-s');
  if (sk && PEN_KEYS[sk] && !ui.sheet[sk]) { render(); return; }
  // The passed-time sheet's time input (no data-d: that would save it as a draft); the value is read back on Save.
  if (e.target.id === 'uptm' && ui.sheet) { ui.sheet.val = e.target.value; return; }
  var k = e.target.getAttribute('data-d');
  if (k === 'due' && ui.route === 'toask') { render(); return; } // the Due chip flips to its set state when the picker commits
  if ((k !== 'fwD' && k !== 'fwT') || ui.route !== 'fightdetail') return;
  var mk = S.rows.fight_markers[ui.fightId], at = whenMs('fw', C.ms(mk.at));
  if (at !== C.ms(mk.at)) { patchFight({ at: new Date(at).toISOString() }); var rec = ownFight(mk); if (rec) { rec.at = at; St.savePriv(); } }
  delete ui.d.fwD; delete ui.d.fwT; saveDraft(draftKey()); render();
}));

// ---- Talk: a spoken back-and-forth about a fight ---------------------------------------------------------------
// Drawn INSTEAD of the current screen while ui.talk is set (not a route): ui.d holds the unsaved Log-a-fight form, and
// every route change wipes it. ui.talk = {field, key, route, fid, msgs[{role,text}], draft, text (composer),
// listen, speak, pending, failed, finish, seq, spk}. The words are kept in St.kv (on this device
// only, never synced) on every change, so a crash or Close loses nothing; Use this / Use my words / Save clear them.
// Fallback for a speechSynthesis whose `end` never fires: proportional to the text, then fall back to idle.
function talkSpeakMs(text) { return 5000 + text.length * 120; }
function firstName(n) { return String(n || '').trim().split(/\s+/)[0]; }
function talkStoreKey(fid) { return 'talk:' + (fid || 'new'); }
// The fight a Talk belongs to: the open fight, or null on the Log a fight form.
function talkFid() { return ui.route === 'fightdetail' ? ui.fightId : null; }
function talkClearSaved(fid) { return St.kv.set(talkStoreKey(fid), ''); }
function talkSave(t) { return St.kv.set(t.key, t.msgs.length || t.draft ? JSON.stringify({ msgs: t.msgs, draft: t.draft }) : ''); }
// Context for the model: this fight's already-shared notes only (never intensity, hits or other private tiers).
function talkNotes(fid) {
  if (!fid) return [];
  return fightNotes(fid).filter(function (n) { return !n.deleted_at; }).slice(-40).map(function (n) { return firstName(nameOf(n.author_id)) + ': ' + n.body.slice(0, 4000); });
}
// Gemini-Live-style screen: only the NEWEST assistant reply is drawn (large, top); earlier turns live on in t.msgs and the
// saved conversation, never on screen. data-state on the glow drives its animation and is what tests read.
function talkLast(t, role) { for (var i = t.msgs.length - 1; i >= 0; i--) if (t.msgs[i].role === role) return t.msgs[i].text; return ''; }
function talkState(t) { return t.speak ? 'speaking' : t.pending ? 'thinking' : t.listen ? 'listening' : t.muted ? 'muted' : 'idle'; }
var TALK_FADE_MS = 500;
function talkScreen() {
  var t = ui.talk, reply = talkLast(t, 'assistant'), fail = t.failed && !t.pending, st = talkState(t);
  // Every render rebuilds the DOM, so a fade-in would restart on each one (the speak/listen state changes render right after
  // the reply lands). A negative animation-delay equal to the time already elapsed lets the rebuilt element carry on.
  if (reply !== t.shown) { t.shown = reply; t.shownAt = Date.now(); t.resetScroll = true; }
  var age = Date.now() - t.shownAt, fade = reply && age < TALK_FADE_MS ? ' fresh" style="animation-delay:-' + age + 'ms' : '';
  var listening = ui.rec && ui.rec.field === 'talk';
  var body = '<p class="tkrep' + fade + '">' + esc(reply) + '</p>' + (t.draft ? '<div class="tkd"><p>' + esc(t.draft) + '</p></div>' : '') + (listening ? talkLive('talk') : '');
  var x = '<span class="tkb" data-a="tkx" role="button" aria-label="End"><svg class="ic"><path d="M6 6l12 12M18 6L6 18"/></svg></span>';
  var bar;
  if (t.draft || fail) {
    bar = '<div class="tkact">' + (t.draft ? '<span class="save" data-a="tkuse">Use this</span><span class="ghost" data-a="tkkeep">Keep talking</span>' :
      '<span class="save" data-a="tkretry">Retry</span><span class="ghost" data-a="tkwords">Use my words</span>') + x + '</div>';
  } else {
    var ph = talkLast(t, 'user'); // the last sent turn until the next one starts
    var mic = St.hasNative ? '<span class="tkb tkmic' + (t.listen ? ' rec' : '') + (t.muted ? ' off' : '') + (t.pending ? ' busy' : '') + '" data-a="tkmic" role="button" aria-label="' + (t.pending ? 'Thinking' : 'Mute') + '">' + (t.pending ? '<span class="spin"></span>' : ic('mic')) + '</span>' : '<span class="tksp"></span>';
    bar = '<div class="tkpill' + (t.text.trim() ? ' has' : '') + '"><span class="tkph">' + esc(ph) + '</span>' +
      '<input class="tkin" data-t="tk" aria-label="Message" autocomplete="off" autocapitalize="sentences" placeholder="' + (ph ? '' : 'Message') + '" value="' + esc(t.text) + '">' +
      '<span class="tksend" data-a="tksend" role="button" aria-label="Send"><svg class="ic"><path d="M12 19V6M6 12l6-6 6 6"/></svg></span></div>' +
      '<div class="tkrow">' + mic + '<span class="tkglow" data-a="tkglow" data-state="' + st + '" role="button" aria-label="Talk"></span>' + x + '</div>';
  }
  return phone('p2 tk', body, { band: false, tab: false, pin: '<div class="tkbar">' + (listening ? meterHtml() : '') + bar + '</div>' });
}
// Best installed English voice: the Premium/Enhanced downloads sound far more natural than the default compact voice.
function talkPickVoice(list) {
  var best = null, bs = -1;
  list.forEach(function (v) {
    if (!/^en([-_]|$)/i.test(v.lang)) return;
    var s = (/premium/i.test(v.name) ? 40 : /enhanced/i.test(v.name) ? 30 : 0) + (/^en[-_]US/i.test(v.lang) ? 3 : /^en[-_]GB/i.test(v.lang) ? 2 : 0) + (v.localService ? 1 : 0);
    if (s > bs) { best = v; bs = s; }
  });
  return best;
}
// getVoices() is empty until the engine has loaded them (WebKit then fires voiceschanged): wait briefly instead of
// speaking in the default voice. 800ms is a guess; a device with no voices at all just proceeds without one.
function talkVoices(ss) {
  var l = ss.getVoices();
  if (l.length) return Promise.resolve(l);
  return new Promise(function (res) {
    var done = false;
    function fin() { if (done) return; done = true; ss.removeEventListener('voiceschanged', fin); res(ss.getVoices()); }
    ss.addEventListener('voiceschanged', fin); setTimeout(fin, 800);
  });
}
// Stops speech and recording, keeping what was said so far as an unsent turn (shown with Retry) so Close, backgrounding or
// typing never drops it. Awaits the transcription, so the native audio session is free before anything else.
async function talkHalt(t, quiet) {
  t = t || ui.talk;
  if (!t) return;
  t.spk++; t.speak = false;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  if (!(ui.rec && ui.rec.field === 'talk')) return;
  ui.rec = null; t.listen = false;
  if (ui.talk === t) render(); // else the mic stays lit after typing or backgrounding
  var meta = talkMeta(t), h;
  try { h = (await St.transcribe(meta)).trim(); } catch (e) { await clipFailed(meta); throw e; }
  // `quiet` (typing took over): keep the words but stay on the pill, since Retry/Use my words would replace the field being typed in.
  if (h) { t.msgs.push({ role: 'user', text: h }); t.failed = !quiet; await talkSave(t); await St.clipDone(meta.id); }
  if (ui.talk === t) render();
}
// A Talk turn's clip belongs to the field Talk was opened from: if the turn is never heard, a Retry files it there.
function talkMeta(t) { return { field: t.field, key: t.dkey, quiet: true }; }
// Begin a listening turn (native only). Cuts any speech first; the tap that got here is the user gesture.
async function talkListen() {
  var t = ui.talk;
  if (!t || !St.hasNative || t.pending || ui.rec) return;
  t.spk++; t.speak = false;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  ui.rec = { field: 'talk' }; t.listen = true; render();
  try { await St.native.speechStart(); } catch (e) { ui.rec = null; t.listen = false; render(); throw e; }
}
// The shell's silence event (cycleNative.speechSilence) or a mic tap ends the turn: stop recording, transcribe (the glow shows
// 'thinking'), then send what was said. Nothing said goes back to idle.
async function talkEndTurn() {
  var t = ui.talk;
  if (!t || !(ui.rec && ui.rec.field === 'talk')) return;
  ui.rec = null; t.listen = false; t.pending = true; render();
  var h, meta = talkMeta(t), turn = ui.turn = {};
  try { h = (await St.transcribe(meta)).trim(); } catch (e) { t.pending = false; await clipFailed(meta); if (ui.talk === t) render(); throw e; }
  if (turn.cut && h) { await lateWords(meta.key, meta.field, h, meta.id); t.pending = false; if (ui.talk === t) render(); return; }
  // Saved in the conversation before the clip is let go, including when Talk was closed meanwhile.
  if (h) { t.msgs.push({ role: 'user', text: h }); await talkSave(t); await St.clipDone(meta.id); }
  if (ui.talk !== t) return;
  t.pending = false;
  if (h) await talkSend('', false); else render();
}
// One request. A failure keeps the user's turn on screen with Retry; a stale answer (Closed meanwhile) is dropped.
async function talkSend(text, finish) {
  var t = ui.talk;
  if (text) t.msgs.push({ role: 'user', text: text });
  t.pending = true; t.failed = false; t.finish = !!finish; var seq = ++t.seq;
  talkSave(t); render();
  var r;
  try {
    r = await St.talk({ messages: t.msgs, finish: !!finish, speaker: firstName(nameOf(St.me())), partner: firstName(pName()), notes: talkNotes(t.fid), fightId: t.fid || null });
  } catch (e) {
    if (ui.talk !== t || t.seq !== seq) return;
    St.logErr('talk', e); t.pending = false; t.failed = true; render(); return;
  }
  if (ui.talk !== t || t.seq !== seq) return;
  t.pending = false; t.msgs.push({ role: 'assistant', text: r.reply }); t.draft = r.draft;
  talkSave(t); render();
  return talkSpeak(t, r.reply);
}
// Speak the reply, then listen again. No speechSynthesis, an error, or an `end` that never comes all land on idle with the
// mic tappable and no error: the text is on screen regardless. A live recording is stopped and kept (awaited) first because it holds the audio session.
async function talkSpeak(t, text) {
  var ss = window.speechSynthesis;
  if (!St.hasNative || !ss || typeof SpeechSynthesisUtterance === 'undefined') return;
  var id = ++t.spk;
  await stopRec();
  if (ui.talk !== t || t.spk !== id) return;
  var voice = talkPickVoice(await talkVoices(ss));
  if (ui.talk !== t || t.spk !== id) return;
  var u = new SpeechSynthesisUtterance(text), done = false, timer = 0;
  if (voice) { u.voice = voice; u.lang = voice.lang; }
  u.rate = 1; // natural pace; the engine default is slower on iOS
  function fin(listen) {
    if (done || ui.talk !== t || t.spk !== id) return;
    done = true; clearTimeout(timer); t.speak = false; render();
    if (listen && !t.muted) guard(talkListen)();
  }
  u.onend = function () { fin(true); };
  u.onerror = function () { fin(false); };
  timer = setTimeout(function () { ss.cancel(); fin(false); }, talkSpeakMs(text));
  t.speak = true; render();
  ss.speak(u);
}
function talkMic() {
  var t = ui.talk;
  if (!t || t.pending) return;
  if (ui.rec && ui.rec.field === 'talk') { t.muted = true; return talkEndTurn(); }
  t.muted = false; return talkListen();
}
// Leave Talk keeping the conversation saved (X with an answer, a draft or an unsent turn; also a push moving the route).
async function talkExit(t) { await talkHalt(t); await talkSave(t); talkLeave(t); }
// Close Talk with `text` appended to the field it was opened from, after a blank line when the field has text.
async function talkApply(text) {
  var t = ui.talk, f = t.field;
  await talkHalt(t);
  var cur = (ui.d[f] || '').replace(/\s+$/, '');
  ui.d[f] = cur ? cur + '\n\n' + text : text;
  await talkClearSaved(t.fid);
  talkLeave(t);
  saveDraft(draftKey());
}
function talkLeave(t) {
  ui.talk = null; render();
  var sc = document.querySelector('.scr'); if (sc) sc.scrollTop = t.top;
}
app.addEventListener('input', function (e) {
  if (e.target.getAttribute('data-t') !== 'tk' || !ui.talk) return;
  ui.talk.text = e.target.value;
  e.target.parentNode.classList.toggle('has', !!e.target.value.trim()); // shows the send arrow; a re-render here would drop the keyboard
  guard(talkHalt)(ui.talk, true); // typing takes over from the mic and the voice
});
app.addEventListener('keydown', function (e) {
  // Cmd+Enter / Ctrl+Enter sends from the Ask box (normal and expanded); plain Enter stays a newline. Key repeat must not send twice.
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.getAttribute && e.target.getAttribute('data-d') === 'ins_msg') { e.preventDefault(); if (!e.repeat) guard(ACT.inssend)(); return; }
  if (e.key === 'Enter' && e.target.getAttribute && e.target.getAttribute('data-t') === 'tk') { e.preventDefault(); guard(ACT.tksend)(); }
});

// ---- actions ---------------------------------------------------------------------------------------------------
// A delivered ask becomes the partner's to do (type carried through).
// The row is stamped with the item's delivered_at: now for an ordinary delivery, T for a scheduled one.
function deliverAsk(item) {
  var at = C.ms(item.delivered_at), t = C.askToTodo(item, St.uuid(), at);
  if (at > now()) t.scheduled_at = nowIso(); // written now for later: the page says so (schedLine)
  St.insert('todos', t);
}
function deliver(item) {
  St.patch('items', item.id, { status: 'delivered', delivered_at: nowIso() });
  if (item.kind === 'ask') deliverAsk(S.rows.items[item.id]);
}
// Builds an outgoing item without writing anything, so a caller can validate every piece before the first insert.
// Throws when there is no partner to send to.
function buildAsk(kind, o) {
  if (!St.partner()) throw new Error('Partner not joined');
  return C.buildItem({ id: St.uuid(), couple: S.couple, me: St.me(), to: St.partner().user_id, kind: kind, gift_points: o.gift_points, body: o.body, description: o.description, ask_type: o.ask_type, due_date: o.due_date, target: o.target, period: o.period, points_earn: o.points_earn, points_miss: o.points_miss, needs_note: o.needs_note, shared: o.shared, origin: o.origin, response_type: o.response_type, fight_marker_id: o.fight_marker_id, held_until: o.held_until, now: now(), // A picked Later time is honored exactly, with no Ask hold on top: picking the time IS the cooling-off. It used to be
  // clamped to now + hold, so a 9am pick made at 11:32pm with a 12h hold went out at 11:32am (Oliver, 2026-11-19).
  at: o.at != null ? o.at : null });
}
// Writes a built item (and, for an ask that is already delivered, the partner's to do).
function sendBuilt(item) {
  St.insert('items', item);
  if (item.status === 'delivered' && item.kind === 'ask') deliverAsk(item);
  return item;
}
function sendItem(kind, o) { return sendBuilt(buildAsk(kind, o)); }
// Who a to do is for, as the For row shows it: a shared row is Both, one I own is You, the rest are the partner's.
// The newtodo sheet is styled by the To-dos screen that hosts it, so from any other screen (Home) go there first.
// tab() clears ui.sheet and ui.d: call this before filling them.
function openTodoHost() { if (ui.route !== 'todo') { ui.todoSeg = 'todo'; tab('todo'); } }
function todoWho(t) { return t.shared ? 'both' : mineTodo(t) ? 'me' : 'them'; }
// The one create route, used by New to do and by an Edit that replaces a to do (see savetodo). `f` is the to-do field set.
// Them and Both go the ask route (the hold applies, then "Still send?"; shared makes the delivered to-do one row on both lists);
// You is my own to do, inserted directly.
function createTodo(f, who, at) {
  if (who === 'them' || who === 'both') {
    var ask = { at: at, body: f.title, description: f.description, ask_type: f.type, due_date: f.due_date, target: f.target, period: f.period, points_earn: f.points_earn, points_miss: f.points_miss, needs_note: f.needs_note, shared: who === 'both' };
    if (St.partner()) upMade = sendItem('ask', ask); else { S.priv.queued.push(ask); St.savePriv(); }
  }
  else St.insert('todos', Object.assign({ id: St.uuid(), couple_id: S.couple.id, owner_id: St.me(), created_by: St.me(), item_id: null, fight_marker_id: null, tally: 0, done_at: null, edited_at: null, created_at: at !== null ? new Date(at).toISOString() : nowIso(), updated_at: nowIso(), deleted_at: null }, at !== null ? { scheduled_at: nowIso() } : {}, f));
}
// Delete a to do. A scheduled one's item goes too (it is the row's Cancel), or the item would still deliver.
function delTodo(t) {
  St.patch('todos', t.id, { deleted_at: nowIso() });
  if (t.item_id && C.isScheduled(t, now())) St.patch('items', t.item_id, { deleted_at: nowIso() });
  draftSent('todo:' + t.id);
}
function celebrate(item, el) { M.play(item.status === 'held' ? 'hold' : item.kind === 'kudos' ? 'kudos' : 'send', el); St.native.haptic('success'); }
// Asks saved before the partner joined go out through the normal Ask hold the moment they appear.
function flushQueued() {
  // Build everything first: if any ask cannot be built the queue stays intact (it used to be emptied before sending, so one
  // bad entry lost them all). The queue is cleared BEFORE the inserts because insert() emits, and the store listener
  // would call flushQueued again and send every ask twice.
  var items = S.priv.queued.map(function (o) { return buildAsk('ask', o); });
  S.priv.queued = []; St.savePriv();
  items.forEach(sendBuilt);
}
function todoTally(t, el, note) {
  St.patch('todos', t.id, { tally: t.tally + 1 });
  St.insert('todo_events', { id: St.uuid(), couple_id: S.couple.id, todo_id: t.id, user_id: St.me(), kind: 'tally', at: nowIso(), note: note || null });
  if (C.earnPts(t)) M.play('points', el, C.earnPts(t)); // a to do with Points off has 0, and the pop would read "\u22120"
}
function todoDone(t, el, note) {
  St.patch('todos', t.id, { done_at: nowIso() });
  St.insert('todo_events', { id: St.uuid(), couple_id: S.couple.id, todo_id: t.id, user_id: St.me(), kind: 'done', at: nowIso(), note: note || null });
  if (t.type === 'response') {
    var f = S.priv.fights.filter(function (x) { return x.id === t.fight_marker_id; })[0];
    if (f) { f.followed = true; St.savePriv(); }
    var mk = t.fight_marker_id && S.rows.fight_markers[t.fight_marker_id];
    if (mk && !mk.repaired_at) St.patch('fight_markers', mk.id, { repaired_at: nowIso() });
  }
  M.play('todo', el); St.native.haptic('success');
}
// The shared fight_markers row. hit: 'yes'/'no'/undefined (null = not answered); hit_count is >= 1 after a Yes, null otherwise (the DB rejects any other combination).
function fightMarkerRow(id, at, hit, hitN) {
  return { id: id, couple_id: S.couple.id, logged_by: St.me(), at: new Date(at).toISOString(), repaired_at: null,
    // Shared on purpose: the partner sees these on the Points ledger's Fight line.
    hit_self: ynVal(hit), hit_related: null, hit_count: hit === 'yes' ? hitN || 1 : null, text_on: true };
}
function logFight() {
  var d = ui.d, id = St.uuid(), at = whenMs('when'), chips = d.chips || {}, el = document.querySelector('.p2.s2 .save'), note = (d.note || '').trim();
  // All-or-nothing: validate and build every row first, insert only at the end. A throw half way (no partner to ask)
  // used to leave the marker and note queued while the screen stayed up, so the retry wrote them a second time.
  var marker = fightMarkerRow(id, at, d.hit, d.hitN);
  // The first note is shared immediately and deliberately skips the hold; only the asks wait.
  var noteRow = note ? { id: St.uuid(), couple_id: S.couple.id, fight_marker_id: id, author_id: St.me(), body: note, created_at: new Date(at).toISOString() } : null;
  var asks = [['apologize', 'Apologize'], ['custom', (d.customTitle || '').trim()]].filter(function (c) { return chips[c[0]] && c[1]; })
    .map(function (c) { return buildAsk('ask', { body: c[1], ask_type: 'task', origin: 'fight', response_type: c[0], fight_marker_id: id }); });
  St.insert('fight_markers', marker);
  if (noteRow) St.insert('fight_notes', noteRow);
  asks.forEach(sendBuilt);
  // The text of my own log stays on this phone; the intensity is also shared as my rating (after the marker in the outbox).
  setRating(id, d.int || 3);
  S.priv.fights.push({ id: id, at: at, logged_at: Date.now(), intensity: d.int || 3 });
  var fromChat = !!chatFightCtx;
  if (fromChat) { S.priv.chatFights[chatFightCtx] = id; chatFightCtx = null; }
  St.savePriv();
  draftSent(); talkClearSaved();
  M.play('crack', el);
  // From an upset: its dump becomes a Just me vent on this fight (never uploaded, no follow-up of its own) and the flow resumes.
  var up = upHook('fight');
  if (up) {
    up.routed.fightId = id; up.updated_at = nowIso(); upLog(up, 'fight');
    if ((up.dump || '').trim()) S.priv.vents.push({ id: St.uuid(), fight_marker_id: id, body: up.dump.trim(), created_at: nowIso() });
    St.savePriv();
    tab('home'); go('upset', { upId: up.id, upSug: null });
    return;
  }
  // From the chat's Fight card: the fight's page replaces Log fight in place, so Back returns to the chat.
  if (fromChat) { urlPush = false; ui.route = 'fightdetail'; ui.fightId = id; ui.d = {}; ui.sheet = null; render(); return; }
  // The fight's page, so the texts being found show there; Back goes to the Fights list.
  tab('fights'); go('fightdetail', { fightId: id });
}
function saveNote() {
  var body = (ui.d.more || '').trim();
  // Intensity saves on tap, so Save with no note has nothing left to do.
  if (!body) return ACT.back();
  if (!S.rows.fight_markers[ui.fightId]) throw new Error('Fight is gone');
  var row = { id: St.uuid(), couple_id: S.couple.id, fight_marker_id: ui.fightId, author_id: St.me(), body: body, created_at: new Date(whenMs('mw', noteDef(S.rows.fight_markers[ui.fightId], ui.d.fnkind === 'analysis' ? 'analysis' : 'note'))).toISOString() };
  // An analysis is the author's own reading, shown word for word; only an analysis can point at earlier fights.
  if (ui.d.fnkind === 'analysis') {
    row.kind = 'analysis';
    row.linked_fight_ids = Object.keys(ui.d.nlinks || {}).filter(function (id) { return ui.d.nlinks[id] && S.rows.fight_markers[id]; });
  }
  St.insert('fight_notes', row);
  draftSent(); talkClearSaved(ui.fightId); ui.d.more = ''; ui.d.fnkind = 'note'; ui.d.nlinks = {}; delete ui.d.mwD; delete ui.d.mwT; render();
}

var ACT = {
  retry: function () { if (ui.ready) render(); else location.reload(); },
  gohome: function () { tab('home'); },
  vmopen: guard(function () {
    if (ui.vm || ui.rec || ui.busy || !insBoot()) return;
    var a = new Audio(); a.src = VM_SILENT; a.play().catch(function () {}); // this tap unlocks playback for the element reused for every spoken sentence
    ui.vm = { id: ui.insId, audio: a, q: [], gen: 0, pos: 0, shown: '', user: '' }; render();
    return vmListen();
  }),
  vmglow: guard(function () {
    var v = ui.vm; if (!v || v.fail) return;
    if (ui.rec && ui.rec.field === 'vm') return vmEndTurn();
    if (v.speaking || (v.asking && !v.mute)) return vmInterrupt(v);
    if (v.busy || v.asking) return;
    return vmListen();
  }),
  vmx: guard(function () { return vmClose(); }),
  vmretry: guard(function () { return vmRetry(); }),
  viewopen: function (id) { if (/^tmp/.test(id)) return; ui.insDsReq = false; ui.insDsFail = false; ui.insXFor = {}; go('viewpage', { viewId: id, viewEdit: false, viewRename: false }); },
  viewretry: function () { insDatasets(true); render(); },
  viewedit: function () { ui.viewEdit = !ui.viewEdit; ui.viewRename = false; render(); },
  viewrename: function () { ui.viewRename = true; render(); },
  viewrenamesave: function () {
    var v = viewById(ui.viewId), t = String(val('view_name', v.title)).replace(/\s+/g, ' ').trim(); ui.viewRename = false;
    if (!t) { showErr('Name needed'); render(); return; }
    if (t === v.title) { render(); return; }
    return viewPatch(v.id, { title: t }, 'Couldn’t rename view');
  },
  viewmove: function (a) { var p = a.split(':'), i = +p[0], j = i + +p[1], v = viewById(ui.viewId), bl = v.blocks.slice(); if (j < 0 || j >= bl.length) return; var t = bl[i]; bl[i] = bl[j]; bl[j] = t; return viewPatch(v.id, { blocks: bl }, 'Couldn’t save view'); },
  viewblkdel: function (i) { var v = viewById(ui.viewId); if (v.blocks.length < 2) { showErr('A view needs a block'); return; } return viewPatch(v.id, { blocks: v.blocks.filter(function (b, k) { return k !== +i; }) }, 'Couldn’t save view'); },
  viewdel: function (id) {
    return St.ins.setX('views', xs('views').filter(function (v) { return v.id !== id; })).then(function () { ui.viewEdit = false; back(); return insTry('Couldn’t delete view', function () { return St.ins.call('DELETE', '/insights/views/' + id); }); });
  },
  // Save as view: the answer flips to "Saved" at once; the box call follows, and a failure undoes it and offers Retry.
  insview: function (i) {
    var id = ui.insId, c = St.ins.local(id), m = c && c.messages[+i]; if (!m || m.views) return;
    var title = c.title || 'View', from = { conversation_id: id, index: +i };
    if (m.vers && m.sel) from.ver = m.sel;
    m.views = [{ id: 'tmp' + Date.now(), title: title, saved: true, pending: true }];
    return St.ins.putLocal(c).then(function () {
      render();
      return insTry('Couldn’t save view', function () {
        return St.ins.call('POST', '/insights/views', { from: from }).then(function (r) {
          m.views = [{ id: r.view.id, title: r.view.title, saved: true }];
          return St.ins.setX('views', xs('views').concat([r.view])).then(function () { return St.ins.putLocal(c); }).then(render);
        }, function (e) { delete m.views; return St.ins.putLocal(c).then(function () { throw e; }); });
      });
    });
  },
  inssend: function () {
    var id = ui.insId, t = String(ui.d.ins_msg || '').trim(), q = insQ(id);
    if (ui.insExp && (t || ui.insImgs.length || q.items.length)) { ui.insExp = false; render(); insScroll(); }
    if (insBusy[id]) { // an answer is streaming: the text goes into it (interject) or waits in the queue
      if (!t) return;
      var cv = St.ins.local(id), lm = cv && cv.messages[cv.messages.length - 1];
      if (!q.held && !q.items.length && !(insStream[id] && insStream[id].regen) && lm && lm.role === 'user' && navigator.onLine !== false) { insInterject(id, t, cv, lm); return; }
      draftMoved(function () { return insQSet(id, { held: q.held, items: q.items.concat([{ id: St.ins.newId(), text: t }]) }); }); render(); insScroll(); return;
    }
    // Not returned: the action lock is held until the promise settles, and this one lasts the whole answer, which would drop the next Send (the queue tap).
    var go = !q.held || !q.items.length ? insAsk(t, false, false, { imgs: true })
      : insAsk(q.items.map(function (x) { return x.text; }).concat(t ? [t] : []).join('\n\n'), false, false, { imgs: true, saved: function () { return insQSet(id, { held: false, items: [] }); } });
    go.catch(function (e) { console.error('cycle action failed:', e); showErr(plain(e)); });
  },
  instexts: function () {
    var id = ui.insId;
    if (!insBusy[id]) { ui.insTexts = !ui.insTexts; render(); return; }
    if (insTextsBusy[id]) return;
    return insTry('Couldn\u2019t read texts', function () {
      insTextsBusy[id] = true; render();
      return St.ins.texts(id).finally(function () { delete insTextsBusy[id]; render(); });
    });
  },
  insqedit: function (i) { ui.insQEdit = i === '-1' ? null : i; delete ui.d.ins_qedit; render(); var t = document.querySelector('[data-d="ins_qedit"]'); if (t) { t.focus(); growTa(t); } },
  insqsave: function (i) { var q = insQ(ui.insId), t = String(val('ins_qedit')).trim(); ui.insQEdit = null; delete ui.d.ins_qedit; insQSet(ui.insId, { held: q.held, items: q.items.map(function (x) { return x.id === i && t ? { id: i, text: t } : x; }) }); render(); },
  insqdel: function (i) { var q = insQ(ui.insId); if (ui.insQEdit === i) ui.insQEdit = null; insQSet(ui.insId, { held: q.held, items: q.items.filter(function (x) { return x.id !== i; }) }); render(); },
  insqcombine: function () { var q = insQ(ui.insId); ui.insQEdit = null; insQSet(ui.insId, { held: q.held, items: [{ id: q.items[0].id, text: q.items.map(function (x) { return x.text; }).join('\n\n') }] }); render(); },
  inspick: function () { if ((ui.insImgs || []).length + (ui.insImgBusy || 0) >= INS_MAX_IMG) return; insFile().click(); },
  chipsub: function (k) { ui.chipSub = ui.chipSub === k ? null : k; render(); },
  chipopen: function (k) { ui.chipOpen = ui.chipOpen === k ? null : k; render(); },
  chipedit: function (id) { ui.chipEdit = ui.chipEdit === id ? null : id; ui.chipBulletEdit = null; ui.d = {}; render(); },
  chiphist: function (id) { ui.chipHist = ui.chipHist === id ? null : id; render(); },
  chipbedit: function (k) { ui.chipBulletEdit = k; ui.d = {}; render(); },
  chipbsave: function (k) { var p = k.split('|'), t = (ui.d.chip_edit || '').trim(); ui.chipBulletEdit = null; if (!t) { render(); return; } if (p[0] === 'nudge') return remChange('edit', p[2], t); return chipChange(p[0], p[1], 'edit', +p[2], t); },
  chipbdel: function (k) { var p = k.split('|'); if (p[0] === 'nudge') return remChange('del', p[2]); return chipChange(p[0], p[1], 'del', +p[2]); },
  chipbadd: function (k) { var p = k.split('|'), t = (ui.d['chipn:' + k] || '').trim(); if (!t) return; ui.d['chipn:' + k] = ''; if (p[0] === 'nudge') return remChange('add', null, t); return chipChange(p[0], p[1], 'add', 0, t); },
  hotretry: function (n) {
    if (n) { delete HOT.err[n]; } else { HOT.listErr = false; }
    render();
  },
  hotview: function (n) {
    var el = document.createElement('div'); el.className = 'inslb'; el.setAttribute('role', 'button'); el.setAttribute('aria-label', 'Close photo');
    el.innerHTML = '<img alt="" src="' + HOT.url[n] + '"><span class="lbx">' + ic('i-x') + '</span>';
    el.addEventListener('click', function () { el.remove(); }); document.body.appendChild(el);
  },
  insimgx: function (j) { ui.insImgs.splice(+j, 1); render(); return insImgSave(); },
  insimg: function (a) {
    var p = a.split(':'), id = ui.insId, im = St.ins.local(id).messages[+p[0]].images[+p[1]];
    var el = document.createElement('div'); el.className = 'inslb'; el.setAttribute('role', 'button'); el.setAttribute('aria-label', 'Close photo');
    el.innerHTML = '<img alt="" src="data:image/jpeg;base64,' + (im.data || im.thumb) + '">' + (im.data ? '' : '<i class="spin"></i>');
    el.addEventListener('click', function () { el.remove(); }); document.body.appendChild(el);
    if (im.data) return;
    return St.ins.image(id, im.id).then(function (u) { if (el.isConnected) { el.querySelector('img').src = u; el.querySelector('.spin').remove(); } }, function (e) { el.remove(); throw e; });
  },
  insexpand: function () { ui.insExp = true; render(); var t = document.querySelector('.insxt'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } },
  inscollapse: function () { ui.insExp = false; render(); insScroll(); }, // the chat comes back at its newest message, never the top
  inschip: function (i) { var t = INS_CHIPS[+i]; return insAsk(t, false, false); },
  // A plain question was saved by the box before the answer failed, so its Retry re-asks it (retry:true).
  insretry: function () { var f = insFail[ui.insId]; if (f) return insGo(ui.insId, Object.assign({}, f.p, f.regen || f.p.edit_index != null ? {} : { retry: true }), f.regen); var m = insLast(); return m ? insAsk(m.text, m.upset, true) : null; },
  // ---- generative-UI blocks (cycle-blocks.js). Every write updates the card first, then the box; a failure is shown on the card. ----
  bkpick: function (a) { var p = a.split(':'); (ui.bkSel = ui.bkSel || {})[p[0] + ':' + p[1]] = +p[2]; render(); },
  bktab: function (a) { ui.bkTab = ui.bkTab || {}; ui.bkTab[a] = !ui.bkTab[a]; render(); },
  bkchk: function (a) {
    var p = a.split(':'), mi = +p[0], bi = +p[1], i = +p[2], id = ui.insId, c = St.ins.local(id), m = c && c.messages[mi]; if (!m || mi < 0) return;
    var ver = m.sel || 0, k = ver + ':' + bi + ':i' + i, v = !(m.bstate && m.bstate[k]);
    (m.bstate = m.bstate || {})[k] = v;
    return St.ins.putLocal(c).then(function () { render(); if (!c.local) return insTry('Couldn’t save the tick', function () { return St.ins.bstate(id, { index: mi, ver: ver, block: bi, key: 'i' + i, value: v }); }); });
  },
  // Try / Worked / Didn't: the card shows the new status on the tap; the box records the trial (insights-tech.mjs). If the box refuses (unknown
  // technique, 4xx/5xx) the status goes back and the card shows the box's error: no fake success.
  bktech: function (a) {
    var p = a.split(':'), mi = +p[0], bi = +p[1], verdict = p[2], id = ui.insId, c = St.ins.local(id), m = c && c.messages[mi]; if (!m || mi < 0) return;
    var ver = m.sel || 0, k = ver + ':' + bi + ':status', before = m.bstate && m.bstate[k], key = mi + ':' + bi, tid = bkTechId(m.text, bi);
    (m.bstate = m.bstate || {})[k] = CycleBlocks.VERDICT_STATUS[verdict]; (ui.bkErr = ui.bkErr || {})[key] = null;
    return St.ins.putLocal(c).then(function () { render(); return St.ins.trial(tid, verdict); }).then(function () {
      return St.ins.bstate(id, { index: mi, ver: ver, block: bi, key: 'status', value: m.bstate[k] });
    }).then(null, function (e) {
      console.error('cycle technique trial failed:', e); St.logErr('action', e);
      if (before === undefined) delete m.bstate[k]; else m.bstate[k] = before;
      ui.bkErr[key] = 'Not saved: ' + e.message; return St.ins.putLocal(c).then(function () { render(); });
    });
  },
  // Go deeper / job controls: the chip changes on the tap, then the box is called; a failure leaves the chip with Retry.
  insdeeper: function (i) {
    var id = ui.insId, c = St.ins.local(id), m = c && c.messages[+i]; if (!m || m.role !== 'assistant' || c.local) return;
    if (navigator.onLine === false) { showErr('Offline'); return; }
    delete m.research_failed; m.research = 'pending'; insJobs.pending = { status: 'running' };
    return St.ins.putLocal(c).then(function () { render(); return St.ins.goDeeper(id, +i); }).then(function (j) {
      insJobs[j.id] = j; m.research = j.id; return St.ins.putLocal(c).then(function () { render(); });
    }, function (e) {
      console.error('cycle research start failed:', e); St.logErr('action', e);
      delete m.research; m.research_failed = true; return St.ins.putLocal(c).then(function () { render(); });
    });
  },
  insjobx: function (jobId) {
    var prev = insJobs[jobId]; insJobs[jobId] = Object.assign({}, prev, { status: 'cancelled' }); render();
    return insTry('Couldn\u2019t cancel', function () { return St.ins.jobCancel(jobId); });
  },
  insjobr: function (jobId) {
    insJobs[jobId] = Object.assign({}, insJobs[jobId], { status: 'running' }); render();
    return St.ins.jobRetry(jobId).then(function (j) { insJobs[jobId] = j; render(); }, function (e) {
      console.error('cycle research retry failed:', e); St.logErr('action', e); insJobs[jobId] = Object.assign({}, insJobs[jobId], { status: 'failed' }); render();
    });
  },
  jrnl: function (a) {
    var p = a.split(':'), i = p[0], tweet = p[1] === 't', key = jrnlKey(+i, tweet), c = St.ins.local(ui.insId), m = c && c.messages[+i], j = jrnl();
    if (!m || m.role !== 'user' || j.saved[key]) return null; // saved stays saved: no unsave
    var saved = Object.assign({}, j.saved); saved[key] = 1;
    // setX changes the in-memory cache synchronously and returns the persist promise: paint on the tap, flush only once the queue is on disk.
    var saving = St.ins.setX('jrnl', { saved: saved, q: j.q.concat([{ key: key, text: m.text, tweet: tweet, ts: Date.now() }]) });
    render();
    return saving.then(jrnlFlush);
  },
  insredo: function () { var r = ui.insRedo; ui.insRedo = null; render(); return r ? insTry(r.msg, r.fn) : null; },
  // The box kills the running claude; the POST that started the answer then ends with the partial saved as Stopped.
  insstop: function () { // what he typed is not lost: it joins the queue, and the queue is held until he sends
    var id = ui.insId, t = String(ui.d.ins_msg || '').trim(), q = insQ(id);
    var items = t ? q.items.concat([{ id: St.ins.newId(), text: t }]) : q.items, hold = function () { return insQSet(id, { held: true, items: items }); };
    if (t) draftMoved(hold); else if (items.length) hold();
    render(); insScroll(); return St.ins.stop(id);
  },
  insnew: function () { ui.insGem = null; ui.insId = St.ins.newId(); ui.insFor = null; ui.insNewModel = 'opus'; ui.insMenu = false; ui.insEdit = null; ui.d = {}; render(); },
  insopen: function (id) { ui.insAt = null; ui.insId = id; ui.insGem = null; ui.insFor = null; ui.insMenu = false; ui.insEdit = null; tab('insights'); insScroll(); },
  insren: function (id) { ui.insRen = id; ui.d = { ins_q: ui.d.ins_q }; render(); },
  inssaveren: function (id) {
    var t = (ui.d.ins_ren || '').trim().slice(0, 60); ui.insRen = null; if (!t) { render(); return; }
    return Promise.all([St.ins.rename(id, t), St.ins.renameLocal(id, t)]).then(render); // queued: sent when the box can be reached
  },
  insdel: function (id) {
    var sent = St.ins.remove(id), gone = St.ins.dropLocal(id); // queued first, so a kill in between cannot bring the chat back
    if (ui.insId === id) ui.insId = null;
    render(); return Promise.all([sent, gone]);
  },
  // ---- Batch A ----
  insto: function (r) { ui.insXFor = {}; go(r); },
  evnew: function () {
    var t = new Date().toISOString(), id = St.uuid();
    evList().push({ id: id, status: 'picked', title: '', situation: '', message: '', fields: [{ id: St.uuid(), label: 'Good answer', text: '' }], at: '', context: [], source: '', created_at: t, updated_at: t, history: [{ at: t, change: 'created' }], _new: true, _d: [] });
    return St.ins.setX('evals', evList()).then(function () { go('evaldetail', { evId: id, evDelAsk: false }); return evFlush(id); });
  },
  evopen: function (id) { ui.insXp = {}; ui.evEdit = null; if (ui.evConv) delete ui.evConv[id]; go('evaldetail', { evId: id, evDelAsk: false }); },
  evgen: function (id) { return evGen(id); },
  evmode: function (a) { var p = a.split('|'); (ui.evMode || (ui.evMode = {}))[p[0]] = p[1]; localStorage.setItem('cycle.evmode.' + p[0], p[1]); render(); },
  evtab: function (a) { var p = a.split('|'); (ui.evTab || (ui.evTab = {}))[p[0]] = +p[1]; render(); },
  evedit: function (id) { ui.evEdit = id; render(); var el = document.querySelector('[data-f="' + id + '"] textarea'); if (el) { el.focus(); evFit(el); } },
  flagsave: function (a) { return flgSave(a === '1'); },
  evflgdel: function (a) { var p = a.split('|'), s = evById(p[0]); if (!s) return; s.critiques = (s.critiques || []).filter(function (k) { return k.id !== p[1]; }); evMark(s, 'critiques'); render(); evSchedule(s.id, 0); },
  evrate: function (a) { var p = a.split('|'); return evRate(p[0], p[1], p[2]); },
  evnotetog: function () { ui.evNote = !ui.evNote; render(); },
  evderive: function () {
    if (ui.evDeriving) return;
    return insTry('Couldn’t derive', function () {
      ui.evDeriving = 1; render();
      return St.ins.call('POST', '/insights/evals/derive', {}).then(function () { ui.evDeriving = 0; ui.insXFor = ui.insXFor || {}; delete ui.insXFor.evderive; render(); }, function (e) { ui.evDeriving = 0; render(); throw e; });
    });
  },
  // Pulls every user message of the Insights chats into scenarios (server-side, idempotent), then re-reads the list so the section counts update.
  evimport: function () {
    if (ui.evImporting) return;
    return insTry('Couldn’t import', function () {
      ui.evImporting = 1; render();
      return St.ins.call('POST', '/insights/evals/import-chats', {}).then(function () {
        ui.evImporting = 0; ui.insXFor = ui.insXFor || {}; delete ui.insXFor.evals; render();
      }, function (e) { ui.evImporting = 0; render(); throw e; });
    });
  },
  mrbasis: function (id) { MR.sugOpen = MR.sugOpen === id ? null : id; render(); },
  mrsugedit: function (id) { MR.sugEdit = id; render(); var el = document.querySelector('[data-d="sg:' + id + ':when"]'); if (el) el.focus(); },
  mrsugno: function (id) { MR.sug = MR.sug.filter(function (s) { return s.id !== id; }); render(); guard(function () { return St.ins.call('PATCH', '/insights/suggestions/' + id, { action: 'dismiss' }); })(); },
  mrsugok: function (id) {
    var s = MR.sug.filter(function (x) { return x.id === id; })[0], n = new Date().toISOString(); MR.sug = MR.sug.filter(function (x) { return x.id !== id; }); MR.sugEdit = null;
    var tmp = { id: id, when: s.when, remind: s.remind, updated_at: n, history: [{ at: n, change: 'created' }] }; MR.rules.push(tmp); render();
    guard(function () { return St.ins.call('PATCH', '/insights/suggestions/' + id, { action: 'accept', when: s.when, remind: s.remind }).then(function (r) { tmp.id = r.rule.id; tmp.history = r.rule.history; tmp.updated_at = r.rule.updated_at; render(); }); })();
  },
  mrtab: function (k) { MR.tab = k; render(); },
  mrnew: function () { var id = (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); })), n = new Date().toISOString(); (MR.rules = MR.rules || []).push({ id: id, when: '', remind: '', updated_at: n, history: [{ at: n, change: 'created' }] }); MR.fresh = id; render(); var el = document.querySelector('[data-d="mr:' + id + ':when"]'); if (el) el.focus(); },
  mrdel: function (id) { MR.rules = MR.rules.filter(function (r) { return r.id !== id; }); render(); guard(function () { return St.ins.call('DELETE', '/insights/my-rules/' + id); })(); },
  evfeel: function (v) { ui.evFeel = v === '1'; localStorage.setItem('cycle.evfeel', v); render(); },
  evfeeltog: function (id) { return evFeelTog(id); },
  evdroptog: function () { ui.evDrop = !ui.evDrop; render(); },
  evstatus: function (a) { var p = a.split('|'); return evStatus(p[0], p[1]); },
  evfadd: function (label) {
    var s = evById(ui.evId), f = { id: St.uuid(), label: label, text: '' }; if (!s) return;
    s.fields.push(f); evMark(s, 'fields'); render();
    var el = document.querySelector('[data-d="ev:' + s.id + ':f.' + f.id + '.' + (label ? 'text' : 'label') + '"]'); if (el) el.focus();
    return evFlush(s.id);
  },
  evfdel: function (fid) { var s = evById(ui.evId); if (!s) return; s.fields = s.fields.filter(function (f) { return f.id !== fid; }); evMark(s, 'fields'); render(); return evFlush(s.id); },
  evcadd: function (kind) { return evCtxAdd(kind); },
  evcfights: function () {
    var s = evById(ui.evId); if (!s) return;
    ui.evFights = 'load'; render();
    return insTry('Couldn’t pull', function () {
      return St.ins.call('POST', '/insights/evals/context', { source: 'fight-list', at: s.at || new Date().toISOString() }).then(function (r) { ui.evFights = r.fights; render(); }, function (e) { ui.evFights = null; render(); throw e; });
    });
  },
  evcfight: function (file) { var f = ui.evFights.filter(function (x) { return x.file === file; })[0]; ui.evFights = null; return evCtxAdd('fight', file, f.label); },
  evcpull: function (cid) { var s = evById(ui.evId); if (s) return evCtxRun(s.id, cid); },
  evcdel: function (cid) { var s = evById(ui.evId); if (!s) return; s.context = evCtx(s).filter(function (c) { return c.id !== cid; }); evMark(s, 'context'); render(); return evFlush(s.id); },
  evdel: function () {
    var id = ui.evId, s = evById(id); if (!s) return;
    if (!ui.evDelAsk) { ui.evDelAsk = true; render(); return; }
    ui.evDelAsk = false; clearTimeout((evSt[id] || {}).timer);
    var fresh = s._new && !(evSt[id] && evSt[id].chain);
    return St.ins.setX('evals', evList().filter(function (x) { return x.id !== id; })).then(function () {
      back(); if (fresh) return;
      return insTry('Couldn’t delete', function () { return ((evSt[id] || {}).chain || Promise.resolve()).catch(function () {}).then(function () { return St.ins.call('DELETE', '/insights/evals/' + id); }); });
    });
  },
  thopen: function (id) { ui.thOpen = ui.thOpen || {}; ui.thOpen[id] = !ui.thOpen[id]; render(); },
  thvents: function (id) { ui.thVents = ui.thVents || {}; ui.thVents[id] = !ui.thVents[id]; render(); },
  thblk: function (id) { ui.thBlk = ui.thBlk || {}; var b = xs('therapy'), cur = b[0] && b[0].id === id; ui.thBlk[id] = !(ui.thBlk[id] === undefined ? cur : ui.thBlk[id]); render(); },
  thtick: function (a) { var p = a.split('|'), it = thBrief(p[0]).items.filter(function (i) { return i.id === p[1]; })[0], on = !it.done;
    if (on) thToast(p[0], p[1]); else if (thTst && thTst.item === p[1]) thToastOff();
    return thPatch(p[0], { op: 'tick', item: p[1], done: on });
  },
  thshow: function (k) { ui.thShow = ui.thShow || {}; ui.thShow[k] = !ui.thShow[k]; render(); },
  thedit: function (a) { ui.thEdit = a.split('|')[1]; delete ui.d.th_title; delete ui.d.th_quote; ui.thOpen = ui.thOpen || {}; ui.thOpen[ui.thEdit] = true; render(); },
  thcancel: function () { ui.thEdit = null; delete ui.d.th_title; delete ui.d.th_quote; render(); },
  thsave: function (a) {
    var p = a.split('|'), it = thBrief(p[0]).items.filter(function (i) { return i.id === p[1]; })[0], t = val('th_title', it.title).trim(), q = val('th_quote', it.quote).trim();
    if (!t) throw new Error('Title is empty');
    ui.thEdit = null; delete ui.d.th_title; delete ui.d.th_quote; return thPatch(p[0], { op: 'edit', item: p[1], title: t, quote: q });
  },
  thdel: function (a) { var p = a.split('|'); return thPatch(p[0], { op: 'delete', item: p[1] }); },
  thmove: function (a) { var p = a.split('|'), b = thBrief(p[0]), it = b.items.filter(function (i) { return i.id === p[1]; })[0];
    var all = thLive(b, it.section), vis = thVisible(b, it.section), to = vis[vis.indexOf(it) + +p[2]], ps = [];
    if (!to) return;
    for (var n = Math.abs(all.indexOf(to) - all.indexOf(it)); n > 0; n--) ps.push(thPatch(p[0], { op: 'move', item: p[1], dir: +p[2] })); // one step per hidden row passed, so the move shows
    return Promise.all(ps);
  },
  thadd: function (a) {
    var p = a.split('|'), t = val('th_add_' + p[1]).trim(); if (!t) throw new Error('Type the item first');
    delete ui.d['th_add_' + p[1]]; return thPatch(p[0], { op: 'add', section: p[1], id: St.uuid(), title: t });
  },
  thnote: function (b) { var t = val('th_note').trim(); if (!t) throw new Error('Type the note first'); delete ui.d.th_note; return thPatch(b, { op: 'note', id: St.uuid(), text: t }); },
  thcm: function (a) { var p = a.split('|'), t = val('th_cm_' + p[1]).trim(); if (!t) throw new Error('Type the reply first'); delete ui.d['th_cm_' + p[1]]; return thPatch(p[0], { op: 'comment', item: p[1], id: St.uuid(), text: t }); },
  thcmdel: function (a) { var p = a.split('|'); return thPatch(p[0], { op: 'delcomment', item: p[1], id: p[2] }); },
  // The "Reply to N vents" card under a chat reply: the brief holding the newest pending vent opens, with its first unanswered vent open (SCREEN.therapy).
  insvent: function (b) { ui.thBlk = ui.thBlk || {}; ui.thBlk[b] = true; ui.thFocus = b; go('therapy'); },
  thnotedel: function (a) { var p = a.split('|'); return thPatch(p[0], { op: 'delnote', id: p[1] }); },
  thgen: function () { return thGen(null); },
  thlink: function (h) {
    var m = /^#\/([a-z]+)\?(\w)=(.+)$/.exec(h); if (!m) throw new Error('bad link ' + h);
    if (m[1] === 'insights') return ACT.insopen(decodeURIComponent(m[3]));
    var key = URL_KEYS[m[1]][m[2]], extra = {}; extra[key] = decodeURIComponent(m[3]); go(m[1], extra);
  },

  insgem: function (id) {
    var g = gemById(id); if (!g) return;
    ui.insId = St.ins.newId(); ui.insGem = id; ui.insFor = null; ui.insNewModel = g.model || 'opus'; ui.insMenu = false; ui.insEdit = null; tab('insights');
    var t = document.querySelector('.insbar textarea'); if (t) t.focus({ preventScroll: true });
  },
  insgemx: function () { ui.insGem = null; render(); },
  gemedit: function (id) { ui.insXFor = {}; go('gemedit', { gemEdit: id, gemIcon: null, gemModel: undefined }); },
  gemicon: function (i) { ui.gemIcon = i; render(); },
  gemmodel: function (m) { ui.gemModel = m || null; render(); },
  gemsave: function () {
    var id = ui.gemEdit, name = (ui.d.gem_name == null ? (gemById(id) || {}).name : ui.d.gem_name) || '', cur = id === 'new' ? { icon: GEM_ICONS[0], instructions: '', files: [], model: null } : gemById(id);
    var b = { name: name.trim(), icon: ui.gemIcon || cur.icon, instructions: val('gem_ins', cur.instructions), files: val('gem_files', (cur.files || []).join('\n')).split('\n').map(function (s) { return s.trim(); }).filter(Boolean), model: ui.gemModel === undefined ? cur.model : ui.gemModel };
    if (!b.name) { showErr('Name needed'); return; }
    var list = xs('gems'), tmp = id === 'new' ? Object.assign({ id: 'tmp' + Date.now(), history: [] }, b) : null;
    if (tmp) list.push(tmp); else list = list.map(function (g) { return g.id === id ? Object.assign({}, g, b) : g; });
    return St.ins.setX('gems', list).then(function () {
      back();
      return insTry('Couldn’t save gem', function () {
        return St.ins.call(tmp ? 'POST' : 'PATCH', tmp ? '/insights/gems' : '/insights/gems/' + id, b).then(function (r) { return St.ins.setX('gems', xs('gems').map(function (g) { return g.id === (tmp ? tmp.id : id) ? r.gem : g; })).then(render); });
      });
    });
  },
  gemdel: function (id) {
    return St.ins.setX('gems', xs('gems').filter(function (g) { return g.id !== id; })).then(function () { back(); return insTry('Couldn’t delete gem', function () { return St.ins.call('DELETE', '/insights/gems/' + id); }); });
  },
  insfb: function (a) { var p = a.split(':'); return fbOpen(+p[0], p[1]); },
  insmore: function (a) { ui.insMore = ui.insMore === +a ? null : +a; render(); },
  insfbo: function (a) { return fbOpen(+a, null); },
  fbov: function (p) { ui.fbs.p = ui.fbs.p === p ? null : p; render(); },
  fbiv: function (a) { var k = a.lastIndexOf(':'), id = a.slice(0, k), p = a.slice(k + 1); ui.fbs.v[id] = ui.fbs.v[id] === p ? null : p; render(); },
  fbpen: function (id) {
    ui.fbs.open = ui.fbs.open === id ? null : id; render();
    var t = ui.fbs.open && document.querySelector('[data-d="fbi_' + id + '"]'); if (!t) return;
    t.focus(); var e = t.closest('.fbnote'); if (e) e.scrollIntoView({ block: 'nearest' });
  },
  fbretry: function () { ui.fbs.err = false; render(); return fbLoad(); },
  fbsend: function () { return fbSave(false); },
  fbclear: function () { return fbSave(true); },
  insfu: function (v) { var f = St.ins.x('followup'); if (f) return techTrial(f.id, v, ''); },
  ritatog: function () { ui.ritaOpen = !ui.ritaOpen; render(); },
  ruleedit: function (id) { ui.ruleEdit = id; ui.d = {}; render(); },
  rulesave: function (a) { var p = a.split('|'), t = (ui.d.rule_edit || '').trim(); ui.ruleEdit = null; if (!t) { render(); return; } return ruleChange(p[0], p[1], t); },
  ruledel: function (a) { var p = a.split('|'); return ruleChange(p[0], p[1], null); },
  ruleadd: function () {
    var t = (ui.d.rule_new || '').trim(); if (!t) return; ui.d.rule_new = '';
    var rules = St.ins.x('rules'); rules.global.push({ id: 'tmp' + Date.now(), text: t });
    return St.ins.setX('rules', rules).then(function () { render(); return insTry('Couldn’t add rule', function () { return St.ins.call('POST', '/insights/rules', { scope: 'global', text: t }).then(rulesReload); }); });
  },
  logrev: function (id) {
    var l = xs('changelog'); l.forEach(function (c) { if (c.id === id) c.reverted = true; });
    return St.ins.setX('changelog', l).then(function () { render(); return insTry('Couldn’t revert', function () { return St.ins.call('POST', '/insights/changelog/' + id + '/revert').then(rulesReload); }); });
  },
  techfs: function (s) { ui.techStatus = s || null; render(); },
  techft: function (t) { ui.techTag = t || null; render(); },
  techopen: function (id) { ui.insXFor = {}; go('techdetail', { techId: id }); },
  techtrial: function (v) { var note = (ui.d.tech_note || '').trim(); ui.d.tech_note = ''; return techTrial(ui.techId, v, note); },
  techedit: function (id) { ui.insXFor = {}; go('techedit', { techEdit: id, techTags: null }); },
  techtag: function (g) { var t = ui.techTags || (xs('techniques').filter(function (x) { return x.id === ui.techEdit; })[0] || { tags: [] }).tags; ui.techTags = t.indexOf(g) >= 0 ? t.filter(function (x) { return x !== g; }) : t.concat(g); render(); },
  techsave: function () {
    var id = ui.techEdit, cur = id === 'new' ? { name: '', how: '', source: '', tags: [] } : xs('techniques').filter(function (x) { return x.id === id; })[0];
    var b = { name: val('tech_name', cur.name).trim(), how: val('tech_how', cur.how).trim(), source: val('tech_src', cur.source).trim(), tags: ui.techTags || cur.tags };
    if (!b.name || !b.how) { showErr('Name and how needed'); return; }
    var list = xs('techniques'), tmp = id === 'new' ? Object.assign({ id: 'tmp' + Date.now(), status: 'untried', trials: [], history: [] }, b) : null;
    if (tmp) list.unshift(tmp); else list = list.map(function (t) { return t.id === id ? Object.assign({}, t, b) : t; });
    return St.ins.setX('techniques', list).then(function () {
      back();
      return insTry('Couldn’t save technique', function () { return St.ins.call(tmp ? 'POST' : 'PATCH', tmp ? '/insights/techniques' : '/insights/techniques/' + id, b).then(function (r) { return St.ins.setX('techniques', xs('techniques').map(function (t) { return t.id === (tmp ? tmp.id : id) ? r.technique : t; })).then(render); }); });
    });
  },
  techdel: function (id) {
    return St.ins.setX('techniques', xs('techniques').filter(function (t) { return t.id !== id; })).then(function () { back(); return insTry('Couldn’t delete technique', function () { return St.ins.call('DELETE', '/insights/techniques/' + id); }); });
  },
  insth: function (k) { ui.insTh = ui.insTh || {}; ui.insTh[k] = !ui.insTh[k]; if (k[0] === 'L' && insStream[ui.insId]) insPaint(ui.insId); else render(); },
  insthk: function () { var r = insStream[ui.insId]; if (r) { r.open = !r.open; insPaint(ui.insId); } },
  inslinks: function () { ui.insLinksOpen = !ui.insLinksOpen; render(); },
  insmenu: function () { ui.insMenu = !ui.insMenu; render(); },
  insmodel: function (k) {
    ui.insMenu = false; var id = ui.insId, c = St.ins.local(id);
    if (!c) { ui.insNewModel = k; render(); return; } // a chat with nothing sent: the first POST carries it
    return St.ins.setLocal(id, 'model', k).then(function () { render(); if (!c.local) return insTry('Couldn\u2019t set model', function () { return St.ins.setModel(id, k); }); });
  },
  inspin: function (id) {
    var row = St.ins.convs().filter(function (x) { return x.id === id; })[0], np = !row.pinned, c = St.ins.local(id);
    return St.ins.setLocal(id, 'pinned', np).then(function () { render(); if (!(c && c.local)) return insTry('Couldn\u2019t ' + (np ? 'pin' : 'unpin'), function () { return St.ins.pin(id, np); }); });
  },
  xpgo: function (a) { ui.insXp = ui.insXp || {}; ui.insXp[a] = true; render(); var el = document.querySelector('[data-a="xp:' + a + '"]'); if (el) el.scrollIntoView({ block: 'center' }); },
  xp: function (a) { var k = a.replace(/^-?\d+:/, ''), mi = a.slice(0, a.length - k.length - 1); ui.insXp = ui.insXp || {}; ui.insXp[mi + ':' + k] = !ui.insXp[mi + ':' + k]; if (mi === '-1' && insStream[ui.insId]) insPaint(ui.insId); else render(); },
  // A web link: Safari on the phone (the shell opens no new windows itself), a new tab in a browser.
  weblink: function (url) { if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cycle) St.native.openURL(url); else window.open(url, '_blank', 'noopener'); },
  insver: function (a) {
    var p = a.split(':'), i = +p[0], v = +p[1], id = ui.insId, c = St.ins.local(id), m = c && c.messages[i];
    if (!m || !m.vers || v < 0 || v >= m.vers.length) return;
    m.sel = v; Object.assign(m, insVer(m.vers[v]));
    return St.ins.putLocal(c).then(function () { render(); return insTry('Couldn\u2019t switch version', function () { return St.ins.select(id, i, v); }); });
  },
  inswebretry: function (id) {
    var chat = ui.insId, w = { id: id, status: 'searching', retrying: true };
    var run = function () {
      insWebSet(chat, id, w);
      return St.ins.webRetry(chat, id).then(function (r) { return insWebSet(chat, id, r.web).then(insWebPoll); }, function (e) { insWebSet(chat, id, { id: id, status: 'failed' }); throw e; });
    };
    return insTry('Couldn\u2019t search again', run);
  },
  inscopy: function (i) {
    var m = St.ins.local(ui.insId).messages[+i];
    return Promise.resolve(St.native.copy(m.text)).then(function () { ui.insCopied = +i; render(); setTimeout(function () { ui.insCopied = null; render(); }, 1500); });
  },
  insregen: function () { return insRegen(); },
  insedit: function (i) { ui.insEdit = +i < 0 ? null : +i; delete ui.d.ins_edit; render(); var t = document.querySelector('[data-d="ins_edit"]'); if (t) { t.focus(); growTa(t); } },
  inseditsend: function (i) { return insEditSend(+i); },
  bootexport: guard(async function () {
    var text = await St.rawExport();
    return St.hasNative ? St.native.share({ filename: 'cycle-data.json', text: text }) : St.native.copy(text);
  }),
  bootsignout: guard(async function () { await St.signOut(); location.reload(); }),
  deadletters: function () { go('deadletters'); },
  dlhide: function () { localStorage.setItem('cycle.dlHid', S.deadLetters[S.deadLetters.length - 1].id); render(); },
  errhide: function () { ui.errHid = ui.errShown; if (ui.err === ui.errHid) { clearTimeout(ui.errTimer); ui.err = null; } render(); },
  updhide: function () { localStorage.setItem('cycle.updHid', String(ui.upd)); render(); },
  errlog: function () { ui.errOpen = !ui.errOpen; render(); },
  errcopy: guard(function () { return St.native.copy(St.errLogText()); }),
  // Hands the unsent rows to the share sheet (native) or the clipboard (browser) so the text can be kept elsewhere.
  dlexport: guard(function () {
    var text = St.deadLetterText();
    return St.hasNative ? St.native.share({ filename: 'cycle-not-sent.json', text: text }) : St.native.copy(text);
  }),
  // Drops one refused write on the person's tap; once none are left the screen has nothing to show, so it goes back.
  dldismiss: function (id) { St.dismissDeadLetter(id); if (!S.items.length && !ui.clips.length) back(); else render(); },
  lostdismiss: function (a) { var p = a.split(':'), kept = St.dismissLost(p[0], +p[1]); if (!S.items.length && !ui.clips.length) back(); else render(); return kept; },
  updopen: function (i) { ui.updOpen = ui.updOpen === +i ? -1 : +i; render(); },
  back: back,
  go: function (r) {
    // Opening What's new: this view keeps the previous mark (for the Seen divider), the stored mark becomes now.
    if (r === 'updates') { ui.updPrev = prefs().updatesSeen || 0; ui.updShown = 30; ui.updOpen = -1; prefs().updatesSeen = now(); St.savePriv(); }
    go(r);
  },
  tab: tabTap, // the tab bar's buttons
  tabroot: tab, // in-app links that open a tab at its root (Home tiles)
  sheet: function () { ui.sheet = null; ui.d = {}; render(); },
  aftopen: function (id) { openAfter(id); render(); },
  aftfight: function (v) {
    if (v === 'yes') { St.answerAfter(ui.sheet.id, 'fighting'); ui.sheet = null; } else ui.sheet.step = 'warm';
    render();
  },
  aftwarm: function (v) {
    var id = ui.sheet.id;
    if (v === 'no') { St.answerAfter(id, 'notwarm'); ui.sheet = null; }
    else { ui.sheet.step = 'points'; ui.sheet.pts = C.fightPointsFor(C.chartValue(id, St.me(), L('fight_ratings')).value); }
    render();
  },
  aftpts: function (n) { ui.sheet.pts = +n; render(); },
  aftsave: function () { var k = ui.sheet; ui.sheet = null; St.saveAfter(k.id, k.pts); render(); },
  // ---- Talk it through (see the block before the Fights tab) ----
  // Start, or Start anyway after a skip: that one writes a reopen row, which is what lets the partner's card leave the skipped state.
  ttstart: guard(function (id) {
    var mk = S.rows.fight_markers[id];
    if (ttOf(mk).skipped) ttEvent(mk, 'reopen');
    S.priv.tt.started[id] = Date.now(); St.savePriv(); go('talkthrough', { fightId: id });
  }),
  // Open / close the Skip / We sorted sheet. The fight id is the open fight on both screens that host it.
  ttend: function (v) { ui.ttEnd = v === 'close' ? null : { kind: v, reason: null }; render(); },
  ttreason: function (i) { var r = TT_REASONS[ui.ttEnd.kind][+i]; ui.ttEnd.reason = ui.ttEnd.reason === r ? null : r; render(); },
  // Writes the skip / sorted row through the same optimistic, offline-queued path as every talk event; the sheet stays up with a spinner
  // until the sync attempt ends (offline: the row stays queued and the sheet closes anyway).
  ttendgo: guard(function () {
    if (ui.ttSending) return;
    ttEvent(ttMarker(), ui.ttEnd.kind, { body: ui.ttEnd.reason });
    ui.ttSending = 'end'; render();
    St.syncNow().catch(function () { /* offline: queued */ }).then(function () { ui.ttSending = null; ui.ttEnd = null; render(); });
  }),
  // Reopen (either person): the talk returns to the step / turn its rows already say, drafts untouched.
  ttreopen: guard(function () { ttEvent(ttMarker(), 'reopen'); render(); }),
  ttgo: function (id) { go('talkthrough', { fightId: id }); },
  ttinfo: function (v) { ui.ttInfo = v === 'close' ? null : v; render(); },
  tttx: function () { ui.ttTx = !ui.ttTx; render(); },
  tthelp: function (v) { ui.ttHelp = v === 'close' ? null : v === 'argue' ? 'argue' : 'about'; render(); },
  ttall: function (k) { ui.ttAll[k] = true; render(); },
  // Undo an edit of a prefilled note: back to the logged text, nothing saved.
  ttundo: function (k) { ui.d[k] = ui.ttPre[k]; saveDraft(draftKey()); render(); },
  // Step 1. One 'side' event per field that has new text (an edit of the single existing note carries its id), then the 'side_done'
  // marker. Order matters: the marker is what unlocks my text for the partner's phone, so it goes in last.
  ttside: guard(function () {
    var mk = ttMarker(), k = draftKey(), n = 0;
    var plan = TT_FIELDS.map(function (f) {
      var mine = ttMine(mk, f[3]), text = (ui.d['ts_' + f[0]] || '').trim();
      n += mine.length + (text ? 1 : 0);
      if (!text || (mine.length === 1 && text === mine[0].body)) return null;
      return { field: f[0], body: text, note_id: mine.length === 1 ? mine[0].id : null, body2: mine.length === 1 ? mine[0].body : null };
    });
    if (!n) throw new Error('Write your side first');
    plan.forEach(function (p) { if (p) ttEvent(mk, 'side', p); });
    ttEvent(mk, 'side_done');
    draftSent(k); ui.d = {}; ui.ttAll = {}; render();
  }),
  // Step 2: my reflection (a revision after Not quite is simply a newer row), and my verdict on the partner's.
  ttheard: guard(function () {
    var mk = ttMarker(), k = draftKey(), heard = (ui.d.th_heard || '').trim();
    if (!heard) throw new Error('Write what you heard first');
    ttEvent(mk, 'heard', { body: heard, body2: (ui.d.th_sense || '').trim() || null });
    delete ui.d.th_heard; delete ui.d.th_sense; saveDraft(k); render(); // a verdict note typed on the same screen shares the draft: keep it
  }),
  ttnq: function (v) { ui.ttNQ = v === 'open'; render(); },
  // Sends the Not quite WITH its text. The row is written optimistically (offline-queued like every talk write); the spinner holds the
  // form until the sync that carries it settles, then the screen moves on.
  ttnqsend: guard(function () {
    var mk = ttMarker(), st = ttOf(mk), k = draftKey(), body = (ui.d.tv_note || '').trim();
    if (!body || ui.ttSending) return;
    ttEvent(mk, 'verdict', { ref_id: st.theirHeard.id, verdict: 'not_quite', body: body });
    delete ui.d.tv_note; saveDraft(k); ui.ttNQ = false; ui.ttSending = 'nq'; render();
    St.syncNow().catch(function () { /* offline: the row stays queued, the screen just moves on */ }).then(function () { ui.ttSending = null; render(); });
  }),
  ttverdict: guard(function (v) {
    var mk = ttMarker(), st = ttOf(mk), k = draftKey();
    ttEvent(mk, 'verdict', { ref_id: st.theirHeard.id, verdict: v, body: null });
    ui.ttNQ = false; render();
  }),
  // Step 3.
  ttown: guard(function () {
    var mk = ttMarker(), k = draftKey(), text = (ui.d.to_part || '').trim();
    if (!text) throw new Error('Write your part first');
    ttEvent(mk, 'ownup', { body: text }); ttEvent(mk, 'ownup_done');
    draftSent(k); ui.d = {}; render();
  }),
  // Step 4. Lines are typed into a durable on-device list first; Submit sends each one through the existing ask path (the Send hold
  // applies, so the partner sees it only when the hold ends) and records that I finished. The request text never goes into
  // talkthrough_events: it would reach the partner before the hold ends.
  ttreq: guard(function (l) {
    var mk = ttMarker(), t = (ui.d['tr_' + l] || '').trim();
    if (!t) throw new Error('Write the request first');
    var r = S.priv.tt.reqs[mk.id] || (S.priv.tt.reqs[mk.id] = { next: [], decision: [] });
    r[l].push(t); ui.d['tr_' + l] = ''; saveDraft(draftKey()); St.savePriv();
  }),
  ttreqdel: function (a) { var p = a.split(':'), r = S.priv.tt.reqs[ui.fightId]; r[p[0]].splice(+p[1], 1); St.savePriv(); },
  ttreqs: guard(function () {
    var mk = ttMarker(), k = draftKey(), r = S.priv.tt.reqs[mk.id] || { next: [], decision: [] };
    // A line still sitting in a box counts: Submit must not silently drop what the person typed.
    ['next', 'decision'].forEach(function (l) { var t = (ui.d['tr_' + l] || '').trim(); if (t) { r[l].push(t); ui.d['tr_' + l] = ''; } });
    r.next.concat(r.decision).forEach(function (t) { sendItem('ask', { body: t, ask_type: 'task', at: null }); });
    delete S.priv.tt.reqs[mk.id];
    ttEvent(mk, 'requests_done');
    draftSent(k); ui.d = {}; render();
  }),
  recdone: guard(function () { return recStop(true); }),
  recins: guard(function () { return recStop(false); }),
  reccancel: guard(recCancel),
  recplay: guard(recPlay),
  recrestore: guard(recRestore),
  mic: guard(function (field) {
    if (ui.busy) return;
    if (ui.rec) return finishRec(true);
  var m = document.querySelector('[data-a="mic:' + field + '"]'), box = document.querySelector('[data-d="' + field + '"]');
  if (typing()) document.activeElement.blur(); // the keyboard would sit over the recording screen, and typing ends the recording
  var rec = ui.rec = { t0: Date.now(), field: field, key: draftKey(), orig: box ? box.value : '', go: m && m.getAttribute('data-go') };
  rec.started = St.native.speechStart().catch(function (e) { ui.rec = null; render(); throw e; });
  render();
  return rec.started;
  }),
  clipretry: guard(async function (id) {
    if (ui.clipRetry) return;
    ui.clipRetry = id; render();
    // A background pass may be mid-upload: wait for it with the spinner up, then run the retry he asked for.
    try { while (recovering) await recovering; await recoverClips(); } finally { ui.clipRetry = null; render(); }
  }),
  qtip: function (k) { ui.sheet = { type: 'qtip', k: k }; render(); },
  clipdrop: function (id) { ui.sheet = { type: 'clipdrop', id: id, t: Date.now() }; render(); },
  // Discard can open under the finger that opened the sheet, so a tap in the first 350ms is the second half of a double tap.
  clipdropgo: guard(async function (id) { if (Date.now() - ui.sheet.t < 350) return; ui.sheet = null; ui.clips = ui.clips.filter(function (c) { return c.id !== id; }); render(); await St.clipDiscard(id); await refreshClips(); }),
  // Talk: open from a note field (restoring this fight's saved conversation), and the controls inside it.
  talk: guard(async function (field) {
    var fid = talkFid(), key = talkStoreKey(fid), sc = document.querySelector('.scr');
    var saved = JSON.parse((await St.kv.get(key)) || 'null') || { msgs: [], draft: null };
    var last = saved.msgs[saved.msgs.length - 1];
    ui.talk = { field: field, dkey: draftKey(), key: key, route: ui.route, fid: fid, top: sc ? sc.scrollTop : 0, msgs: saved.msgs, draft: saved.draft, text: '', listen: false, speak: false,
      pending: false, failed: !!last && last.role === 'user' && !saved.draft, finish: false, seq: 0, spk: 0 };
    render();
    if (St.hasNative && !ui.talk.failed) await talkListen();
  }),
  // Mic and glow: speaking -> cut it and listen; listening -> mute (what was said is sent, no auto-relisten); muted -> listen.
  tkmic: guard(function () { return talkMic(); }),
  tkglow: guard(function () { return talkMic(); }),
  // X: with an answer, a draft or an unsent turn on screen it just leaves (words stay saved); otherwise with at least one
  // user turn it asks the model to finish, exactly what Done did; with nothing said it exits.
  tkx: guard(async function () {
    var t = ui.talk;
    if (t.pending || t.draft || t.failed) return talkExit(t);
    await talkHalt(t);
    var text = t.text.trim();
    if (!text && !t.msgs.some(function (m) { return m.role === 'user'; })) return talkExit(t);
    t.text = ''; return talkSend(text || null, true);
  }),
  tksend: guard(async function () {
    var t = ui.talk, text = t.text.trim(); if (!text || t.pending) return;
    await talkHalt(t); t.text = ''; return talkSend(text, false);
  }),
  tkretry: guard(function () { return talkSend(null, ui.talk.finish); }),
  tkkeep: function () { ui.talk.draft = null; ui.talk.muted = false; talkSave(ui.talk); render(); if (St.hasNative) guard(talkListen)(); },
  tkuse: guard(function () { return talkApply(ui.talk.draft); }),
  tkwords: guard(function () { return talkApply(ui.talk.msgs.filter(function (m) { return m.role === 'user'; }).map(function (m) { return m.text; }).join(' ')); }),
  upd: guard(function () { return St.openInstall(); }),
  notifx: function () { ui.notif = false; render(); },
  gripex: closeGripe,
  // Queued in kv before any network call (St.complain), so Sent is true even offline: it goes out on the next foreground.
  gripesend: guard(async function () {
    var g = ui.gripe, text = (ui.d.gripe || '').trim();
    if (!g || g.busy || ui.rec || ui.busy) return;
    if (!text) throw new Error('Say what\u2019s wrong');
    g.busy = true; render();
    try { await St.complain({ text: text, screenshot: g.shot, context: gripeContext() }); }
    catch (e) { g.busy = false; render(); throw e; } // stays open with the words in it
    draftSent('gripe'); ui.d = {}; closeGripe(); sentToast(); St.native.haptic('success');
  }),
  notifset: function () { St.native.openSettings(); },
  notifoff: function () { ui.notif = false; render(); St.kv.set(notifKey(), '1'); },
  mode: function (m) { ui.mode = m; render(); },
  pwshow: function () { ui.pwShow = !ui.pwShow; render(); },
  signin: guard(async function () { await St.signIn(ui.d.email, ui.d.password); ui.d = {}; render(); quiet(recoverClips)(); quiet(durableSweep)(); }),
  signup: guard(async function () { await St.signUp(ui.d.email, ui.d.password); ui.d = {}; render(); }),
  signout: guard(async function () { await St.signOut(); ui.route = 'home'; ui.stack = []; ui.d = {}; ui.clips = []; render(); }),
  create: guard(async function () {
    if (!ui.d.name) throw new Error('Name needed');
    ui.code = await St.createCouple(ui.d.name, Intl.DateTimeFormat().resolvedOptions().timeZone); render();
  }),
  join: guard(async function () {
    if (!ui.d.name || !ui.d.code) throw new Error('Name and code needed');
    await St.joinCouple(ui.d.code.trim().toUpperCase(), ui.d.name); ui.d = {}; render();
  }),
  copycode: guard(async function () {
    await St.native.copy(ui.code);
    St.native.haptic('success');
    ui.copied = true; render();
    clearTimeout(ui.copiedTimer); ui.copiedTimer = setTimeout(function () { ui.copied = false; render(); }, 1500);
  }),
  sharecode: guard(function () { return St.native.shareText('Together code: ' + ui.code); }),
  codedone: function () { ui.code = null; ui.copied = false; ui.d = {}; render(); },
  todoseg: function (v) { ui.todoSeg = v; render(); },
  remview: function (v) { ui.remView = v; render(); },
  fmenu: function () { ui.fmenu = !ui.fmenu; render(); },
  fr: function (k) { ui.fr = k; ui.fz = null; ui.fpick = null; ui.fmenu = false; render(); },
  fzreset: function () { ui.fz = null; ui.fpick = null; render(); },
  doneopen: function () { ui.doneOpen = !ui.doneOpen; render(); },
  doneall: function () { ui.doneAll = !ui.doneAll; render(); },
  decline: guard(function (id) { St.patch('redemptions', id, { status: 'declined', decided_by: St.me(), decided_at: nowIso() }); }),
  approve: guard(function (id) {
    var el = document.querySelector('.nc.tall'), price = S.rows.redemptions[id].price;
    St.patch('redemptions', id, { status: 'approved', decided_by: St.me(), decided_at: nowIso() });
    M.play('points', el, -price);
  }),
  still: function (id) { ui.sheet = stillHeld(id) ? { type: 'still', id: id } : null; ui.d = {}; render(); },
  // An ask is a to do not yet delivered, so its Edit is the newtodo sheet prefilled from the item (savetodo knows it by editItem).
  // Other kinds, and an issue (an ask whose type and rules come from the issue flow, not from this form), edit their body in place
  // in the Still send? sheet.
  edit: function (id) {
    var i = S.rows.items[id];
    if (i.kind !== 'ask' || i.origin === 'issue') { ui.sheet.edit = true; ui.d.edit = i.body; render(); return; }
    openTodoHost(); // Still send? can be open over Home; the newtodo sheet's styling belongs to the To-dos screen
    var pts = { type: i.ask_type, points_earn: i.points_earn, points_miss: i.points_miss };
    ui.sheet = { type: 'newtodo', editItem: id, who: i.shared ? 'both' : 'them', kind: i.ask_type, period: i.period || 'week', tgt: i.target || 3, pe: C.earnPts(pts), pm: C.missPts(pts), pts: false, nn: i.needs_note };
    ui.d = { title: i.body, desc: i.description || '', due: i.due_date || '' }; render();
  },
  editsave: guard(function (id) { var b = (ui.d.edit || '').trim(); if (!b) throw new Error('Message needed'); St.patch('items', id, { body: b }); draftSent(); ui.sheet.edit = false; ui.d = {}; render(); }),
  deliver: guard(function (id) { var it = S.rows.items[id]; if (it.origin === 'issue' && C.ms(it.held_until) > now()) throw new Error('Not yet'); var el = document.querySelector('.bs .save'); deliver(S.rows.items[id]); M.play('send', el); ui.sheet = null; render(); }),
  drop: guard(function (id) { St.patch('items', id, { status: 'dropped' }); ui.sheet = null; render(); }),
  addpick: function () { ui.sheet = { type: 'addpick' }; ui.d = {}; render(); },
  newtodo: function (kind) {
    openTodoHost();
    ui.sheet = { type: 'newtodo', who: 'them', when: 'now', kind: 'task', period: 'week', tgt: 3, pe: 0, pm: 0, pts: false, nn: false }; ui.d = {}; ACT.nkind(kind); },
  etodo: function (id) {
    var t = S.rows.todos[id];
    ui.sheet = { type: 'newtodo', edit: id, who: todoWho(t), kind: t.type, period: t.period || 'week', tgt: t.target || 3, pe: C.earnPts(t), pm: C.missPts(t), pts: false, nn: t.needs_note };
    ui.d = { title: t.title, desc: t.description || '', due: t.due_date || '' }; render();
  },
  // To-do Time (detail page). A write is one patch of time_at / time_by / time_ok_at; the store reschedules the local alert.
  timeopen: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !C.timeOpen(t)) throw new Error('Cannot set a time');
    ui.sheet = { type: 'time', id: id }; ui.d = {}; render();
  }),
  timequick: function (ms) { ms = +ms; ui.d.timeD = C.localDay(ms, tz()); ui.d.timeT = hmAt(ms); render(); },
  timego: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !C.timeOpen(t)) throw new Error('Cannot set a time');
    var cur = t.time_at ? C.ms(t.time_at) : C.zonedMs(C.addDays(today(), 1), 19, 0, tz());
    var hm = val('timeT', hmAt(cur)).split(':'), at = C.zonedMs(val('timeD', C.localDay(cur, tz())), +hm[0], +hm[1], tz());
    if (at <= now()) throw new Error('Pick a future time');
    St.patch('todos', id, C.timeSave(t, St.me(), at, nowIso()));
    ui.sheet = null; ui.d = {}; render();
  }),
  timeworks: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !C.timeOpen(t) || C.timeState(t, St.me()) !== 'theirs') throw new Error('Nothing to agree to');
    St.patch('todos', id, C.timeAgreePatch(nowIso())); render();
  }),
  timeclear: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !C.timeOpen(t) || !t.time_at) throw new Error('Nothing to clear');
    St.patch('todos', id, C.timeClearPatch()); render();
  }),
  tview: function (id) { go('tododetail', { todoId: id }); },
  // Ping opens the sheet (both penalties start as None); its Ping button writes the nudge, with the penalties when set.
  tnudge: guard(function (id) {
    var t = S.rows.todos[id];
    if (mineTodo(t) || closed(t) || t.deleted_at) throw new Error('Cannot nudge');
    if (nudgedToday(id)) throw new Error('Already nudged');
    ui.sheet = { type: 'ping', id: id, pOpen: 0, pDone: 0 }; ui.d = {}; render();
  }),
  pon: function (k) {
    ui.sheet[k] = k === 'pOpen' ? 5 : 10;
    ui.d[PEN_KEYS[k]] = pStr(pDefaultMs(k, S.rows.todos[ui.sheet.id])); render();
  },
  // Steps of 5, so the default amount reaches None in one tap; 0 returns the row to None.
  pstp: function (a) { var p = a.split(':'); ui.sheet[p[0]] = Math.min(1000, Math.max(0, ui.sheet[p[0]] + 5 * +p[1])); render(); },
  tnudgego: guard(function () {
    var s = ui.sheet, id = s.id, t = S.rows.todos[id];
    if (mineTodo(t) || closed(t) || t.deleted_at) throw new Error('Cannot nudge');
    if (nudgedToday(id)) throw new Error('Already nudged');
    var n = nowIso(), row = { id: St.uuid(), couple_id: S.couple.id, todo_id: id, sender_id: St.me(), created_at: n, updated_at: n, deleted_at: null };
    ['pOpen', 'pDone'].forEach(function (k) {
      if (!s[k]) return;
      var by = pMs(ui.d[PEN_KEYS[k]]);
      if (s[k] > 1000) throw new Error('Max 1000');
      if (by <= now()) throw new Error('Pick a time in the future');
      var w = k === 'pOpen' ? 'open' : 'done';
      row[w + '_by'] = new Date(by).toISOString(); row[w + '_pts'] = s[k];
    });
    St.insert('todo_nudges', row);
    ui.sheet = null; ui.d = {}; render();
  }),
  chping: guard(function (id) {
    var c = ledger().challenges.filter(function (x) { return x.id === id; })[0];
    if (!c || c.for_user === St.me() || c.status === 'done' || c.status === 'failed') throw new Error('Cannot ping');
    if (pingedToday(id)) throw new Error('Already pinged');
    var n = nowIso();
    St.insert('challenge_nudges', { id: St.uuid(), couple_id: S.couple.id, challenge_id: id, sender_id: St.me(), created_at: n, updated_at: n, deleted_at: null });
    render();
  }),
  vwho: function (v) { ui.d.vwho = v; render(); },
  vwait: function (v) { ui.d.vwait = v; render(); },
  ventsave: guard(saveVent),
  vfu: function (v) { ui.d.vfu = v; render(); },
  vfo: function (a) { var p = a.split(':'); ui.d['vfo-' + p[0]] = p[1]; render(); },
  vfsave: guard(function (id) {
    var f = S.priv.ventFollow[id], o = ui.d['vfo-' + id];
    if (!f || f.done) throw new Error('No follow up to answer');
    if (!o) return; // Save is greyed until an outcome is picked; the mic's auto-submit can still land here
    var text = (ui.d['vft-' + id] || '').trim(), done = { at: nowIso(), outcome: o };
    if (text) done.text = text;
    f.done = done;
    delete ui.d['vfo-' + id]; delete ui.d['vft-' + id];
    saveDraft(draftKey());
    St.savePriv(); St.reschedule(); render();
  }),
  vfredo: guard(function (id) {
    var f = S.priv.ventFollow[id];
    if (!f || !f.done) throw new Error('No answer to redo');
    ui.sheet = { type: 'vfredo', id: id }; render();
  }),
  vfredook: guard(function () {
    var id = ui.sheet.id, f = S.priv.ventFollow[id];
    if (!f || !f.done) throw new Error('No answer to redo');
    ui.sheet = null; f.done = null; St.savePriv(); St.reschedule(); render();
  }),
  // I'm upset. Opening resumes the newest unfinished upset, else starts a fresh (not yet stored) one.
  upset: function () {
    var cur = S.priv.upsets.filter(function (u) { return !u.done_at; }).sort(function (a, b) { return C.ms(b.created_at) - C.ms(a.created_at); })[0];
    go('upset', { upId: cur ? cur.id : St.uuid(), upSug: null });
    if (cur && upStepOf(cur) === 'where') upSuggest(false);
  },
  uppast: function () { go('uppast'); },
  updetail: function (id) { go('upsetdetail', { upId: id }); },
  upbulk: function () { ui.sheet = { type: 'upbulk' }; render(); },
  upbopen: function (id) { ui.sheet = null; go('upsetdetail', { upId: id }); },
  upb: guard(function (a) { var p = a.split(':'); upBulkAns([p[0]], p[1]); }),
  upbundo: guard(function () { upBulkUndo(); }),
  upball: guard(function (ans) { upBulkAns(upBulkDue().map(function (u) { return u.id; }), ans); }),
  upnext: guard(function () {
    if (!(ui.d.dump || '').trim()) { M.play('jiggle', document.querySelector('.ta')); return; }
    upStep(1);
  }),
  upprev: guard(function () { upStep(-1); }),
  // Finish on the Dump step: done at once, no follow-up of the full flow (follow hours 0), check-ins start (C.upsetNextCheck), back Home.
  upquick: guard(function () {
    if (!(ui.d.dump || '').trim()) { M.play('jiggle', document.querySelector('.ta')); return; }
    var u = upEnsure(); upWrite();
    u.quick = true; u.checks = []; u.follow = { at: null, hours: 0, done: null };
    upLog(u, 'done'); u.done_at = nowIso(); u.updated_at = nowIso();
    St.savePriv(); St.reschedule(); tab('home');
  }),
  // Detail answers: optimistic (the history row and the Lasted card appear on this frame); the notification is re-derived by reschedule.
  upstill: guard(function () { upAns('still'); }),
  // A question check-in's Done is its only answer, so it also leaves the screen.
  uppassed: guard(function () { var u = upById(ui.upId); upAns('passed'); if (u.q) back(); }),
  // Snooze sheet: the draft starts at the pending ask, or now once it is due.
  upsz: function () { var u = upById(ui.upId); ui.sheet = { type: 'upsz', val: Math.max(C.upsetNextCheck(u, tz()), now()) }; render(); },
  upszp: function (a) { var p = a.split(':'); ui.sheet.val = C.upsetSnoozeApply(ui.sheet.val, C.UP_SNOOZE_GRID[+p[0]][+p[1]], tz(), now()); render(); },
  upszok: guard(function () {
    var u = upById(ui.upId);
    if (!u || !u.quick) throw new Error('No quick upset to snooze');
    if (ui.sheet.val <= now()) return;
    u.snooze = { at: nowIso(), until: new Date(ui.sheet.val).toISOString() }; u.updated_at = nowIso(); upLog(u, 'snoozed');
    ui.sheet = null; St.savePriv(); St.reschedule(); render();
  }),
  // A note on an upset: appended to u.notes and to its History; the draft clears once the note is saved on the record.
  upnotesave: guard(function () {
    var u = upById(ui.upId), t = (ui.d.upnote || '').trim();
    if (!u) throw new Error('Upset is gone');
    if (!t) return;
    var at = nowIso();
    (u.notes = u.notes || []).push({ at: at, text: t });
    u.log.push({ at: at, kind: 'note' }); u.updated_at = at;
    St.savePriv(); draftSent(); ui.d.upnote = ''; render();
  }),
  // Talk about it: the chat it came from, else a new chat with the dump and notes in the box (appended to any unsent new-chat draft).
  // From / Talk about it: the chat an upset came from, pushed on the back stack (go, not tab) so the chat header shows Back to the
  // upset, and scrolled to the reply whose card opens this upset (ui.insAt) instead of the newest message.
  upconv: function () {
    var u = upById(ui.upId);
    go('insights', { insId: upConvId(u), insAt: u.id, insGem: null, insFor: null, insMenu: false, insEdit: null }); insScroll();
  },
  upchat: function () {
    var u = upById(ui.upId);
    if (upConvId(u)) return ACT.upconv();
    addToDraft('insights:new', 'ins_msg', [u.dump].concat((u.notes || []).map(function (n) { return n.text; })).join('\n\n'));
    ACT.insnew(); tab('insights');
  },
  uppsheet: function () {
    var u = upById(ui.upId), pa = C.upsetPassedAns(u);
    ui.sheet = { type: 'uppsheet', val: hm24(C.ms(u.passedAt || pa.at)) }; render();
  },
  // Save the edited passed time. The time-only input is resolved to a moment inside [last still (else logged), passed answer] (it may
  // straddle midnight, so both days are tried); outside that, the sheet jiggles and stays. A minute of slack either side, because the
  // input has no seconds. Saves passedAt and logs only 'edited'.
  upptsave: guard(function () {
    var u = upById(ui.upId), pa = C.upsetPassedAns(u);
    if (!u || !pa) throw new Error('No passed answer to edit');
    var st = C.upsetStills(u), lo = C.ms(st.length ? st[st.length - 1].at : u.created_at), hi = C.ms(pa.at), m = /^(\d\d):(\d\d)$/.exec(ui.sheet.val || ''), t = null;
    if (m) [C.localDay(hi, tz()), C.localDay(lo, tz())].forEach(function (day) {
      var x = C.zonedMs(day, +m[1], +m[2], tz());
      if (t == null && x >= lo - 60000 && x <= hi + 60000) t = Math.min(hi, Math.max(lo, x));
    });
    if (t == null) { M.play('jiggle', document.getElementById('uptm')); return; }
    u.passedAt = new Date(t).toISOString(); upLog(u, 'edited'); u.updated_at = nowIso();
    ui.sheet = null; St.savePriv(); render();
  }),
  upfu: function (h) { var u = upEnsure(); u.follow.hours = +h; u.updated_at = nowIso(); St.savePriv(); render(); },
  updone: guard(function () { upFinish(upEnsure()); }),
  upkeep: guard(function () { upFinish(upEnsure()); }),
  upsug: function () { upSuggest(true); },
  updis: function (i) { var u = upById(ui.upId); u.sug.dismissed.push(+i); St.savePriv(); render(); },
  // Hand-offs: each opens the existing create screen, prefilled only where the person has not already typed something.
  insck: function (id) {
    var conv = St.ins.local(ui.insId), m = conv.messages.filter(function (x) { return x.checkinOffer && x.checkinOffer.id === id; })[0];
    ui.sheet = { type: 'ck', offer: id, at: Math.ceil((now() + 36e5) / 3e5) * 3e5, view: 'quick' }; ui.d = { ck_q: m.checkinOffer.q }; render();
  },
  ckhome: function () { ui.sheet = { type: 'ck', at: Math.ceil((now() + 36e5) / 3e5) * 3e5, view: 'quick' }; ui.d = {}; render(); },
  cknag: function () { var k = ui.sheet; k.nag = k.nag === false; render(); },
  ckchip: function (i) { ckChip(+i); ui.sheet.err = null; render(); },
  ckview: function (v) { var k = ui.sheet; k.view = v === 'toggle' ? (k.view === 'quick' ? (k.last || 'time') : 'quick') : v; if (k.view !== 'quick') k.last = k.view; if (k.view === 'date') { var d = new Date(k.at); k.mon = d.getFullYear() * 12 + d.getMonth(); } render(); },
  ckmon: function (n) { ui.sheet.mon += +n; render(); },
  ckday: function (n) { var k = ui.sheet, d = new Date(k.at); d.setFullYear(Math.floor(k.mon / 12), k.mon % 12, +n); k.at = d.getTime(); k.err = null; render(); },
  ckset: function () { var k = ui.sheet; if (k.at <= now()) { k.err = 'That time has passed'; return render(); } ckSet(k.at); },
  ckgo: function () {
    var k = ui.sheet, text = (val('ck_when') || '').trim();
    if (k.busy) return;
    if (!text) { k.err = 'Type when, or pick a time'; return render(); }
    k.busy = true; k.err = null; render();
    return St.ins.call('POST', '/insights/checkin-time', { text: text, now: nowIso() }).then(function (r) {
      if (ui.sheet !== k) return;
      k.busy = false; k.at = Date.parse(r.at); k.err = null; ui.d.ck_when = ''; render();
    }, function (e) {
      console.error('cycle check-in time failed:', e); St.logErr('action', e);
      if (ui.sheet !== k) return;
      k.busy = false; k.err = e.status === 422 ? 'Couldn\u2019t read that time' : navigator.onLine === false ? 'Offline' : 'Couldn\u2019t reach the box'; render();
    });
  },
  insfight: function (id) {
    var conv = St.ins.local(ui.insId), m = conv.messages.filter(function (x) { return x.fightStart && x.fightStart.id === id; })[0], f = m.fightStart, mk = chatFightMarker(id);
    if (mk) {
      go('fightdetail', { fightId: mk.id });
      if (!chatFightFinished(f, mk)) {
        if (!(ui.d.more || '').trim()) ui.d.more = f.text;
        if (f.q) ui.d.fq = f.q;
        render();
      }
      return;
    }
    go('fight'); chatFightCtx = id;
    if (!(ui.d.note || '').trim()) ui.d.note = f.text;
    if (fightLevel(f)) ui.d.int = fightLevel(f);
    if (m.at) { ui.d.whenD = C.localDay(C.ms(m.at), tz()); ui.d.whenT = hmAt(C.ms(m.at)); }
    render();
  },
  insfightdone: function (id) { S.priv.chatFightDone[id] = true; St.savePriv(); render(); },
  upfight: guard(function () {
    var u = upEnsure(); upCtx = { id: u.id, kind: 'fight' };
    go('fight');
    var note = [u.her, u.need].filter(function (t) { return t && t.trim(); }).map(function (t) { return t.trim(); }).join('\n\n');
    if (note && !(ui.d.note || '').trim()) { ui.d.note = note; render(); }
  }),
  uptodo: guard(function () {
    var u = upEnsure(); upCtx = { id: u.id, kind: 'todo' };
    ACT.toask();
  }),
  upacc: guard(function (i) {
    var u = upEnsure(), t = u.sug.todos[+i];
    upCtx = { id: u.id, kind: 'todo', sug: +i };
    ACT.toask();
    ui.d.nbody = t; render();
  }),
  upissue: guard(function () {
    var u = upEnsure(); upCtx = { id: u.id, kind: 'issue' };
    ACT.issuenew();
    if ((u.need || '').trim() && !(ui.d.ibody || '').trim()) { ui.d.ibody = u.need.trim(); render(); }
  }),
  uptalk: guard(function () {
    var u = upEnsure(), fid = u.routed.fightId;
    if (!fid || !S.rows.fight_markers[fid] || S.rows.fight_markers[fid].deleted_at) throw new Error('No fight yet');
    if (!u.routed.talk) upLog(u, 'talk');
    u.routed.talk = true; St.savePriv();
    if (ttOf(S.rows.fight_markers[fid]).started || S.priv.tt.started[fid]) ACT.ttgo(fid); else ACT.ttstart(fid);
  }),
  upopen: guard(function (kind) {
    var u = upById(ui.upId);
    if (kind === 'fight') go('fightdetail', { fightId: u.routed.fightId });
    else if (kind === 'todo') go('todo', { todoSeg: 'todo' });
    else if (kind === 'issue') go('issues');
    else go('talkthrough', { fightId: u.routed.fightId });
  }),
  upedit: guard(function () {
    var u = upById(ui.upId); u.step = 'dump'; St.savePriv();
    go('upset', { upId: u.id, upSug: null });
  }),
  updel: function () { ui.sheet = { type: 'updel' }; render(); },
  updelok: guard(function () {
    var id = ui.upId;
    ui.sheet = null;
    back(); // first: rendering the detail of a deleted upset bounces Home
    S.priv.upsets = S.priv.upsets.filter(function (x) { return x.id !== id; });
    ['upset:' + id, 'upsetdetail:' + id].forEach(function (k) { delete S.priv.drafts[k]; St.privDelete('drafts/' + k); });
    St.privDelete('upsets/' + id);
    St.savePriv(); St.reschedule(); // the follow-up notification is no longer wanted, so reschedule cancels it
  }),
  upfo: function (o) { ui.d.upfo = o; render(); },
  // Follow-up answer: outcome plus optional notes; a filled "Reminder for next time" becomes a new Me reminder (once per upset).
  upfsave: guard(function () {
    var u = upById(ui.upId), f = u && u.follow;
    if (!f || f.done) throw new Error('No follow up to answer');
    if (!ui.d.upfo) return;
    var text = (ui.d.upft || '').trim(), rem = (ui.d.upfr || '').trim(), done = { at: nowIso(), outcome: ui.d.upfo };
    if (text) done.text = text;
    if (rem && !f.remId) f.remId = addMeNudge(rem).id;
    f.done = done; u.updated_at = nowIso(); upLog(u, 'answered');
    draftSent(); ui.d = {};
    St.savePriv(); St.reschedule(); render();
  }),
  upredo: function () { ui.sheet = { type: 'upredo' }; render(); },
  upredook: guard(function () {
    var u = upById(ui.upId);
    ui.sheet = null; u.follow.done = null; St.savePriv(); St.reschedule(); render();
  }),
  ventshow: guard(function (id) { S.priv.ventSeen[id] = Date.now(); St.savePriv(); render(); }),
  ventdel: guard(function (id) {
    if (!ventById(id)) throw new Error('Cannot delete');
    ui.sheet = { type: 'ventdel', id: id }; render();
  }),
  ventdelok: guard(function () {
    var id = ui.sheet.id, v = ventById(id);
    if (!v) throw new Error('Cannot delete');
    ui.sheet = null;
    if (S.priv.vents.some(function (x) { return x.id === id; })) S.priv.vents = S.priv.vents.filter(function (x) { return x.id !== id; });
    else St.patch('fight_vents', id, { deleted_at: nowIso() });
    delete S.priv.ventFollow[id];
    St.privDelete('vents/' + id); St.privDelete('ventFollow/' + id);
    St.savePriv(); St.reschedule();
    render();
  }),
  notedel: guard(function (id) {
    var n = S.rows.fight_notes[id];
    if (!n || n.author_id !== St.me() || n.deleted_at) throw new Error('Cannot delete');
    ui.sheet = { type: 'notedel', id: id }; render();
  }),
  notedelok: guard(function () {
    var id = ui.sheet.id, n = S.rows.fight_notes[id];
    if (!n || n.author_id !== St.me() || n.deleted_at) throw new Error('Cannot delete');
    ui.sheet = null; St.patch('fight_notes', id, { deleted_at: nowIso() }); render();
  }),
  // 2026-11-05: the author may rewrite their own note's body any time; the server stamps edited_at so the partner sees "Edited".
  fcopen: guard(function (id) {
    var it = fctxEntry(id); if (!it) throw new Error('Cannot edit');
    ui.sheet = { type: 'fcedit', id: id }; ui.d = { fcedit: it.text }; render();
  }),
  fcsave: guard(function () {
    var id = ui.sheet.id, it = fctxEntry(id), t = (ui.d.fcedit || '').trim();
    if (!it) throw new Error('Cannot edit');
    if (!t) throw new Error('Text needed');
    if (t === it.text) { ui.sheet = null; ui.d = {}; render(); return; }
    return fctxApply(ui.fightId, { op: 'edit', id: id, text: t }, function (l) { return l.map(function (x) { return x.id === id ? Object.assign({}, x, { text: t }) : x; }); });
  }),
  fcdel: guard(function () {
    var id = ui.sheet.id; if (!fctxEntry(id)) throw new Error('Cannot delete');
    return fctxApply(ui.fightId, { op: 'del', id: id }, function (l) { return l.filter(function (x) { return x.id !== id; }); });
  }),
  notedit: guard(function (id) {
    var n = S.rows.fight_notes[id];
    if (!n || n.author_id !== St.me() || n.deleted_at) throw new Error('Cannot edit');
    ui.sheet = { type: 'notedit', id: id }; ui.d = { nedit: n.body }; render();
  }),
  noteditsave: guard(function () {
    var n = S.rows.fight_notes[ui.sheet.id], b = (ui.d.nedit || '').trim();
    if (!n || n.author_id !== St.me() || n.deleted_at) throw new Error('Cannot edit');
    if (!b) throw new Error('Note needed');
    if (b !== n.body) St.patch('fight_notes', n.id, { body: b });
    ui.sheet = null; ui.d = {}; render();
  }),
  // The fight page's live hit answers (fightForm). Unlike Log a fight, tapping the already-chosen chip does nothing: every tap
  // saves here, so a stray tap on a lit Yes would wipe a saved count. A count only exists under Yes, matching what Log a
  // fight saves. hit_related has no control any more: a row that already says "not related" keeps it while the answer is Yes,
  // and loses it with the Yes because the DB rejects the flag without one.
  fyn: guard(function (v) {
    var mk = S.rows.fight_markers[ui.fightId];
    if (mk.hit_self === (v === 'yes')) return;
    patchFight({ hit_self: v === 'yes', hit_count: v === 'yes' ? mk.hit_count || 1 : null, hit_related: v === 'yes' && mk.hit_related === false ? false : null }); render();
  }),
  fhitn: guard(function (a) { patchFight({ hit_count: hitStep(S.rows.fight_markers[ui.fightId].hit_count, a) }); render(); }),
  fightdelq: function () { ui.sheet = { type: 'fightdel' }; render(); },
  fightdelreq: guard(function () {
    var mk = S.rows.fight_markers[ui.fightId];
    if (!mk || mk.logged_by !== St.me() || mk.deleted_at || mk.delete_requested_at) throw new Error('Cannot ask');
    // Only the request goes out: no intensity, no private field. A re-ask after a decline clears the declined stamp.
    St.patch('fight_markers', mk.id, { delete_requested_at: nowIso(), delete_declined_at: null });
    ui.sheet = null; render();
  }),
  fightdelok: guard(function (id) {
    var mk = S.rows.fight_markers[id];
    if (!mk || mk.logged_by === St.me() || !mk.delete_requested_at || mk.deleted_at) throw new Error('Nothing to approve');
    St.patch('fight_markers', id, { deleted_at: nowIso() });
    if (ui.route === 'fightdetail') back(); else render();
  }),
  fightdeldecl: guard(function (id) {
    var mk = S.rows.fight_markers[id];
    if (!mk || mk.logged_by === St.me() || !mk.delete_requested_at || mk.deleted_at) throw new Error('Nothing to decline');
    St.patch('fight_markers', id, { delete_requested_at: null, delete_declined_at: nowIso() });
    render();
  }),
  tundo: guard(function (id) {
    var t = S.rows.todos[id], habit = t && t.type === 'habit', kind = habit ? 'tally' : 'done';
    if (!t || !(mineTodo(t) || (t.created_by === St.me() && !habit && t.type !== 'response')) || t.deleted_at) throw new Error('Cannot undo');
    if (habit ? !(t.tally > 0) : !t.done_at) throw new Error('Nothing to undo');
    // The event is what the points read, so it is undone together with the to-do's own done_at / tally.
    var ev = L('todo_events').filter(function (e) { return e.todo_id === id && e.user_id === St.me() && e.kind === kind; }).sort(function (a, b) { return C.ms(b.at) - C.ms(a.at); })[0];
    if (!ev) throw new Error('No ' + kind + ' to undo');
    St.patch('todo_events', ev.id, { deleted_at: nowIso() });
    St.patch('todos', id, habit ? { tally: t.tally - 1 } : { done_at: null });
    if (t.type === 'response') {
      var mk = t.fight_marker_id && S.rows.fight_markers[t.fight_marker_id];
      if (mk && mk.repaired_at) St.patch('fight_markers', mk.id, { repaired_at: null });
      var f = S.priv.fights.filter(function (x) { return x.id === t.fight_marker_id; })[0];
      if (f && f.followed) { f.followed = false; St.savePriv(); }
    }
    render();
  }),
  brundo: guard(function () {
    var b = todayBreak(ui.chId, true);
    if (!b) throw new Error('Nothing to undo');
    St.patch('challenge_breaks', b.id, { deleted_at: nowIso() }); render();
  }),
  charch: guard(function () {
    var c = S.rows.challenges[ui.chId];
    if (!c) throw new Error('Challenge is gone');
    St.patch('challenges', c.id, { archived_at: c.archived_at ? null : nowIso() });
    ui.sheet = null; ui.d = {}; render();
  }),
  redcancel: guard(function (id) {
    var r = S.rows.redemptions[id];
    if (!r || r.requested_by !== St.me() || r.status !== 'pending') throw new Error('Cannot cancel');
    St.patch('redemptions', id, { status: 'cancelled', decided_by: St.me(), decided_at: nowIso() });
    ui.sheet = null; render();
  }),
  cmtdel: guard(function (id) {
    var c = S.rows.todo_comments[id];
    if (!c || c.author_id !== St.me() || c.deleted_at) throw new Error('Cannot delete');
    St.patch('todo_comments', id, { deleted_at: nowIso() }); render();
  }),
  repdel: guard(function (id) {
    var r = S.rows.nudge_replies[id];
    if (!r || r.author_id !== St.me() || r.deleted_at) throw new Error('Cannot delete');
    St.patch('nudge_replies', id, { deleted_at: nowIso() }); render();
  }),
  // Cancel a reminder still waiting for its send time (its recipient has not seen it). The row is soft deleted, which the sender may do.
  sendcancel: guard(function (a) {
    var p = a.split(':'), s = findSend(p[1]);
    if (!s || s.deleted_at) throw new Error('Already gone');
    if (!isQueued(s)) throw new Error('Already sent');
    if (p[0] === 'me') { s.deleted_at = nowIso(); St.savePriv(); St.reschedule(); } else St.patch('nudge_sends', s.id, { deleted_at: nowIso() });
    render();
  }),
  sentopen: function (a) { var p = a.split(':'); ui.ntier = p[0]; ACT.nudge(p[1]); },
  nudgerestore: guard(function (a) {
    var p = a.split(':'), n = nudgeRow(p[0], p[1]);
    if (!n || n.deleted_at || !n.archived_at) throw new Error('Cannot restore');
    nPatch(p[0], p[1], { archived_at: null }); render();
  }),
  // A dropped ask goes back on hold; its old hold time has passed, so it shows as "Still send?" at once.
  restore: guard(function (id) {
    var it = S.rows.items[id];
    if (!it || it.status !== 'dropped' || it.deleted_at) throw new Error('Cannot restore');
    St.patch('items', id, { status: 'held' }); render();
  }),
  tcomment: guard(function (id) {
    var body = (ui.d.cmt || '').trim(); if (!body) throw new Error('Comment needed');
    if (!S.rows.todos[id] || S.rows.todos[id].deleted_at) throw new Error('To-do is gone');
    var n = nowIso();
    St.insert('todo_comments', { id: St.uuid(), couple_id: S.couple.id, todo_id: id, author_id: St.me(), body: body, created_at: n, updated_at: n, deleted_at: null });
    draftSent(); ui.d.cmt = ''; render();
  }),
  nfor: function (v) { ui.sheet.who = v; render(); },
  nkind: function (v) { ui.sheet.kind = v; render(); },
  nper: function (v) { ui.sheet.period = v; render(); },
  stp: function (a) { var p = a.split(':'), s = ui.sheet; s[p[0]] = Math.max(p[0] === 'tgt' ? 1 : 0, s[p[0]] + +p[1]); render(); },
  nnote: function () { ui.sheet.nn = !ui.sheet.nn; render(); },
  npts: function () { ui.sheet.pts = !ui.sheet.pts; render(); },
  nwhen: function (v) { ui.sheet.when = v; render(); },
  awhen: function (v) { ui.awhen = v; render(); },
  schedcancel: guard(function (id) {
    var t = S.rows.todos[id];
    St.patch('todos', id, { deleted_at: nowIso() });
    if (t.item_id) St.patch('items', t.item_id, { deleted_at: nowIso() });
    render();
  }),
  // Pause a scheduled to do. created_at cannot change on a row (DB guard), so the row cannot be pushed back: the to do moves to
  // S.priv.paused ({id, f, who, at}) and its scheduled row (and item) is removed, so nothing delivers. Saved before the delete: a
  // crash in between leaves a duplicate, never a lost to do. Resume creates it again through createTodo at its old time, or now
  // (for the partner: the normal Send hold) when that time has passed.
  schedpause: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || t.deleted_at || !C.isScheduled(t, now())) throw new Error('Already sent');
    S.priv.paused.push({ id: St.uuid(), who: todoWho(t), at: C.ms(t.created_at), f: { title: t.title, description: t.description, type: t.type, due_date: t.due_date, target: t.target, period: t.period, points_earn: t.points_earn, points_miss: t.points_miss, needs_note: t.needs_note } });
    St.savePriv(); ACT.schedcancel(id);
  }),
  schedresume: guard(function (pid) {
    var p = S.priv.paused.filter(function (x) { return x.id === pid; })[0];
    if (!p) throw new Error('To-do is gone');
    createTodo(p.f, p.who, p.at > now() ? p.at : null);
    S.priv.paused.splice(S.priv.paused.indexOf(p), 1); St.privDelete('paused/' + p.id); St.savePriv(); render();
  }),
  pausedcancel: guard(function (pid) {
    S.priv.paused = S.priv.paused.filter(function (x) { return x.id !== pid; }); St.privDelete('paused/' + pid); St.savePriv(); render();
  }),
  // created_at is the delivery time and cannot change on a row (DB guard), so Send now replaces the to do through the
  // normal create route (the Send hold applies to a partner-bound one). Created first so a throw leaves the old one.
  schednow: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || t.deleted_at || !C.isScheduled(t, now())) throw new Error('Already sent');
    createTodo({ title: t.title, description: t.description, type: t.type, due_date: t.due_date, target: t.target, period: t.period, points_earn: t.points_earn, points_miss: t.points_miss, needs_note: t.needs_note }, todoWho(t), null);
    delTodo(t); back();
  }),
  nodue: function () { ui.d.due = ''; render(); },
  savetodo: guard(function () {
    var s = ui.sheet, title = (ui.d.title || '').trim(), habit = s.kind === 'habit', nn = s.nn; if (!title) throw new Error('Title needed');
    // Always explicit numbers: null would fall back to the per-type defaults in C.earnPts/missPts.
    var pe = s.pe, pm = s.pm;
    var f = { title: title, description: (ui.d.desc || '').trim() || null, type: s.kind, due_date: !habit ? ui.d.due || null : null, target: habit ? s.tgt : null, period: habit ? s.period : null, points_earn: pe, points_miss: pm, needs_note: nn };
    var at = !s.edit && !s.editItem && s.when === 'later' ? laterMs() : null;
    if (at !== null && at <= now()) throw new Error('Pick a future time');
    if (s.editItem) {
      // A held ask: patch the item. An item cannot change recipient, so For = You drops it and makes my own to do instead.
      var it = S.rows.items[s.editItem];
      if (!C.isStillHeld(it)) throw new Error('Already sent');
      if (s.who === 'me') { St.patch('items', it.id, { status: 'dropped' }); createTodo(f, 'me', null); draftSent(); ui.sheet = null; }
      else {
        St.patch('items', it.id, { body: title, description: f.description, ask_type: f.type, due_date: f.due_date, target: f.target, period: f.period, points_earn: pe, points_miss: pm, needs_note: nn, shared: s.who === 'both' });
        draftSent(); ui.sheet = { type: 'still', id: it.id };
      }
    }
    else if (s.edit) {
      var cur = S.rows.todos[s.edit];
      if (!cur || cur.deleted_at) throw new Error('To-do is gone');
      if (!canEditTodo(cur)) throw new Error('Too late to edit');
      var was = todoWho(cur);
      if (s.who !== was && (was === 'me' || s.who === 'me')) {
        // A shared row is always owned by the partner and created by me, and an owner cannot change on a row (DB guard), so a
        // move to or from You is a replacement: the new to do goes the normal create route (the Send hold applies), then the old goes.
        // Created first so a throw (no partner) leaves the old to do untouched.
        createTodo(f, s.who, null); delTodo(cur);
      } else {
        // Read before the patch: St.patch mutates cur in place, so comparing cur.title afterwards never saw a rename.
        var renamed = cur.title !== title, shared = s.who === 'both';
        St.patch('todos', s.edit, Object.assign(f, { edited_at: nowIso() }, s.who !== was ? { shared: shared } : {})); // the owner sees Edited until they next log it
        // The sender's own record of the ask follows a rename and Them <-> Both.
        if (cur.item_id && (renamed || s.who !== was)) St.patch('items', cur.item_id, Object.assign(renamed ? { body: title } : {}, s.who !== was ? { shared: shared } : {}));
      }
      draftSent(); ui.sheet = null;
    }
    else { createTodo(f, s.who, at); draftSent(); ui.sheet = null; }
    ui.d = {}; render();
  }),
  redeal: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || t.deleted_at || t.created_by !== St.me() || !t.due_date || t.due_date >= today() || closed(t) || t.type === 'response' || t.type === 'habit') throw new Error('Cannot make a new deal');
    ui.sheet = { type: 'redeal', id: id, pm: C.missPts(t) * 2 || 1 }; ui.d = {}; render();
  }),
  redealgo: guard(function (id) {
    var t = S.rows.todos[id], due = val('rdD', C.addDays(today(), 1)), pm = ui.sheet.pm, cur = C.missPts(t);
    if (!t || t.deleted_at || t.created_by !== St.me() || !t.due_date || t.due_date >= today() || closed(t)) throw new Error('Cannot make a new deal');
    if (due <= today()) throw new Error('Pick a later date');
    if (!(pm > cur)) throw new Error('Miss must be more than ' + cur);
    St.patch('todos', id, { due_date: due, points_miss: pm, prior_misses: (t.prior_misses || []).concat({ due_date: t.due_date, points: cur, at: nowIso() }) });
    ui.sheet = null; ui.d = {}; render();
  }),
  tododel: guard(function (id) { delTodo(S.rows.todos[id]); ui.sheet = null; ui.d = {}; if (ui.route === 'tododetail') back(); else render(); }),
  done: guard(function (id) {
    var t = S.rows.todos[id];
    if (t.needs_note) { ui.sheet = { type: 'note', id: id, kind: 'done' }; ui.d = {}; render(); }
    else todoDone(t, document.querySelector('[data-todo="' + id + '"] .om'));
  }),
  // Declining is not doing: no done_at, no event, no points, and the fight stays unrepaired.
  tdecline: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !mineTodo(t) || t.type !== 'response' || closed(t) || t.deleted_at) throw new Error('Cannot decline');
    ui.sheet = { type: 'decline', id: id }; ui.d = {}; render();
  }),
  tdeclinego: guard(function () {
    var t = S.rows.todos[ui.sheet.id], note = (ui.d.dnote || '').trim();
    draftSent(); ui.sheet = null; ui.d = {};
    St.patch('todos', t.id, { declined_at: nowIso(), decline_note: note || null }); render();
  }),
  tundecline: guard(function (id) {
    var t = S.rows.todos[id];
    if (!t || !mineTodo(t) || !t.declined_at || t.deleted_at) throw new Error('Nothing to undo');
    St.patch('todos', id, { declined_at: null, decline_note: null }); render();
  }),
  tally: guard(function (id) {
    var t = S.rows.todos[id];
    if (t.needs_note) { ui.sheet = { type: 'note', id: id, kind: 'tally' }; ui.d = {}; render(); }
    else todoTally(t, document.querySelector('[data-todo="' + id + '"] .p1b'));
  }),
  lognote: guard(function () {
    var k = ui.sheet.kind, t = S.rows.todos[ui.sheet.id], note = (ui.d.note || '').trim();
    C.requireNote(t, note);
    draftSent(); ui.sheet = null; ui.d = {}; render();
    if (k === 'done') todoDone(t, document.querySelector('[data-todo="' + t.id + '"] .om'), note); else todoTally(t, document.querySelector('[data-todo="' + t.id + '"] .p1b'), note);
  }),
  int: function (n) { ui.d.int = +n; render(); },
  // Intensity is shared now: both of us can rate, each only our own. The on-device copy is kept in step for my own fights.
  fightint: function (n) {
    var mk = S.rows.fight_markers[ui.fightId], rec = ownFight(mk);
    if (rec) { rec.intensity = +n; St.savePriv(); }
    setRating(mk.id, +n); render();
  },
  fnkind: function (v) { ui.d.fnkind = v; render(); },
  nlink: function (id) { ui.d.nlinks = ui.d.nlinks || {}; ui.d.nlinks[id] = !ui.d.nlinks[id]; render(); },
  notestoggle: function () { ui.notesOpen = ui.notesOpen === ui.fightId ? null : ui.fightId; render(); },
  // Either of us can hide the summary for both; the raw notes then show. The server stamps who did it.
  sumhide: guard(function () { St.patch('fight_markers', ui.fightId, { summary_hidden_at: nowIso() }); render(); }),
  sumshow: guard(function () { St.patch('fight_markers', ui.fightId, { summary_hidden_at: null }); render(); }),
  yn: function (a) { var p = a.split(':'), k = p[0], v = p[1]; ui.d[k] = ui.d[k] === v ? null : v; render(); },
  hitn: function (a) { ui.d.hitN = hitStep(ui.d.hitN, a); render(); },
  txlook: guard(function () { St.patch('fight_markers', ui.fightId, { text_on: true }); render(); }),
  jrmore: function (i) { var k = S.priv.fightJournal[ui.fightId].entries[+i].key; (ui.jrOpen || (ui.jrOpen = {}))[k] = !ui.jrOpen[k]; render(); },
  jmtoggle: function () { ui.jmOpen = ui.jmOpen === ui.fightId ? null : ui.fightId; render(); },
  chatsrctoggle: function () { ui.chatSrcOpen = ui.chatSrcOpen === ui.fightId ? null : ui.fightId; render(); },
  txtoggle: function () { ui.textsOpen = ui.textsOpen === ui.fightId ? null : ui.fightId; render(); },
  // Tapping the picked verdict again clears it.
  txv: guard(function (v) { var mk = S.rows.fight_markers[ui.fightId]; St.patch('fight_markers', mk.id, { texts_verdict: mk.texts_verdict === v ? null : v }); render(); }),
  // The box re-finds the span one level wider; the old verdict was about the old span.
  txwider: guard(function () { var mk = S.rows.fight_markers[ui.fightId]; St.patch('fight_markers', mk.id, { texts_wider: Math.min(4, (mk.texts_wider || 0) + 1), texts_verdict: null }); render(); }),
  // The logger's answer to the box's question is appended to the context; the box re-runs the summary when it sees the change.
  qsave: guard(function () {
    var mk = S.rows.fight_markers[ui.fightId], a = (ui.d.qans || '').trim();
    if (!mk || !mk.text_question || !fightEditable(mk)) throw new Error('No question to answer');
    if (!a) return;
    St.patch('fight_markers', mk.id, { text_note: (mk.text_note ? mk.text_note + '\n\n' : '') + 'Q: ' + mk.text_question + '\nA: ' + a });
    draftSent(); ui.d.qans = ''; render();
  }),
  chip: function (c) { ui.d.chips = ui.d.chips || {}; ui.d.chips[c] = !ui.d.chips[c]; render(); },
  fightsave: guard(function () { logFight(); }),
  notesave: guard(saveNote),
  openfight: function (id) { go('fightdetail', { fightId: id }); },
  facelock: guard(async function () { await St.native.lockSet(!ui.lockOn); ui.lockOn = await St.native.lockGet(); render(); }),
  export: guard(function () {
    var text = JSON.stringify(S.priv, null, 2);
    // WKWebView cannot download a blob URL, so inside the shell the export goes through the native share sheet.
    if (St.hasNative) return St.native.share({ filename: 'cycle-private.json', text: text });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = 'cycle-private.json'; a.click();
  }),
  shopedit: function () { ui.shopEdit = !ui.shopEdit; render(); },
  rewardarch: guard(function (id) {
    var r = S.rows.rewards[id];
    if (!r || r.archived) throw new Error('Reward is gone');
    St.patch('rewards', id, { archived: true }); draftSent('editreward:' + id); ui.sheet = null; ui.d = {}; render();
  }),
  reward: function (id) {
    var r = S.rows.rewards[id], led = ledger();
    if (ui.shopEdit) { ui.sheet = { type: 'editreward', id: id }; ui.d = { rname: r.name, rprice: String(r.price) }; render(); return; }
    // My own pending ask opens a cancel sheet (approved ones are final). The partner's ask is theirs to decide on Home.
    var pendR = L('redemptions').filter(function (x) { return x.reward_id === id && x.status === 'pending'; })[0];
    if (pendR) { if (pendR.requested_by === St.me()) { ui.sheet = { type: 'redcancel', id: pendR.id }; render(); } return; }
    if (r.price > led.balance) { M.play('jiggle', document.querySelector('[data-a="reward:' + id + '"]')); return; }
    ui.sheet = { type: 'redeem', id: id }; render();
  },
  redeem: guard(function (id) {
    var r = S.rows.rewards[id];
    St.insert('redemptions', { id: St.uuid(), couple_id: S.couple.id, reward_id: id, price: r.price, requested_by: St.me(), status: 'pending', decided_by: null, decided_at: null, created_at: nowIso(), updated_at: nowIso() });
    ui.sheet = null; render();
  }),
  challenge: function (id) { go('challenge', { chId: id }); },
  newch: function () { go('newch'); },
  chfor: function (id) { ui.d.chfor = id; render(); },
  chbr: function (k) { ui.d.chbr = k; render(); },
  chnew: guard(function () {
    var n = (ui.d.chname || '').trim(); if (!n) throw new Error('Name needed');
    if (!St.partner()) throw new Error('Partner not joined');
    var id = St.uuid();
    St.insert('challenges', { couple_id: S.couple.id, id: id, name: n, start: today(), for_user: val('chfor', St.partner().user_id), breaks_on: val('chbr', 'tap'), accepted_at: null, created_at: nowIso(), updated_at: nowIso() });
    draftSent();
    ui.route = ui.stack.length ? ui.stack.pop().route : 'progress';
    go('challenge', { chId: id });
  }),
  broke: function () { ui.sheet = { type: 'broke' }; ui.d = {}; render(); },
  brsave: guard(function () {
    var c = ledger().challenges.filter(function (x) { return x.id === ui.chId; })[0];
    if (!c) throw new Error('Challenge is gone');
    // Saying nothing here lost the typed note with no explanation (the day was already broken, e.g. from another phone).
    if (c.broken_today) throw new Error('Already logged today');
    // (challenge_id, day) is unique on the server: a break undone earlier today is revived in place, not inserted again.
    var oldB = todayBreakRow(ui.chId), bnote = (ui.d.brnote || '').trim() || null;
    if (oldB) { St.patch('challenge_breaks', oldB.id, { deleted_at: null, note: bnote }); draftSent(); ui.sheet = null; ui.d = {}; render(); return; }
    St.insert('challenge_breaks', { couple_id: S.couple.id, id: St.uuid(), challenge_id: ui.chId, day: today(), note: (ui.d.brnote || '').trim() || null, by: St.me(), created_at: nowIso(), updated_at: nowIso() });
    draftSent(); ui.sheet = null; ui.d = {}; render();
  }),
  chlog: function () { ui.sheet = { type: 'chlog' }; ui.d = {}; render(); },
  chlogsave: guard(function () {
    var note = (ui.d.chlognote || '').trim(); if (!note) throw new Error('Note needed');
    var c = ledger().challenges.filter(function (x) { return x.id === ui.chId; })[0];
    if (!c) throw new Error('Challenge is gone');
    if (c.logged_today) throw new Error('Already logged today');
    if (c.status !== 'active') throw new Error('Not active');
    return stopRec().then(function () {
      // (challenge_id, day) is unique on the server: a day deleted earlier is revived in place, not inserted again.
      var old = St.list('challenge_days').filter(function (x) { return x.challenge_id === ui.chId && x.day === today(); })[0];
      if (old) St.patch('challenge_days', old.id, { note: note, deleted_at: null });
      else St.insert('challenge_days', { couple_id: S.couple.id, id: St.uuid(), challenge_id: ui.chId, day: today(), note: note, by: St.me(), created_at: nowIso(), updated_at: nowIso(), deleted_at: null });
      draftSent(); ui.sheet = null; ui.d = {}; render();
    });
  }),
  chlogview: function (id) { ui.sheet = { type: 'chlogview', id: id }; ui.rdShut = {}; rdCloseEdit(); ui.rdQuote = null; render(); },
  rdseen: function (i) {
    var b = rdReg[+i], mine = dmMine(b.day, b.item), on = !(mine && mine.seen_at);
    if (mine) St.patch('challenge_day_marks', mine.id, { seen_at: on ? nowIso() : null });
    else rdMarkNew(b, { seen_at: nowIso() });
    // Flip the circle in place so the open comment box keeps its text, focus and keyboard.
    var ck = document.querySelector('.rdck[data-a="rdseen:' + i + '"]');
    ck.classList.toggle('on', on); ck.setAttribute('aria-checked', on);
  },
  // Tapping an item opens it (saving any other open item's draft first); tapping the open one saves its draft and closes it.
  rdopen: function (i) {
    i = +i;
    if (ui.rdEdit === i && !ui.rdEditQ) { rdSaveOpen(); rdCloseEdit(); render(); return; }
    rdOpenAt(i, null);
  },
  // Open item i to write a comment on the words q (null = the whole item).
  rdqedit: function (n) { rdOpenAt(rdQe[+n].i, rdQe[+n].quote); },
  rdpill: function () { var p = rdPend; rdHidePill(); getSelection().removeAllRanges(); if (p) rdOpenAt(p.i, p.quote); },
  // One reaction per person per item: tapping it again clears it, another replaces it. Flipped in place like the seen circle.
  rdemoji: function (a) {
    var p = a.split(':'), i = +p[0], b = rdReg[i];
    rdSetEmoji(i, p[1] === 'c' ? dmMine(b.day, b.item).emoji : RD_ALL[+p[1]]);
  },
  rdreact: function (i) {
    var r = document.querySelector('.rdem[data-em="' + i + '"]'); r.hidden = !r.hidden; ui.rdEm = !r.hidden; // kept in ui so a re-render leaves the row as it was
    if (r.hidden) document.querySelector('.rdemx[data-ex="' + i + '"]').hidden = true;
    document.querySelector('.rdadd[data-a="rdreact:' + i + '"]').setAttribute('aria-expanded', !r.hidden);
  },
  rdemore: function (i) { var x = document.querySelector('.rdemx[data-ex="' + i + '"]'); x.hidden = !x.hidden; },
  // Tapping an underlined run shows (or hides) the comments on those words under the item.
  rdquote: function (k) {
    var r = rdQr[+k], b = rdReg[r.i], same = ui.rdQuote && ui.rdQuote.day === b.day && ui.rdQuote.item === b.item && ui.rdQuote.quotes.join('\u0001') === r.quotes.join('\u0001');
    ui.rdQuote = same ? null : { day: b.day, item: b.item, quotes: r.quotes }; render();
  },
  rdcsave: function () { rdSaveOpen(); rdCloseEdit(); render(); },
  // Folds or unfolds one exercise card in the day reading sheet. Item numbers shift when a card folds, so an open item is saved and closed first.
  rdcard: function (k) { if (ui.rdEdit != null) { rdSaveOpen(); rdCloseEdit(); } ui.rdShut = ui.rdShut || {}; ui.rdShut[k] = !ui.rdShut[k]; render(); },
  chlogedit: function (id) { ui.sheet = { type: 'chlogedit', id: id }; ui.d = { chlognote: S.rows.challenge_days[id].note }; render(); },
  chlogeditsave: guard(function () {
    var note = (ui.d.chlognote || '').trim(); if (!note) throw new Error('Note needed');
    var row = S.rows.challenge_days[ui.sheet.id];
    if (row.deleted_at) throw new Error('Already deleted');
    return stopRec().then(function () {
      if (note !== row.note) St.patch('challenge_days', row.id, { note: note });
      draftSent(); ui.sheet = null; ui.d = {}; render();
    });
  }),
  chlogdelq: guard(function () { return stopRec().then(function () { ui.sheet = { type: 'chlogdel', id: ui.sheet.id }; render(); }); }),
  chlogdel: guard(function () { St.patch('challenge_days', ui.sheet.id, { deleted_at: nowIso() }); draftSent('chlogedit:' + ui.sheet.id); ui.sheet = null; ui.d = {}; render(); }),
  chedit: function () { ui.sheet = { type: 'chedit' }; ui.d = { chname: ledger().challenges.filter(function (x) { return x.id === ui.chId; })[0].name }; render(); },
  chaccept: guard(function () { if (!S.rows.challenges[ui.chId]) throw new Error('Challenge is gone'); St.patch('challenges', ui.chId, { accepted_at: nowIso() }); render(); }),
  chsave: guard(function () {
    var n = (ui.d.chname || '').trim(); if (!n) throw new Error('Name needed');
    if (!S.rows.challenges[ui.chId]) throw new Error('Challenge is gone');
    if (n !== S.rows.challenges[ui.chId].name) St.patch('challenges', ui.chId, { name: n });
    draftSent(); ui.sheet = null; ui.d = {}; render();
  }),
  addreward: function () { ui.sheet = { type: 'addreward' }; ui.d = {}; render(); },
  savereward: guard(function () {
    var n = (ui.d.rname || '').trim(), p = parseInt(ui.d.rprice, 10);
    if (!n || !(p >= 0)) throw new Error('Name and price needed');
    if (ui.sheet.type === 'editreward') {
      var row = S.rows.rewards[ui.sheet.id];
      if (!row || row.archived) throw new Error('Reward is gone');
      St.patch('rewards', row.id, { name: n, price: p }); draftSent(); ui.sheet = null; ui.d = {}; render(); return;
    }
    St.insert('rewards', { id: St.uuid(), couple_id: S.couple.id, name: n, price: p, created_by: St.me(), archived: false, created_at: nowIso(), updated_at: nowIso() });
    draftSent(); ui.sheet = null; ui.d = {}; render();
  }),
  weekshop: function () { M.play('week'); prefs().weekSeen = ledger().current.start; St.savePriv(); ui.route = 'shop'; ui.stack = [{ route: 'home' }]; render(); },
  weekdone: function () { M.play('week'); prefs().weekSeen = ledger().current.start; St.savePriv(); tab('home'); },
  // ---- Nudges ----
  noop: function () {},
  ntier: function (t) { ui.ntier = t; render(); },
  nudge: function (id) { markRead(idSet(sendsOfNudge(id))); go('nudge', { nid: id, tip: false }); },
  tip: function () { ui.tip = !ui.tip; render(); },
  // One tap = one send: a second tap inside SEND_LOCK_MS (nothing visibly moved yet on a slow phone) is dropped. A reminder
  // that already went out today asks before sending again.
  nudgesend: guard(function () {
    if (sendLocked()) return;
    var n = nudgeRow(ui.ntier, ui.nid);
    if (sentToday(nudgeTier(ui.ntier).sends.filter(function (s) { return s.nudge_id === n.id; }))) { ui.sheet = { type: 'resend' }; render(); return; }
    sendNudge();
  }),
  nudgeresend: guard(function () { if (sendLocked()) return; ui.sheet = null; sendNudge(); }),
  nudgepin: guard(function () { var n = nudgeRow(ui.ntier, ui.nid); nPatch(ui.ntier, n.id, { pinned: !n.pinned }); render(); }),
  nudgeedit: function () { go('nudgenew', { nedit: ui.nid, nfor: ui.ntier }); },
  nudgedone: function () { go('nudgedone', { dpts: 30, dother: false, dpay: '3mo' }); },
  donepts: function (v) { if (v === 'other') ui.dother = true; else { ui.dother = false; ui.dpts = +v; } render(); },
  donepay: function (v) { ui.dpay = v; render(); },
  // The award (couple-visible, so Esme's ledger pays it) and nudges.done_at go out together; the nudge then
  // leaves the library for the Done section. Back twice: Done sheet -> nudge card -> library.
  donemark: guard(function () {
    var pts = donePts(), n = nudgeRow('esme', ui.nid);
    if (pts === null) throw new Error('Points needed');
    var at = new Date(now()).toISOString();
    St.insert('nudge_awards', { id: St.uuid(), couple_id: S.couple.id, author_id: St.me(), recipient_id: St.partner().user_id, nudge_id: n.id, body: n.body,
      points: pts, payout: ui.dpay, done_at: at, stopped_at: null, created_at: nowIso(), updated_at: nowIso(), deleted_at: null });
    nPatch('esme', n.id, { done_at: at });
    back(2); // past the reminder page, to the library
  }),
  nudgestop: guard(function () { St.patch('nudge_awards', awardOf(ui.nid).id, { stopped_at: new Date(now()).toISOString() }); render(); }),
  nudgearchive: guard(function () { nPatch(ui.ntier, ui.nid, { archived_at: nowIso() }); back(); }),
  issuenew: function () { go('issuenew', { itype: 'apologize' }); },
  itype: function (v) { ui.itype = v; render(); },
  issuesave: guard(function () {
    var body = (ui.d.ibody || '').trim(), el = document.querySelector('.save');
    if (!body) { M.play('jiggle', document.querySelector('.ta')); throw new Error('Issue needed'); }
    // No partner yet means nothing to send to; unlike a to do there is no queue, since the hold is computed now.
    if (!St.partner()) throw new Error('No partner yet');
    var apologize = ui.itype === 'apologize';
    var made = sendItem('ask', { body: body, origin: 'issue', response_type: ui.itype, ask_type: 'task', needs_note: apologize,
      held_until: C.issueHeldUntil(now(), St.myMember().tz || tz()) });
    celebrate(made, el);
    var up = upHook('issue');
    if (up) { up.routed.issueId = made.id; up.updated_at = nowIso(); upLog(up, 'issue'); St.savePriv(); }
    draftSent(); back();
  }),
  toask: function () { go('toask', { tokind: 'do', tip: false }); },
  tokind: function (v) { ui.tokind = v; render(); },
  toasksend: guard(function () {
    if (ui.tokind === 'read') { ui.nfor = 'esme'; return ACT.nudgenewsend(); }
    var title = (ui.d.nbody || '').trim();
    if (!title) { M.play('jiggle', document.querySelector('.ta')); throw new Error('Message needed'); }
    ui.sheet = { type: 'newtodo', who: 'them', when: 'now', kind: 'task', period: 'week', tgt: 3, pe: 0, pm: 0, pts: false, nn: false };
    ui.d.title = title;
    upMade = null;
    return ACT.savetodo().then(function () {
      // From an upset: record the held ask on it (and drop the suggestion it came from) before back() returns there.
      var up = upHook('todo');
      if (up && upMade) {
        up.routed.todoIds.push(upMade.id);
        if (upCtx.sug != null && up.sug && up.sug.dismissed.indexOf(upCtx.sug) < 0) up.sug.dismissed.push(upCtx.sug);
        up.updated_at = nowIso(); upLog(up, 'todo'); St.savePriv();
      }
      if (ui.sheet) ui.sheet = null; else back();
    });
  }),
  nudgenew: function () { go('nudgenew', { nedit: null, nfor: ui.ntier }); },
  nudgefor: function (v) { ui.nfor = v; render(); },
  // Save from the Edit screen (a new reminder has only Send): updates the library row, sends nothing.
  nudgesave: guard(function () { saveNudge(ui.nfor); draftSent(); ui.ntier = ui.nfor; back(); }),
  nudgenewsend: guard(function () {
    if (sendLocked()) return;
    lockSend();
    var el = document.querySelector('.save');
    M.play('send', el); // before the store write: insert() re-renders synchronously and would detach el (rect 0,0)
    // Both = the shared tier (to the partner) first, then the private Me tier (to myself); the library then shows the
    // partner tier. The partner tier goes first so a missing partner throws before anything private is written.
    var tiers = ui.nfor === 'both' ? ['esme', 'me'] : [ui.nfor];
    tiers.forEach(function (tier) { doSend(tier, saveNudge(tier)); });
    draftSent(); ui.ntier = tiers[0]; ui.tip = false;
    back();
  }),
  // Replies are not held: the row goes straight into the outbox.
  nreply: guard(function () {
    var body = (ui.d.reply || '').trim(), s = replyTarget();
    if (!body) throw new Error('Reply needed');
    if (!s) throw new Error('Nothing to reply to');
    St.insert('nudge_replies', { id: St.uuid(), couple_id: S.couple.id, send_id: s.id, author_id: St.me(), body: body, read_at: null,
      created_at: nowIso(), updated_at: nowIso(), deleted_at: null });
    draftSent(); ui.d.reply = ''; render();
  }),
  nudgein: function (id) { openSend(id); go('nudgein', { sendId: id }); },
  replyopen: function (id) { openSend(id); go('nudgein', { sendId: id }); },
  day: function (d) { ui.cyc.sel = d; render(); },
  mon: function (n) { var c = ui.cyc, m = c.m + +n; c.y += m < 1 ? -1 : m > 12 ? 1 : 0; c.m = m < 1 ? 12 : m > 12 ? 1 : m; render(); }
};

// Shared-setting writes go straight to REST (couples/members are not in the offline outbox).
async function setHold(kind, min) {
  var field = 'hold_' + kind + '_min';
  await St.api('PATCH', 'couples?id=eq.' + S.couple.id, (function (o) { o[field] = min; return o; })({}), { Prefer: 'return=minimal' });
  S.couple[field] = min; await St.persistNow(); St.emit();
}
// ---- Chat simulator: Sim list (seed -> Generate / Options), and a sim chat that runs the real advisor prompt over an invented situation ----
// Own state, like MR: the sim lives on the box (/insights/sims), this is only the copy on screen. Typing never renders (it would drop the keyboard).
var SIM = { list: null, listSeen: null, seed: '', opts: null, busy: null, cur: null, curSeen: null, msg: '', msgFor: null, err: null, evBusy: {}, delAsk: false, pollT: null, saveT: null, openSit: false };
function simCall(m, p, b) { return St.ins.call(m, '/insights/sims' + p, b); }
function simLoadList() {
  if (SIM.listSeen === ui.route || navigator.onLine === false) return;
  SIM.listSeen = ui.route;
  guard(function () { return simCall('GET', '').then(function (r) { SIM.list = r.sims; render(); }); })();
}
// Open or create: make() builds the sim on the box; the tapped control shows a spinner (SIM.busy) from the first frame.
function simMake(opt, tag) {
  SIM.busy = tag; SIM.err = null; render();
  return simCall('POST', '', { title: opt.title, situation: opt.situation, opener: opt.opener, seed: SIM.seed }).then(function (r) {
    SIM.busy = null; SIM.list = null; SIM.listSeen = null; SIM.cur = r.sim; SIM.curSeen = r.sim.id; SIM.msg = r.sim.opener; SIM.msgFor = r.sim.id;
    go('simdetail', { simId: r.sim.id });
  }, function (e) { SIM.busy = null; SIM.err = plain(e); render(); });
}
function simGen(count, tag) {
  if (SIM.busy || !SIM.seed.trim()) return;
  SIM.busy = tag; SIM.err = null; if (count === 3) SIM.opts = null; render();
  return simCall('POST', '/generate', { seed: SIM.seed, count: count }).then(function (r) {
    if (count === 1) { SIM.busy = null; return simMake(r.options[0], 'gen'); }
    SIM.busy = null; SIM.opts = r.options; render();
  }, function (e) { SIM.busy = null; SIM.err = plain(e); render(); });
}
SCREEN.sims = function () {
  var ready = insBoot(); if (ready) simLoadList();
  var b = SIM.busy, spin = '<i class="spin"></i>';
  var h = '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Sim</h2></div></header>' +
    '<textarea class="inp" data-d="sim:seed" rows="3" placeholder="Seed" aria-label="Seed">' + esc(SIM.seed) + '</textarea>' +
    '<div class="evgen"><span class="mdl evimp' + (SIM.seed.trim() ? '' : ' dis') + '" data-a="simgen:1" role="button">' + (b === 'gen' ? spin : '') + 'Generate</span>' +
    '<span class="mdl evimp' + (SIM.seed.trim() ? '' : ' dis') + '" data-a="simgen:3" role="button">' + (b === 'opts' ? spin : '') + 'Options</span></div>' +
    (SIM.err ? '<p class="evfail">' + esc(SIM.err) + '</p>' : '');
  if (SIM.opts) h += SIM.opts.map(function (o, i) {
    return '<div class="simopt" data-a="simpick:' + i + '" role="button"><b>' + (b === 'pick' + i ? spin : '') + esc(o.title) + '</b><p>' + esc(o.situation.slice(0, 160)) + '\u2026</p></div>'; }).join('');
  if (SIM.list) h += '<div class="evl">Past</div>' + SIM.list.map(function (s) {
    return '<div class="simrow" data-a="simopen:' + s.id + '" role="button"><span>' + esc(s.title) + '</span><small>' + s.n + (s.pending ? ' \u00b7 running' : '') + '</small>' + ic('chevr', 'chv') + '</div>'; }).join('');
  else if (ready) h += '<div class="im a ld"><i class="spin"></i></div>';
  return phone('p2 insp evp', h);
};
function simLoadCur() {
  if (SIM.curSeen === ui.simId || navigator.onLine === false) return;
  SIM.curSeen = ui.simId;
  guard(function () { return simCall('GET', '/' + ui.simId).then(function (r) { SIM.cur = r.sim; if (SIM.msgFor !== r.sim.id) { SIM.msg = r.sim.messages.length ? '' : r.sim.opener; SIM.msgFor = r.sim.id; } render(); }); })();
}
// While the advisor runs on the box, ask every 2s; the answer (or its error) arrives on the sim.
function simPoll() {
  var s = SIM.cur; if (!s || !s.pending || SIM.pollT || ui.route !== 'simdetail') return;
  SIM.pollT = setTimeout(function () {
    SIM.pollT = null;
    guard(function () { return simCall('GET', '/' + s.id).then(function (r) { if (SIM.cur && SIM.cur.id === r.sim.id) SIM.cur = r.sim; render(); }); })();
  }, 2000);
}
SCREEN.simdetail = function () {
  var ready = insBoot(); if (ready) simLoadCur();
  var s = SIM.cur && SIM.cur.id === ui.simId ? SIM.cur : null;
  if (!s) return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Sim</h2></div></header><div class="im a ld"><i class="spin"></i></div>');
  simPoll();
  var body = s.messages.map(function (m, i) {
    if (m.role === 'user') return '<div class="im u"><div class="tx">' + esc(m.text) + '</div></div>';
    var id = s.evals[i], busy = SIM.evBusy[i];
    return '<div class="aiw"><div class="im a">' + insBody(m.text, -100 - i, 0, null, false) + '</div>' +
      '<span class="mdl simev" data-a="' + (id ? 'simev:' + id : 'simeval:' + i) + '" role="button">' + (busy ? '<i class="spin"></i>' : '') + 'Correct</span></div>';
  }).join('');
  if (s.pending) body += '<div class="im a ld"><i class="spin"></i></div>';
  if (s.error && !s.pending) body += '<div class="im err" data-a="simretry" role="button"><span>' + esc(s.error) + '</span><span class="txtbtn">Retry</span></div>';
  var can = !s.pending && SIM.msg.trim() && !(s.error && s.messages.length && s.messages[s.messages.length - 1].role === 'user');
  return phone('p2 insp evp', '<header class="hd"><div>' + hdBack(backLabel()) + '<h2>Sim</h2></div></header>' +
    '<p class="simt">' + esc(s.title) + '</p>' +
    '<div class="insmenu"><span class="' + (SIM.openSit ? 'on' : '') + '" data-a="simsit">Situation</span></div>' +
    (SIM.openSit ? '<textarea class="inp" data-d="sim:situation" aria-label="Situation">' + esc(s.situation) + '</textarea>' : '') +
    '<div class="ins">' + body + '</div>' +
    '<div class="insbar"><div class="insta"><textarea data-d="sim:msg" rows="1" placeholder="Ask" aria-label="Ask">' + esc(SIM.msg) + '</textarea></div>' +
    '<span class="insgo' + (can ? '' : ' dis') + '" data-a="simsend" role="button" aria-label="Send">' + ic('i-send') + '</span></div>' +
    '<span class="txtbtn evdel" data-a="simdel">' + (SIM.delAsk ? 'Confirm delete' : 'Delete') + '</span>');
};
// oninput for the sim fields: no render, the situation autosaves 600 ms after the last key.
function simTyped(k, el) {
  var f = k.slice(4);
  if (f === 'seed') { SIM.seed = el.value; ['simgen:1', 'simgen:3'].forEach(function (a) { var x = document.querySelector('[data-a="' + a + '"]'); if (x) x.classList.toggle('dis', !el.value.trim()); }); return; }
  if (f === 'msg') { SIM.msg = el.value; var g = document.querySelector('[data-a="simsend"]'); if (g) g.classList.toggle('dis', !el.value.trim() || !!SIM.cur.pending); return; }
  var id = SIM.cur.id; SIM.cur.situation = el.value; evFit(el); clearTimeout(SIM.saveT);
  SIM.saveT = setTimeout(function () { guard(function () { return simCall('PATCH', '/' + id, { situation: el.value }); })(); }, 600);
}
function simSend(retry) {
  var s = SIM.cur; if (!s || s.pending) return;
  var text = SIM.msg.trim(); if (!retry && !text) return;
  if (!retry) { s.messages.push({ role: 'user', text: text, at: new Date().toISOString() }); SIM.msg = ''; }
  s.pending = true; s.error = null; render();
  return simCall('POST', '/' + s.id + '/send', retry ? { retry: true } : { text: text }).then(function (r) { SIM.cur = r.sim; render(); }, function (e) { s.pending = false; s.error = plain(e); render(); });
}
ACT.simgen = function (n) { return simGen(+n, +n === 1 ? 'gen' : 'opts'); };
ACT.simpick = function (i) { if (!SIM.busy) return simMake(SIM.opts[+i], 'pick' + i); };
ACT.simopen = function (id) { SIM.curSeen = null; go('simdetail', { simId: id }); };
// Therapist chats (read-only view): opening re-fetches once.
ACT.therlist = function () { go('therlist', { therListFor: null, therListDone: false }); };
ACT.therpen = function (id) { go('therthread', { therId: id, therFor: null }); };
ACT.simsit = function () { SIM.openSit = !SIM.openSit; render(); };
ACT.simsend = function () { return simSend(false); };
ACT.simretry = function () { return simSend(true); };
ACT.simeval = function (i) {
  var s = SIM.cur; if (SIM.evBusy[i]) return;
  SIM.evBusy[i] = 1; render();
  return simCall('POST', '/' + s.id + '/eval', { index: +i }).then(function (r) {
    delete SIM.evBusy[i]; SIM.cur = r.sim;
    var l = St.ins.x('evals'); if (l) St.ins.setX('evals', l.filter(function (x) { return x.id !== r.scenario.id; }).concat([r.scenario])); // so the eval screen has it at once
    // One tap from an answer he dislikes to the eval's "Your answer" box: a separate Eval -> Saved -> open step hid that box (2026-12-20).
    ui.evFocusGood = true; ACT.simev(r.scenario.id);
  }, function (e) { delete SIM.evBusy[i]; render(); throw e; });
};
ACT.simev = function (id) { ui.insXp = {}; ui.evEdit = null; go('evaldetail', { evId: id, evDelAsk: false }); };
ACT.simdel = function () {
  if (!SIM.delAsk) { SIM.delAsk = true; render(); return; }
  var id = SIM.cur.id; SIM.delAsk = false; SIM.cur = null; SIM.list = null; SIM.listSeen = null; back();
  return simCall('DELETE', '/' + id);
};
['truth', 'ask'].forEach(function (k) { ACT['hold' + k] = guard(function (m) { return setHold(k, +m); }); });

// Tapping a non-field control keeps the focused field (and keyboard), as on iOS.
app.addEventListener('mousedown', function (e) {
  var el = e.target.closest('[data-a]');
  if (el && typing() && !/^(INPUT|TEXTAREA|LABEL)$/.test(el.tagName)) e.preventDefault();
});
// A re-render between pointerdown and pointerup (a title event, a sync, an online event) replaces the pressed element, and the browser then
// sends NO click at all (down and up landed on different nodes), so the tap was lost (seen on Insights Send). pointerdown remembers the pressed
// action; at pointerup, if that node is gone and the same action sits under the finger, the tap is delivered to the new node as a click.
// Desktop: a mouse drag that selected text on a control is a selection, so its click runs no action.
var selDown = null;
app.addEventListener('pointerdown', function (e) { selDown = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : null; }, true);
app.addEventListener('click', function (e) {
  if (selDown && Math.abs(e.clientX - selDown.x) + Math.abs(e.clientY - selDown.y) > 5 && !getSelection().isCollapsed) { e.stopImmediatePropagation(); e.preventDefault(); }
}, true);
var pdAct = null;
app.addEventListener('pointerdown', function (e) { var d = e.target.closest && e.target.closest('[data-a]'); pdAct = d ? { el: d, a: d.getAttribute('data-a'), t: Date.now() } : null; }, true);
app.addEventListener('pointerup', function (e) {
  var p = pdAct; pdAct = null;
  if (!p || p.el.isConnected || Date.now() - p.t > 2000) return;
  var hit = document.elementFromPoint(e.clientX, e.clientY); hit = hit && hit.closest('[data-a]');
  if (hit && hit.getAttribute('data-a') === p.a) hit.click();
}, true);
app.addEventListener('click', function (e) {
  var el = e.target.closest('[data-a]');
  if (!el || el.tagName === 'INPUT') return;
  if (ui.suppressClick) { ui.suppressClick = false; return; }
  var a = el.getAttribute('data-a'), i = a.indexOf(':'), name = i < 0 ? a : a.slice(0, i), arg = i < 0 ? undefined : a.slice(i + 1);
  // One action+argument runs at a time: a second tap while the first is unfinished (queued behind its guard, or awaiting
  // the bridge) used to run the whole action again and double-write (two "done" events for one check).
  if (busy[a]) return;
  busy[a] = true;
  function fail(err) { console.error('cycle action failed:', err); showErr(plain(err)); }
  var r;
  try {
    if (!ACT[name]) throw new Error('no action ' + name);
    r = ACT[name](arg);
  } catch (err) { delete busy[a]; fail(err); return; }
  Promise.resolve(r).then(null, fail).then(function () { delete busy[a]; });
});
// Long press (~450ms) on any [data-tip] shows its name in a bubble above it until release, and the tap that follows the release is swallowed.
// The suppression is a capture-phase click listener registered before the app click handler and before pdAct's replayed click, so neither a
// real click nor pdAct's synthetic one reaches the action while `tipHold` is set (set when the bubble appears, left on for 600ms after release).
// tipHold is a performance.now() deadline (monotonic: immune to clock changes, and the test harness freezes Date).
var tipHold = 0, tipTimer = null, tipEl = null, tipDown = null;
function tipHide() { clearTimeout(tipTimer); tipTimer = null; tipDown = null; if (tipEl) { tipEl.remove(); tipEl = null; } }
function tipShow(src) {
  var b = document.createElement('div'); b.className = 'tipb'; b.textContent = src.getAttribute('data-tip'); document.body.appendChild(b);
  var r = src.getBoundingClientRect(), w = b.offsetWidth, h = b.offsetHeight, vw = document.documentElement.clientWidth;
  b.style.left = Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  b.style.top = Math.max(8, r.top - h - 8) + 'px';
  tipEl = b; tipHold = Infinity;
}
document.addEventListener('pointerdown', function (e) {
  tipHide(); var el = e.target.closest && e.target.closest('[data-tip]'); if (!el) return;
  tipDown = { x: e.clientX, y: e.clientY }; tipTimer = setTimeout(function () { tipTimer = null; tipShow(el); }, 450);
}, true);
document.addEventListener('pointermove', function (e) { if (tipTimer && Math.abs(e.clientX - tipDown.x) + Math.abs(e.clientY - tipDown.y) > 12) tipHide(); }, true);
function tipEnd() { var shown = !!tipEl;  tipHide(); if (shown) tipHold = performance.now() + 600; }
document.addEventListener('pointerup', tipEnd, true);
document.addEventListener('pointercancel', tipEnd, true); // a scroll takes the touch: no label, no tap
document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('[data-tip]')) e.preventDefault(); });
// Desktop Chrome opens a date/time picker only from its own calendar icon, which the transparent overlay input hides,
// so a mouse click on a When chip did nothing. Touch browsers open the picker on tap already.
app.addEventListener('click', function (e) {
  var inp = e.target.closest('label.pick input, .dcb input');
  if (inp && matchMedia('(pointer: fine)').matches && inp.showPicker) inp.showPicker();
});
app.addEventListener('click', function (e) {
  if (performance.now() < tipHold && e.target.closest('[data-tip]')) { e.stopImmediatePropagation(); e.preventDefault(); tipHold = 0; }
}, true);
var busy = {};
function rdOpenAt(i, q) {
  if (ui.rdEdit != null) rdSaveOpen();
  var b = rdReg[i], mine = q ? dmMineQ(b.day, b.item, q) : dmMine(b.day, b.item);
  ui.rdEdit = i; ui.rdEditQ = q; ui.rdEm = false; ui.d.rdcmt = mine && mine.comment || ''; render();
  var t = document.querySelector('.rdcb2 textarea'); if (t) { t.focus(); growTa(t); }
}
// Words picked inside one item of the day sheet show a "Comment" pill by the selection; the pill keeps the selection alive (pointerdown is cancelled).
var rdPill = null, rdPend = null;
function rdHidePill() { rdPend = null; if (rdPill) { rdPill.remove(); rdPill = null; } }
function rdItemOf(n) { var e = n && (n.nodeType === 1 ? n : n.parentElement); return e && e.closest('[data-it]'); }
document.addEventListener('selectionchange', function () {
  var s = getSelection(), a = null, z = null, r = null;
  if (ui.sheet && ui.sheet.type === 'chlogview' && s.rangeCount && !s.isCollapsed) { r = s.getRangeAt(0); a = rdItemOf(r.startContainer); z = rdItemOf(r.endContainer); }
  if (!a || a !== z) { rdHidePill(); return; }
  var d = document.createElement('div'); d.appendChild(r.cloneContents());
  d.querySelectorAll('br').forEach(function (br) { br.replaceWith(' '); });
  var q = d.textContent.replace(/\s+/g, ' ').trim();
  if (!q || q.length > 500) { rdHidePill(); return; }
  rdPend = { i: +a.getAttribute('data-it'), quote: q };
  if (!rdPill) {
    rdPill = document.createElement('div'); rdPill.className = 'rdpill'; rdPill.textContent = 'Comment';
    ['pointerdown', 'mousedown'].forEach(function (ev) { rdPill.addEventListener(ev, function (e) { e.preventDefault(); }); });
    rdPill.addEventListener('click', function () { ACT.rdpill(); });
    document.body.appendChild(rdPill);
  }
  var b = r.getBoundingClientRect(), w = rdPill.offsetWidth;
  rdPill.style.left = Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2)) + 'px';
  // Below the words: iOS puts its own Copy menu above a selection. Above only when there is no room underneath.
  rdPill.style.top = (b.bottom + 12 + 44 <= innerHeight - 8 ? b.bottom + 12 : Math.max(8, b.top - 56)) + 'px';
});

// ---- Nudge library reorder: hold the grip, drag within its own section -----------------------------------------
// Same hold-then-drag gesture as Home. A row can only move among the rows of its own section (Pinned or All),
// so the sort_order rewrite on drop never has to reconcile two sections. Recent has no grip: it is derived.
(function () {
  var timer = 0, drag = null, y0 = 0, pos = 0, pid = 0;
  function siblings() { return Array.prototype.slice.call(drag.row.parentNode.querySelectorAll('.rem')); }
  app.addEventListener('pointerdown', function (e) {
    var g = e.target.closest('[data-grip]');
    if (!g) return;
    var row = g.closest('.rem'); pid = e.pointerId; y0 = pos = e.clientY;
    timer = setTimeout(function () {
      timer = 0; ui.suppressClick = true;
      drag = { row: row, y: pos }; row.classList.add('lift'); row.setPointerCapture(pid);
    }, 500);
  });
  app.addEventListener('pointermove', function (e) {
    pos = e.clientY;
    if (timer && Math.abs(pos - y0) > 10) { clearTimeout(timer); timer = 0; }
    if (!drag) return;
    var others = siblings().filter(function (r) { return r !== drag.row; });
    var before = others.filter(function (r) { var b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; })[0];
    var top0 = drag.row.getBoundingClientRect().top;
    drag.row.parentNode.insertBefore(drag.row, before || null);
    drag.y += top0 - drag.row.getBoundingClientRect().top; // keep the row under the finger after the DOM move
    drag.row.style.transform = 'translateY(' + (e.clientY - drag.y) + 'px) scale(1.03) rotate(-1deg)';
  });
  function end() {
    clearTimeout(timer); timer = 0;
    if (!drag) return;
    siblings().forEach(function (r, i) { nPatch(ui.ntier, r.getAttribute('data-nid'), { sort_order: i }); });
    drag = null; render();
  }
  app.addEventListener('pointerup', end); app.addEventListener('pointercancel', end);
})();

// ---- Back swipe: drag from the left edge, as in a UINavigationController -------------------------------------------
// Works wherever back() has somewhere to go: a pushed screen, or a non-tab screen opened from a notification (Today).
function canBack() { return !!(S.session && S.couple && !ui.sheet && (ui.stack.length || ['home', 'todo', 'fights', 'progress'].indexOf(ui.route) < 0)); }
(function () {
  var EDGE = 24, sw = null;
  function ph() { return document.querySelector('.phone'); }
  function place(p, dx) { p.style.transform = 'translateX(' + dx + 'px)'; p.style.opacity = 1 - dx / p.offsetWidth / 2; }
  app.addEventListener('touchstart', function (e) {
    var t = e.touches[0];
    sw = e.touches.length === 1 && t.clientX <= EDGE && canBack() ? { x: t.clientX, y: t.clientY, dx: 0, v: 0, t: e.timeStamp, on: false } : null;
  }, { passive: true });
  app.addEventListener('touchmove', function (e) {
    if (!sw) return;
    var t = e.touches[0], dx = Math.max(0, t.clientX - sw.x), dy = Math.abs(t.clientY - sw.y);
    if (!sw.on) {
      if (dy > 10 && dy > dx) { sw = null; return; }
      if (dx < 10) return;
      sw.on = true; if (typing()) document.activeElement.blur();
    }
    e.preventDefault();
    sw.v = (dx - sw.dx) / Math.max(1, e.timeStamp - sw.t); sw.t = e.timeStamp; sw.dx = dx;
    place(ph(), dx);
  }, { passive: false });
  function end() {
    var s = sw; sw = null;
    if (!s || !s.on) return;
    var p = ph(), w = p.offsetWidth, leave = s.dx > w / 3 || s.v > 0.5;
    p.style.transition = 'transform .2s ease-out, opacity .2s ease-out';
    place(p, leave ? w : 0);
    setTimeout(function () { if (leave) back(); else { p.style.transition = p.style.transform = p.style.opacity = ''; } }, 200);
  }
  app.addEventListener('touchend', end); app.addEventListener('touchcancel', end);
})();

// ---- Swipe left on an open to-do of mine (To-dos tab or Home) to ignore it ---------------------------------------------------------------
// The row slides left over a pink "Ignore" underlay. On commit it is hidden locally and a toast offers Undo; only when
// the toast has faded is declined_at written (the box pushes the partner's notification off that column, so an accidental
// swipe that was undone must never reach Supabase). A second swipe, leaving the screen or hiding the page commits at once.
var IGNORE_MS = 5000, IGNORE_FADE = 350;
function commitIgnore(noRender) {
  var p = pendIgnore; if (!p) return;
  pendIgnore = null; clearTimeout(p.t1); clearTimeout(p.t2); p.el.remove();
  var t = S.rows.todos[p.id];
  if (t && !closed(t) && !t.deleted_at) St.patch('todos', p.id, { declined_at: nowIso(), decline_note: null });
  if (noRender !== true) render();
}
function undoIgnore() {
  var p = pendIgnore; if (!p) return;
  pendIgnore = null; clearTimeout(p.t1); clearTimeout(p.t2); p.el.remove(); render();
}
function ignoreRow(id) {
  commitIgnore(true);
  var el = document.createElement('div');
  el.className = 'ign-toast'; el.innerHTML = '<span>Ignored</span><b>Undo</b>';
  el.querySelector('b').addEventListener('click', undoIgnore);
  document.body.appendChild(el);
  pendIgnore = { id: id, el: el, t1: setTimeout(function () { el.classList.add('out'); pendIgnore.t2 = setTimeout(commitIgnore, IGNORE_FADE); }, IGNORE_MS) };
  St.native.haptic('success');
  render();
}
(function () {
  var EDGE = 24, sw = null;
  app.addEventListener('touchstart', function (e) {
    var t = e.touches[0], row = e.target.closest && e.target.closest('.td-row[data-sw], .nc[data-sw]');
    sw = row && e.touches.length === 1 && t.clientX > EDGE && !ui.sheet ? { row: row, x: t.clientX, y: t.clientY, dx: 0, v: 0, t: e.timeStamp, on: false } : null;
  }, { passive: true });
  app.addEventListener('touchmove', function (e) {
    if (!sw) return;
    var t = e.touches[0], dx = sw.x - t.clientX, dy = Math.abs(t.clientY - sw.y);
    if (!sw.on) {
      if (dy > 10 && dy > Math.abs(dx)) { sw = null; return; } // vertical wins: a scroll
      if (dx < -10) { sw = null; return; }
      if (dx < 10) return;
      sw.on = true; sw.row.classList.add('swp');
      var ul = document.createElement('span'); ul.className = 'sw-ul'; ul.textContent = 'Ignore'; sw.row.appendChild(ul);
    }
    e.preventDefault();
    dx = Math.max(0, dx);
    sw.v = (dx - sw.dx) / Math.max(1, e.timeStamp - sw.t); sw.t = e.timeStamp; sw.dx = dx;
    sw.row.style.transform = 'translateX(' + -dx + 'px)';
  }, { passive: false });
  function end(e) {
    var s = sw; sw = null;
    if (!s || !s.on) return;
    var w = s.row.offsetWidth, go = e.type === 'touchend' && (s.dx > w * 0.35 || (s.v > 0.6 && s.dx > 40)), id = s.row.getAttribute('data-todo');
    s.row.style.transition = 'transform .18s ease-out';
    s.row.style.transform = 'translateX(' + (go ? -w : 0) + 'px)';
    setTimeout(function () {
      if (go) { ignoreRow(id); return; }
      s.row.style.transition = s.row.style.transform = ''; s.row.classList.remove('swp');
      var u = s.row.querySelector('.sw-ul'); if (u) u.remove();
    }, 180);
  }
  app.addEventListener('touchend', end); app.addEventListener('touchcancel', end);
})();

// ---- native routes ---------------------------------------------------------------------------------------------------
// cycleNative exists from the first script tick so the shell can call route() at any time;
// routes that arrive before boot finishes wait in routeQ and apply once the UI is ready.
var routeQ = [];
// Does the row a deep link names exist on this phone yet? A push can arrive before the poll has pulled its row.
function routeRowExists(kind, id) {
  if (kind === 'nudge') return !!findSend(id);
  if (kind === 'challenge') return ledger().challenges.some(function (x) { return x.id === id; });
  if (kind === 'fight' || kind === 'after') return !!S.rows.fight_markers[id];
  return !!S.rows.todos[id];
}
// Cold launch from a push tap: the shell calls route() before the first sync has loaded the couple. Hold that one route (the latest
// wins) and apply it from the store listener the moment the couple is there, instead of dropping it and landing on Home.
var pendingRoute = null;
function applyRoute(r, synced) {
  if (!S.session || !S.couple) { pendingRoute = r; return; }
  var m = /^held\/(.+)$/.exec(r);
  var rm = /^(nudge|challenge|fight|todo|after)\/(.+)$/.exec(r);
  if (rm && rm[1] === 'after' && !C.isInsightsUser(St.me())) { tab('home'); return; } // Oliver only
  if (rm && !routeRowExists(rm[1], rm[2])) {
    // Sync once and retry; a row that still is not here means a stale link, so land on Today instead of a screen that throws.
    if (synced) { tab('home'); return; }
    return St.syncNow().then(function () { return applyRoute(r, true); });
  }
  if (m) { ui.stack = []; ui.route = 'todo'; ui.sheet = stillHeld(m[1]) ? { type: 'still', id: m[1] } : null; ui.d = {}; render(); }
  else if ((m = /^nudge\/(.+)$/.exec(r))) { ui.stack = []; ui.route = 'nudgein'; ui.sendId = m[1]; ui.d = {}; ui.sheet = null; openSend(m[1]); render(); }
  else if ((m = /^challenge\/(.+)$/.exec(r))) { ui.stack = [{ route: 'progress' }]; ui.route = 'challenge'; ui.chId = m[1]; ui.d = {}; ui.sheet = null; render(); }
  else if ((m = /^fight\/(.+)$/.exec(r))) { ui.stack = [{ route: 'fights' }]; ui.route = 'fightdetail'; ui.fightId = m[1]; ui.d = {}; ui.sheet = null; render(); }
  else if ((m = /^after\/(.+)$/.exec(r))) { ui.stack = [{ route: 'fights' }]; ui.route = 'fightdetail'; ui.fightId = m[1]; ui.d = {}; openAfter(m[1]); render(); }
  else if ((m = /^ventfu\/(.+)$/.exec(r))) {
    var vv = ventById(m[1]), vmk = vv && S.rows.fight_markers[vv.fight_marker_id];
    if (!vmk || vmk.deleted_at) { tab('home'); return; }
    ui.stack = [{ route: 'fights' }]; ui.route = 'fightdetail'; ui.fightId = vmk.id; ui.d = {}; ui.sheet = null; render();
    var vel = document.querySelector('.vt[data-v="' + m[1] + '"]'), vsc = document.querySelector('.scr');
    if (vel && vsc) vsc.scrollTop += vel.getBoundingClientRect().top - vsc.getBoundingClientRect().top - 80;
  }
  else if ((m = /^upset\/(.+)$/.exec(r))) {
    if (!upById(m[1])) { tab('home'); return; }
    ui.stack = [{ route: 'home' }]; ui.route = 'upsetdetail'; ui.upId = m[1]; ui.d = {}; ui.sheet = null; render();
  }
  else if ((m = /^todo\/(.+)$/.exec(r))) { ui.stack = [{ route: 'todo' }]; ui.route = 'tododetail'; ui.todoId = m[1]; ui.d = {}; ui.sheet = null; render(); }
  else if ((m = /^insights\/(.+)$/.exec(r))) { ui.stack = []; ui.d = {}; ui.sheet = null; ACT.insopen(m[1]); } // the "Research ready" push
  else if (r === 'today') tab('home'); // a reminder scheduled by an older build
  else if (r === 'log-followup' || r === 'todo') { ui.todoSeg = 'todo'; tab('todo'); }
  // 'acks' is the legacy route older notifications carry; it opens Home.
  else if (r === 'acks') tab('home');
  else throw new Error('unknown route ' + r);
}
// Native calls in through evaluateJavaScript, and WebKit reports a throw from that script to window 'error' only as
// "Script error." with no detail, so each entry point catches its own throw and logs the real one.
function nativeEntry(fn) {
  return function () { try { return fn.apply(null, arguments); } catch (e) { console.error('cycle native call failed:', e); St.logErr('native', e); showErr(plain(e)); } };
}
window.cycleNative = {
  route: function (r) { if (ui.ready) guard(applyRoute)(r); else routeQ.push(r); },
  ready: function () { while (ui.ready && routeQ.length) guard(applyRoute)(routeQ.shift()); },
  pushToken: function (t) { St.setPushToken(t); },
  shake: function (png) { if (ui.ready) openGripe(png); },
  // The shell heard speech and then silence. Only Talk and voice mode act on it; a dictated field waits for its mic tap.
  speechSilence: function () { if (ui.rec && ui.rec.field === 'talk') guard(talkEndTurn)(); else if (ui.rec && ui.rec.field === 'vm') guard(vmEndTurn)(); },
  // A call, Siri, an alarm, an unplugged headset or backgrounding ended the recording (the shell keeps the file). It sends
  // speechSilence first, which has already started a Talk or voice-mode turn, so that turn is marked here: the flag is read
  // after its speech.stop, which cannot answer before this call has run. Either way the words go to the draft, never sent.
  speechInterrupted: function () {
    if (ui.turn) ui.turn.cut = true;
    if (!ui.rec) return;
    if (ui.talk) ui.talk.listen = false;
    var kept = stopRec(); render(); // stopRec drops ui.rec before its first await, so this repaint has no timer or meter
    return kept.catch(function (e) { St.logErr('speech interrupted', e); showErr(plain(e)); });
  },
  speechLevel: hearLevel, // the mic's level in dB while recording (shell 6+; older shells never call it)
  // Live transcript while recording (shell 5+; older shells never call it). Display only, patched in place.
  speechText: function (text) { if (ui.rec) { ui.rec.stitch = ui.rec.stitch || { done: '', prev: '' }; ui.rec.live = C.liveStitch(ui.rec.stitch, text); livePaint(); } },
  speechError: function (msg) { var talk = ui.rec && ui.rec.field === 'talk', vm = ui.rec && ui.rec.field === 'vm', kept = stopRec(); if (talk && ui.talk) { ui.talk.listen = false; render(); } if (vm && ui.vm) render(); showErr(plain(new Error(msg))); return kept.then(function () { return recoverClips(true); }).catch(function (e) { St.logErr('speech error', e); }); }, // stopping releases the file, so it is saved here or by the orphan sweep
  foreground: function () { St.retryPush(); St.abortInflight(); quiet(St.flushComplaints)(); if (S.session) { St.sync(); St.pullPriv().then(St.fightPoints); quiet(St.nudgeInbox)(); } render(); checkNotif(); checkUpdate(); quiet(recoverClips)(); quiet(durableSweep)(); quiet(jrnlFlush)(); quiet(St.drainUpsetAnswers)(); }
};
Object.keys(window.cycleNative).forEach(function (k) { window.cycleNative[k] = nativeEntry(window.cycleNative[k]); });

// ---- boot --------------------------------------------------------------------------------------------------------------
St.boot().then(function () { St.shellVersion().then(function (n) { ui.shell = n; if (ui.ready) render(); }); return St.hasNative ? St.native.lockGet() : false; }).then(function (lockOn) {  ui.lockOn = lockOn; ui.ready = true; if (location.hash) { urlPush = false; urlN = window.history.state && window.history.state.n || 0; urlApply(location.hash, window.history.state && window.history.state.stack); } render(); window.cycleNative.ready(); St.native.ready(); checkNotif(); checkUpdate(); quiet(St.flushComplaints)(); quiet(St.nudgeInbox)(); quiet(recoverClips)(); quiet(durableSweep)(); quiet(jrnlFlush)(); quiet(St.drainUpsetAnswers)();
  // No realtime channel: poll while visible (cursor-based, so a quiet poll is 9 tiny GETs), plus the
  // 15s repaint that moves countdowns and promotes a held item to "ready".
  setInterval(function () { if (document.visibilityState === 'visible' && S.session) St.sync(); }, 5000);
  setInterval(function () { if (!typing()) render(); }, 15000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') { commitIgnore(true); guard(talkHalt)(); if (ui.vm) guard(vmClose)(); guard(finishRec)(false); } if (document.visibilityState === 'visible') { window.cycleNative.foreground(); if (ui.ready) quiet(insRecoverFailed)(); } });
}).catch(function (e) {
  // Boot failed (unreadable storage, bridge error). Say so instead of leaving a blank page; storage is left exactly as found.
  console.error('cycle boot failed:', e);
  app.innerHTML = errScreen(false);
});
})();
