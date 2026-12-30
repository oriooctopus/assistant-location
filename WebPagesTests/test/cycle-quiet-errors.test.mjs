// An error bar is for something the person did, or a problem that lasts. Work the app does by itself (on open, foreground, back online) runs
// again by itself, so on a weak link or with the box struggling it raises no bar; a sync failure that will pass gets one only once it has lasted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const WK = process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC ? (await import(process.env.GL_WEBKIT_PW)).webkit : null;

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const UID = '78b76b33-e11c-4491-baa4-28aa38bd17c6'; // the account with a Chat tab
const COUPLE = { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 };
const MEMBERS = [{ user_id: UID, name: 'A', checkin_time: '21:00', hits_self: false }, { user_id: 'u-her', name: 'B', checkin_time: '21:00', hits_self: true }];
const seed = {
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: { couple: COUPLE, members: MEMBERS, rows: { items: {}, todos: {}, fight_markers: {} }, cursors: {}, outbox: [] },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
};

let browser, server, base;
before(async () => {
  server = http.createServer((req, res) => {
    const f = path.join(WEB, new URL(req.url, 'http://x').pathname);
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(f.endsWith('cycle.css') ? fs.readFileSync(f, 'utf8') + '\n#fx{display:none}' : fs.readFileSync(f)); // the shader hangs headless WebKit
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = WK ? await WK.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }) : await chromium.launch({ headless: true });
});
after(async () => { await browser.close(); server.close(); });

// net.box(path) / net.db(path) -> {status, body} | 'cut' (the reply starts, then the link drops while its body arrives) | undefined (= healthy)
async function open(net, extra = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript((sd) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [] };
    if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    const real = window.fetch;
    window.fetch = async (u, o) => {
      const r = await real.call(window, u, o);
      if (r.headers.get('x-cut') !== '1') return r;
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('[{"id"')); setTimeout(() => c.error(new TypeError('Load failed')), 5); } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  }, { ...seed, ...extra });
  const seen = [];
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': '*' };
  const answer = (route, a) => route.fulfill({ status: a === 'cut' ? 200 : a.status, contentType: 'application/json', headers: { ...cors, ...(a === 'cut' ? { 'x-cut': '1' } : {}) }, body: a === 'cut' ? '[]' : a.body });
  for (const [host, which] of [['x', 'db'], ['box', 'box']]) await context.route(`https://${host}.test/**`, (route) => {
    const p = new URL(route.request().url()).pathname;
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    seen.push(p);
    const a = net[which] && net[which](p);
    if (a) return answer(route, a);
    if (host === 'box') return answer(route, { status: 404, body: '{}' });
    return answer(route, { status: 200, body: JSON.stringify(p.endsWith('/couples') ? [COUPLE] : p.endsWith('/members') ? MEMBERS : []) });
  });
  const page = await context.newPage();
  await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tabbar');
  // Every bar ever drawn: one that came and went between two looks still counts.
  await page.evaluate(() => { window.__bars = []; const look = () => document.querySelectorAll('.errbar').forEach((b) => window.__bars.push(b.textContent)); new MutationObserver(look).observe(document.body, { childList: true, subtree: true }); look(); });
  const until = async (p) => { for (let i = 0; i < 100 && !seen.some((x) => x.endsWith(p)); i++) await page.waitForTimeout(50); assert.ok(seen.some((x) => x.endsWith(p)), p + ' was called'); };
  return { context, page, seen, until, bars: () => page.evaluate(() => window.__bars) };
}
const wake = (page) => page.evaluate(() => { window.cycleNative.foreground(); window.dispatchEvent(new Event('online')); });

for (const [name, reply] of [['a reply cut off half way', 'cut'], ['a login page instead of the box', { status: 200, body: '<html>' }]]) {
  test('coming back to the app raises no bar: ' + name, async () => {
    const o = await open({ box: () => reply });
    o.seen.length = 0;
    await wake(o.page);
    await o.until('/nudges/inbox'); await o.until('/durable/checkin');
    await o.page.waitForTimeout(600);
    assert.deepEqual(await o.bars(), []);
    await o.context.close();
  });
}

