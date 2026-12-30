// Never lose a recording or a private entry: each test drives the real page in WebKit against a fake box that follows the
// durability contract and really stores what it receives, then asserts that what was made equals what is stored.
// WebKit paths default to this box's build (the same ones ~/.claude/bin/cycle-webkit.sh sets), so the plain command runs it.
// CYCLE_WEB points the run at another copy of the page (used to see these fail on the old one).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const WEB = process.env.CYCLE_WEB || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const HOME = os.homedir();
const PW = process.env.GL_WEBKIT_PW || HOME + '/.npm/_npx/b4d0e755c13a17e0/node_modules/playwright-core/index.mjs';
const EXEC = process.env.GL_WEBKIT_EXEC || HOME + '/.cache/ms-playwright/webkit_ubuntu20.04_x64_special-2092/pw_run.sh';

let browser;
before(async () => {
  const icd = '/tmp/glvnd/50_mesa.json';
  fs.mkdirSync(path.dirname(icd), { recursive: true });
  fs.writeFileSync(icd, '{"file_format_version":"1.0.0","ICD":{"library_path":"libEGL_mesa.so.0"}}\n');
  Object.assign(process.env, { PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: '1', LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe', LIBGL_DRIVERS_PATH: '/usr/lib/x86_64-linux-gnu/dri', __EGL_VENDOR_LIBRARY_FILENAMES: icd });
  delete process.env.EGL_PLATFORM; delete process.env.WEBKIT_DISABLE_COMPOSITING_MODE;
  const pw = await import(PW);
  browser = await pw.webkit.launch({ headless: true, executablePath: EXEC });
});
after(() => browser && browser.close());

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' };
const json = (route, status, body) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });

// ---- fake box -----------------------------------------------------------------------------------------------------------
// mode (for /transcribe): ok | noheld | lost (stored, reply never arrives) | hang | offline | html | 415 | 422 | 429 | 500 |
// down (nothing reaches the server). old: the server from before this contract.
function fakeBox(opts = {}) {
  const box = { mode: 'ok', old: false, owner: true, clips: new Map(), records: [], checkins: [], posts: [], puts: [], backup: null, checkinReply: null, talkReply: 'Go on', talkGate: null, ...opts };
  box.transcribe = async (route) => {
    const req = route.request(), q = new URL(req.url()).searchParams, clip = q.get('clip'), body = req.postDataBuffer();
    const audio = body && body.length ? body.toString() : '';
    if (box.gate) await box.gate;
    box.posts.push({ clip, seq: +q.get('seq'), install: q.get('install'), build: q.get('build'), at: q.get('at'), bytes: audio.length });
    const mode = box.mode;
    if (mode === '401') return json(route, 401, { error: 'unauthorized' });
    if (mode === 'down' || mode === 'offline') return route.abort('internetdisconnected');
    if (mode === 'hang') return;
    if (mode === 'html') return route.fulfill({ status: 200, headers: CORS, contentType: 'text/html', body: '<html>Sign in to Wi-Fi</html>' });
    if (mode === '500') return json(route, 500, { error: 'boom' });
    if (box.old) return audio ? json(route, 200, { text: 'said ' + audio }) : json(route, 400, { error: 'empty' });
    if (!audio && !box.clips.has(clip)) return json(route, 409, { error: 'not held', held: [] });
    if (audio) box.clips.set(clip, { seq: +q.get('seq'), install: q.get('install'), audio });
    const text = 'said ' + box.clips.get(clip).audio;
    if (mode === 'lost') return route.abort('internetdisconnected');
    if (mode === 'noheld') return json(route, 200, { text });
    if (mode === '415' || mode === '422' || mode === '429') return json(route, +mode, { error: 'no', held: [clip] });
    if (mode === 'empty') return json(route, 200, { text: '', held: [clip] });
    return json(route, 200, { text, held: [clip] });
  };
  box.handle = async (route) => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (p === '/transcribe') return box.transcribe(route);
    if (box.mode === 'down') return route.abort('internetdisconnected');
    if (p === '/talk') { box.talks = (box.talks || 0) + 1; if (box.talkGate) await box.talkGate; return json(route, 200, { reply: box.talkReply, draft: null }); }
    if (p === '/backup') {
      if (!box.owner) return json(route, 403, {});
      if (req.method() === 'PUT') { box.puts.push(JSON.parse(req.postData())); box.backup = JSON.parse(req.postData()); return json(route, 200, {}); }
      return box.backup ? json(route, 200, box.backup) : json(route, 404, {});
    }
    if (box.old) return json(route, 404, {});
    if (p === '/durable/checkin') {
      const b = JSON.parse(req.postData());
      box.checkins.push(b);
      return json(route, 200, box.checkinReply ? box.checkinReply(b) : { install: b.install, held: box.clips.size, missing: [], missingCount: 0, notHeld: [], priv: { missing: [], missingCount: 0 } });
    }
    if (p === '/priv/records') {
      if (!box.owner) return json(route, 403, {});
      if (box.privStatus) return json(route, box.privStatus, {});
      if (req.method() === 'GET') { const since = +(url.searchParams.get('since') || 0); return json(route, 200, { records: box.records.slice(since), cursor: box.records.length }); }
      const b = JSON.parse(req.postData());
      for (const r of b.records) if (!box.records.some((x) => x.id === r.id)) box.records.push(r);
      return json(route, 200, { held: b.records.map((r) => r.id), problems: [], install: { highestSeq: b.highestSeq, missing: [], missingCount: 0 } });
    }
    return json(route, 404, {});
  };
  return box;
}
// What the server's records say a path holds: greatest (at, seq) wins.
function winner(box, p) {
  return box.records.filter((r) => r.path === p).sort((a, b) => a.at - b.at || a.seq - b.seq).pop();
}

