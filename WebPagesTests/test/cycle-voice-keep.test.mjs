// Dictation survives leaving the screen and a page death, and the recording screen that covers the app while a field records. Native shell
// (bridge + recording) is faked and the box's /transcribe is stubbed; the field is the Log fight note.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Served over https (routed from disk): file:// pages do not share localStorage, so a relaunch would boot on an empty one.
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const URL_ = 'https://app.test/index.html';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const SHOTS = process.env.VHOLD_SHOTS || '';
const UID = 'u-me';
const seed = () => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: UID, name: 'Mia Park', checkin_time: '21:00', hits_self: false }, { user_id: 'u-her', name: 'Jo Lee', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: { fp: { id: 'fp', couple_id: 'c1', logged_by: UID, at: '2026-11-01T12:00:00Z', repaired_at: null, hit_self: null, hit_related: null }, fq: { id: 'fq', couple_id: 'c1', logged_by: UID, at: '2026-10-20T12:00:00Z', repaired_at: null, hit_self: null, hit_related: null } }, fight_notes: {} },
    cursors: {}, outbox: [],
  },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
});

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

let said = '', hang = false, delay = 0, uploads = 0, status = 200; // what the box transcribes the next clip as ('' = 422), how long it takes, clips received, the status it answers with
async function open(opts = {}) { // opts: shell (the shell version app.info reports), disk (clips the native side already holds), clips (kv voiceclips)
  said = ''; hang = false; delay = 0; status = opts.status || 200;
  const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 } });
  await context.addInitScript(({ sd, o }) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', transcribeTimeoutMs: 3000, ...(o.clipRetryMs ? { clipRetryMs: o.clipRetryMs } : {}) };
    if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    window.__bridge = [];
    window.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => {
      window.__bridge.push(cmd);
      // mock:setdelay holds the voiceclips kv write back (its reply too), so the order of that write and speech.ack is observable
      const hold = cmd === 'store.set' && args.key === 'voiceclips' ? +localStorage.getItem('mock:setdelay') || 0 : cmd === 'speech.start' ? +localStorage.getItem('mock:startdelay') || 0 : cmd === 'speech.keptRead' ? 300 : 0;
      setTimeout(() => {
        let r = null;
        // Shell 6 like the real one: the file exists from speech.start, and ack and cancel MOVE it to the kept folder.
        const read = (k) => JSON.parse(localStorage.getItem(k) || '[]'), write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
        const keep = (cid, why) => { const c = read('mock:disk').find((x) => x.id === cid); if (!c) return; write('mock:disk', read('mock:disk').filter((x) => x !== undefined && x.id !== cid)); write('mock:kept', [{ ...c, why, at: Date.now() }, ...read('mock:kept')]); };
        if (+localStorage.getItem('mock:shell') >= 6 && cmd.startsWith('speech.')) {
          if (cmd === 'speech.start') { const cid = 'n-' + Math.random().toString(36).slice(2); write('mock:disk', [...read('mock:disk'), { id: cid, audio: 'QVVESU8=', mime: 'audio/mp4' }]); write('mock:started', [...read('mock:started'), cid]); localStorage.setItem('mock:cur', cid); }
          else if (cmd === 'speech.stop') { r = read('mock:disk').find((c) => c.id === localStorage.getItem('mock:cur')) || null; localStorage.removeItem('mock:cur'); }
          else if (cmd === 'speech.cancel') { keep(localStorage.getItem('mock:cur'), 'canceled'); localStorage.removeItem('mock:cur'); }
          else if (cmd === 'speech.ack') keep(args.id, 'sent');
          else if (cmd === 'speech.orphans') r = read('mock:disk').filter((c) => c.id !== localStorage.getItem('mock:cur'));
          else if (cmd === 'speech.kept') r = read('mock:kept').map((c) => ({ id: c.id, at: c.at, why: c.why, bytes: 5, seconds: 42 }));
          else if (cmd === 'speech.keptRead') { const c = read('mock:kept').find((x) => x.id === args.id); r = { id: c.id, audio: c.audio, mime: c.mime }; }
          window.__cycleReply(id, r, null);
          return;
        }
        if (cmd === 'store.get') r = localStorage.getItem('cycle:' + args.key);
        else if (cmd === 'store.set') {
          localStorage.setItem('cycle:' + args.key, args.value);
          if (args.key === 'voiceclips' && JSON.parse(args.value).length) localStorage.setItem('mock:log', JSON.stringify([...JSON.parse(localStorage.getItem('mock:log') || '[]'), 'kvset']));
        }
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.startsWith('cycle:' + args.prefix)).map((k) => k.slice(6));
        else if (cmd === 'notify.status') r = 'granted';
        else if (cmd === 'lock.get') r = false;
        else if (cmd === 'speech.start' && localStorage.getItem('mock:live')) localStorage.setItem('mock:disk', JSON.stringify([{ id: 'live', audio: 'QVVESU8=', mime: 'audio/mp4' }])); // the half-written file, listed by speech.orphans
        else if (cmd === 'speech.stop' && localStorage.getItem('mock:live')) r = JSON.parse(localStorage.getItem('mock:disk')).find((c) => c.id === 'live') || null; // null once its file was acked away
        else if (cmd === 'speech.stop') { // base64 'AUDIO'; shell 4+ keeps the file on disk under an id until speech.ack
          r = { audio: 'QVVESU8=', mime: 'audio/mp4' };
          if (+localStorage.getItem('mock:shell') >= 4) {
            r.id = 'n-' + Math.random().toString(36).slice(2);
            localStorage.setItem('mock:disk', JSON.stringify([...JSON.parse(localStorage.getItem('mock:disk')), r]));
          }
        }
        else if (cmd === 'app.info') r = { shell: +localStorage.getItem('mock:shell'), native: 0 };
        else if (cmd === 'speech.ack') {
          localStorage.setItem('mock:log', JSON.stringify([...JSON.parse(localStorage.getItem('mock:log') || '[]'), 'ack']));
          localStorage.setItem('mock:disk', JSON.stringify(JSON.parse(localStorage.getItem('mock:disk')).filter((c) => c.id !== args.id)));
        }
        else if (cmd === 'speech.orphans') r = JSON.parse(localStorage.getItem('mock:disk'));
        window.__cycleReply(id, r, null);
      }, hold);
    } } } };
  }, { sd: seed(), o: opts });
  await context.addInitScript((o) => { // the native side's disk and version survive reloads like the real ones; seeded once
    localStorage.removeItem('mock:cur'); // a new page means a cold launch here: no recorder is running any more, so its file is an orphan
    if (localStorage.getItem('mock:init')) return;
    localStorage.setItem('mock:init', '1');
    localStorage.setItem('mock:shell', String(o.shell || 0));
    localStorage.setItem('mock:disk', JSON.stringify(o.disk || []));
    if (o.startdelay) localStorage.setItem('mock:startdelay', String(o.startdelay));
    if (o.clips) localStorage.setItem('cycle:voiceclips', JSON.stringify(o.clips));
    if (o.setdelay) localStorage.setItem('mock:setdelay', String(o.setdelay));
  }, opts);
  await context.route('https://app.test/**', (route) => {
    const f = path.join(WEB, new URL(route.request().url()).pathname);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' }); // config.js is not shipped
    return route.fulfill({ contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  });
  await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
  await context.route('https://x.test/**', (route) => route.abort());
  await context.route('https://box.test/backup', (route) => route.fulfill({ status: 404, body: '' })); // an unrouted pull would race the boot and could replace the local priv
  uploads = 0;
  await context.route(/^https:\/\/box\.test\/transcribe(\?|$)/, async (route) => {
    uploads++;
    if (hang) return; // never answers, like a box that is down behind the Funnel
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (status === 0) return route.abort(); // offline
    if (status >= 500) return route.fulfill({ status, contentType: 'application/json', body: '{"error":"down"}' });
    return said ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: said, held: [new URL(route.request().url()).searchParams.get('clip')] }) }) : route.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"no speech"}' });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  return { context, page };
}

