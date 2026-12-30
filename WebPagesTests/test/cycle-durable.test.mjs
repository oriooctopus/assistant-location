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

// What private-records.mjs on the server refuses, and why: the same id with different content is refused, and content
// covers `at` and `seq`, not just path and value.
const sid = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((n) => [n, x[n]])) : x));
const content = (r) => sid([r.path, r.value ?? null, !!r.deleted, r.at, r.seq]);
function problemWith(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'not a record';
  if (typeof r.id !== 'string' || !r.id) return 'no id';
  if (typeof r.path !== 'string' || !r.path) return 'no path';
  if (/^fightJournal($|[/#])/.test(r.path)) return 'the journal is never stored';
  if (!Number.isSafeInteger(r.seq) || r.seq < 1) return 'bad seq';
  if (!Number.isFinite(r.at)) return 'bad at';
  if (!r.deleted && r.value === undefined) return 'no value';
  return null;
}
const isInstall = (v) => /^[A-Za-z0-9_-]{1,64}$/.test(v);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const badCheckin = (b) => !b || !isInstall(b.install) || !b.build || !count(b.highestSeq) || !Array.isArray(b.cancelled) || !b.cancelled.every(count)
  || !Array.isArray(b.waiting) || !b.waiting.every((w) => typeof w?.clip === 'string') || !count(b.outbox) || !count(b.refused) || !b.priv || !count(b.priv.highestSeq) || !count(b.priv.waiting);

// ---- fake box -----------------------------------------------------------------------------------------------------------
// mode (for /transcribe): ok | noheld | lost (stored, reply never arrives) | hang | offline | html | 415 | 422 | 429 | 500 |
// empty | wrongheld (the receipt names some other clip) | down (nothing reaches the server). old: the server from before
// this contract. refuse(record): a reason string makes /priv/records refuse that record. privReply(batch): a reply the real
// server would not send, for the tests about a foreign or broken one. modeFor(audio): a /transcribe mode for one recording.
function fakeBox(opts = {}) {
  const box = { mode: 'ok', old: false, owner: true, clips: new Map(), records: [], checkins: [], posts: [], puts: [], backup: null, checkinReply: null, talkReply: 'Go on', talkGate: null, ...opts };
  box.transcribe = async (route) => {
    const req = route.request(), q = new URL(req.url()).searchParams, clip = q.get('clip'), body = req.postDataBuffer();
    const audio = body && body.length ? body.toString() : '';
    if (box.gate) await box.gate;
    box.posts.push({ clip, seq: +q.get('seq'), install: q.get('install'), build: q.get('build'), at: q.get('at'), bytes: audio.length });
    const mode = box.modeFor?.(audio || box.clips.get(clip)?.audio) ?? box.mode;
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
    if (mode === 'wrongheld') return json(route, 200, { text, held: ['some-other-clip'] });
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
    if (p.startsWith('/insights') && box.insHang) return; // never answers
    if (p === '/durable/checkin') {
      const b = JSON.parse(req.postData());
      box.checkins.push(b);
      if (badCheckin(b)) return json(route, 400, { error: 'bad check-in' });
      return json(route, 200, box.checkinReply ? box.checkinReply(b) : { install: b.install, held: box.clips.size, missing: [], missingCount: 0, notHeld: [], priv: { missing: [], missingCount: 0 } });
    }
    if (p === '/priv/records') {
      if (box.privGetStatus && req.method() === 'GET') return json(route, box.privGetStatus, {});
      if (!box.owner && req.method() === 'POST') (box.privSent ||= []).push(...(JSON.parse(req.postData()).records || []));
      if (!box.owner) return json(route, 403, {});
      if (req.method() === 'POST') { box.privPosts = (box.privPosts || 0) + 1; if (req.postData().length > (box.maxBody || 5 * 1024 * 1024)) return json(route, 413, { error: 'too large', held: [] }); }
      if (box.privStatus) return json(route, box.privStatus, {});
      if (req.method() === 'GET') { const since = +(url.searchParams.get('since') || 0); return json(route, 200, { records: box.records.slice(since), cursor: box.records.length }); }
      if (box.privPostStatus) return json(route, box.privPostStatus, {});
      const b = JSON.parse(req.postData());
      (box.privSent ||= []).push(...(b.records || []));
      if (box.privReply) return json(route, 200, box.privReply(b));
      if (!b || !isInstall(b.install) || !count(b.highestSeq) || !Array.isArray(b.records)) return json(route, 400, { error: 'bad batch', held: [] });
      const held = [], problems = [];
      b.records.forEach((r, index) => {
        const known = box.records.find((x) => x.id === r.id);
        const reason = box.refuse?.(r) || problemWith(r) || (known && content(known) !== content(r) ? 'id already used with different content' : null);
        if (reason) return problems.push({ id: r.id, index, reason });
        held.push(r.id);
        if (!known) box.records.push(r);
      });
      const refused = new Set(problems.map((x) => x.id));
      return json(route, 200, { held: held.filter((id) => !refused.has(id)), problems, install: { highestSeq: b.highestSeq, missing: [], missingCount: 0 } });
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
const INSIGHTS_UID = /var INSIGHTS_UID = '([^']+)'/.exec(fs.readFileSync(path.join(WEB, 'cycle-core.js'), 'utf8'))[1];
const PRIV = { fights: [], affirmations: [], prefs: {} };
function shared() {
  return {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z' },
    members: [{ couple_id: 'c1', user_id: 'u-me', name: 'Alex' }, { couple_id: 'c1', user_id: 'u-her', name: 'Sam' }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: { fp: { id: 'fp', couple_id: 'c1', logged_by: 'u-me', at: '2026-11-01T12:00:00Z', repaired_at: null, hit_self: null, hit_related: null } }, fight_notes: {} },
    cursors: {}, outbox: [],
  };
}
// web: a desktop browser, with no shell: storage is localStorage and two tabs can be open on it at once.
async function setup(t, { box = fakeBox(), shell = 6, priv = PRIV, cfg = {}, uid = 'u-me', web = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  context.setDefaultTimeout(10000); // a missing control fails fast
  t.after(() => context.close());
  await context.route('https://app.test/**', (route) => {
    let p = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (p === 'config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.CYCLE_CONFIG=' + JSON.stringify({ supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', transcribeTimeoutMs: 1500, clipRetryMs: 600000, countAfterMs: 100, journalMs: 50, ...cfg }) });
    if (p === 'version.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.CYCLE_WEB_VERSION=123;' });
    // In the shell the page is a file:// document, which may load scripts beside it but may not fetch anything.
    if (route.request().resourceType() === 'fetch') return route.abort('accessdenied');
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
  await context.addInitScript(({ shell, shared, priv, uid, web }) => {
    const get = (k) => localStorage.getItem(k);
    if (!get('mock:seeded')) {
      localStorage.setItem('mock:seeded', '1');
      localStorage.setItem('cycle:session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid } }));
      localStorage.setItem('cycle:shared.' + uid, JSON.stringify(shared));
      localStorage.setItem('cycle:priv.' + uid, JSON.stringify(priv));
      localStorage.setItem('cycle:shared.u-her', JSON.stringify(shared)); // the other account has used this phone too
    }
    // The shell's own disk, in localStorage so it survives a relaunch.
    const disk = () => JSON.parse(get('mock:native') || '{"highestSeq":0,"made":[],"clips":[],"calls":[]}');
    const save = (d) => localStorage.setItem('mock:native', JSON.stringify(d));
    let live = null;
    window.__kvFail = get('mock:kvfail'); window.__kvHang = get('mock:kvhang');
    // Playwright's WebKit hands a route no bytes for a Blob body; the same bytes as a buffer it does. Wrapped here, not in the page.
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => realFetch(url, opts && opts.body instanceof Blob ? { ...opts, body: await opts.body.arrayBuffer() } : opts);
    window.speechSynthesis && Object.defineProperty(window, 'speechSynthesis', { value: { speak() {}, cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'x', voiceURI: 'x', localService: true }], addEventListener() {}, removeEventListener() {} }, configurable: true });
    if (!web) window.webkit = { messageHandlers: { cycle: { postMessage({ id, cmd, args }) {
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
          if (window.__kvHang && args.key.startsWith(window.__kvHang)) return; // the page is killed before this write finishes
          localStorage.setItem('cycle:' + args.key, args.value); return reply(null);
        case 'store.keys': return reply([]);
        case 'app.info': return reply({ shell, native: 77 });
        case 'notify.status': return reply('granted');
        case 'lock.get': return reply(false);
        case 'speech.start': {
          if (d.startStopped) return fail('Speech stopped');
          const n = d.made.length + 1, c = { id: 'take-' + n, audio: 'audio-' + n, state: 'waiting', seq: ++d.highestSeq };
          d.made.push(c.audio); d.clips.push(c); save(d); live = c.id;
          return reply(shell >= 7 ? { id: c.id, seq: c.seq, install: 'nat-1' } : null);
        }
        case 'speech.stop': { const c = d.clips.find((x) => x.id === (d.stopReturns || live)); live = null; return d.stopError ? fail(d.stopError) : reply(c && !(d.stopAcked && c.acked) ? file(c) : null); }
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
          if (d.oldOrphans) return reply(left.map(orphan)); // a shell 7 that has no list mode
          if (args && args.list) return reply(left.map((c) => ({ id: c.id, seq: c.noSeq ? null : c.seq, install: c.noSeq ? null : 'nat-1', at: 1700000000000 + c.seq, bytes: c.audio.length, mime: 'audio/aac' })));
          d.wholeList = true; save(d); return reply(left.map(orphan));
        }
        case 'speech.orphanRead': return d.oldOrphans ? fail('unknown command') : d.failRead === args.id ? fail('unreadable') : reply(orphan(d.clips.find((c) => c.id === args.id)));
        case 'speech.ledger': return d.ledgerFail ? fail('unreadable ledger') : reply({ install: 'nat-1', highestSeq: d.highestSeq, cancelled: d.clips.filter((c) => c.state === 'cancelled').map((c) => c.seq), missing: d.missing || [], clips: d.clips.map((c) => ({ id: c.id, seq: c.seq, state: c.state })) });
        case 'speech.kept': return reply([]);
        case 'speech.keptRead': return d.failRead === args.id ? fail('unreadable') : reply(file(d.clips.find((c) => c.id === args.id)));
        default: return reply(null);
      }
    } } } };
  }, { shell, shared: shared(), priv, uid, web });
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
// Not sent has no native route; the address is how a test gets there from any screen.
const notSent = (page) => page.evaluate(() => { location.hash = '#/deadletters'; });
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
  assert.equal((await ls(s.page, 'mock:native')).clips[0].wordsOnDiskAtAck, true, 'the shell was let go only once the words were on disk');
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
  await sleep(400); // the sheet ignores taps for its first 350ms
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

test('the check-in says what was refused and why, never the words', async (t) => {
  const s = await setup(t);
  await s.page.goto('https://app.test/version.js'); // same storage without the app running, which would save its own copy over this
  await s.page.evaluate((refused) => {
    const sh = JSON.parse(localStorage.getItem('cycle:shared.u-me'));
    sh.deadLetters = [{ ...refused, status: 403, error: 'POST todos: 403 {"code":"42501","message":"Water the plants"}' }, { id: 'd2', at: refused.at, error: 'Changed since your edit', status: null, entry: { table: 'items', op: 'patch', id: 'i1', patch: { body: 'secret' } } }];
    localStorage.setItem('cycle:shared.u-me', JSON.stringify(sh));
  }, refused);
  const n = s.box.checkins.length;
  s.page = await s.relaunch(s.page);
  const c = await until(() => s.box.checkins.slice(n).find((x) => x.refused === 2), 'check-in with both');
  assert.deepEqual(c.refusals, [{ table: 'todos', op: 'insert', row: 'x', status: 403, code: '42501', at: refused.at }, { table: 'items', op: 'patch', row: 'i1', status: null, code: null, at: refused.at }]);
  assert.doesNotMatch(JSON.stringify(c), /plants|secret/);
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

// Everything the journal made has been named by the server, and the screen says so.
async function backedUp(page, what) {
  await until(async () => {
    const j = await ls(page, 'cycle:privj.u-me');
    return j && j.rec.length && j.rec.every((r) => r.held) && (await page.evaluate(() => CycleStore.S.notBacked)) === 0;
  }, what);
}
const docUpsets = async (page) => (await ls(page, 'cycle:priv.u-me')).upsets.map((u) => `${u.id}:${u.dump}`).sort();
test('a second device with the same entries, saved at another time, is backed up too', async (t) => {
  const box = fakeBox();
  const priv = (savedAt, ...more) => ({ ...PRIV, savedAt, ownupSince: 5, upsets: [upset('a', 'first'), ...more] });
  const a = await setup(t, { box, priv: priv(1000) });
  await backedUp(a.page, 'first device backed up');
  const b = await setup(t, { box, priv: priv(2000, upset('b', 'only on the second')) });
  await backedUp(b.page, 'second device backed up');
  await until(() => winner(box, 'upsets/b'), 'the new entry arrived');
  const c = await setup(t, { box });
  await until(async () => ((await ls(c.page, 'cycle:priv.u-me')).upsets || []).length === 2, 'merged on a third device');
  assert.deepEqual(await docUpsets(c.page), ['a:first', 'b:only on the second']);
  assert.deepEqual(winner(box, 'upsets#order').value.slice().sort(), ['a', 'b']);
  assert.deepEqual(a.errors.concat(b.errors, c.errors), []);
});

test('a record the server refuses stays, is counted, says why, and holds nothing else back', async (t) => {
  const box = fakeBox({ refuse: (r) => (r.path === 'upsets/no' ? 'bad at' : null) });
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('no', 'refused one'), upset('ok', 'fine one')] }, cfg: { privRetryMs: 100 } });
  const unheld = async () => ((await ls(s.page, 'cycle:privj.u-me'))?.rec || []).filter((r) => !r.held).map((r) => [r.path, r.why]);
  await until(() => winner(box, 'upsets/ok'), 'the others are held');
  await until(async () => (await s.page.evaluate(() => CycleStore.S.notBacked)) === 1, 'counted');
  await sleep(500);
  const posts = box.privPosts;
  for (let i = 0; i < 4; i++) { await s.page.evaluate(() => CycleStore.persist()); await sleep(250); } // what the 5 s sync does
  assert.equal(box.privPosts, posts, 'a refusal is retried neither on the timer nor by a save');
  assert.deepEqual(await unheld(), [['upsets/no', 'bad at']]);
  await s.page.evaluate((u) => { CycleStore.S.priv.upsets.push(u); CycleStore.savePriv(); }, upset('later', 'typed after'));
  await until(() => winner(box, 'upsets/later'), 'a later entry still goes out');
  s.page = await s.relaunch(s.page);
  await until(async () => (await s.page.evaluate(() => CycleStore.S.notBacked)) === 1, 'still counted after a relaunch');
  await notSent(s.page);
  await until(async () => (await s.page.textContent('body')).includes('bad at'), 'the reason is shown');
  assert.deepEqual(await unheld(), [['upsets/no', 'bad at']]);
  assert.deepEqual(s.errors, []);
});

// Two desktop tabs, each holding its own copy of the private document.
async function twoTabs(t) {
  const s = await setup(t, { web: true, priv: { ...PRIV, upsets: [upset('a', 'first'), upset('b', 'goes'), upset('c', 'third')] } });
  await until(() => winner(s.box, 'upsets/c'), 'seeded');
  const two = await s.open();
  await sleep(500); // both tabs have finished their boot passes
  return { ...s, one: s.page, two };
}
test('a tab with an older copy never puts another tab’s edit or deletion back', async (t) => {
  const { one, two, box, errors } = await twoTabs(t);
  await two.evaluate(() => {
    const p = CycleStore.S.priv;
    p.upsets[0].dump = 'edited in tab 2';
    p.upsets = p.upsets.filter((u) => u.id !== 'b');
    CycleStore.savePriv(); CycleStore.privDelete('upsets/b');
  });
  await until(() => winner(box, 'upsets/a').value?.dump === 'edited in tab 2' && winner(box, 'upsets/b').deleted, 'tab 2 sent');
  await one.evaluate(() => { CycleStore.S.priv.upsets.find((u) => u.id === 'c').dump = 'edited in tab 1'; CycleStore.savePriv(); });
  await until(() => winner(box, 'upsets/c').value.dump === 'edited in tab 1', 'tab 1 sent');
  await sleep(600);
  assert.equal(winner(box, 'upsets/a').value.dump, 'edited in tab 2');
  assert.equal(winner(box, 'upsets/b').deleted, true);
  assert.deepEqual(await docUpsets(one), ['a:edited in tab 2', 'c:edited in tab 1']);
  assert.deepEqual(await one.evaluate(() => CycleStore.S.priv.upsets.map((u) => u.id)), ['a', 'c']);
  assert.deepEqual(errors, []);
});
test('an older tab saving its document does not write the other tab’s entry back over itself', async (t) => {
  const { one, two, box } = await twoTabs(t);
  await two.evaluate(() => { CycleStore.S.priv.upsets[0].dump = 'edited in tab 2'; CycleStore.savePriv(); });
  await until(() => winner(box, 'upsets/a').value.dump === 'edited in tab 2', 'tab 2 sent');
  // persistNow alone, with no journal pass of tab 1's own in between.
  const inDoc = await one.evaluate(async () => { await CycleStore.persistNow(); return JSON.parse(localStorage.getItem('cycle:priv.u-me')).upsets[0].dump; });
  assert.equal(inDoc, 'edited in tab 2');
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
  // Both recordings are counted. The pill's number is 2 or 3: the draft holding their words is private, unsent text too, and
  // joins the count once it is older than the grace period, so an exact "2" depended on when the last recount ran.
  await until(() => s.page.evaluate(() => CycleStore.S.items.filter((i) => i.kind === 'voice').length === 2 &&
    /^[23] not backed up$/.test((document.querySelector('.nbk') || {}).textContent)), 'counted');
  // The count shows before the second clip is marked as filed. Relaunching in that gap makes recovery file its words again.
  await until(async () => (await clips(s.page)).every((c) => c.placed), 'both filed');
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
  await notSent(s.page);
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
  // A foreground that arrives while the first check-in is still running is folded into it, so keep coming back.
  await until(async () => { await foreground(page); await sleep(300); return s.box.clips.size === 3; }, 'the unread one recalled');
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
  await page.click('[data-a^="lostdismiss:"][data-a$=":2"]');
  assert.equal(await page.locator('[data-a^="lostdismiss:"][data-a$=":2"]').count(), 0);
  // The row goes on the tap's frame and the write follows it: closing the page in between is a different test.
  await until(async () => (((await ls(page, 'cycle:voiceledger')).dismissed || {})['nat-1'] || []).includes(2), 'dismissal written');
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

// ---- review follow-ups ------------------------------------------------------------------------------------------------
const many = (n) => ({ ...PRIV, checkins: Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + i, { note: 'n' + i }])) });
const privRecs = (box, re) => box.records.filter((r) => re.test(r.path));

test('more than one batch of private records is all sent', async (t) => {
  const { box } = await setup(t, { priv: many(2100) });
  await until(() => privRecs(box, /^checkins\//).length === 2100, `all 2100 sent, got ${privRecs(box, /^checkins\//).length}`);
});
// The real box refuses a body over 5 MB whole (MAX_BACKUP in server.mjs), naming nothing. Scaled down here (batches of 50 KB, a limit
// of 60 KB) because the mock's disk is localStorage, which cannot hold 5 MB. The last entry is over the batch size on its own.
test('a long backlog of long entries goes in batches the box accepts', async (t) => {
  const priv = { ...PRIV, checkins: Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['k' + i, { note: i + 'x'.repeat(i === 29 ? 55000 : 10000) }])) };
  const { box } = await setup(t, { box: fakeBox({ maxBody: 60000 }), priv, cfg: { privBatchBytes: 50000 } });
  await until(() => privRecs(box, /^checkins\//).length === 30, 'all 30 sent');
});
test('with nothing to send, saving again asks the box nothing', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'first')] } });
  await until(() => s.box.records.some((r) => r.path === 'upsets/a'), 'entry stored');
  await sleep(600);
  const n = s.box.privPosts;
  for (let i = 0; i < 4; i++) { await s.page.evaluate(() => CycleStore.persist()); await sleep(250); } // what the 5 s sync does
  assert.equal(s.box.privPosts, n);
  await s.page.evaluate(() => { CycleStore.S.priv.upsets[0].text = 'edited'; CycleStore.persist(); });
  await until(() => s.box.records.filter((r) => r.path === 'upsets/a').length === 2, 'an edit still goes out');
});