// ---- page + fake shell ---------------------------------------------------------------------------------------------------
const PRIV = { fights: [], affirmations: [], prefs: {} };
function shared() {
  return {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z' },
    members: [{ couple_id: 'c1', user_id: 'u-me', name: 'Alex' }, { couple_id: 'c1', user_id: 'u-her', name: 'Sam' }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: { fp: { id: 'fp', couple_id: 'c1', logged_by: 'u-me', at: '2026-11-01T12:00:00Z', repaired_at: null, hit_self: null, hit_related: null } }, fight_notes: {} },
    cursors: {}, outbox: [],
  };
}
async function setup(t, { box = fakeBox(), shell = 6, priv = PRIV, cfg = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  context.setDefaultTimeout(10000); // a missing control fails fast
  t.after(() => context.close());
  await context.route('https://app.test/**', (route) => {
    let p = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (p === 'config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.CYCLE_CONFIG=' + JSON.stringify({ supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', transcribeTimeoutMs: 1500, clipRetryMs: 600000, countAfterMs: 100, journalMs: 50, ...cfg }) });
    if (p === 'version.json') return route.fulfill({ contentType: 'application/json', body: '{"version":123}' });
    const f = path.join(WEB, p);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(f);
    if (p === 'cycle.css') body = body + '\n#fx{display:none}';
    return route.fulfill({ contentType: { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[path.extname(f)] || 'application/octet-stream', body });
  });
  // Supabase is away except for password sign-in, which is how a test changes account.
  await context.route('https://x.test/**', (route) => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...CORS, 'access-control-allow-headers': '*' } });
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const id = JSON.parse(req.postData()).email.split('@')[0];
      return json(route, 200, { access_token: 't-' + id, refresh_token: 'r', expires_in: 100000000, user: { id } });
    }
    return route.abort('internetdisconnected');
  });
  await context.route('https://box.test/**', (route) => box.handle(route));
  await context.addInitScript(({ shell, shared, priv }) => {
    const get = (k) => localStorage.getItem(k);
    if (!get('mock:seeded')) {
      localStorage.setItem('mock:seeded', '1');
      localStorage.setItem('cycle:session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: 'u-me' } }));
      localStorage.setItem('cycle:shared.u-me', JSON.stringify(shared));
      localStorage.setItem('cycle:priv.u-me', JSON.stringify(priv));
      localStorage.setItem('cycle:shared.u-her', JSON.stringify(shared)); // the other account has used this phone too
    }
    // The shell's own disk, in localStorage so it survives a relaunch.
    const disk = () => JSON.parse(get('mock:native') || '{"highestSeq":0,"made":[],"clips":[],"calls":[]}');
    const save = (d) => localStorage.setItem('mock:native', JSON.stringify(d));
    let live = null;
    window.__kvFail = null;
    // Playwright's WebKit hands a route no bytes for a Blob body; the same bytes as a buffer it does. Wrapped here, not in the page.
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => realFetch(url, opts && opts.body instanceof Blob ? { ...opts, body: await opts.body.arrayBuffer() } : opts);
    window.speechSynthesis && Object.defineProperty(window, 'speechSynthesis', { value: { speak() {}, cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'x', voiceURI: 'x', localService: true }], addEventListener() {}, removeEventListener() {} }, configurable: true });
    window.webkit = { messageHandlers: { cycle: { postMessage({ id, cmd, args }) {
      const reply = (r) => setTimeout(() => window.__cycleReply(id, r, null), 0);
      const fail = (m) => setTimeout(() => window.__cycleReply(id, null, m), 0);
      const d = disk();
      const file = (c) => ({ id: c.id, seq: c.seq, audio: btoa(c.audio), mime: 'audio/aac' });
      const orphan = (c) => ({ id: c.id, audio: btoa(c.audio), mime: 'audio/aac' }); // shell 7's orphan list has no number
      const set = (cid, state) => { const c = d.clips.find((x) => x.id === cid); if (c) { c.state = state; save(d); } };
      if (cmd !== 'store.get' && cmd !== 'store.set' && cmd !== 'store.keys') { d.calls.push(cmd); save(d); }
      switch (cmd) {
        case 'store.get': return reply(get('cycle:' + args.key));
        case 'store.set':
          if (window.__kvFail && args.key.startsWith(window.__kvFail)) return fail('disk full');
          localStorage.setItem('cycle:' + args.key, args.value); return reply(null);
        case 'store.keys': return reply([]);
        case 'app.info': return reply({ shell, native: 77 });
        case 'notify.status': return reply('granted');
        case 'lock.get': return reply(false);
        case 'speech.start': {
          const n = d.made.length + 1, c = { id: 'take-' + n, audio: 'audio-' + n, state: 'waiting', seq: ++d.highestSeq };
          d.made.push(c.audio); d.clips.push(c); save(d); live = c.id;
          return reply(shell >= 7 ? { id: c.id, seq: c.seq, install: 'nat-1' } : null);
        }
        case 'speech.stop': { const c = d.clips.find((x) => x.id === (d.stopReturns || live)); live = null; return reply(c ? file(c) : null); }
        case 'speech.cancel': { if (live) set(live, 'cancelled'); live = null; return reply(null); }
        case 'speech.ack': {
          if (window.__ackFail) return fail('could not ack');
          const c = d.clips.find((x) => x.id === args.id);
          if (c) { c.acked = true; c.wordsOnDiskAtAck = (get('cycle:priv.u-me') || '').includes('said ' + c.audio); if (c.state === 'waiting') c.state = 'kept'; save(d); }
          return reply(null);
        }
        case 'speech.receipt': set(args.id, 'receipted'); return reply(null);
        case 'speech.orphans': {
          const left = d.clips.filter((c) => !c.acked && c.state !== 'cancelled' && !c.gone && c.id !== live);
          if (args && args.list) return reply(left.map((c) => ({ id: c.id, seq: c.seq, install: 'nat-1', at: 1700000000000 + c.seq, bytes: c.audio.length, mime: 'audio/aac' })));
          d.wholeList = true; save(d); return reply(left.map(orphan));
        }
        case 'speech.orphanRead': return d.failRead === args.id ? fail('unreadable') : reply(orphan(d.clips.find((c) => c.id === args.id)));
        case 'speech.ledger': return reply({ install: 'nat-1', highestSeq: d.highestSeq, cancelled: d.clips.filter((c) => c.state === 'cancelled').map((c) => c.seq), missing: d.missing || [], clips: d.clips.map((c) => ({ id: c.id, seq: c.seq, state: c.state })) });
        case 'speech.kept': return reply([]);
        case 'speech.keptRead': return reply(file(d.clips.find((c) => c.id === args.id)));
        default: return reply(null);
      }
    } } } };
  }, { shell, shared: shared(), priv });
  const errors = [];
  const open = async () => {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('https://app.test/');
    await page.waitForSelector('[data-a="tab:progress"], [data-d="email"]');
    return page;
  };
  const relaunch = async (old) => { await old.close(); return open(); };
  return { context, box, open, relaunch, errors, page: await open() };
}