// An app relaunch on the same storage: the old page closes, a new one boots from what it saved.
async function relaunch(context, page) {
  const next = await context.newPage();
  next.on('pageerror', (e) => { throw e; });
  await page.close();
  await next.goto(URL_, { waitUntil: 'domcontentloaded' });
  return next;
}
const outbox = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.filter((o) => o.table === 'fight_notes').length);
const more = (page) => page.inputValue('[data-d="more"]');
// Routes only once the app has booted and drawn its tab bar: a route taken earlier is overwritten by the boot render.
async function toFight(page) {
  await page.waitForSelector('[data-a="tab:progress"]');
  await page.evaluate(() => window.cycleNative.route('fight/fp'));
}
async function openFight(page) {
  await toFight(page);
  await page.waitForSelector('[data-a="mic:more"][data-go="notesave"]');
  await page.fill('[data-d="more"]', 'We argued');
}
async function recordAndStop(page) {
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  said = 'at dinner';
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.mic.busy[data-a="mic:more"]');
}

test('leaving the fight while the clip uploads puts the words in that fight box and does not save it', async () => {
  const { context, page } = await open();
  await openFight(page);
  delay = 500;
  await recordAndStop(page);
  await page.click('[data-a="tab:progress"]');
  await page.waitForFunction(() => !document.querySelector('[data-d="more"]'));
  await page.waitForTimeout(900);
  assert.equal(await outbox(page), 0, 'nothing is submitted');
  await toFight(page);
  await page.waitForSelector('[data-d="more"]');
  assert.equal(await more(page), 'We argued at dinner');
  assert.equal(await outbox(page), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('cycle:voiceclips')), '[]', 'the kept clip is cleared once placed');
  await context.close();
});