// A refused record travels with every later send. Here it fills a whole batch by itself, so anything newer is in the batch after it.
test('refused records that fill a batch do not hold back a newer entry, and the count clears', async (t) => {
  const box = fakeBox({ refuse: (r) => (/^upsets\/no/.test(r.path) ? 'bad at' : null) });
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('no1', 'refused'), upset('no2', 'refused too')] }, cfg: { privBatchBytes: 1 } });
  await until(async () => (await s.page.locator('.nbk').textContent().catch(() => '')) === '2 not backed up', 'both refused');
  await sleep(600);
  await s.page.evaluate(() => { CycleStore.S.priv.checkins.later = { note: 'newer' }; CycleStore.persist(); });
  await until(() => box.records.some((r) => r.path === 'checkins/later'), 'the newer entry is stored');
  await sleep(400);
  assert.equal(await s.page.locator('.nbk').textContent(), '2 not backed up', 'only the refused ones are still counted');
});

test('typing while the box is failing does not resend the backlog on every pass', async (t) => {
  const box = fakeBox({ privStatus: 500 });
  const s = await setup(t, { box, priv: many(2), cfg: { privRetryMs: 600000, journalMs: 20, draftMs: 0 } });
  await until(() => box.privPosts >= 1, 'first try');
  await sleep(300);
  const before = box.privPosts;
  for (let i = 0; i < 10; i++) { await s.page.evaluate((n) => { CycleStore.S.priv.prefs.probe = 'p' + n; return CycleStore.persist(); }, i); await sleep(80); }
  assert.ok(box.privPosts - before <= 1, 'posts while failing: ' + (box.privPosts - before));
  box.privStatus = 0;
  await s.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(() => privRecs(box, /^prefs/).some((r) => JSON.stringify(r.value).includes('p9')), 'last edit arrives');
});
for (const [name, again] of [['foreground', foreground], ['online', (p) => p.evaluate(() => window.dispatchEvent(new Event('online')))], ['timer', () => {}]]) {
  test(`a failed private send is retried without a new edit: ${name}`, async (t) => {
    const box = fakeBox({ privStatus: 500 });
    const s = await setup(t, { box, priv: many(2), cfg: { privRetryMs: name === 'timer' ? 300 : 600000 } });
    await sleep(800);
    assert.equal(box.records.length, 0);
    box.privStatus = 0;
    await again(s.page);
    await until(() => privRecs(box, /^checkins\//).length === 2, 'sent on retry', 4000);
  });
}

for (const key of ['privj.', 'voiceclips']) {
  test(`a full disk on ${key} at boot still opens the app, says so and overwrites nothing`, async (t) => {
    const s = await setup(t);
    await until(async () => (await ls(s.page, 'cycle:priv.u-me')).vents, 'the seed saved in full, so the next launch has nothing of its own to add');
    await s.page.goto('https://app.test/version.js'); // the old page's first send would write the journal back under the test
    await s.page.evaluate((key) => {
      localStorage.setItem('mock:kvfail', key);
      localStorage.removeItem('cycle:privj.u-me');
      localStorage.setItem('cycle:voiceclips', JSON.stringify([{ id: '1700000000000-a', audio: btoa('old'), mime: 'audio/aac', field: 'more', key: 'fightdetail:fp' }]));
    }, key);
    const before = await s.page.evaluate(() => localStorage.getItem('cycle:priv.u-me'));
    s.box.mode = 'down';
    const page = await s.relaunch(s.page);
    await sleep(600);
    assert.equal(await page.locator('.errscreen').count(), 0, 'error screen');
    assert.ok(await page.locator('[data-a="tab:progress"]').count(), 'app is up');
    assert.match(await page.locator('.errbar').innerText(), /Not saved/i);
    assert.equal((await clips(page)).length, 1);
    assert.equal(await page.evaluate(() => localStorage.getItem('cycle:priv.u-me')), before);
  });
}

test('a corrupt recording ledger does not stop the app opening, and is shown', async (t) => {
  const s = await setup(t);
  await s.page.goto('https://app.test/version.js'); // same storage without the app running, which could write the ledger back
  await s.page.evaluate(() => localStorage.setItem('cycle:voiceledger', '{not json'));
  const page = await s.relaunch(s.page);
  await until(async () => (await page.locator('.errbar').count()) === 1, 'shown');
  assert.equal(await page.locator('.errscreen').count(), 0);
  s.errors.length = 0;
});

test('a stop with no take open still sends the ledger install, not "undefined"', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { highestSeq: 1, made: ['audio-1'], clips: [{ ...waiting(1), acked: true }], stopReturns: 'take-1' });
  await s.page.evaluate(() => CycleStore.keepRecording({ field: 'more', key: 'fightdetail:fp' }));
  await openFight(s.page);
  await s.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(() => s.box.posts.length, 'uploaded');
  assert.equal(s.box.posts[0].install, 'nat-1');
  assert.equal(s.box.posts[0].seq, 1);
});