test('a sync reply cut off half way counts as no connection, not as an error', async () => {
  const o = await open({ db: () => 'cut' });
  await o.page.evaluate(() => window.CycleStore.sync());
  await o.page.waitForFunction(() => !window.CycleStore.S.syncing);
  assert.equal(await o.page.evaluate(() => window.CycleStore.S.syncError), null);
  assert.deepEqual(await o.bars(), []);
  await o.context.close();
});

test('a sync failure that will pass gets a bar only after it has lasted, and it goes once sync works', async () => {
  let down = true;
  const o = await open({ db: () => down ? { status: 503, body: '{"message":"busy"}' } : undefined });
  const sync = async () => { await o.page.waitForFunction(() => !window.CycleStore.S.syncing); await o.page.evaluate(() => window.CycleStore.sync()); };
  await sync(); await sync();
  assert.ok(await o.page.evaluate(() => window.CycleStore.S.syncError), 'the failure is recorded');
  assert.deepEqual(await o.bars(), [], 'no bar while it is fresh');
  await o.page.evaluate(() => { window.CycleStore.S.syncErrorAt -= 20000; });
  await sync();
  assert.deepEqual(await o.bars(), [], 'nor after 20 s');
  await o.page.evaluate(() => { window.CycleStore.S.syncErrorAt -= 11000; });
  await sync();
  assert.match(await o.page.textContent('.errbar'), /Server error/);
  down = false;
  await sync();
  assert.equal(await o.page.locator('.errbar').count(), 0);
  assert.equal(await o.page.evaluate(() => window.CycleStore.S.syncErrorAt), null, 'the next blip starts its own wait');
  await o.context.close();
});

test('a sync the server refuses shows at once', async () => {
  const o = await open({ db: () => ({ status: 403, body: '{"message":"no"}' }) });
  await o.page.waitForFunction(() => window.CycleStore.S.syncError && !window.CycleStore.S.syncing);
  assert.equal(await o.page.locator('.errbar').count(), 1);
  assert.ok(await o.page.evaluate(() => Date.now() - window.CycleStore.S.syncErrorAt < 20000), 'inside the 30 s a passing failure would wait');
  await o.context.close();
});

test('a bug in background work is kept in Settings > Errors, a lost connection is not', async () => {
  const o = await open({ box: () => 'cut' });
  const kinds = () => o.page.evaluate(() => window.CycleStore.S.errLog.filter((e) => e.kind === 'background').map((e) => e.msg));
  await wake(o.page); await o.until('/nudges/inbox'); await o.page.waitForTimeout(400);
  assert.deepEqual(await kinds(), []);
  await o.page.evaluate(() => { window.CycleStore.nudgeInbox = () => { throw new TypeError('x is not a function'); }; window.cycleNative.foreground(); });
  await o.page.waitForFunction(() => window.CycleStore.S.errLog.some((e) => e.kind === 'background'));
  assert.deepEqual(await kinds(), ['x is not a function']);
  assert.deepEqual(await o.bars(), []);
  await o.context.close();
});

test('Chats that cannot load: a bar when the screen has nothing to show, none over the saved list', async () => {
  const net = { box: (p) => p.startsWith('/insights/conversations') ? { status: 502, body: '{}' } : { status: 200, body: '{}' } };
  const list = (page) => page.click('[data-a="tab:insights"]').then(() => page.click('[data-a="go:inslist"]'));
  const empty = await open(net);
  await list(empty.page); await empty.until('/insights/conversations');
  await empty.page.waitForFunction(() => window.__bars.length > 0);
  await empty.context.close();
  const saved = await open(net, { ['ins.' + UID]: { convs: [{ id: 'k1', title: 'Saved chat', updated_at: '2026-12-01T00:00:00Z' }], byId: {} } });
  await list(saved.page); await saved.until('/insights/conversations');
  await saved.page.waitForSelector('text=Saved chat'); await saved.page.waitForTimeout(500);
  assert.deepEqual(await saved.bars(), []);
  await saved.page.click('[data-a="inspin:k1"]'); // a tap is different: its failure shows
  await saved.page.waitForSelector('text=Couldn’t pin', { timeout: 5000 });
  await saved.context.close();
});