test('a clip the box hears no words in is kept: "No words heard", Retry/Discard shown, Retry saves the note', async () => {
  const { context, page } = await open();
  await openFight(page);
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  said = '';
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => document.body.textContent.includes('No words heard'));
  assert.equal(await more(page), 'We argued');
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('cycle:voiceclips'))).length, 1, 'the clip is kept');
  await page.waitForSelector('[data-a^="clipretry:"]');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'cycle-no-words.png') });
  said = 'at dinner';
  await page.click('[data-a^="clipretry:"]');
  // Done was tapped on this clip, so Retry finishes that save. The box holds the words only for a moment: wait for the saved note.
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => JSON.stringify(o).includes('We argued at dinner')));
  assert.equal(await outbox(page), 1);
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  await context.close();
});

// Same clip, two ways back. Nobody is there to expect a send when recovery runs by itself, and Insert never asked for one.
for (const [how, end, back] of [
  ['Done, then recovered by itself with the note on screen', 'recdone', (page) => page.evaluate(() => window.cycleNative.foreground())],
  ['Insert, then a tapped Retry', 'recins', (page) => page.click('[data-a^="clipretry:"]')],
]) {
  test('a failed upload that comes back only fills the box, saving nothing: ' + how, async () => {
    const { context, page } = await open();
    await openFight(page);
    status = 500;
    await page.click('[data-a="mic:more"]');
    await page.waitForSelector('.mic.rec[data-a="mic:more"]');
    await page.click('[data-a="' + end + '"]');
    await page.waitForSelector('.vclip [data-a^="clipretry:"]');
    status = 200; said = 'at dinner';
    await back(page);
    await page.waitForFunction(() => document.querySelector('[data-d="more"]').value === 'We argued at dinner');
    await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
    await page.waitForTimeout(300); // a send would follow the clip's removal
    assert.equal(await outbox(page), 0, 'nothing saved');
    assert.equal(await more(page), 'We argued at dinner');
    await context.close();
  });
}

test('words for a fight left mid-upload are persisted in its draft, so they survive a reload', async () => {
  const { context, page: first } = await open();
  let page = first;
  await openFight(page);
  delay = 300;
  await recordAndStop(page);
  await page.click('[data-a="tab:progress"]');
  await page.waitForFunction(() => !document.querySelector('[data-d="more"]'));
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]'); // placed
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:priv.u-me')).drafts?.['fightdetail:fp']?.d?.more === 'We argued at dinner');
  page = await relaunch(context, page);
  await toFight(page);
  await page.waitForSelector('[data-d="more"]');
  assert.equal(await more(page), 'We argued at dinner');
  await context.close();
});

test('a page that dies before /transcribe answers gets the words back from the kept clip after reload', async () => {
  const { context, page: first } = await open();
  let page = first;
  await openFight(page);
  delay = 3000;
  await recordAndStop(page);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]').length === 1);
  delay = 0; said = 'at dinner';
  page = await relaunch(context, page);
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  await toFight(page);
  await page.waitForSelector('[data-d="more"]');
  assert.equal(await more(page), 'We argued at dinner');
  assert.equal(await outbox(page), 0);
  await context.close();
});

const disk = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mock:disk')).map((c) => c.id));
const kept = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]'));

test('shell 4: the native file is acked only after the clip is saved in kv, and kept while that has not happened', async () => {
  const { context, page } = await open({ shell: 4 });
  await openFight(page);
  delay = 1500;
  await recordAndStop(page);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]').length === 1);
  assert.match((await kept(page))[0].nid, /^n-/, 'the kv copy records the native id');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:disk')).length === 0);
  assert.equal((await kept(page)).length, 1, 'the kv copy is what survives now');
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.deepEqual(await disk(page), []);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => o.table === 'fight_notes'));
  await context.close();
});

test('shell 4: a clip the native side kept but the page never saved (page died at stop) is imported into the fight draft and acked', async () => {
  const { context, page } = await open({ shell: 4, disk: [{ id: 'o1', audio: 'QVVESU8=', mime: 'audio/mp4' }] });
  said = 'from the orphan';
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:disk')).length === 0);
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.equal(uploads, 1);
  await toFight(page);
  await page.waitForSelector('[data-d="more"]');
  assert.equal(await more(page), 'from the orphan');
  await context.close();
});

test('shell 4: an orphan whose clip is already in kv is acked without being uploaded twice', async () => {
  const clip = { id: 'k1', nid: 'd1', audio: 'QVVESU8=', mime: 'audio/mp4', field: 'more', key: 'fight' };
  const { context, page } = await open({ shell: 4, disk: [{ id: 'd1', audio: 'QVVESU8=', mime: 'audio/mp4' }], clips: [clip] });
  said = 'once';
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:disk')).length === 0);
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.equal(uploads, 1);
  await context.close();
});

test('an old shell (no speech.ack / speech.orphans) is never asked for them', async () => {
  const { context, page } = await open({ shell: 3, disk: [{ id: 'o1', audio: 'QVVESU8=', mime: 'audio/mp4' }] });
  await openFight(page);
  delay = 400;
  await recordAndStop(page);
  await page.waitForFunction(() => !document.querySelector('.mic.busy'));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => o.table === 'fight_notes'));
  const calls = await page.evaluate(() => window.__bridge);
  assert.ok(!calls.includes('speech.orphans') && !calls.includes('speech.ack'), calls.join());
  assert.equal(uploads, 1);
  await context.close();
});