// ---- helpers -----------------------------------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(50); }
}
const ls = (page, k) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), k);
const clips = async (page) => (await ls(page, 'cycle:voiceclips')) || [];
const made = async (page) => ((await ls(page, 'mock:native')) || { made: [] }).made;
const stored = (box) => [...box.clips.values()].map((c) => c.audio).sort();
const box$ = (page) => page.inputValue('[data-d="more"]');
const times = (hay, needle) => hay.split(needle).length - 1;
async function openFight(page) {
  await page.evaluate(() => window.cycleNative.route('fight/fp'));
  await page.waitForSelector('[data-a="mic:more"][data-go="notesave"]');
}
async function startRec(page) {
  await page.click('[data-a="mic:more"]');
  await page.waitForSelector('[data-a="recins"]');
  await until(async () => (await made(page)).length, 'recorder started');
}
async function recordInsert(page) { await startRec(page); await page.click('[data-a="recins"]'); }
// Every recording made is on the server, and nothing is left waiting on the phone.
async function allStored(page, box, n) {
  await until(async () => stored(box).length === n && (await clips(page)).length === 0, `all ${n} stored and freed: stored=${JSON.stringify(stored(box))} waiting=${(await clips(page)).length}`);
  assert.deepEqual(stored(box), (await made(page)).slice().sort());
}
const foreground = (page) => page.evaluate(() => window.cycleNative.foreground());

// ---- recordings ------------------------------------------------------------------------------------------------------
test('every upload carries the contract query and frees the clip on a receipt', async (t) => {
  const { page, box } = await setup(t);
  await openFight(page);
  await recordInsert(page);
  await allStored(page, box, 1);
  const p = box.posts[0];
  assert.match(p.clip, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(p.seq, 1); assert.ok(p.install); assert.equal(p.build, '77'); assert.ok(+p.at > 0);
  assert.equal(await box$(page), 'said audio-1');
  const kept = await ls(page, 'cycle:voicekept');
  assert.equal(kept.length, 1, 'shells 3-6 keep the receipted clip 30 days');
});

for (const [name, mode] of [['stop before upload', 'offline'], ['mid-upload', 'hang']]) {
  test(`reload after ${name}`, async (t) => {
    const s = await setup(t, { box: fakeBox({ mode }) });
    await openFight(s.page);
    await recordInsert(s.page);
    await until(() => s.box.posts.length, 'upload tried');
    s.box.mode = 'ok';
    const page = await s.relaunch(s.page);
    await openFight(page);
    await allStored(page, s.box, 1);
    await until(async () => (await box$(page)).includes('said audio-1'), 'words in the box');
    assert.equal(times(await box$(page), 'said audio-1'), 1);
  });
}

test('server stored it but the reply was lost: asked again with an empty body, stored once, words once', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'lost' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  assert.equal((await clips(s.page)).length, 1);
  s.box.mode = 'ok';
  await s.page.click('[data-a^="clipretry:"]');
  await allStored(s.page, s.box, 1);
  assert.equal(times(await box$(s.page), 'said audio-1'), 1);
});

test('Retry on a clip the server holds sends no audio until it answers 409', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '429' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  s.box.mode = 'ok'; s.box.posts.length = 0;
  await s.page.click('[data-a^="clipretry:"]');
  await allStored(s.page, s.box, 1);
  assert.equal(s.box.posts[0].bytes, 0);
  s.box.clips.clear(); s.box.mode = '429';
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  s.box.clips.clear(); s.box.mode = 'ok'; s.box.posts.length = 0;
  await s.page.click('[data-a^="clipretry:"]');
  await until(() => s.box.clips.size === 1, 'audio sent after 409');
  assert.equal(s.box.posts[0].bytes, 0); assert.ok(s.box.posts[1].bytes > 0);
});