test('one unreadable kept recording does not stop the others being recalled', async (t) => {
  const box = fakeBox();
  box.checkinReply = (b) => ({ install: b.install, held: box.clips.size, missing: [], missingCount: 0, notHeld: b.install === 'nat-1' ? ['take-1', 'take-2'].filter((c) => !box.clips.has(c)) : [], priv: { missing: [], missingCount: 0 } });
  const s = await setup(t, { shell: 7, box });
  await native(s.page, { highestSeq: 2, made: ['audio-1', 'audio-2'], failRead: 'take-1', clips: [1, 2].map((n) => ({ ...waiting(n), state: 'receipted', acked: true })) });
  await foreground(s.page);
  await until(() => box.clips.has('take-2'), 'take-2 recalled');
});

test('a clip saved by an older shell keeps its 30-day copy on shell 7', async (t) => {
  const s = await setup(t, { shell: 7 });
  await s.page.evaluate(() => localStorage.setItem('cycle:voiceclips', JSON.stringify([{ id: '1700000000000-a', audio: btoa('old'), mime: 'audio/aac', field: 'more', key: 'fightdetail:fp', clip: 'old-1', seq: 1, install: 'page-1', uid: 'u-me' }])));
  const page = await s.relaunch(s.page);
  await openFight(page);
  await until(async () => (await clips(page)).length === 0, 'freed');
  assert.deepEqual(((await ls(page, 'cycle:voicekept')) || []).map((c) => c.clip), ['old-1']);
});