const log = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mock:log') || '[]'));
const strand = { id: '1794334226134-a', audio: 'QVVESU8=', mime: 'audio/mp4', field: 'more', key: 'fightdetail:fp' };

test('shell 4: speech.ack waits for the kv write to finish', async () => {
  const { context, page } = await open({ shell: 4, setdelay: 600 });
  await openFight(page);
  delay = 1500;
  said = 'at dinner';
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:log') || '[]').includes('ack'));
  assert.deepEqual(await log(page), ['kvset', 'ack'], 'the clip is in kv before the shell is told to delete its file');
  await context.close();
});

test('a failed /transcribe keeps the clip and the fight shows Retry; a tapped Retry saves the note Done was meant to save', async () => {
  const { context, page } = await open();
  await openFight(page);
  status = 500;
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  assert.equal((await kept(page)).length, 1, 'the clip is still kept');
  assert.equal(await outbox(page), 0);
  // A Retry that fails again must say so: it used to spin and fall back to "Retry" with no message (the 2026-12-21 box outage).
  await page.click('[data-a^="clipretry"]');
  await page.waitForFunction(() => document.body.textContent.includes('Couldn\u2019t transcribe'));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'cycle-retry-failed.png') });
  await page.waitForSelector('.vclip [data-a^="clipretry"]:not(.busy)');
  assert.equal((await kept(page)).length, 1, 'still kept after the failed Retry');
  status = 200; said = 'at dinner';
  await page.click('[data-a^="clipretry"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => JSON.stringify(o).includes('We argued at dinner')));
  assert.equal(await outbox(page), 1, 'saved once');
  assert.equal(await page.inputValue('[data-d="more"]'), '', 'and the box is empty');
  await page.waitForFunction(() => !document.querySelector('.vclip'));
  assert.deepEqual(await kept(page), []);
  await context.close();
});

test('Discard asks first: Keep leaves the clip, Discard drops it without uploading', async () => {
  const { context, page } = await open({ clips: [strand], status: 500 });
  await toFight(page);
  await page.click('[data-a="clipdrop:1794334226134-a"]');
  await page.waitForSelector('.bs.cf [data-a="clipdropgo:1794334226134-a"]');
  assert.equal((await kept(page)).length, 1, 'one tap deletes nothing');
  await page.click('.bs.cf .ghost');
  await page.waitForFunction(() => !document.querySelector('.bs.cf'));
  assert.equal((await kept(page)).length, 1, 'Keep leaves it');
  await page.click('[data-a="clipdrop:1794334226134-a"]');
  await page.waitForTimeout(400); // the sheet ignores taps for its first 350ms
  await page.click('[data-a="clipdropgo:1794334226134-a"]');
  await page.waitForFunction(() => !document.querySelector('.vclip') && !document.querySelector('.bs.cf'));
  // The row goes on the tap; the clip goes once its number is recorded as cancelled.
  for (let i = 0; i < 100 && (await kept(page)).length; i++) await page.waitForTimeout(50);
  assert.deepEqual(await kept(page), []);
  await context.close();
});

test('two stranded clips: each row is labelled and Retry spins only the tapped row', async () => {
  const two = { ...strand, id: '1794334326134-b', dur: 42 };
  const { context, page } = await open({ clips: [strand, two], status: 500 });
  await toFight(page);
  await page.waitForSelector('.vclip [data-a="clipretry:1794334326134-b"]');
  const labels = await page.$$eval('.vclip .cm', (els) => els.map((e) => e.textContent));
  assert.equal(labels.length, 2);
  assert.notEqual(labels[0], labels[1]);
  assert.match(labels[1], /^0:42\s\u00b7\s\w{3}\s\d+\s\w{3}\s\u00b7\s\d+:\d\d\s?(am|pm)$/); // another day, so the day shows
  delay = 800;
  await page.click('[data-a="clipretry:1794334326134-b"]');
  await page.waitForSelector('.vclip .save.busy .spin');
  assert.equal(await page.$$eval('.vclip .spin', (e) => e.length), 1);
  assert.ok(await page.$('[data-a="clipretry:1794334326134-b"].busy'), 'the tapped row spins');
  assert.ok(await page.$('[data-a="clipretry:1794334226134-a"]:not(.busy)'), 'the other row does not');
  await context.close();
});

test('a clip whose recovery upload failed at boot stays kept and shows Retry', async () => {
  const { context, page } = await open({ clips: [strand], status: 500 });
  await toFight(page);
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  assert.equal((await kept(page)).length, 1);
  await context.close();
});

for (const how of ['foreground', 'online']) {
  test('a stranded clip is recovered when the app comes back (' + how + ')', async () => {
    const { context, page } = await open({ clips: [strand], status: 500 });
    await toFight(page);
    await page.waitForSelector('.vclip [data-a^="clipretry"]');
    status = 200; said = 'recovered words';
    await page.evaluate((h) => { if (h === 'online') window.dispatchEvent(new Event('online')); else window.cycleNative.foreground(); }, how);
    await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value === 'recovered words');
    await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
    await context.close();
  });
}