for (const mode of ['offline', 'hang', '500', '415', '422', '429', 'html', 'noheld', 'empty']) {
  test(`upload ${mode}: the clip stays with Retry and Discard, then Retry stores it once`, async (t) => {
    const s = await setup(t, { box: fakeBox({ mode }) });
    await openFight(s.page);
    await recordInsert(s.page);
    await until(() => s.box.posts.length, 'upload tried');
    await until(async () => (await s.page.locator('.nbk').count()) || (await s.page.locator('[data-a^="clipretry:"]').count()), 'something visible');
    await sleep(mode === 'hang' ? 1800 : 300);
    assert.equal((await clips(s.page)).length, 1, 'kept');
    if (mode === 'noheld') {
      // The words are in the box; the clip waits on the Not sent screen for its receipt.
      await s.page.evaluate(() => document.querySelector('[data-a="deadletters"]').click());
    }
    await s.page.waitForSelector('[data-a^="clipretry:"]');
    assert.equal(await s.page.locator('[data-a^="clipdrop:"]').count(), 1);
    s.box.mode = 'ok';
    await s.page.click('[data-a^="clipretry:"]');
    await allStored(s.page, s.box, 1);
    if (mode === 'noheld') { await s.page.evaluate(() => window.cycleNative.route('fight/fp')); await s.page.waitForSelector('[data-d="more"]'); }
    assert.equal(times(await box$(s.page), 'said audio-1'), 1, 'words inserted once');
  });
}

test('kv write failure says Not saved and the server still gets the audio', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await startRec(s.page);
  await s.page.evaluate(() => { window.__kvFail = 'voiceclips'; });
  await s.page.click('[data-a="recins"]');
  await until(() => s.box.clips.size === 1, 'uploaded anyway');
  await until(async () => (await s.page.locator('.errbar').allTextContents()).join().includes('Not saved'), 'Not saved shown');
});

test('old-shell counter survives reloads', async (t) => {
  const s = await setup(t, { shell: 3 });
  await openFight(s.page);
  await recordInsert(s.page);
  await allStored(s.page, s.box, 1);
  const page = await s.relaunch(s.page);
  await openFight(page);
  await recordInsert(page);
  await allStored(page, s.box, 2);
  assert.deepEqual([...s.box.clips.values()].map((c) => c.seq), [1, 2]);
  assert.equal(new Set([...s.box.clips.values()].map((c) => c.install)).size, 1);
});

test('shell 7: reload during a recording files the orphan in the draft it began in', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await startRec(s.page);
  const page = await s.relaunch(s.page);
  await openFight(page);
  await allStored(page, s.box, 1);
  assert.equal([...s.box.clips.values()][0].seq, 1);
  await until(async () => (await box$(page)).includes('said audio-1'), 'words in the origin draft');
  const d = await ls(page, 'mock:native');
  assert.equal(d.clips[0].state, 'receipted');
});

test('shell 7: ack after the words are saved, receipt only after held', async (t) => {
  const s = await setup(t, { shell: 7, box: fakeBox({ mode: 'noheld' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await ls(s.page, 'mock:native')).clips[0].state === 'kept', 'acked');
  assert.equal((await ls(s.page, 'mock:native')).calls.includes('speech.receipt'), false);
  s.box.mode = 'ok';
  await foreground(s.page);
  await until(async () => (await ls(s.page, 'mock:native')).clips[0].state === 'receipted', 'receipted on a later upload');
  assert.equal(times(await box$(s.page), 'said audio-1'), 1);
});

test('talkSpeak during a recording keeps it', async (t) => {
  let release;
  const s = await setup(t, { box: fakeBox({ talkGate: new Promise((r) => { release = r; }) }) });
  await openFight(s.page);
  await s.page.click('[data-a="talk:more"]');
  await until(async () => (await made(s.page)).length === 1, 'listening');
  await s.page.evaluate(() => window.cycleNative.speechSilence());
  await until(() => s.box.clips.size === 1, 'first turn stored');
  await sleep(200);
  await s.page.evaluate(() => { const b = document.createElement('span'); b.setAttribute('data-a', 'mic:more'); document.querySelector('.phone').appendChild(b); b.click(); });
  await until(async () => (await made(s.page)).length === 2, 'second recording running');
  release();
  await allStored(s.page, s.box, 2);
  assert.equal((await ls(s.page, 'mock:native')).calls.includes('speech.cancel'), false);
});

for (const [name, leave] of [['a notification', (page) => page.evaluate(() => window.cycleNative.route('held/none'))], ['navigation', (page) => page.evaluate(() => window.history.back())]]) {
  test(`${name} during a recording keeps it and files the words where it began`, async (t) => {
    const s = await setup(t);
    await openFight(s.page);
    await startRec(s.page);
    await leave(s.page);
    await allStored(s.page, s.box, 1);
    assert.equal((await ls(s.page, 'mock:native')).calls.includes('speech.cancel'), false);
    await openFight(s.page);
    await until(async () => (await box$(s.page)).includes('said audio-1'), 'words in the origin draft');
  });
}

test('a recorder error keeps the recording', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await startRec(s.page);
  await s.page.evaluate(() => window.cycleNative.speechError('Mic busy'));
  await allStored(s.page, s.box, 1);
  assert.equal((await ls(s.page, 'mock:native')).calls.includes('speech.cancel'), false);
});

test('Discard is the only thing that drops one: not uploaded again, its number reported cancelled', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipdrop:"]');
  await s.page.click('[data-a^="clipdrop:"]');
  await s.page.click('[data-a^="clipdropgo:"]');
  await until(async () => (await clips(s.page)).length === 0, 'discarded');
  s.box.mode = 'ok'; s.box.posts.length = 0;
  await foreground(s.page);
  await until(() => s.box.checkins.length, 'checked in');
  await sleep(300);
  assert.equal(s.box.posts.length, 0);
  assert.deepEqual(s.box.checkins.at(-1).cancelled, [1]);
});

