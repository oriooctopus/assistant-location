// What must survive offline, a second tab, a reload and a stalled link: drafts, voice notes, the outbox, chat rename/delete,
// an answer that never arrives, and the partner's newer text. The real page over https routed from disk; Supabase is an
// in-memory fake, the box is stubbed, the native shell is absent (localStorage).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const APP = 'https://app.test/index.html';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const OLIVER = '78b76b33-e11c-4491-baa4-28aa38bd17c6', ESME = '31f233a3-8acf-4d0f-a609-1f3854c6613e';
const COUPLE = { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 };
const MEMBERS = [{ user_id: OLIVER, name: 'Oliver', checkin_time: '21:00', hits_self: false }, { user_id: ESME, name: 'Esme', checkin_time: '21:00', hits_self: true }];
const TABLES = ['items', 'todos', 'todo_events', 'todo_comments', 'todo_nudges', 'checkins', 'fight_markers', 'fight_notes', 'fight_ratings', 'rewards', 'redemptions', 'nudges', 'nudge_sends', 'nudge_replies', 'nudge_awards', 'challenges', 'challenge_logs', 'challenge_days', 'challenge_breaks', 'upsets', 'therapy_items'];
const ITEM = { id: 'i1', couple_id: 'c1', body: 'old body', description: null, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' };

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error('timed out: ' + what); };

async function open({ uid = OLIVER, items = [], chats = [], clips = null, cfg = {}, hangBox = false } = {}) {
  const net = { offline: false, hangBox, holdAnswer: false };
  const db = Object.fromEntries(TABLES.map((t) => [t, []]));
  db.items = items.map((r) => ({ ...r }));
  const box = { chats: chats.map((c) => ({ ...c })), posts: [], transcribes: 0 };
  const rows = Object.fromEntries(TABLES.map((t) => [t, {}]));
  items.forEach((r) => { rows.items[r.id] = r; });
  const sd = {
    session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'x@x.test' } },
    ['shared.' + uid]: { couple: COUPLE, members: MEMBERS, rows, cursors: {}, outbox: [], deadLetters: [] },
    ['priv.' + uid]: { fights: [], nudges: [], nudge_sends: [], prefs: {}, queued: [], drafts: {} },
    ['ins.' + uid]: { convs: chats.map((c) => ({ id: c.id, title: c.title, updated_at: c.updated_at, pinned: false })), byId: {}, x: {}, th: { convs: [], byId: {} } },
    ...(clips ? { voiceclips: clips } : {}),
  };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(({ sd, cfg }) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [100], ...cfg };
    if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
  }, { sd, cfg });
  await context.route('https://app.test/**', (route) => {
    const f = path.join(WEB, new URL(route.request().url()).pathname);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  });
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await context.route('https://x.test/**', (route) => {
    if (net.offline) return route.abort();
    const req = route.request(), u = new URL(req.url()), t = u.pathname.split('/').pop();
    if (t === 'couples') return json(route, 200, [COUPLE]);
    if (t === 'members') return json(route, 200, MEMBERS);
    if (!db[t]) return json(route, 200, []);
    const id = (u.searchParams.get('id') || '').replace('eq.', '');
    if (req.method() === 'POST') { db[t].push(JSON.parse(req.postData())); return route.fulfill({ status: 201, body: '' }); }
    if (req.method() === 'PATCH') {
      const row = db[t].find((r) => r.id === id);
      Object.assign(row, JSON.parse(req.postData()), { updated_at: new Date().toISOString() });
      return json(route, 200, [row]);
    }
    return json(route, 200, id ? db[t].filter((r) => r.id === id) : db[t]);
  });
  await context.route('https://box.test/**', async (route) => {
    if (net.offline) return route.abort();
    const req = route.request(), u = new URL(req.url()), m = /^\/insights\/conversations(?:\/(.+))?$/.exec(u.pathname);
    if (net.hangBox) return; // never answers
    if (u.pathname === '/transcribe') { box.transcribes++; return json(route, 200, { text: 'spoken words', held: [u.searchParams.get('clip')] }); }
    if (u.pathname === '/insights' && req.method() === 'POST') {
      box.posts.push(JSON.parse(req.postData()));
      if (net.holdAnswer) { net.holdAnswer = false; return; } // the first send stalls on a dead link
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ t: 'done', answer: 'an answer', mode: 'normal', model: 'opus' }) + '\n\n' });
    }
    if (m && !m[1]) return json(route, 200, { conversations: box.chats });
    if (m) {
      const c = box.chats.find((x) => x.id === m[1]);
      if (!c) return json(route, 404, { error: 'not found' });
      if (req.method() === 'PATCH') Object.assign(c, JSON.parse(req.postData()));
      if (req.method() === 'DELETE') box.chats = box.chats.filter((x) => x !== c);
      return json(route, 200, c);
    }
    return json(route, 404, { error: 'not found' });
  });
  const broke = [];
  const tab = async () => {
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    page.on('console', (m) => { if (/cycle (boot|screen) failed/.test(m.text())) broke.push(m.text()); });
    await page.goto(APP, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return page;
  };
  return { context, net, db, box, broke, tab, page: await tab() };
}
const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem('cycle:' + k)), key);
const chatTab = (page) => page.click('.tabbar [data-a="tab:insights"]');
const msg = (page) => page.inputValue('[data-d="ins_msg"]');