test('a /transcribe that never answers times out: the spinner stops and the fight shows Retry for the kept clip', async () => {
  const { context, page } = await open();
  await openFight(page);
  hang = true;
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.vclip [data-a^="clipretry"]', { timeout: 8000 });
  assert.equal(await page.locator('.mic.busy').count(), 0, 'the mic spinner stopped');
  assert.equal((await kept(page)).length, 1, 'the clip is still kept');
  hang = false; said = 'at dinner';
  await page.click('[data-a^="clipretry"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => JSON.stringify(o).includes('We argued at dinner')));
  assert.equal(await outbox(page), 1, 'saved once');
  assert.equal(await page.inputValue('[data-d="more"]'), '', 'and the box is empty');
  await context.close();
});

test('a clip whose upload failed is retried by itself (no tap) and its words land in the field', async () => {
  const { context, page } = await open({ clips: [strand], status: 500, clipRetryMs: 300 });
  await toFight(page);
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  status = 200; said = 'retried alone';
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value === 'retried alone', null, { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector('.vclip'));
  assert.deepEqual(await kept(page), []);
  await context.close();
});

test('a clip the box heard no words in is not retried by the timer, and stays kept with Retry / Discard', async () => {
  const { context, page } = await open({ clips: [strand], clipRetryMs: 200 });
  await toFight(page);
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  await page.waitForFunction(() => document.querySelector('.vclip'));
  while (!uploads) await new Promise((r) => setTimeout(r, 50)); // the card is drawn before the upload goes out
  const n = uploads;
  await page.waitForTimeout(1500);
  assert.equal(uploads, n, 'no timer-driven upload of a 422 clip');
  assert.equal((await kept(page)).length, 1);
  assert.ok(await page.$('.vclip [data-a^="clipretry"]') && await page.$('.vclip [data-a^="clipdrop"]'));
  await context.close();
});

test('2026-12-27: an old clip retrying on the timer never takes the recording in progress', async () => {
  const { context, page } = await open({ shell: 4, clips: [strand], status: 502, clipRetryMs: 100 });
  await page.evaluate(() => localStorage.setItem('mock:live', '1'));
  await openFight(page);
  await page.click('[data-a="mic:more"]');
  await page.waitForFunction(() => window.__bridge.includes('speech.start'));
  const from = uploads;
  while (uploads < from + 2) await new Promise((r) => setTimeout(r, 50)); // two more retries of the old clip run while he speaks
  assert.deepEqual(await disk(page), ['live'], 'the live file is still there');
  assert.deepEqual((await kept(page)).map((c) => c.id), [strand.id], 'and was not imported');
  status = 200; said = 'the whole message';
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => JSON.stringify(o).includes('the whole message')));
  await context.close();
});

test('two changes to the saved clips at once both hold: neither writes back a stale list', async () => {
  const { context, page } = await open({ shell: 4, clips: ['a', 'b', 'c'].map((id) => ({ ...strand, id })), status: 502 });
  await page.evaluate(() => Promise.all([CycleStore.clipDiscard('a'), CycleStore.clipDiscard('b')]));
  assert.deepEqual((await kept(page)).map((c) => c.id), ['c']);
  await context.close();
});

test('a stop that returns no recording says so', async () => {
  const { context, page } = await open({ shell: 4 });
  await page.evaluate(() => localStorage.setItem('mock:live', '1'));
  await openFight(page);
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.mic.rec[data-a="mic:more"]');
  await page.evaluate(() => localStorage.setItem('mock:disk', '[]'));
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => document.body.textContent.includes('Recording lost'));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'cycle-recording-lost.png') });
  await context.close();
});

// ---- the recording screen and shell 6: one flow per way a voice message could be lost ----------------------------------------------
// Every flow ends here: each recording that was ever started still exists on disk, in the kept folder, or as a saved clip.
async function done(context, page) {
  const lost = await page.evaluate(() => {
    const read = (k) => JSON.parse(localStorage.getItem(k) || '[]');
    const have = new Set([...read('mock:disk').map((c) => c.id), ...read('mock:kept').map((c) => c.id), ...read('cycle:voiceclips').map((c) => c.nid)]);
    return { started: read('mock:started').length, lost: read('mock:started').filter((id) => !have.has(id)) };
  });
  assert.ok(lost.started >= 1, 'the flow recorded something');
  assert.deepEqual(lost.lost, [], 'a recording is gone');
  await context.close();
}
const say = (page, text) => page.evaluate((t) => window.cycleNative.speechText(t), text);
const level = (page, db, n = 4) => page.evaluate(([d, k]) => { for (let i = 0; i < k; i++) window.cycleNative.speechLevel(d); }, [db, n]);
const nativeKept = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mock:kept') || '[]'));
async function record(page) {
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('.recv');
}
async function openRecordings(page) {
  await page.click('[data-a="tab:home"]');
  await page.click('[data-a="go:more"]');
  await page.click('[data-a="go:settings"]');
  await page.click('[data-a="go:recordings"]');
}
const moreHas = (page, v) => page.waitForFunction((x) => document.querySelector('[data-d="more"]')?.value === x, v);