test('Cancel discards and reports the number', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await startRec(s.page);
  await s.page.click('[data-a="reccancel"]');
  await sleep(300);
  await foreground(s.page);
  await until(() => s.box.checkins.some((c) => c.cancelled.includes(1)), 'cancelled reported');
  assert.equal(s.box.posts.length, 0);
});

test('a clip the server says it does not hold is uploaded again', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await recordInsert(s.page);
  await allStored(s.page, s.box, 1);
  const [clip] = s.box.clips.keys();
  s.box.clips.clear();
  s.box.checkinReply = (b) => ({ install: b.install, held: 0, missing: s.box.clips.size ? [] : [[1, 1]], missingCount: s.box.clips.size ? 0 : 1, notHeld: s.box.clips.size ? [] : [clip], priv: { missing: [], missingCount: 0 } });
  await foreground(s.page);
  await allStored(s.page, s.box, 1);
  assert.equal(times(await box$(s.page), 'said audio-1'), 1);
});

test('check-in is sent on open and foreground with nothing waiting', async (t) => {
  const s = await setup(t);
  await until(() => s.box.checkins.length >= 1, 'on open');
  const c = s.box.checkins[0];
  assert.equal(c.highestSeq, 0); assert.deepEqual(c.waiting, []); assert.equal(c.build.native, 77); assert.equal(c.build.shell, 6); assert.equal(c.build.web, 123);
  const n = s.box.checkins.length;
  await sleep(500); // a foreground while the first one is still being answered joins it
  await foreground(s.page);
  await until(() => s.box.checkins.length > n, 'on foreground');
});

test('numbers the server is missing show in the not backed up line', async (t) => {
  const box = fakeBox();
  box.checkinReply = (b) => ({ install: b.install, held: 0, missing: [[1, 2]], missingCount: 2, notHeld: [], priv: { missing: [], missingCount: 0 } });
  const s = await setup(t, { box });
  await until(async () => (await s.page.locator('.nbk').allTextContents())[0] === '2 not backed up', 'line shown');
  await s.page.click('.nbk');
  await s.page.waitForSelector('h2:text("Not sent")');
});

// ---- entries and private records ----------------------------------------------------------------------------------------
test('a queued write does not wait on a debounce', async (t) => {
  const s = await setup(t);
  // Every timer of 50ms or more is swallowed, as if iOS froze the page right after the tap.
  const n = await s.page.evaluate(async () => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...a) => (ms >= 50 ? 0 : real(fn, ms, ...a));
    CycleStore.insert('items', { id: 'i1', kind: 'ask' });
    for (let i = 0; i < 10; i++) await new Promise((r) => real(r, 5));
    return JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.length;
  });
  assert.equal(n, 1);
});

const upset = (id, text) => ({ id, dump: text, her: '', need: '', log: [], created_at: '2026-03-01T00:00:00Z', updated_at: '2026-03-01T00:00:00Z' });
test('private entries reach the server as records, and changes add more', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'first')], ownupSince: 5 } });
  await until(() => winner(s.box, 'upsets/a'), 'seeded');
  await s.page.evaluate((u) => { CycleStore.S.priv.upsets.push(u); CycleStore.savePriv(); }, upset('b', 'second'));
  await until(() => winner(s.box, 'upsets/b'), 'new entry sent');
  assert.equal(winner(s.box, 'upsets/a').value.dump, 'first');
  assert.equal(winner(s.box, 'ownupSince').value, 5);
  assert.deepEqual(winner(s.box, 'upsets#order').value, ['a', 'b']);
  assert.equal(s.box.records.filter((r) => r.deleted).length, 0);
  assert.equal(s.box.puts.length, 0, 'no whole-document overwrite once records work');
});

test('two runs seed the same ids', async (t) => {
  const box = fakeBox();
  const priv = { ...PRIV, upsets: [upset('a', 'first')] };
  const a = await setup(t, { box, priv });
  await until(() => winner(box, 'upsets/a'), 'seeded');
  const n = box.records.length;
  const b = await setup(t, { box, priv });
  await sleep(800);
  assert.equal(box.records.length, n);
  assert.deepEqual(a.errors.concat(b.errors), []);
});

test('a stale phone merges without losing or overwriting entries', async (t) => {
  const box = fakeBox();
  box.records = [
    { id: 'r1', seq: 1, path: 'upsets/a', value: upset('a', 'newer'), at: Date.now() - 1000 },
    { id: 'r2', seq: 2, path: 'upsets/b', value: upset('b', 'other phone'), at: Date.now() - 1000 },
    { id: 'r3', seq: 3, path: 'upsets#order', value: ['a', 'b'], at: Date.now() - 1000 },
  ];
  const s = await setup(t, { box, priv: { ...PRIV, savedAt: 1000, upsets: [upset('a', 'stale'), upset('c', 'only here')] } });
  const doc = async () => (await ls(s.page, 'cycle:priv.u-me')).upsets;
  await until(async () => (await doc()).length === 3, 'merged');
  assert.deepEqual((await doc()).map((u) => u.dump).sort(), ['newer', 'only here', 'other phone']);
  await until(() => winner(box, 'upsets/c'), 'local-only entry sent');
  assert.equal(winner(box, 'upsets/a').value.dump, 'newer');
});