test('unsent chat text survives tapping the Chat tab again, and a reload; nothing is sent', async () => {
  const o = await open();
  await chatTab(o.page);
  await o.page.fill('[data-d="ins_msg"]', 'half typed');
  await chatTab(o.page);
  assert.equal(await msg(o.page), 'half typed');
  await o.page.reload(); await o.page.waitForSelector('.tabbar');
  await chatTab(o.page);
  if (await o.page.locator('[data-d="ins_msg"]').count() === 0) await chatTab(o.page);
  assert.equal(await msg(o.page), 'half typed');
  assert.equal(o.box.posts.length, 0);
  // emptying the field still discards it
  await o.page.fill('[data-d="ins_msg"]', '');
  await chatTab(o.page);
  assert.equal(await msg(o.page), '');
  await o.context.close();
});

const CLIP = { id: '1700000000000-a', audio: 'QVVESU8=', mime: 'audio/mp4', field: 'ins_msg', key: 'insights:new', dur: 5 };

test('a transcribed voice note is on disk when its clip goes, and survives the Chat tab', async () => {
  const o = await open({ clips: [CLIP] });
  await until(async () => (await stored(o.page, 'voiceclips')).length === 0, 'clip done');
  assert.equal((await stored(o.page, 'priv.' + OLIVER)).drafts['insights:new'].d.ins_msg, 'spoken words', 'the draft is written before the clip is dropped');
  await chatTab(o.page);
  assert.equal(await msg(o.page), 'spoken words');
  await chatTab(o.page);
  assert.equal(await msg(o.page), 'spoken words');
  await o.context.close();
});

test('a pending voice note shows after an offline reload, and a reload mid-upload still delivers it', async () => {
  const o = await open({ clips: [CLIP], cfg: { transcribeTimeoutMs: 60000 }, hangBox: true });
  await chatTab(o.page);
  await o.page.waitForSelector('[data-a="clipretry:' + CLIP.id + '"]', { timeout: 5000 });
  assert.match(await o.page.locator('.vclip').innerText(), /not sent/i);
  assert.equal((await stored(o.page, 'voiceclips')).length, 1);
  o.net.hangBox = false;
  await o.page.reload(); await o.page.waitForSelector('.tabbar');
  await until(async () => (await stored(o.page, 'voiceclips')).length === 0, 'clip done');
  await chatTab(o.page);
  if (await o.page.locator('[data-d="ins_msg"]').count() === 0) await chatTab(o.page);
  assert.equal(await msg(o.page), 'spoken words');
  assert.deepEqual(o.broke, [], 'a reload on a chat address boots');
  await o.context.close();
});

test('two offline tabs: every queued write reaches the server once (Esme)', async () => {
  const o = await open({ uid: ESME });
  const a = o.page, b = await o.tab();
  o.net.offline = true;
  const add = (page, id) => page.evaluate((id) => { CycleStore.insert('items', { id, couple_id: 'c1', body: id, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }); return CycleStore.persistNow(); }, id);
  await add(a, 'from-a'); await add(b, 'from-b'); await add(a, 'from-a-again');
  const u = 'shared.' + ESME;
  assert.deepEqual((await stored(a, u)).outbox.map((x) => x.id).sort(), ['from-a', 'from-a-again', 'from-b']);
  await b.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  o.net.offline = false;
  await Promise.all([a, b].map((p) => p.evaluate(() => window.dispatchEvent(new Event('online')))));
  await until(async () => (await stored(a, u)).outbox.length === 0 && o.db.items.length >= 3, 'both sent');
  await b.evaluate(() => { CycleStore.retryPush(); window.dispatchEvent(new Event('online')); return CycleStore.persistNow(); });
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(o.db.items.map((r) => r.id).sort(), ['from-a', 'from-a-again', 'from-b']);
  assert.deepEqual((await stored(a, u)).outbox, []);
  await o.context.close();
});