test('record: the screen is covered, the whole transcript shows under what was typed, Done spins and sends the words', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  await say(page, 'at dinner');
  assert.equal(await page.textContent('.rvlive'), 'at dinner');
  assert.equal(await page.textContent('.rvtyped'), 'We argued');
  const [box, view] = await Promise.all([page.locator('.recv').boundingBox(), page.locator('.phone').boundingBox()]);
  assert.deepEqual(box, view, 'it covers the whole app');
  delay = 600; said = 'at dinner';
  await page.click('[data-a="recdone"]');
  assert.equal(await page.$('.recv'), null);
  await page.waitForSelector('.mic.busy[data-a="mic:more"] .spin');
  // Done on a note mic submits, as the second mic tap always did
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => o.table === 'fight_notes' && JSON.stringify(o).includes('We argued at dinner')));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:kept') || '[]').some((c) => c.why === 'sent'));
  await done(context, page);
});

test('Done on a note mic submits, Insert only fills the box', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  said = 'at dinner';
  await page.click('[data-a="recins"]');
  await moreHas(page, 'We argued at dinner');
  assert.equal(await outbox(page), 0);
  await record(page);
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => o.table === 'fight_notes'));
  await done(context, page);
});

test('Done tapped before the recorder has started shows a spinner and still gets the words', async () => {
  const { context, page } = await open({ shell: 6, startdelay: 700 });
  await openFight(page);
  await record(page);
  said = 'at dinner';
  await page.click('[data-a="recins"]');
  assert.ok(await page.$('.rvb.main .spin'), 'the tap shows at once');
  await moreHas(page, 'We argued at dinner');
  await done(context, page);
});

test('reload mid-recording: the file is found on the next boot and its words reach the fight', async () => {
  const { context, page: first } = await open({ shell: 6 });
  await openFight(first);
  await record(first);
  said = 'kept through a reload';
  const page = await relaunch(context, first);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:disk')).length === 0);
  await toFight(page);
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value.includes('kept through a reload'));
  await done(context, page);
});

test('reload mid-upload (shell 6): the saved clip is uploaded again', async () => {
  const { context, page: first } = await open({ shell: 6 });
  await openFight(first);
  await record(first);
  delay = 30000; // never answered to this page: a live answer saves the note instead of leaving a clip behind
  const sent = first.waitForRequest(/transcribe/);
  await first.click('[data-a="recdone"]');
  await sent;
  await first.waitForTimeout(200); // the fake server has read `delay` for it, so resetting it below cannot answer this page
  await first.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]').length === 1);
  delay = 0; said = 'at dinner';
  const page = await relaunch(context, first);
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  await toFight(page);
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value.includes('at dinner'));
  await done(context, page);
});

test('navigate away mid-upload (shell 6): the words wait in that fight box', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  delay = 500; said = 'at dinner';
  await page.click('[data-a="recdone"]');
  await page.click('[data-a="tab:progress"]');
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  await toFight(page);
  await moreHas(page, 'We argued at dinner');
  await done(context, page);
});

for (const [name, code] of [['offline', 0], ['5xx', 503]]) {
  test(name + ' then Retry (shell 6): the clip stays with Retry until the words are saved as the note', async () => {
    const { context, page } = await open({ shell: 6 });
    await openFight(page);
    await record(page);
    status = code;
    await page.click('[data-a="recdone"]');
    await page.waitForSelector('.vclip [data-a^="clipretry"]');
    assert.equal((await kept(page)).length, 1);
    status = 200; said = 'at dinner';
    await page.click('[data-a^="clipretry"]');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => JSON.stringify(o).includes('We argued at dinner')));
    assert.equal(await outbox(page), 1, 'saved once');
    await done(context, page);
  });
}

test('an empty transcript (shell 6) keeps the clip with Retry / Discard', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  said = '';
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.vclip [data-a^="clipdrop"]');
  assert.equal((await kept(page)).length, 1);
  await done(context, page);
});

