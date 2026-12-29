// Done on a dictation SENDS; only Insert leaves the words in the box. This reads every mic in cycle-ui.js, so a new field
// cannot quietly go back to filling its box: each one is listed below with its submit button, or with the reason it only fills.
// The behaviour itself is driven in cycle-insights-voice (Ask), cycle-voice-keep (notes), cycle-talkthrough, cycle-nudges and cycle-insights-a.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = fs.readFileSync(new URL('../../CycleApp/web/cycle-ui.js', import.meta.url), 'utf8');

// The arguments of a call that starts at `at` (the index of its "("), split at top-level commas; strings and nesting are skipped.
function args(at) {
  const out = []; let cur = '', depth = 0, q = '';
  for (let i = at + 1; i < SRC.length; i++) {
    const c = SRC[i];
    if (q) { cur += c; if (c === '\\') cur += SRC[++i]; else if (c === q) q = ''; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; cur += c; continue; }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) { if (!depth) { out.push(cur.trim()); return out; } depth--; }
    if (c === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  throw new Error('unclosed call');
}
// [field, go] of every mic, wrappers' own bodies excluded (they pass on what their caller said).
const mics = [];
for (const [name, n] of [['micField', 2], ['micBtn', 1], ['micTa', 3]]) {
  for (const m of SRC.matchAll(new RegExp('(?<!function )\\b' + name + '\\(', 'g'))) {
    const a = args(m.index + name.length);
    if (a[n] !== 'go' && a[n] !== 'o.go') mics.push([a[0], a[n]]);
  }
}
for (const m of SRC.matchAll(/(?<!function )\bttField\(/g)) {
  const a = args(m.index + 'ttField'.length);
  mics.push([a[0], (a[2] || '').match(/\bgo: ([^,}]+)/)?.[1].trim()]);
}

test('every mic names the button Done presses, or says FILL', () => {
  assert.ok(mics.length > 30, 'the scan found the mics (' + mics.length + ')');
  assert.deepEqual(mics.filter(([, go]) => !go).map(([k]) => k), [], 'these say neither');
});

// Every call site with what Done does there. Listed one by one, not as a set of names: the same field name is used by several forms
// (a new reminder fills, editing one saves), so a set would not notice one of them flipping. A new mic is added here on purpose.
const EXPECTED = [
  ["'chlognote'", "'chlogeditsave'"],
  ["'chlognote'", "'chlogsave'"],
  ["'ck_q'", "FILL"], // check-in question: the time is still to pick
  ["'cmt'", "'tcomment:' + t.id"],
  ["'desc'", "FILL"], // new to-do: title, who and when
  ["'dnote'", "'tdeclinego'"],
  ["'edit'", "'editsave:' + i.id"],
  ["'fb_note'", "FILL"], // answer feedback: the per-item votes are below it
  ["'fcedit'", "'fcsave'"],
  ["'gripe'", "'gripesend'"],
  ["'ibody'", "FILL"], // raise issue: its type is below
  ["'ins_msg'", "'inssend'"],
  ["'more'", "'notesave'"],
  ["'nbody'", "FILL"], // new reminder / To Esme: who it is for, or Do | Read, is below
  ["'nbody'", "edit ? 'nudgesave' : FILL"],
  ["'nedit'", "'noteditsave'"],
  ["'note'", "'lognote'"],
  ["'note'", "FILL"], // log fight: level and time are on the form
  ["'qans'", "'qsave'"],
  ["'rdcmt'", "'rdcsave:' + i"],
  ["'th_cm_' + it.id", "'thcm:' + ref"],
  ["'th_heard'", "FILL"], // one Send for two boxes
  ["'th_note'", "'thnote:' + b.id"],
  ["'th_sense'", "FILL"], // the other of the two
  ["'to_part'", "'ttown'"],
  ["'tr_' + l[0]", "'ttreq:' + l[0]"],
  ["'tv_note'", "'ttnqsend'"],
  ["'upfr'", "FILL"], // the other upset box
  ["'upft'", "FILL"], // upset feedback: a rating and two boxes
  ["'upnote'", "'upnotesave'"],
  ["'vchg'", "FILL"], // saved as it is typed: no submit button
  ["'vent'", "'ventsave'"],
  ["'vft-' + id", "'vfsave:' + id"],
  ["k", "'upnext'"],
  ["k", "'upnext'"],
  ["k", "FILL"], // talk-through side: several boxes, one Submit
  ["k", "FILL"], // talk-through side: several boxes, one Submit
  ["k", "FILL"], // talk-through side: several boxes, one Submit
];

test('each mic does what its form needs: submits, or only fills for the reason given', () => {
  const line = ([k, go]) => k + ' > ' + go;
  assert.deepEqual(mics.map(line).sort(), EXPECTED.map(line).sort());
});

test('every named button exists in the app', () => {
  for (const [k, go] of mics) {
    for (const lit of (go || '').matchAll(/'([a-z]+):?'/g)) assert.ok(new RegExp('data-a="' + lit[1] + '[:"]|data-a="\' \\+ \\([^)]*\'' + lit[1] + '\'').test(SRC), k + ' names ' + lit[1] + ', which is not on any screen');
  }
});
