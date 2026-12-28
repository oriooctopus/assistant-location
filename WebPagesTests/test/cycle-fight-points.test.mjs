// After a fight: "Still fighting?", "Warm with each other?", then Oliver's negative points. Private tier (priv.after), synced to
// the box's /fight-points. Runs in Chromium, plus WebKit when GL_WEBKIT_PW/GL_WEBKIT_EXEC are set.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const { default: C } = await import('./cycle-load.mjs');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const srv = http.createServer((req, res) => {
  const f = path.join(WEB, new URL(req.url, 'http://x').pathname);
  fs.readFile(f, (e, b) => { if (e) { res.statusCode = 404; res.end(); } else { res.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream'); res.end(b); } });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.unref();
const URL_ = 'http://127.0.0.1:' + srv.address().port + '/index.html';
const engines = { chromium };
if (process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC) {
  const pw = await import(process.env.GL_WEBKIT_PW);
  engines.webkit = { launch: (o) => pw.webkit.launch({ ...o, executablePath: process.env.GL_WEBKIT_EXEC }) };
}

const OLIVER = C.INSIGHTS_UID, ESME = 'u-her', HOUR = 36e5;
const marker = (id, hoursAgo, o) => ({ id, couple_id: 'c1', logged_by: ESME, at: new Date(Date.now() - hoursAgo * HOUR).toISOString(), repaired_at: null, hit_self: null, hit_related: null, summary: null, summary_notes_at: null, text_on: false, texts: [], deleted_at: null, ...o });
const seed = (me, { markers, mySize, priv }) => {
  const other = me === OLIVER ? ESME : OLIVER;
  const sh = {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: me, name: 'Me', checkin_time: '21:00', hits_self: false }, { user_id: other, name: 'Hera Smith', checkin_time: '21:00', hits_self: false }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_markers: Object.fromEntries(markers.map((m) => [m.id, m])), fight_notes: {}, fight_vents: {}, rewards: {}, redemptions: {}, nudges: {},
      fight_ratings: Object.fromEntries(Object.entries(mySize).map(([id, n]) => [id + ':' + me, { id: id + ':' + me, fight_marker_id: id, user_id: me, intensity: n, updated_at: new Date().toISOString() }])) },
    cursors: {}, outbox: [],
  };
  return { session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: me, email: 'me@x.test' } }, ['shared.' + me]: sh, ['priv.' + me]: { fights: [], prefs: {}, ...priv } };
};

test('points suggested from the fight size; next ask a day on, none once done or after 7 unanswered days', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(C.fightPointsFor), [0, 1, 2, 3, 5]);
  const D = 24 * HOUR;
  assert.equal(C.afterNext(1000, undefined, 1000), 1000 + D);
  assert.equal(C.afterNext(1000, undefined, 1000 + 7 * D), 1000 + D);
  assert.equal(C.afterNext(1000, undefined, 1001 + 7 * D), null);
  assert.equal(C.afterNext(1000, { log: [{ at: 5, ans: 'fighting' }], next: 5 + D }, 1000 + 30 * D), 5 + D);
  assert.equal(C.afterNext(1000, { log: [], next: null, doneAt: 9 }, 2000), null);
});