test('Cancel leaves the box alone and uploads nothing; Recordings plays it and Restore puts it in the fight', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  await say(page, 'never mind');
  await page.click('[data-a="reccancel"]');
  assert.equal(await page.$('.recv'), null);
  assert.equal(await more(page), 'We argued');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:kept') || '[]').length === 1);
  assert.equal(uploads, 0);
  await openRecordings(page);
  await page.waitForSelector('.recrow');
  assert.match(await page.textContent('.recrow'), /0:42.*Canceled/);
  // The silent clip that unlocks iOS audio ends before the recording has been read: the recording must still play.
  await page.evaluate(() => { window.__plays = []; HTMLMediaElement.prototype.play = function () { window.__plays.push(this.src); window.__au = this; if (this.src.startsWith('data:audio/wav')) setTimeout(() => this.dispatchEvent(new Event('ended')), 20); return Promise.resolve(); }; });
  await page.click('[data-a^="recplay:"]');
  await page.waitForFunction(() => window.__plays.includes('data:audio/mp4;base64,QVVESU8='), null, { timeout: 5000 });
  assert.equal(await page.getAttribute('[data-a^="recplay:"]', 'aria-label'), 'Stop');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'cycle-recordings.png') });
  await page.evaluate(() => window.__au.dispatchEvent(new Event('ended')));
  assert.equal(await page.getAttribute('[data-a^="recplay:"]', 'aria-label'), 'Play');
  said = 'the restored words';
  await page.click('[data-a^="recrestore:"]');
  await page.click('[data-a="openfight:fp"]');
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value.includes('the restored words'));
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.equal((await nativeKept(page)).length, 1, 'the kept copy stays');
  await done(context, page);
});

test('Discard a saved clip, then Restore it from Recordings: it comes back with Retry and uploads once the box is up', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  status = 500;
  await page.click('[data-a="recdone"]');
  await page.click('[data-a^="clipdrop:"]');
  await page.waitForTimeout(400); // the sheet ignores taps for its first 350ms
  await page.click('[data-a^="clipdropgo:"]');
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.equal((await nativeKept(page)).length, 1);
  await openRecordings(page);
  await page.click('[data-a^="recrestore:"]');
  await page.click('[data-a="openfight:fp"]');
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  status = 200; said = 'back again';
  await page.click('[data-a^="clipretry"]');
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value.includes('back again'));
  await done(context, page);
});

test('coming back online between the words reaching the box and the clip being cleared adds the words once', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  said = 'at dinner';
  await page.evaluate(() => {
    const real = CycleStore.persistNow;
    CycleStore.persistNow = async function () { // the save is slow and the phone reconnects during it
      window.dispatchEvent(new Event('online'));
      await new Promise((r) => setTimeout(r, 500));
      return real.apply(this, arguments);
    };
  });
  await page.click('[data-a="recins"]');
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  await page.waitForTimeout(300);
  assert.equal(uploads, 1, 'uploaded once');
  assert.equal(await more(page), 'We argued at dinner');
  await context.close();
});

test('an old clip retrying while a new recording is live (shell 6) leaves the live one alone', async () => {
  const { context, page } = await open({ shell: 6, clips: [strand], status: 502, clipRetryMs: 100 });
  await openFight(page);
  await record(page);
  const from = uploads;
  while (uploads < from + 2) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await disk(page)).length, 1, 'the live file is still there');
  assert.equal((await kept(page)).length, 1, 'and was not imported');
  status = 200; said = 'the whole message';
  await page.click('[data-a="recins"]');
  await page.waitForFunction(() => document.querySelector('[data-d="more"]')?.value.includes('the whole message'));
  await done(context, page);
});

test('a long transcript fills the screen with many lines, newest in view; scrolled up, it stays where he is', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  const words = (n) => Array.from({ length: n }, (_, i) => 'Sentence number ' + (i + 1) + ' of what he said.').join(' ');
  await say(page, words(60));
  // Found and read in one step: $eval can be handed an element a repaint has just replaced, which measures 0.
  const view = () => page.evaluate(() => { const e = document.querySelector('.rvbody'); return { h: e.clientHeight, over: e.scrollHeight - e.clientHeight, gap: e.scrollHeight - e.scrollTop - e.clientHeight, top: e.scrollTop }; });
  const scrollTo = (y) => page.evaluate((y) => { document.querySelector('.rvbody').scrollTop = y; }, y);
  let v = await view();
  assert.ok(v.h > 500, 'many lines are visible: ' + v.h);
  assert.ok(v.over > 0 && v.gap < 2, 'newest words in view: ' + JSON.stringify(v));
  await page.evaluate(() => window.cycleNative.foreground()); // a repaint of the whole app
  v = await view();
  assert.ok(v.h > 500 && v.gap < 2, 'still pinned after a repaint: ' + JSON.stringify(v));
  await scrollTo(40);
  await say(page, words(64));
  await page.evaluate(() => window.cycleNative.foreground());
  await page.waitForTimeout(400);
  assert.equal((await view()).top, 40, 'reading back is not interrupted');
  await scrollTo(1e6);
  await say(page, words(70));
  assert.ok((await view()).gap < 2, 'back at the end, it follows the newest words again');
  await page.click('[data-a="reccancel"]');
  await done(context, page);
});