test('a setting first set to false or 0 is journaled', async (t) => {
  const { box } = await setup(t, { priv: { ...PRIV, prefs: { off: false, none: 0 } } });
  await until(() => box.records.length, 'sent');
  await sleep(500);
  assert.equal(winner(box, 'prefs/off')?.value, false);
  assert.equal(winner(box, 'prefs/none')?.value, 0);
});

test("the other account's recordings are never this one's missing", async (t) => {
  const box = fakeBox();
  box.checkinReply = (b) => ({ install: b.install, held: 0, missing: b.highestSeq ? [[1, b.highestSeq]] : [], missingCount: b.highestSeq, notHeld: [], priv: { missing: [], missingCount: 0 } });
  const s = await setup(t, { shell: 7, box });
  await sleep(600); // let the boot check-in finish: its own ledger write would replace the one set here
  await s.page.evaluate(() => localStorage.setItem('cycle:voiceledger', JSON.stringify({ users: {}, cancelled: {}, open: [], replies: {}, owners: { 'take-1': 'u-her' } }))); // whose it is, before the shell reports it
  await native(s.page, { highestSeq: 1, made: ['audio-1'], clips: [{ ...waiting(1), acked: true }] });
  await foreground(s.page);
  await until(() => box.checkins.some((c) => c.install === 'nat-1'), 'checked in');
  await sleep(600);
  assert.equal(await s.page.locator('.nbk').count(), 0);
  assert.deepEqual(box.checkins.find((c) => c.install === 'nat-1').cancelled, []);
});

test('a shell 7 with no orphan list mode still recovers, with a real number', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { oldOrphans: true, highestSeq: 1, made: ['audio-1'], clips: [waiting(1)] });
  const page = await s.relaunch(s.page);
  await openFight(page);
  await until(() => s.box.clips.has('take-1'), 'recovered');
  assert.equal(s.box.posts[0].seq, 1);
  assert.equal(s.box.posts[0].install, 'nat-1');
});

async function askScreen(t) {
  const uid = INSIGHTS_UID, s = await setup(t, { uid }); // Ask exists for one account only
  s.box.insHang = true;
  s.uid = uid;
  await s.page.click('[data-a="tab:insights"]');
  await s.page.waitForSelector('.insbar');
  await s.page.fill('[data-d="ins_msg"]', 'first question');
  await s.page.click('[data-a="inssend"]');
  await until(async () => (await s.page.inputValue('[data-d="ins_msg"]')) === '', 'first sent');
  await s.page.fill('[data-d="ins_msg"]', 'second words');
  await sleep(300); // the draft is on disk
  return s;
}
const drafts = async (s) => JSON.stringify(((await ls(s.page, 'cycle:priv.' + s.uid)) || {}).drafts || {});
for (const [name, send] of [
  ['interject', (s) => s.page.click('[data-a="inssend"]')],
  ['queue', async (s) => { await s.context.setOffline(true); await s.page.click('[data-a="inssend"]'); }],
  ['stop', (s) => s.page.click('[data-a="insstop"]')],
]) {
  test(`page killed before the words are saved keeps the draft: ${name}`, async (t) => {
    const s = await askScreen(t);
    await s.page.evaluate(() => { window.__kvHang = 'ins.'; });
    await send(s);
    assert.equal(await s.page.inputValue('[data-d="ins_msg"]'), '', 'box empties on the tap');
    await sleep(500);
    assert.match(await drafts(s), /second words/);
  });
  test(`the draft is cleared once the words are saved: ${name}`, async (t) => {
    const s = await askScreen(t);
    await send(s);
    await until(async () => !(await drafts(s)).includes('second words'), 'draft spent');
    assert.match(JSON.stringify(await ls(s.page, 'cycle:ins.' + s.uid)), /second words/);
  });
}

// ---- the Not sent list ----------------------------------------------------------------------------------------------------
const refused = { id: 'd1', at: '2026-11-01T12:00:00Z', error: 'refused', entry: { table: 'todos', op: 'insert', row: { id: 'x', title: 'Water the plants' } } };
async function mixed(t, opts = {}) {
  const box = fakeBox({ mode: '500' });
  box.checkinReply = (b) => ({ install: b.install, held: 0, missing: b.install === 'nat-1' ? [[9, 9]] : [], missingCount: b.install === 'nat-1' ? 1 : 0, notHeld: [], priv: b.priv.highestSeq ? { missing: [[900, 900]], missingCount: 1 } : { missing: [], missingCount: 0 } });
  const s = await setup(t, { shell: 7, box, ...opts });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await clips(s.page)).length === 1, 'clip saved');
  await s.page.goto('https://app.test/version.js'); // same storage without the app running, which would save its own copy over this
  await s.page.evaluate((refused) => {
    const sh = JSON.parse(localStorage.getItem('cycle:shared.u-me'));
    sh.deadLetters = [refused]; localStorage.setItem('cycle:shared.u-me', JSON.stringify(sh));
  }, refused);
  s.page = await s.relaunch(s.page);
  await s.page.evaluate(() => CycleStore.patch('fight_markers', 'fp', { hit_self: 'Waiting shared words' }));
  await sleep(400); // the server has confirmed this account keeps private records; from here it stops taking them
  box.privStatus = 500;
  await s.page.evaluate(() => { CycleStore.S.priv.vents = [{ id: 'v1', text: 'Felt unheard at dinner', at: '2026-11-01T12:00:00Z' }]; CycleStore.persist(); });
  await sleep(300);
  await s.page.evaluate(() => window.dispatchEvent(new Event('online'))); // a check-in that knows about that record's number
  await notSent(s.page);
  await sleep(900);
  return s;
}
const pill = async (page) => { await page.evaluate(() => { location.hash = '#/home'; }); const n = parseInt(await page.locator('.nbk').innerText(), 10); await notSent(page); return n; };
const kinds = (page) => page.locator('.dlist .card').evaluateAll((els) => els.map((e) => e.dataset.kind).sort());