for (const [name, type] of Object.entries(engines)) describe(name, () => {
  let browser;
  before(async () => { browser = await type.launch({ headless: true }); });
  after(async () => { await browser.close(); });

  // box: the server's fight points (fightId -> row). mode 'down' answers 502; hold() parks the next POST until released.
  async function open({ me = OLIVER, markers = [marker('f1', 26)], mySize = { f1: 4 }, priv = {}, box = {} } = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
      window.__calls = [];
      if (location.search === '?seed') for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
      window.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => {
        window.__calls.push({ cmd, args });
        let r = null;
        if (cmd === 'store.get') r = localStorage.getItem('cycle:' + args.key);
        else if (cmd === 'store.set') { if (args.value === null) localStorage.removeItem('cycle:' + args.key); else localStorage.setItem('cycle:' + args.key, args.value); }
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.indexOf('cycle:' + args.prefix) === 0).map((k) => k.slice(6));
        else if (cmd === 'notify.status') r = 'granted';
        else if (cmd === 'lock.get') r = false;
        else if (cmd === 'notify.permission') r = true;
        setTimeout(() => window.__cycleReply(id, r, null), 0);
      } } } };
    }, { sd: seed(me, { markers, mySize, priv }) });
    const sent = []; // every request that tried to leave the phone for Supabase
    await context.route('https://x.test/**', (route) => { sent.push(route.request().url() + ' ' + (route.request().postData() || '')); return route.abort(); });
    const api = { points: { ...box }, posts: [], requests: 0, mode: 'up', gate: null };
    await context.route('https://box.test/**', async (route) => {
      const req = route.request(), headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type' };
      if (new URL(req.url()).pathname !== '/fight-points') return route.fulfill({ status: 404, headers, body: '' });
      api.requests++;
      if (api.mode === 'down') return route.fulfill({ status: 502, headers, body: '' });
      if (req.method() === 'POST') {
        const b = req.postDataJSON();
        api.posts.push(b);
        if (api.gate) { const g = api.gate; api.gate = null; await g; }
        api.points[b.fightId] = { fightId: b.fightId, date: b.date, points: b.points };
        return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{"ok":true}' });
      }
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ points: Object.values(api.points) }) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_ + '?seed', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-a="upset"]');
    return { context, page, sent, api };
  }
  const stored = (page, me = OLIVER) => page.evaluate((u) => ({ sh: JSON.parse(localStorage.getItem('cycle:shared.' + u)), pv: JSON.parse(localStorage.getItem('cycle:priv.' + u)) }), me);
  const scheduled = (page) => page.evaluate(() => window.__calls.filter((x) => x.cmd === 'notify.schedule').map((x) => x.args));
  const title = (page) => page.textContent('.bs.aft h3');
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('timed out: ' + what); };
  const answerToPoints = async (page) => {
    await page.click('.aftdue');
    await page.click('[data-a="aftfight:no"]');
    assert.equal(await title(page), 'Warm with each other?');
    await page.click('[data-a="aftwarm:yes"]');
    assert.equal(await title(page), 'Negative points');
  };
  const openFight = async (page) => { await page.evaluate(() => window.cycleNative.route('fight/f1')); await page.waitForSelector('.fd'); };

  test('Home row, No, Yes, suggested points, Save, POST; then the fight page shows +3 and an edit resends', async () => {
    const { context, page, api, sent } = await open();
    assert.match(await page.textContent('.aftdue'), /Fight · \w{3} \d+:\d\d[ap]m.*Still fighting\?/);
    assert.match(await page.textContent('.nd .lab'), /To do · 1/);
    await page.click('.aftdue');
    assert.equal(await title(page), 'Still fighting?');
    assert.equal(api.posts.length, 0);
    await page.click('[data-a="sheet:close"].xb');
    await answerToPoints(page);
    assert.deepEqual(await page.$$eval('.bs.aft .lk', (e) => e.map((x) => x.textContent)), ['0', '1', '2', '3', '4', '5']);
    assert.equal(await page.textContent('.bs.aft .lk.on'), '3', 'size 4 suggests 3');
    await page.click('.bs.aft .save');
    assert.equal(await page.locator('.bs.aft').count(), 0);
    assert.equal(await page.locator('.aftdue').count(), 0);
    await until(() => api.posts.length === 1, 'POST');
    const mk = (await stored(page)).sh.rows.fight_markers.f1;
    assert.deepEqual({ ...api.posts[0], opId: 0 }, { fightId: 'f1', date: C.localDay(Date.parse(mk.at), 'America/New_York'), points: 3, opId: 0 });
    assert.ok(api.posts[0].opId);
    await until(async () => (await stored(page)).pv.after.f1.sent === 3, 'sent recorded');
    await openFight(page);
    assert.equal((await page.textContent('.aftsec .srow')).trim(), '3 negative points');
    await page.click('.aftsec .srow');
    assert.equal(await title(page), 'Negative points');
    assert.equal(await page.textContent('.bs.aft .lk.on'), '3');
    await page.click('[data-a="aftpts:5"]');
    assert.equal(await page.textContent('.bs.aft .lk.on'), '5');
    await page.click('.bs.aft .save');
    assert.equal((await page.textContent('.aftsec .srow')).trim(), '5 negative points');
    await until(() => api.posts.length === 2, 'second POST');
    assert.equal(api.posts[1].points, 5);
    assert.notEqual(api.posts[1].opId, api.posts[0].opId);
    const { sh } = await stored(page);
    assert.deepEqual(sh.outbox, []);
    assert.doesNotMatch(sent.join('\n'), /opId|points=|"points"|doneAt/);
    await context.close();
  });

  for (const [ans, taps, label] of [['fighting', ['aftfight:yes'], 'Still fighting'], ['notwarm', ['aftfight:no', 'aftwarm:no'], 'Not warm']]) {
    test(ans + ': no points step, asks again 24h later', async () => {
      const { context, page, api } = await open();
      await page.click('.aftdue');
      const t = Date.now();
      for (const a of taps) await page.click('[data-a="' + a + '"]');
      assert.equal(await page.locator('.bs.aft').count(), 0);
      assert.equal(await page.locator('.aftdue').count(), 0);
      await until(async () => (await stored(page)).pv.after?.f1, 'stored');
      const rec = (await stored(page)).pv.after.f1;
      assert.equal(rec.log[0].ans, ans);
      assert.ok(Math.abs(rec.next - t - 24 * HOUR) < 5000);
      await until(async () => (await scheduled(page)).some((n) => n.id === 'fu-f1' && n.at === rec.next), 'notification moved');
      const n = (await scheduled(page)).filter((x) => x.id === 'fu-f1').pop();
      assert.deepEqual([n.title, n.body, n.route], ['After the fight', 'Still fighting?', 'after/f1']);
      await openFight(page);
      assert.match((await page.textContent('.aftsec .srow')).trim(), new RegExp('^' + label + ' · again \\w{3} \\d+:\\d\\d[ap]m$'));
      assert.equal(api.posts.length, 0);
      await context.close();
    });
  }

  test('saved offline: the screen changes at once, and it is sent after reconnecting', async () => {
    const { context, page, api } = await open();
    await context.setOffline(true);
    await answerToPoints(page);
    await page.click('.bs.aft .save');
    assert.equal(await page.locator('.aftdue').count(), 0);
    await until(async () => (await stored(page)).pv.after?.f1?.doneAt, 'on disk');
    assert.equal(api.posts.length, 0);
    await context.setOffline(false);
    await until(() => api.posts.length === 1, 'sent on reconnect');
    assert.equal(api.posts[0].points, 3);
    await context.close();
  });

  test('box down: kept, and sent after a reload with the same opId', async () => {
    const { context, page, api } = await open();
    api.mode = 'down';
    await answerToPoints(page);
    await page.click('.bs.aft .save');
    await until(async () => (await stored(page)).pv.after?.f1?.opId, 'opId persisted');
    const { opId } = (await stored(page)).pv.after.f1;
    api.mode = 'up';
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await until(() => api.posts.length === 1, 'sent after reload');
    assert.deepEqual([api.posts[0].points, api.posts[0].opId], [3, opId]);
    assert.equal(await page.locator('.aftdue').count(), 0);
    await context.close();
  });

  test('an edit made while a send is in flight is sent afterwards', async () => {
    const { context, page, api } = await open();
    let release;
    api.gate = new Promise((r) => { release = r; });
    await answerToPoints(page);
    await page.click('.bs.aft .save');
    await until(() => api.posts.length === 1, 'first POST');
    await openFight(page);
    await page.click('.aftsec .srow');
    await page.click('[data-a="aftpts:1"]');
    await page.click('.bs.aft .save');
    release();
    await until(() => api.posts.length === 2, 'second POST');
    assert.equal(api.points.f1.points, 1);
    await until(async () => (await stored(page)).pv.after.f1.sent === 1, 'recorded');
    await context.close();
  });

  test('points the server already has mark the fight done; a deleted fight is sent as 0', async () => {
    const { context, page, api } = await open({ box: { f1: { fightId: 'f1', date: '2026-01-01', points: 2 } } });
    await until(async () => (await stored(page)).pv.after?.f1?.sent === 2, 'merged');
    await until(async () => (await page.locator('.aftdue').count()) === 0, 'row gone');
    await openFight(page);
    assert.equal((await page.textContent('.aftsec .srow')).trim(), '2 negative points');
    assert.equal(api.posts.length, 0);
    await context.close();
    const del = await open({ markers: [marker('f1', 26, { deleted_at: new Date().toISOString() })], priv: { after: { f1: { next: null, log: [], points: 3, doneAt: 1, sent: 3 } } } });
    await until(() => del.api.posts.length === 1, 'zero sent');
    assert.equal(del.api.posts[0].points, 0);
    await del.context.close();
  });

  test('old unanswered fights are not asked about; the fight page still offers it; To-dos tab and push route', async () => {
    const { context, page } = await open({ markers: [marker('f1', 26), marker('old', 8 * 24), marker('new', 2)], mySize: {} });
    assert.equal(await page.locator('.aftdue').count(), 1);
    await page.click('[data-a="tab:todo"]');
    await page.click('.td-row.aftdue');
    const x = await page.locator('.bs.aft .xb').boundingBox();
    assert.deepEqual([x.width, x.height], [44, 44], 'the close button keeps its size outside Home');
    assert.equal(await title(page), 'Still fighting?');
    await page.click('[data-a="aftfight:no"]');
    await page.click('[data-a="aftwarm:yes"]');
    assert.equal(await page.textContent('.bs.aft .lk.on'), '0', 'unrated counts as size 1');
    await page.evaluate(() => window.cycleNative.route('after/old'));
    await page.waitForSelector('.fd .aftsec');
    assert.equal(await title(page), 'Still fighting?');
    const ids = (await scheduled(page)).filter((n) => n.id.startsWith('fu-')).map((n) => n.id);
    assert.deepEqual([...new Set(ids)], ['fu-new'], 'only a future ask is scheduled');
    await context.close();
  });

  test('Esme: a fight that is due shows no row, and the after/ route opens nothing', async () => {
    const { context, page, api } = await open({ me: ESME, markers: [marker('f1', 26)] });
    await page.waitForSelector('.nd');
    assert.equal(await page.locator('.aftdue').count(), 0);
    await page.evaluate(() => window.cycleNative.route('after/f1'));
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.bs.aft').count(), 0);
    assert.equal(await page.locator('.aftsec').count(), 0);
    assert.equal(api.requests, 0);
    await context.close();
  });

  test('Esme: no row, no section, the old follow-up notification, and no /fight-points request', async () => {
    const f = marker('f1', 2, { logged_by: ESME });
    const { context, page, api } = await open({ me: ESME, markers: [f], priv: { fights: [{ id: 'f1', at: Date.parse(f.at), followed: false }] } });
    await until(async () => (await scheduled(page)).some((n) => n.id === 'fu-f1'), 'follow-up');
    const n = (await scheduled(page)).filter((x) => x.id === 'fu-f1').pop();
    assert.deepEqual([n.title, n.body, n.route, n.at], ['Follow up', 'How is it now?', 'log-followup', Date.parse(f.at) + 24 * HOUR]);
    assert.equal(await page.locator('.aftdue').count(), 0);
    await openFight(page);
    assert.equal(await page.locator('.aftsec').count(), 0);
    await page.evaluate(() => window.cycleNative.foreground());
    await page.waitForTimeout(500);
    assert.equal(api.requests, 0);
    await context.close();
  });
});