const CHATS = [{ id: 'k1', title: 'alpha', updated_at: '2026-11-02T00:00:00Z' }, { id: 'k2', title: 'beta', updated_at: '2026-11-01T00:00:00Z' }];
const chatList = async (page) => { await page.click('[data-a="go:inslist"]'); await page.waitForSelector('.insrow'); };

test('chat rename and delete made offline survive a reload and reach the box', async () => {
  const o = await open({ chats: CHATS });
  await chatTab(o.page);
  await chatList(o.page);
  o.net.offline = true;
  await o.page.click('[data-a="insren:k1"]');
  await o.page.fill('[data-d="ins_ren"]', 'renamed');
  await o.page.click('[data-a="inssaveren:k1"]');
  await o.page.click('[data-a="insdel:k2"]');
  await until(async () => (await stored(o.page, 'shared.' + OLIVER)).outbox.length === 2, 'queued');
  await o.page.reload(); await o.page.waitForSelector('.tabbar');
  o.net.offline = false;
  await o.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(() => o.box.chats.length === 1 && o.box.chats[0].title === 'renamed', 'box has both: ' + JSON.stringify(o.box.chats));
  await chatTab(o.page);
  await chatList(o.page);
  assert.deepEqual(await o.page.locator('.insrow .grow').allInnerTexts(), ['renamed']);
  await o.context.close();
});

test('a send stalled on a dead link is given up after a bounded wait and sent again, once', async () => {
  const o = await open({ cfg: { insIdleMs: 700 } });
  await chatTab(o.page);
  o.net.holdAnswer = true;
  await o.page.fill('[data-d="ins_msg"]', 'stalled send');
  await o.page.click('[data-a="inssend"]');
  await o.page.waitForSelector('text=an answer', { timeout: 15000 });
  assert.deepEqual(o.box.posts.map((p) => [p.message, p.retry]), [['stalled send', false], ['stalled send', true]]);
  assert.equal(await o.page.locator('.im.u').count(), 1);
  await o.context.close();
});

test('with the link still dead, the stalled send ends in Retry', async () => {
  const o = await open({ cfg: { insIdleMs: 500, insPeekMs: 500, insAutoDelays: [] } });
  await chatTab(o.page);
  o.net.hangBox = true;
  await o.page.fill('[data-d="ins_msg"]', 'stalled send');
  await o.page.click('[data-a="inssend"]');
  await o.page.waitForSelector('[data-a="insretry"]', { timeout: 30000 });
  await o.context.close();
});

test('a queued offline edit does not overwrite what the partner changed meanwhile; an uncontested one goes through', async () => {
  const o = await open({ uid: ESME, items: [ITEM, { ...ITEM, id: 'i2' }] });
  o.net.offline = true;
  await o.page.evaluate(() => { CycleStore.patch('items', 'i1', { body: 'my old edit' }); CycleStore.patch('items', 'i2', { body: 'my other edit' }); return CycleStore.persistNow(); });
  // The first try has to fail while offline; without this wait the link is back before anything was attempted.
  await until(async () => { const q = (await stored(o.page, 'shared.' + ESME)).outbox; return q.length === 2 && q.every((x) => x.waited); }, 'tried while offline');
  Object.assign(o.db.items[0], { body: 'partner newer', updated_at: new Date().toISOString() });
  o.net.offline = false;
  await o.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await stored(o.page, 'shared.' + ESME)).outbox.length === 0, 'sent');
  assert.deepEqual(o.db.items.map((r) => r.body), ['partner newer', 'my other edit']);
  const sh = await stored(o.page, 'shared.' + ESME);
  assert.equal(sh.rows.items.i1.body, 'partner newer');
  assert.equal(sh.deadLetters[0].entry.patch.body, 'my old edit', 'my words stay readable under Not sent');
  await o.context.close();
});