test('the pill counts every kind and Not sent lists exactly those rows', async (t) => {
  const s = await mixed(t);
  assert.deepEqual(await kinds(s.page), ['missing', 'outbox', 'pmissing', 'priv', 'refused', 'voice']);
  assert.equal(await pill(s.page), 6);
});

test('rows name their content, controls are icons on the label line, 44px and 12px apart', async (t) => {
  const s = await mixed(t);
  const row = (k) => s.page.locator(`.card[data-kind="${k}"]`);
  assert.match(await row('voice').locator('.nsl').innerText(), /^Fight .*Note ·\s\d/i);
  assert.doesNotMatch(await row('voice').innerText(), /0:00/);
  assert.match(await row('priv').locator('.nsl').innerText(), /Felt unheard at dinner/);
  assert.match(await row('outbox').locator('.nsl').innerText(), /Waiting shared words/);
  assert.match(await row('refused').locator('.nsl').innerText(), /Water the plants/);
  assert.equal(await row('voice').locator('.ibtn[data-tip][aria-label] svg').count(), 3);
  assert.equal(await row('missing').locator('[data-a^="lostdismiss:"].ibtn').count(), 1);
  assert.equal(await s.page.locator('.dlist .card .save, .dlist .card .lnk, .dlist .card .ghost').count(), 0);
  const boxes = await row('voice').locator('.ibtn').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  for (const b of boxes) { assert.ok(b.width >= 44 && b.height >= 44); }
  const glyphs = await row('voice').locator('.ibtn svg').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  for (let i = 1; i < glyphs.length; i++) assert.ok(glyphs[i].left - glyphs[i - 1].right >= 12, 'spacing ' + (glyphs[i].left - glyphs[i - 1].right));
  await row('missing').locator('.ibtn').click();
  await row('pmissing').locator('.ibtn').click();
  await until(async () => (await s.page.locator('.dlist .card').count()) === 4, 'dismissed');
  assert.equal(await pill(s.page), 4);
});

test('the discard sheet ignores a second tap that arrives at once, and hides the standing notice while open', async (t) => {
  const s = await mixed(t);
  await s.page.evaluate(() => { CycleStore.S.syncError = 'boom'; CycleStore.S.syncErrorStatus = 500; }); // drawn by the tap below; back once the sheet closes
  await s.page.locator('.card[data-kind="voice"] [data-a^="clipdrop:"]').click();
  await s.page.evaluate(() => document.querySelector('[data-a^="clipdropgo:"]').click());
  await sleep(200);
  assert.equal((await clips(s.page)).length, 1, 'second tap ignored');
  assert.equal(await s.page.locator('.sheetlayer').count(), 1);
  assert.equal(await s.page.locator('.errbar').count(), 0, 'bar hidden under a sheet');
  assert.equal(await s.page.locator('.sheetlayer .ask').innerText(), await s.page.locator('.card[data-kind="voice"] .nsl').innerText());
  await sleep(300);
  await s.page.click('.sheetlayer [data-a="sheet:close"].ghost');
  await until(async () => (await s.page.locator('.errbar').count()) === 1, 'bar back');
  await s.page.locator('.card[data-kind="voice"] [data-a^="clipdrop:"]').click();
  await sleep(400);
  await s.page.click('[data-a^="clipdropgo:"]');
  await until(async () => (await clips(s.page)).length === 0, 'discarded');
  s.errors.length = 0;
});

// An error clears itself after 5 seconds, so one held back until the sheet closed would never be read.
for (const [name, raise, says] of [
  ['an action that failed', () => window.dispatchEvent(new ErrorEvent('error', { message: 'boom shown' })), null],
  ['a recording that could not be written', () => { CycleStore.S.clipsError = 'Not saved'; }, /not saved/i]]) {
  test('an error shows on top of an open sheet: ' + name, async (t) => {
    const s = await mixed(t);
    const open = async () => { await s.page.locator('.card[data-kind="voice"] [data-a^="clipdrop:"]').click(); await s.page.waitForSelector('.sheetlayer'); };
    if (!says) await open();
    await s.page.evaluate(raise);
    if (says) await open(); // a standing flag: the tap that opens the sheet is also what draws it
    const bar = s.page.locator('.errbar');
    await until(async () => (await bar.count()) === 1, 'bar shown');
    if (says) assert.match(await bar.innerText(), says);
    if (process.env.SHOT) await s.page.screenshot({ path: process.env.SHOT + (says ? '-save' : '-act') + '.png' });
    const over = await bar.evaluate((e) => { const r = e.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e.contains(at) ? '' : (at ? at.outerHTML.slice(0, 200) : 'nothing there') + ' ' + JSON.stringify(r); });
    assert.equal(over, '', 'nothing covers it');
    s.errors.length = 0;
  });
}

test('two waiting voice notes on the fight screen read as two blocks', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '500' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await s.page.locator('.vclip .pair').count()) === 1, 'one');
  await recordInsert(s.page);
  await until(async () => (await s.page.locator('.vclip .pair').count()) === 2, 'two');
  const gap = await s.page.evaluate(() => document.querySelectorAll('.vclip .cm')[1].getBoundingClientRect().top - document.querySelector('.vclip .pair').getBoundingClientRect().bottom);
  assert.ok(gap >= 22, 'gap ' + gap);
});

// Header controls keep 8px from the pill, text 4px; its 44px tap area covers no control at all.
test('the pill keeps clear of every control and text on every screen', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await sleep(400);
  await s.context.setOffline(true);
  const routes = ['home', 'todo', 'fights', 'progress', 'fight/fp', 'fight', 'settings', 'more', 'points', 'shop', 'week', 'updates', 'dropped', 'recordings', 'upset', 'uppast', 'insights', 'inslist', 'therlist', 'hot', 'therapy', 'chips', 'learned', 'techs', 'evals', 'myrules', 'reflect', 'views', 'newch', 'nudge', 'nudgenew', 'nudgedone', 'toask', 'issues', 'issuenew', 'cycle', 'sims', 'deadletters'];
  const bad = [];
  for (const width of [320, 375, 390, 430]) {
    await s.page.setViewportSize({ width, height: 740 });
    for (const route of routes) {
      await s.page.evaluate((r) => { if (r === 'fight/fp') window.cycleNative.route(r); else location.hash = '#/' + r; }, route);
      await sleep(80);
      const hit = await s.page.evaluate(() => {
        const scr = document.querySelector('.scr'); scr.scrollTop = 0; // the pill scrolls away with the header; measure it in view
        const gap = (a, b) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
        const out = [], pill = scr.querySelector('.nbk');
        const chips = [...scr.querySelectorAll('.nbk, .off')];
        const controls = [...scr.querySelectorAll('[data-a], a, button, input, textarea, select')].filter((e) => !chips.includes(e) && e.getClientRects().length);
        const texts = [];
        for (const walk = document.createTreeWalker(scr, NodeFilter.SHOW_TEXT); walk.nextNode();) {
          const n = walk.currentNode;
          if (!n.data.trim() || chips.some((c) => c.contains(n))) continue;
          const r = document.createRange(); r.selectNodeContents(n);
          texts.push(...[...r.getClientRects()].map((rect) => ({ rect, name: 'text ' + n.data.trim().slice(0, 24) })));
        }
        const name = (e) => e.tagName + '.' + e.className + ' ' + e.textContent.trim().slice(0, 24);
        chips.forEach((c) => {
          const b = c.getBoundingClientRect(), me = c.classList[0];
          if (b.left < 0 || b.right > innerWidth || b.top < 0) out.push(me + ' off screen');
          if (c !== pill) { texts.forEach((x) => { if (gap(b, x.rect) < 0) out.push(me + ' over ' + x.name); }); return; }
          controls.forEach((e) => { const g = gap(b, e.getBoundingClientRect()); if (g < 8) out.push(me + ' ' + g.toFixed(1) + 'px from ' + name(e)); });
          texts.concat(chips.filter((e) => e !== c).map((e) => ({ rect: e.getBoundingClientRect(), name: e.className }))).forEach((x) => { const g = gap(b, x.rect); if (g < 4) out.push(me + ' ' + g.toFixed(1) + 'px from ' + x.name); });
        });
        if (pill) { // absent only on the Not sent screen itself
          const b = pill.getBoundingClientRect(), a = getComputedStyle(pill, '::after');
          const tap = { left: b.left + 1 + parseFloat(a.left), right: b.right - 1 - parseFloat(a.right), top: b.top + 1 + parseFloat(a.top), bottom: b.bottom - 1 - parseFloat(a.bottom) };
          if (tap.bottom - tap.top < 44) out.push('tap area ' + (tap.bottom - tap.top) + 'px high');
          controls.forEach((e) => { if (gap(tap, e.getBoundingClientRect()) < 0) out.push('tap area covers ' + name(e)); });
          const cs = getComputedStyle(pill);
          if (cs.textTransform !== 'none' || cs.letterSpacing !== 'normal') out.push('pill restyled by the screen: ' + cs.textTransform + ' ' + cs.letterSpacing);
        }
        return out;
      });
      hit.forEach((h) => bad.push(width + ' ' + route + ': ' + h));
      if (['home', 'todo', 'fights', 'progress', 'fight', 'settings'].includes(route)) assert.equal(await s.page.locator('.nbk').count(), 1, 'pill on ' + route);
    }
  }
  assert.deepEqual(bad, []);
});