test('the meter follows the mic: bars move on sound and sit flat on silence, "No sound" after 3 s and gone when sound returns', async () => {
  const { context, page } = await open({ shell: 6 });
  await openFight(page);
  await record(page);
  const bars = () => page.$$eval('.recv .lvl i', (els) => els.map((e) => parseInt(e.style.height, 10)).reduce((a, b) => a + b, 0));
  const nosound = () => page.isVisible('.recv .nosound');
  await level(page, -12, 32);
  const loud = await bars();
  assert.equal(await nosound(), false);
  await level(page, -160, 32);
  const silent = await bars();
  assert.ok(loud > silent * 3, `loud ${loud} silent ${silent}`);
  assert.equal(await nosound(), false, 'not at once');
  // The shell goes on polling through silence, so the words must show while silent levels are still arriving.
  await page.evaluate(() => { window.__quiet = setInterval(() => window.cycleNative.speechLevel(-160), 100); });
  await page.waitForSelector('.recv .nosound', { state: 'visible', timeout: 5000 });
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'cycle-nosound.png') });
  await page.evaluate(() => clearInterval(window.__quiet));
  await level(page, -12, 1);
  assert.equal(await nosound(), false);
  await page.click('[data-a="reccancel"]');
  await done(context, page);
});

test('shell 5 sends no level: no meter, no "No sound", no Recordings, and it still records', async () => {
  const { context, page } = await open({ shell: 5 });
  await openFight(page);
  await record(page);
  await page.waitForTimeout(3600);
  assert.equal(await page.isVisible('.recv .lvl'), false);
  assert.equal(await page.isVisible('.recv .nosound'), false);
  said = 'at dinner';
  await page.click('[data-a="recins"]');
  await moreHas(page, 'We argued at dinner');
  await page.click('[data-a="tab:home"]');
  await page.click('[data-a="go:more"]');
  await page.click('[data-a="go:settings"]');
  await page.waitForSelector('[data-a="export"]');
  assert.equal(await page.$('[data-a="go:recordings"]'), null);
  await context.close();
});

// ---- something else opens while he is talking (a push, a shake, back): the recording ends and its words wait where it began ------------
for (const shell of [5, 6]) for (const [how, go, away] of [
  ['another screen', () => window.cycleNative.route('today'), '[data-a="go:more"]'],
  ['another fight, which has the same note box', () => window.cycleNative.route('fight/fq'), '[data-a="mic:more"]'],
]) test(`shell ${shell}: a push opens ${how} mid-recording: the clip is transcribed into the first fight's box`, async () => {
  const { context, page } = await open({ shell });
  await openFight(page);
  await record(page);
  said = 'and then she left';
  await page.evaluate(go);
  await page.waitForSelector(away);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:priv.u-me')).drafts?.['fightdetail:fp']?.d?.more === 'We argued and then she left');
  await page.waitForFunction(() => localStorage.getItem('cycle:voiceclips') === '[]');
  assert.equal(await page.$('.recv'), null, 'the recording screen is gone');
  assert.equal(uploads, 1);
  assert.equal(await page.evaluate(() => window.__bridge.includes('speech.cancel')), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cycle:priv.u-me')).drafts?.['fightdetail:fq']?.d?.more || ''), '', 'nothing in the other fight');
  await toFight(page);
  await moreHas(page, 'We argued and then she left');
  await context.close();
});

test('shell 5, offline: a push mid-recording keeps the clip with Retry in the fight it began on', async () => {
  const { context, page } = await open({ shell: 5, status: 500 });
  await openFight(page);
  await record(page);
  await page.evaluate(() => window.cycleNative.route('today'));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]')[0]?.key === 'fightdetail:fp');
  await toFight(page);
  await page.waitForSelector('.vclip [data-a^="clipretry"]');
  await context.close();
});

test('Restore twice adds the recording once', async () => {
  const { context, page } = await open({ shell: 6, status: 500 });
  await openFight(page);
  await record(page);
  await page.click('[data-a="reccancel"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock:kept') || '[]').length === 1);
  const n = await page.evaluate(async () => {
    const rec = { ...JSON.parse(localStorage.getItem('mock:kept'))[0], seconds: 42 }, to = { field: 'more', key: 'fightdetail:fp' };
    await Promise.all([CycleStore.clipRestore(rec, to), CycleStore.clipRestore(rec, to)]);
    return JSON.parse(localStorage.getItem('cycle:voiceclips')).length;
  });
  assert.equal(n, 1);
  await context.close();
});

test('shell 4: an orphan is acked (which deletes it there) only after it is saved in kv', async () => {
  const { context, page } = await open({ shell: 4, disk: [{ id: 'd1', audio: 'QVVESU8=', mime: 'audio/mp4' }], setdelay: 300 });
  await page.waitForFunction(() => (localStorage.getItem('mock:log') || '').includes('ack'));
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('mock:log')))[0], 'kvset');
  await context.close();
});

test('Talk with no words heard: the recording is saved on the phone before the shell is told it may let go', async () => {
  for (const shell of [5, 6]) {
    const { context, page } = await open({ shell });
    await page.waitForSelector('[data-a="tab:progress"]');
    const r = await page.evaluate(async () => {
      await CycleStore.native.speechStart();
      const text = await CycleStore.transcribe({ field: 'more', key: 'fightdetail:fp', quiet: true });
      return { text, kept: JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]').length, acks: window.__bridge.filter((c) => c === 'speech.ack').length };
    });
    assert.deepEqual(r, { text: '', kept: 1, acks: 1 }, 'shell ' + shell);
    await context.close();
  }
});