test('a whole document from an old server is merged, never replaced', async (t) => {
  const box = fakeBox({ old: true, backup: { ...PRIV, savedAt: Date.now() + 100000, upsets: [upset('b', 'from box')] } });
  const s = await setup(t, { box, priv: { ...PRIV, savedAt: 1000, upsets: [upset('a', 'only here')] } });
  const doc = async () => (await ls(s.page, 'cycle:priv.u-me')).upsets;
  await until(async () => (await doc()).some((u) => u.id === 'b'), 'merged');
  assert.deepEqual((await doc()).map((u) => u.id).sort(), ['a', 'b']);
});

test('a blank document after a failed load produces no deletions', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'first')], prefs: { note: 'q' } } });
  await until(() => winner(s.box, 'upsets/a'), 'seeded');
  await s.page.evaluate(() => localStorage.removeItem('cycle:priv.u-me'));
  const page = await s.relaunch(s.page);
  await page.evaluate(() => CycleStore.savePriv());
  await sleep(800);
  assert.equal(s.box.records.filter((r) => r.deleted).length, 0);
  assert.equal(winner(s.box, 'upsets/a').value.dump, 'first');
  assert.equal(winner(s.box, 'prefs/note').value, 'q');
  assert.equal((await ls(page, 'cycle:priv.u-me')).upsets[0].dump, 'first', 'document rebuilt from the journal');
});

test('a deletion by the person makes a deleted record', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'first')] } });
  await until(() => winner(s.box, 'upsets/a'), 'seeded');
  await s.page.evaluate(() => { CycleStore.S.priv.upsets = []; CycleStore.privDelete('upsets/a'); CycleStore.savePriv(); });
  await until(() => winner(s.box, 'upsets/a').deleted, 'deleted record');
});