// One destination, one count: the bar stays out of the way while the pill shows, and still speaks when it does not.
test('a refused change raises the not-sent bar only when the pill is not showing', async (t) => {
  const s = await mixed(t);
  const bar = () => s.page.locator('.errbar').filter({ hasText: 'not sent' }).count();
  await s.page.evaluate(() => { location.hash = '#/home'; });
  await s.page.locator('.nbk').waitFor();
  assert.equal(await bar(), 0, 'no bar beside the pill');
  // The state before the count has run: a refused change and no pill. The offline event only redraws.
  await s.page.evaluate(() => { CycleStore.S.notBacked = 0; CycleStore.S.syncError = null; window.dispatchEvent(new Event('offline')); });
  assert.equal(await s.page.locator('.nbk').count(), 0);
  assert.equal(await bar(), 1, 'bar without the pill');
});

test('Not sent rows from another day say which day', async (t) => {
  const s = await mixed(t);
  const row = (k) => s.page.locator(`.card[data-kind="${k}"]`);
  assert.match(await row('voice').locator('.nsl').innerText(), /Note ·\s\d+:\d\d\s(am|pm)$/, 'today: the time alone');
  const meta = await row('refused').locator('.meta').textContent();
  assert.match(await row('refused').locator('.nsl').innerText(), /Sun\s1\sNov|[A-Z][a-z]{2}\s\d+\s[A-Z][a-z]{2}/);
  assert.match(meta, /[A-Z][a-z]{2} \d+ [A-Z][a-z]{2} · \d+:\d\d [ap]m$/);
  assert.doesNotMatch(meta, /\d+\/\d+\/\d{4}/);
  await s.page.evaluate(() => { CycleStore.S.items.find((x) => x.kind === 'priv').at = '2026-10-28T12:00:00Z'; window.dispatchEvent(new Event('offline')); });
  assert.match(await row('priv').locator('.nsl').innerText(), /Wed\s28\sOct ·\s\d+:\d\d\s[ap]m$/);
});

test('Export is an icon on the refused row and hands out the same text', async (t) => {
  const s = await mixed(t);
  const exp = s.page.locator('.card[data-kind="refused"] .ibtn[data-a="dlexport"][data-tip="Export"][aria-label="Export"]');
  assert.equal(await exp.count(), 1);
  assert.equal(await s.page.locator('[data-a="dlexport"]').count(), 1, 'no floating button');
  const box = await exp.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44);
  await s.page.evaluate(() => { const h = window.webkit.messageHandlers.cycle, post = h.postMessage; h.postMessage = (m) => { if (m.cmd === 'share') window.__shared = m.args; post(m); }; });
  await exp.click();
  const got = await s.page.evaluate(() => window.__shared);
  assert.equal(got.filename, 'cycle-not-sent.json');
  assert.equal(got.text, await s.page.evaluate(() => JSON.stringify(CycleStore.S.deadLetters, null, 2)));
  assert.match(got.text, /Water the plants/);
});

// ---- draft history size --------------------------------------------------------------------------------------------------
test('superseded draft history the server holds is dropped; anything unheld stays', async (t) => {
  const box = fakeBox();
  const s = await setup(t, { box, cfg: { draftMs: 1 } });
  await openFight(s.page);
  const type = async (v) => { await s.page.fill('[data-d="more"]', v); await sleep(250); };
  await type('a'); await type('ab'); await type('abc'); await type('abcd');
  const mine = async () => (await ls(s.page, 'cycle:privj.u-me')).rec.filter((r) => r.path.startsWith('drafts/'));
  await until(async () => (await mine()).every((r) => r.held), 'held');
  await type('abcde');
  await until(async () => { const m = await mine(); return m.every((r) => r.held) && m.length <= 2; }, 'pruned: ' + (await mine()).length);
  assert.match(JSON.stringify((await mine()).at(-1).value), /abcde/);
  box.privStatus = 500;
  await type('x'); await type('xy'); await type('xyz');
  assert.ok((await mine()).filter((r) => !r.held).length >= 3, 'unheld history kept');
});

// ---- the native recorder's final answers -------------------------------------------------------------------------------
test('an unreadable shell ledger is unknown, not empty: recordings still upload and the check-in still goes out', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { highestSeq: 1, made: ['audio-1'], clips: [waiting(1)], ledgerFail: true });
  await s.relaunch(s.page);
  await until(() => s.box.clips.size === 1, 'uploaded');
  await until(() => s.box.checkins.length, 'checked in');
  assert.ok(!s.box.checkins.some((c) => c.install === 'nat-1'), 'nothing is claimed about a ledger that could not be read');
});

test('a listed orphan with no number (older shell, set-aside ledger) is uploaded with a number of its own', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { highestSeq: 0, made: ['audio-1'], clips: [{ ...waiting(1), noSeq: true }] });
  await s.relaunch(s.page);
  await until(() => s.box.clips.size === 1, 'uploaded');
  const q = s.box.posts[0];
  assert.match(String(q.seq), /^\d+$/);
  assert.ok(q.install && !['null', 'undefined', 'nat-1'].includes(q.install), `install ${q.install}`);
});

test('a stop that returns nothing because recovery already has the recording reports nothing lost', async (t) => {
  const s = await setup(t, { shell: 7 });
  const out = await s.page.evaluate(async () => {
    await CycleStore.native.speechStart({ field: 'fightdetail', key: 'fp' });
    const d = JSON.parse(localStorage.getItem('mock:native'));
    d.clips[0].acked = true; d.stopAcked = true;
    localStorage.setItem('mock:native', JSON.stringify(d));
    localStorage.setItem('cycle:voiceclips', JSON.stringify([{ id: '1-a', nid: 'take-1', audio: btoa('audio-1'), mime: 'audio/aac', field: 'fightdetail', key: 'fp', clip: 'take-1', seq: 1, install: 'nat-1', uid: 'u-me', at: Date.now() }]));
    try { return { text: await CycleStore.transcribe({ field: 'fightdetail', key: 'fp' }) }; } catch (e) { return { error: e.message }; }
  });
  assert.deepEqual(out, { text: '' });
});

test('a stop answering No audio marks no number cancelled, even if the person then taps Cancel', async (t) => {
  const s = await setup(t, { shell: 7 });
  const error = await s.page.evaluate(async () => {
    await CycleStore.native.speechStart({ field: 'fightdetail', key: 'fp' });
    const d = JSON.parse(localStorage.getItem('mock:native'));
    d.stopError = 'No audio';
    localStorage.setItem('mock:native', JSON.stringify(d));
    let error = null;
    try { await CycleStore.keepRecording({ field: 'fightdetail', key: 'fp' }); } catch (e) { error = e.message; }
    await CycleStore.native.speechCancel();
    return error;
  });
  assert.equal(error, 'No audio');
  assert.deepEqual((await ls(s.page, 'cycle:voiceledger')).cancelled, {});
});

