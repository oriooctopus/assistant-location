// Oliver's read-only view of Esme's therapist's chats: Chats -> Therapist row -> list -> thread (box stubbed; the real box is never called).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const haveWebkit = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC);
const pw = haveWebkit ? await import(process.env.GL_WEBKIT_PW) : null;

const OLIVER = '78b76b33-e11c-4491-baa4-28aa38bd17c6', ESME = '31f233a3-8acf-4d0f-a609-1f3854c6613e';
const NOW = '2026-11-23T15:00:00Z';
const COUPLE = { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 };
const MEMBERS = [{ user_id: OLIVER, name: 'Oliver', checkin_time: '21:00', hits_self: false }, { user_id: ESME, name: 'Esme', checkin_time: '21:00', hits_self: true }];
const EMPTY = ['items', 'todos', 'todo_events', 'todo_comments', 'todo_nudges', 'checkins', 'fight_markers', 'fight_notes', 'rewards', 'redemptions', 'nudges', 'nudge_sends', 'nudge_replies', 'nudge_awards', 'challenges', 'challenge_logs', 'upsets', 'issues', 'kudos'];
function seed(uid, convs, nudges = []) {
  const rows = Object.fromEntries(EMPTY.map((t) => [t, {}]));
  const sd = {
    session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'x@x.test' } },
    ['shared.' + uid]: { couple: COUPLE, members: MEMBERS, rows, cursors: {}, outbox: [], deadLetters: [] },
    ['priv.' + uid]: { fights: [], nudges, nudge_sends: [], prefs: {}, queued: [], drafts: {} },
  };
  if (convs) sd['ins.' + uid] = convs;
  return sd;
}


describe('therapist chats, Oliver view (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  const LIST = [{ id: 'th1', title: 'What he wants to change', updated_at: '2026-11-23T14:00:00Z' }, { id: 'th2', title: 'Second chat', updated_at: '2026-11-20T10:00:00Z' }];
  const THREAD = { id: 'th1', title: 'What he wants to change', updated_at: '2026-11-23T14:00:00Z', messages: [
    { role: 'user', text: 'What has Oliver said he most wants to change?', at: '2026-11-23T13:59:00Z' },
    { role: 'assistant', text: 'He said he wants to **stay calm** in fights.', at: '2026-11-23T14:00:00Z' }] };

  async function open(box, uid = OLIVER) {
    const calls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, { convs: [], byId: {}, x: {} }) });
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('couples') ? [COUPLE] : new URL(r.request().url()).pathname.endsWith('members') ? MEMBERS : []) }));
    await context.route('https://box.test/**', async (route) => {
      const u = new URL(route.request().url()), rec = { method: route.request().method(), path: u.pathname };
      calls.push(rec);
      const r = u.pathname.startsWith('/insights') ? await box(rec) : undefined;
      if (!r) return route.abort();
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, calls };
  }
  const box = async (r) => {
    if (r.path === '/insights/therapist/conversations') return { status: 200, body: { conversations: LIST } };
    if (r.path === '/insights/therapist/conversations/th1') return { status: 200, body: THREAD };
    if (r.path === '/insights/conversations') return { status: 200, body: { conversations: [] } };
    return undefined;
  };

  test('Chats has a Therapist row; it lists her chats, a chat opens read-only with her turns labelled Therapist; only GETs', async () => {
    const o = await open(box);
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="go:inslist"]');
    await o.page.click('[data-a="therlist"]');
    await o.page.waitForSelector('[data-a^="therpen:"]');
    assert.deepEqual(await o.page.$$eval('[data-a^="therpen:"]', (l) => l.map((e) => e.childNodes[0].textContent)), ['What he wants to change', 'Second chat']);
    await o.page.click('[data-a="therpen:th1"]');
    await o.page.waitForSelector('.im.a');
    assert.equal(await o.page.textContent('.im.u .thwho'), 'Therapist');
    assert.equal(await o.page.textContent('.im.u .tx'), 'What has Oliver said he most wants to change?');
    assert.match(await o.page.textContent('.im.a b'), /stay calm/);
    assert.equal(await o.page.$('.insbar'), null, 'no composer');
    assert.equal(await o.page.$('textarea'), null);
    assert.ok(o.calls.every((c) => c.method === 'GET'), 'read-only: ' + JSON.stringify(o.calls));
    assert.ok(o.calls.some((c) => c.path === '/insights/therapist/conversations/th1'));
    await o.context.close();
  });

  test('a cached list and thread paint before the box answers', async () => {
    let release; const held = new Promise((r) => { release = r; });
    const o = await open(async (r) => { if (r.path.startsWith('/insights/therapist')) await held; return box(r); });
    await o.page.evaluate(({ LIST, THREAD }) => { const k = Object.keys(localStorage).find((x) => x.startsWith('cycle:ins.')); const v = JSON.parse(localStorage.getItem(k)); v.th = { convs: LIST, byId: { th1: THREAD } }; localStorage.setItem(k, JSON.stringify(v)); }, { LIST, THREAD });
    await o.page.reload(); await o.page.waitForSelector('.tabbar');
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="go:inslist"]'); await o.page.click('[data-a="therlist"]');
    await o.page.waitForSelector('[data-a="therpen:th1"]'); // box still held
    await o.page.click('[data-a="therpen:th1"]');
    await o.page.waitForSelector('.im.u .thwho');
    assert.match(await o.page.textContent('.im.a b'), /stay calm/);
    release(); await o.context.close();
  });

  test('Esme gets no Therapist row (her Chat tab never renders)', async () => {
    const o = await open(box, ESME);
    assert.equal(await o.page.$('[data-a="tab:insights"]'), null);
    await o.context.close();
  });
});