test('the other account sends nothing private', async (t) => {
  const s = await setup(t, { box: fakeBox({ owner: false }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await s.page.evaluate(() => CycleStore.savePriv());
  await sleep(4000);
  assert.equal(s.box.records.length, 0); assert.equal(s.box.puts.length, 0);
  assert.equal(await s.page.locator('.nbk').count(), 0);
  assert.equal(s.box.checkins.at(-1).priv.highestSeq, 0);
});

test('a server that has the records route never gets a PUT /backup, even while that route is failing', async (t) => {
  const s = await setup(t, { box: fakeBox({ privStatus: 500 }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await s.page.evaluate(() => CycleStore.savePriv());
  await foreground(s.page);
  await sleep(4000);
  assert.equal(s.box.puts.length, 0);
  s.box.privStatus = 0;
  await s.page.evaluate(() => CycleStore.savePriv());
  await until(() => winner(s.box, 'upsets/a'), 'records sent once it answers');
  assert.equal(s.box.puts.length, 0);
});

test('old server: the document is still PUT and the numbered records wait for the new one', async (t) => {
  const s = await setup(t, { box: fakeBox({ old: true }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await s.page.evaluate(() => CycleStore.savePriv());
  await until(() => s.box.puts.some((d) => d.upsets.some((u) => u.id === 'a')), 'whole-document backup', 8000);
  const waiting = async () => (await ls(s.page, 'cycle:privj.u-me')).rec.filter((r) => !r.held);
  assert.ok((await waiting()).some((r) => r.path === 'upsets/a' && r.seq > 0));
  s.box.old = false;
  const puts = s.box.puts.length;
  await s.page.evaluate(() => CycleStore.savePriv());
  await until(async () => winner(s.box, 'upsets/a') && !(await waiting()).length, 'records sent');
  assert.equal(s.box.puts.length, puts);
});

test('old server: everything is kept and there is no error bar', async (t) => {
  const s = await setup(t, { box: fakeBox({ old: true }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-1'), 'words');
  await s.page.evaluate(() => CycleStore.savePriv());
  await foreground(s.page);
  await until(() => s.box.puts.length, 'old whole-document backup still sent', 8000);
  await sleep(500);
  assert.equal((await clips(s.page)).length, 1);
  assert.equal(await s.page.locator('.errbar').count(), 0);
  assert.equal(times(await box$(s.page), 'said audio-1'), 1);
  assert.deepEqual(s.errors, []);
});

// ---- upgrade, sign-in, two accounts -----------------------------------------------------------------------------------
const signOut = (page) => page.evaluate(() => CycleStore.signOut());
async function signIn(page, uid) {
  await page.waitForSelector('[data-d="email"]');
  await page.fill('[data-d="email"]', uid + '@example.test');
  await page.fill('[data-d="password"]', 'pw');
  await page.click('[data-a="signin"]');
  await page.waitForSelector('[data-a="tab:progress"]');
}

test('new page, old server: recordings stay and count, nothing posted twice, all go out once the server is new', async (t) => {
  const s = await setup(t, { box: fakeBox({ old: true }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-1'), 'words');
  await recordInsert(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-2'), 'words');
  await until(async () => (await s.page.locator('.nbk').allTextContents())[0] === '2 not backed up', 'counted');
  const page = await s.relaunch(s.page);
  await foreground(page);
  await sleep(500);
  assert.equal((await clips(page)).length, 2);
  await openFight(page);
  const words = await box$(page);
  assert.equal(times(words, 'said audio-1'), 1); assert.equal(times(words, 'said audio-2'), 1);
  assert.equal((await ls(page, 'cycle:shared.u-me')).outbox.length, 0, 'no note posted by itself');
  s.box.old = false;
  await foreground(page);
  await allStored(page, s.box, 2);
  assert.equal(await box$(page), words);
  await until(async () => (await page.locator('.nbk').count()) === 0, 'count cleared');
});

test('an expired login: nothing is dropped and it goes out after sign-in', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '401' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await signOut(s.page);
  const page = await s.relaunch(s.page);
  assert.equal((await clips(page)).length, 1);
  s.box.mode = 'ok';
  await signIn(page, 'u-me');
  await allStored(page, s.box, 1);
});

test('account switch: nothing goes out under the other account, and everything is there after switching back', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await signOut(s.page);
  let page = await s.relaunch(s.page);
  s.box.mode = 'ok'; s.box.owner = false; s.box.posts.length = 0; s.box.checkins.length = 0;
  await signIn(page, 'u-her');
  await foreground(page);
  await until(() => s.box.checkins.length, 'her check-in');
  await sleep(500);
  assert.equal(s.box.posts.length, 0); assert.equal(s.box.records.length, 0);
  assert.deepEqual(s.box.checkins.at(-1).waiting, []); assert.equal(s.box.checkins.at(-1).highestSeq, 0);
  assert.equal(await page.locator('.nbk').count(), 0);
  assert.equal((await clips(page)).length, 1);
  await signOut(page);
  page = await s.relaunch(page);
  s.box.owner = true;
  await signIn(page, 'u-me');
  await allStored(page, s.box, 1);
  await until(() => winner(s.box, 'upsets/a'), 'private entry sent');
  assert.equal(winner(s.box, 'upsets/a').value.dump, 'mine');
});

test('held but not transcribed: shown as waiting while nothing counts as not backed up, words arrive once', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '422' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await until(() => s.box.checkins.length, 'checked in');
  await sleep(400);
  assert.equal(await s.page.locator('.nbk').count(), 0);
  await s.page.evaluate(() => window.cycleNative.route('deadletters'));
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  s.box.mode = 'ok';
  await foreground(s.page);
  await sleep(300);
  await openFight(s.page);
  if (await s.page.locator('[data-a^="clipretry:"]').count()) await s.page.click('[data-a^="clipretry:"]');
  await allStored(s.page, s.box, 1);
  await foreground(s.page);
  await sleep(300);
  assert.equal(times(await box$(s.page), 'said audio-1'), 1);
});

test('a transcript of only spaces is no transcript', async (t) => {
  const s = await setup(t);
  await s.context.route('https://box.test/transcribe**', (route) => route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: CORS }) : json(route, 200, { text: '  \n ', held: [new URL(route.request().url()).searchParams.get('clip')] }));
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await sleep(300);
  assert.equal((await clips(s.page)).length, 1);
  assert.equal(await s.page.locator('[data-a^="clipdrop:"]').count(), 1);
});

test('what an older page left behind is picked up, numbered and sent', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await s.page.evaluate(() => {
    localStorage.removeItem('cycle:voiceledger');
    // The shape the page before this one wrote: no clip, seq, install or owner.
    localStorage.setItem('cycle:voiceclips', JSON.stringify([1, 2].map((n) => ({ id: (1700000000000 + n) + '-old' + n, audio: btoa('left-' + n), mime: 'audio/aac', field: 'more', key: 'fight/fp' }))));
  });
  s.box.mode = 'ok';
  const page = await s.relaunch(s.page);
  await until(() => s.box.clips.size === 2, 'both sent');
  assert.deepEqual(stored(s.box), ['left-1', 'left-2']);
  assert.deepEqual([...s.box.clips.values()].map((c) => c.seq).sort(), [1, 2]);
  await until(async () => (await clips(page)).length === 0, 'freed');
});

test('a new record is never dated before the one it replaces', async (t) => {
  const box = fakeBox(), ahead = Date.now() + 3600e3 * 24 * 365;
  box.records = [{ id: 'r1', seq: 1, path: 'upsets/a', value: upset('a', 'from a fast clock'), at: ahead }];
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [] } });
  await until(async () => (await ls(s.page, 'cycle:priv.u-me')).upsets.length === 1, 'pulled');
  await s.page.evaluate(() => { CycleStore.S.priv.upsets[0].dump = 'edited later'; CycleStore.savePriv(); });
  await until(() => winner(box, 'upsets/a').value.dump === 'edited later', 'the edit wins');
  assert.equal(winner(box, 'upsets/a').at, ahead + 1);
});

// The shell's order when a call or Siri ends a recording: silence first, then interrupted, with nothing between them.
const interrupt = (page) => page.evaluate(() => { window.cycleNative.speechSilence(); window.cycleNative.speechInterrupted(); });

test('interruption during a dictated field: recording screen gone, words in its draft, nothing submitted', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await startRec(s.page);
  await interrupt(s.page);
  assert.equal(await s.page.locator('.recv').count(), 0, 'no timer or meter left');
  await allStored(s.page, s.box, 1);
  await until(async () => (await box$(s.page)).includes('said audio-1'), 'words in the box');
  await sleep(300);
  assert.equal(times(await box$(s.page), 'said audio-1'), 1, 'once, and still unsent');
  assert.equal(s.box.clips.size, 1);
});

test('interruption during a talk turn: one clip, words in the draft, no turn sent', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await s.page.click('[data-a="talk:more"]');
  await until(async () => (await made(s.page)).length === 1, 'listening');
  await interrupt(s.page);
  await allStored(s.page, s.box, 1);
  await until(async () => ((await ls(s.page, 'cycle:priv.u-me')).drafts['fightdetail:fp'] || { d: {} }).d.more === 'said audio-1', 'words in the draft of the field Talk came from');
  await sleep(300);
  assert.equal(s.box.talks || 0, 0, 'never submitted');
  assert.equal((await made(s.page)).length, 1, 'the mic does not reopen by itself');
});

test('shell 7: a clip the ledger calls receipted but not acked still has its words saved, then is acked', async (t) => {
  const s = await setup(t, { shell: 7 });
  s.box.clips.set('take-1', { seq: 1, install: 'nat-1', audio: 'audio-1' });
  await s.page.evaluate(() => localStorage.setItem('mock:native', JSON.stringify({ highestSeq: 1, made: ['audio-1'], calls: [], clips: [{ id: 'take-1', audio: 'audio-1', state: 'receipted', seq: 1 }] })));
  const page = await s.relaunch(s.page);
  await openFight(page);
  await until(async () => (await ls(page, 'mock:native')).clips[0].acked, 'acked');
  assert.equal((await ls(page, 'mock:native')).clips[0].wordsOnDiskAtAck, true);
  assert.equal(times(await box$(page), 'said audio-1'), 1);
  assert.deepEqual(s.box.posts.map((p) => p.seq), s.box.posts.map(() => 1), 'it keeps the number the shell gave it');
});

test('shell 7: an ack that failed is retried without inserting the words twice', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await s.page.evaluate(() => { window.__ackFail = true; });
  await recordInsert(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-1') && (await clips(s.page)).length === 0, 'words in, copy freed');
  const page = await s.relaunch(s.page);
  await openFight(page);
  await until(async () => (await ls(page, 'mock:native')).clips[0].acked, 'acked on the next open');
  await sleep(300);
  assert.equal(times(await box$(page), 'said audio-1'), 1);
});

const native = (page, fields) => page.evaluate((f) => localStorage.setItem('mock:native', JSON.stringify({ highestSeq: 0, made: [], calls: [], clips: [], ...JSON.parse(localStorage.getItem('mock:native') || '{}'), ...f })), fields);
const waiting = (n) => ({ id: 'take-' + n, audio: 'audio-' + n, state: 'waiting', seq: n });

test('recovery reads one clip at a time, and a failed read does not stop the others', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { highestSeq: 3, made: ['audio-1', 'audio-2', 'audio-3'], clips: [1, 2, 3].map(waiting), failRead: 'take-2' });
  const page = await s.relaunch(s.page);
  await until(() => s.box.clips.size === 2, 'the other two sent');
  assert.deepEqual(stored(s.box), ['audio-1', 'audio-3']);
  let d = await ls(page, 'mock:native');
  assert.equal(d.wholeList, undefined, 'never the list with every clip\'s audio in it');
  assert.deepEqual(d.clips.map((c) => !!c.acked), [true, false, true]);
  await native(page, { failRead: null });
  await foreground(page);
  await allStored(page, s.box, 3);
  await openFight(page);
  for (const n of [1, 2, 3]) assert.equal(times(await box$(page), 'said audio-' + n), 1);
});

test('a number the shell lost is never sent as cancelled, and its row can be dismissed', async (t) => {
  const box = fakeBox();
  const s = await setup(t, { shell: 7, box });
  await native(s.page, { highestSeq: 2, missing: [2] });
  let page = await s.relaunch(s.page);
  await until(async () => (await page.locator('.nbk').textContent().catch(() => '')) === '1 not backed up', 'counted');
  await until(() => box.checkins.some((c) => c.install === 'nat-1'), 'checked in');
  await page.click('.nbk');
  await page.click('[data-a="lostdismiss:2"]');
  assert.equal(await page.locator('[data-a="lostdismiss:2"]').count(), 0);
  page = await s.relaunch(page);
  await until(() => box.checkins.filter((c) => c.install === 'nat-1').length >= 2, 'checked in again');
  await sleep(300);
  assert.equal(await page.locator('.nbk').count(), 0);
  for (const c of box.checkins.filter((x) => x.install === 'nat-1')) { assert.deepEqual(c.cancelled, []); assert.equal(c.highestSeq, 2); }
});

// speech.stop hands back the id of a recording that recovery already has, at each point recovery can be in.
for (const point of ['freed', 'saved but not sent', 'mid-upload']) {
  test(`the same id from recovery and from stop is one upload and one insert: ${point}`, async (t) => {
    let release;
    const box = fakeBox(point === 'saved but not sent' ? { mode: 'down' } : point === 'mid-upload' ? { gate: new Promise((r) => { release = r; }) } : {});
    const s = await setup(t, { shell: 7, box });
    await native(s.page, { highestSeq: 1, made: ['audio-1'], clips: [waiting(1)] });
    const page = await s.relaunch(s.page);
    await openFight(page);
    if (point === 'freed') await allStored(page, box, 1);
    else await until(async () => (await clips(page)).length === 1, 'recovered');
    await sleep(300);
    box.mode = 'ok';
    await native(page, { stopReturns: 'take-1' });
    await recordInsert(page);
    await sleep(500);
    if (release) release();
    await until(async () => (await clips(page)).length === 0 && box.clips.has('take-1'), 'stored and freed');
    await sleep(300);
    assert.equal(times(await box$(page), 'said audio-1'), 1);
    if (point !== 'saved but not sent') assert.equal(box.posts.filter((p) => p.clip === 'take-1').length, 1, 'one upload');
  });
}