test('a start answered "Speech stopped" leaves no number open and the next start records', async (t) => {
  const s = await setup(t, { shell: 7 });
  await native(s.page, { startStopped: true });
  assert.equal(await s.page.evaluate(() => CycleStore.native.speechStart({}).then(() => 'started', (e) => e.message)), 'Speech stopped');
  assert.deepEqual(((await ls(s.page, 'cycle:voiceledger')) || { open: [] }).open, []);
  await native(s.page, { startStopped: false });
  assert.equal(await s.page.evaluate(() => CycleStore.native.speechStart({}).then(() => 'started', (e) => e.message)), 'started');
});

// ---- the guards that keep the only copy --------------------------------------------------------------------------------
const kvFail = (page, key) => page.evaluate((k) => { window.__kvFail = k; }, key);
const calls = async (page, cmd) => ((await ls(page, 'mock:native'))?.calls || []).filter((c) => c === cmd).length;

test('a clip the page could not save is not acked, so the shell’s file brings it back', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await openFight(s.page);
  await startRec(s.page);
  await kvFail(s.page, 'voiceclips');
  await s.page.click('[data-a="recins"]');
  await until(async () => (await s.page.locator('.errbar').allTextContents()).join().includes('Not saved'), 'Not saved shown');
  await sleep(300);
  assert.equal(await calls(s.page, 'speech.ack'), 0);
  s.box.mode = 'ok';
  s.page = await s.relaunch(s.page);
  await until(() => stored(s.box).includes('audio-1'), 'recovered and sent');
  await openFight(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-1'), 'words filed');
});

test('a clip stays until its words are on disk: inserting from the recording screen', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await startRec(s.page);
  await kvFail(s.page, 'priv.');
  await s.page.click('[data-a="recins"]');
  await until(() => s.box.clips.size === 1, 'uploaded');
  await sleep(600);
  assert.equal((await clips(s.page)).length, 1);
});
test('a clip stays until its words are on disk: recovery', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '500' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await kvFail(s.page, 'priv.');
  s.box.mode = 'ok';
  await foreground(s.page);
  await until(() => s.box.clips.size === 1, 'uploaded');
  await sleep(600);
  assert.equal((await clips(s.page)).length, 1);
});
test('a clip stays until its words are on disk: leaving Talk', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await s.page.click('[data-a="talk:more"]');
  await until(async () => (await made(s.page)).length === 1, 'listening');
  await kvFail(s.page, 'talk:');
  await s.page.click('[data-a="tkx"]');
  await until(() => s.box.clips.size === 1, 'uploaded');
  await sleep(600);
  assert.equal((await clips(s.page)).length, 1);
});

test('a receipt that names some other clip is no receipt', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'wrongheld' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await until(async () => (await box$(s.page)).includes('said audio-1'), 'words in');
  await sleep(600);
  const [c] = await clips(s.page);
  assert.ok(c, 'still kept');
  assert.notEqual(c.held, true);
});

for (const [name, reply] of [['that names none of them', (b) => ({ held: [], problems: [], install: { highestSeq: b.highestSeq, missing: [], missingCount: 0 } })], ['with no held list', () => ({ ok: true })]]) {
  test(`private records stay unheld after a reply ${name}`, async (t) => {
    const box = fakeBox({ privReply: reply });
    const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
    await s.page.evaluate(() => CycleStore.savePriv());
    await until(() => (box.privSent || []).length || box.privPosts > 1, 'asked');
    await sleep(800);
    const j = await ls(s.page, 'cycle:privj.u-me');
    assert.ok(j.rec.length, 'the entry is journaled');
    assert.deepEqual(j.rec.filter((r) => r.held), []);
  });
}

test('a pull never overwrites an edit the server has not named', async (t) => {
  const box = fakeBox();
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('a', 'first')] } });
  await backedUp(s.page, 'seeded');
  box.privPostStatus = 500;
  await s.page.evaluate(() => { CycleStore.S.priv.upsets[0].dump = 'not sent yet'; CycleStore.savePriv(); });
  await until(async () => (await ls(s.page, 'cycle:privj.u-me')).rec.some((r) => !r.held), 'journaled');
  box.records.push({ id: 'other-1', seq: 900, path: 'upsets/a', value: upset('a', 'from elsewhere'), at: Date.now() + 60000 });
  box.records.push({ id: 'other-2', seq: 901, path: 'upsets/z', value: upset('z', 'pulled'), at: Date.now() });
  await foreground(s.page);
  await until(async () => (await docUpsets(s.page)).includes('z:pulled'), 'the pull ran');
  assert.deepEqual(await docUpsets(s.page), ['a:not sent yet', 'z:pulled']);
});

test('numbers the server says it is missing are sent again', async (t) => {
  const box = fakeBox();
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await backedUp(s.page, 'seeded');
  const rec = (await ls(s.page, 'cycle:privj.u-me')).rec.find((r) => r.path === 'upsets/a');
  const sent = () => box.privSent.filter((r) => r.id === rec.id).length;
  assert.equal(sent(), 1);
  box.checkinReply = (b) => ({ install: b.install, held: 0, missing: [], missingCount: 0, notHeld: [], priv: { missing: [[rec.seq, rec.seq]], missingCount: 1 } });
  // More than once: a foreground that arrives while the boot check-in is still out joins it, and that one had the old reply.
  await until(async () => { await foreground(s.page); await sleep(300); return sent() >= 2; }, 'sent again');
});

test('first load: recordings from an older page get an owner and a number the check-in counts', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: '500' }) });
  await s.page.evaluate(() => {
    localStorage.removeItem('cycle:voiceledger');
    localStorage.setItem('cycle:voiceclips', JSON.stringify([1, 2].map((n) => ({ id: (1700000000000 + n) + '-old' + n, audio: btoa('left-' + n), mime: 'audio/aac', field: 'more', key: 'fight/fp' }))));
  });
  s.box.checkins.length = 0;
  s.page = await s.relaunch(s.page);
  await until(() => s.box.checkins.some((c) => c.highestSeq === 2 && c.waiting.length === 2), 'numbered in the check-in');
  assert.deepEqual((await clips(s.page)).map((c) => c.uid), ['u-me', 'u-me']);
});
test('first load: an old recording is the signed-in person’s before anything else runs', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await s.page.evaluate(() => localStorage.setItem('cycle:voiceclips', JSON.stringify([{ id: '1700000000001-old', audio: btoa('left'), mime: 'audio/aac', field: 'more', key: 'fight/fp' }])));
  s.page = await s.relaunch(s.page);
  await until(async () => (await clips(s.page))[0].uid === 'u-me', 'owned');
});

test('two receipts leave two kept copies', async (t) => {
  const s = await setup(t);
  await openFight(s.page);
  await recordInsert(s.page);
  await allStored(s.page, s.box, 1);
  await recordInsert(s.page);
  await allStored(s.page, s.box, 2);
  assert.deepEqual((await ls(s.page, 'cycle:voicekept')).map((c) => atob(c.audio)).sort(), ['audio-1', 'audio-2']);
});
test('a held private record is kept for 30 days and no longer', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'one'), upset('b', 'two')] } });
  await backedUp(s.page, 'seeded');
  await s.page.evaluate(() => {
    const j = JSON.parse(localStorage.getItem('cycle:privj.u-me'));
    for (const r of j.rec) { if (r.path === 'upsets/a') r.held = Date.now() - 29 * 86400000; if (r.path === 'upsets/b') r.held = Date.now() - 31 * 86400000; }
    localStorage.setItem('cycle:privj.u-me', JSON.stringify(j));
    CycleStore.S.priv.ownupSince = 7; CycleStore.savePriv();
  });
  await backedUp(s.page, 'next pass');
  await until(() => winner(s.box, 'ownupSince'), 'sent');
  const paths = (await ls(s.page, 'cycle:privj.u-me')).rec.map((r) => r.path);
  assert.ok(paths.includes('upsets/a'), '29 days: kept');
  assert.ok(!paths.includes('upsets/b'), '31 days: dropped');
});

test('a list or setting that goes empty or missing is never recorded as a deletion', async (t) => {
  const s = await setup(t, { priv: { ...PRIV, upsets: [upset('a', 'one')], prefs: { theme: 'dark' }, ownupSince: 5 } });
  await backedUp(s.page, 'seeded');
  await s.page.evaluate(() => { const p = CycleStore.S.priv; p.upsets = []; delete p.prefs.theme; delete p.ownupSince; p.affirmations = [{ id: 'f1', text: 'x' }]; CycleStore.savePriv(); });
  await until(() => winner(s.box, 'affirmations/f1'), 'the pass ran');
  assert.deepEqual(s.box.records.filter((r) => r.deleted).map((r) => r.path), []);
});

test('coming back online sends the kept clips', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'down' }) });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  s.box.mode = 'ok';
  await s.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await allStored(s.page, s.box, 1);
});
// Nothing here reopens the app, foregrounds it or fires `online`: a server that was briefly away raises none of them.
for (const [name, record, shown] of [
  ['a field', recordInsert, true],
  ['a Talk turn', async (page) => { await page.click('[data-a="talk:more"]'); await until(async () => (await made(page)).length === 1, 'listening'); await page.evaluate(() => window.cycleNative.speechSilence()); }, false],
  ['closing Talk', async (page) => { await page.click('[data-a="talk:more"]'); await until(async () => (await made(page)).length === 1, 'listening'); await page.click('[data-a="tkx"]'); }, false],
]) {
  test(`an upload that fails as the recording stops is retried by the timer: ${name}`, async (t) => {
    const s = await setup(t, { shell: 7, box: fakeBox({ mode: 'offline' }), cfg: { clipRetryMs: 300 } });
    await openFight(s.page);
    await record(s.page);
    await until(() => s.box.posts.length, 'upload tried');
    s.box.mode = 'ok';
    await allStored(s.page, s.box, 1);
    if (shown) await until(async () => (await box$(s.page)) === 'said audio-1', 'words in the box, once');
    else await until(async () => ((await ls(s.page, 'cycle:priv.u-me')).drafts['fightdetail:fp'] || { d: {} }).d.more === 'said audio-1', 'words in the draft Talk came from');
  });
}

test('a first stop the box hears no words in starts no timer', async (t) => {
  const s = await setup(t, { box: fakeBox({ mode: 'empty' }), cfg: { clipRetryMs: 100 } });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await sleep(1000);
  assert.equal(s.box.posts.length, 1); // counted from the start: a wrongly armed timer uploads just once more, at once
});

test('the retry timer leaves a clip with no words alone', async (t) => {
  const box = fakeBox({ modeFor: (audio) => (audio === 'audio-1' ? 'empty' : '500') });
  const s = await setup(t, { box, cfg: { clipRetryMs: 100 } });
  await openFight(s.page);
  await recordInsert(s.page);
  await s.page.waitForSelector('[data-a^="clipretry:"]');
  await recordInsert(s.page);
  await until(async () => await s.page.locator('[data-a^="clipretry:"]').count() === 2, 'both kept, neither still uploading');
  await foreground(s.page);
  const posts = (seq) => box.posts.filter((p) => p.seq === seq).length;
  await until(() => posts(2) >= 3, 'the timer is running');
  const n = posts(1);
  await until(() => posts(2) >= 5, 'two more rounds');
  assert.equal(posts(1), n);
});

// ---- two accounts on one phone ----------------------------------------------------------------------------------------
async function switchToHer(s) {
  await signOut(s.page);
  s.page = await s.relaunch(s.page);
  await signIn(s.page, 'u-her');
  await foreground(s.page);
}
test('her account neither imports nor acks a recording he started', async (t) => {
  const s = await setup(t, { shell: 7 });
  await openFight(s.page);
  await startRec(s.page);
  await s.page.evaluate(() => { const d = JSON.parse(localStorage.getItem('mock:native')); d.clips[0].state = 'waiting'; localStorage.setItem('mock:native', JSON.stringify(d)); });
  await s.page.evaluate(() => CycleStore.signOut());
  s.page = await s.relaunch(s.page);
  s.box.posts.length = 0;
  const acked = await calls(s.page, 'speech.ack');
  await signIn(s.page, 'u-her');
  await openFight(s.page);
  await foreground(s.page);
  await until(() => s.box.checkins.length, 'her check-in');
  await sleep(800);
  assert.equal(s.box.posts.length, 0, 'nothing posted');
  assert.equal(await calls(s.page, 'speech.ack'), acked, 'nothing acked');
  assert.deepEqual((await clips(s.page)).filter((c) => c.uid === 'u-her'), []);
});
test('a reply that arrives after the account changed files nothing under the new one', async (t) => {
  let release;
  const box = fakeBox();
  const s = await setup(t, { box, shell: 7 });
  await openFight(s.page);
  await startRec(s.page);
  box.gate = new Promise((r) => { release = r; });
  await s.page.click('[data-a="recins"]');
  await until(async () => (await clips(s.page)).length === 1, 'saved, uploading');
  await s.page.evaluate(async () => { await CycleStore.signOut(); });
  await signIn(s.page, 'u-her');
  release(); box.gate = null;
  await sleep(800);
  assert.equal(await calls(s.page, 'speech.ack'), 0);
  assert.equal((await clips(s.page)).length, 1, 'still his, still kept');
  assert.ok(!JSON.stringify(await ls(s.page, 'cycle:priv.u-her')).includes('said '), 'no words under her account');
});
test('an account that is not the backup one never journals or sends a private record', async (t) => {
  const s = await setup(t, { box: fakeBox({ owner: false }), priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await s.page.evaluate(() => CycleStore.savePriv());
  await sleep(1500);
  await s.page.evaluate(() => { CycleStore.S.priv.upsets[0].dump = 'edited'; CycleStore.savePriv(); });
  await sleep(1000);
  assert.deepEqual(s.box.privSent || [], []);
  assert.deepEqual(((await ls(s.page, 'cycle:privj.u-me')) || { rec: [] }).rec.filter((r) => r.value?.dump === 'edited'), []);
});

// Both of these broke when a later `var KIND` silently replaced the labels of entry kinds with those of typed table names.
test('entry kinds keep their names: Settings holds, and the title of an entry with no response type', async (t) => {
  const s = await setup(t);
  await s.page.evaluate(() => { location.hash = '#/settings'; });
  await s.page.waitForSelector('.hrw2');
  assert.deepEqual(await s.page.locator('.hrw2 .hl0').allTextContents(), ['Truth', 'Ask']);
  await s.page.evaluate(() => CycleStore.insert('items', { id: 'i9', couple_id: 'c1', sender_id: 'u-me', kind: 'truth', origin: 'fight', body: 'b', status: 'dropped', created_at: '2026-11-01T12:00:00Z' }));
  await s.page.evaluate(() => { location.hash = '#/dropped'; });
  await s.page.waitForSelector('.rem');
  assert.equal(await s.page.locator('.rem p').first().textContent(), 'Truth');
});
// cheap on purpose: only declarations at each file's own top level (its wrapper's indent), one name per line.
test('no top-level name is declared twice in the page’s scripts', () => {
  for (const [file, indent] of [['cycle-ui.js', ''], ['cycle-store.js', '  ']]) {
    const re = new RegExp('^' + indent + '(?:var|(?:async )?function) ([\\w$]+)', 'gm');
    const names = [...fs.readFileSync(path.join(WEB, file), 'utf8').matchAll(re)].map((m) => m[1]);
    assert.ok(names.length > 50, file + ': the pattern still finds the declarations');
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], file);
  }
});

test('coming back to an older tab, with nothing edited there, records nothing over the other tab’s edit', async (t) => {
  const { one, two, box } = await twoTabs(t);
  await two.evaluate(() => { CycleStore.S.priv.upsets[0].dump = 'edited in tab 2'; CycleStore.savePriv(); });
  await until(() => winner(box, 'upsets/a').value.dump === 'edited in tab 2', 'tab 2 sent');
  await foreground(one);
  await sleep(1200);
  assert.equal(winner(box, 'upsets/a').value.dump, 'edited in tab 2');
  assert.equal((await docUpsets(one))[0], 'a:edited in tab 2');
});
// Before the box has said whose account this is (the pull failed), it is asked with an empty batch.
test('no private record leaves before the box has said the account is the backup one', async (t) => {
  const box = fakeBox({ owner: false, privGetStatus: 500 });
  const s = await setup(t, { box, priv: { ...PRIV, upsets: [upset('a', 'mine')] } });
  await s.page.evaluate(() => CycleStore.savePriv());
  await sleep(1500);
  await sleep(800);
  assert.deepEqual(box.privSent || [], []);
});
