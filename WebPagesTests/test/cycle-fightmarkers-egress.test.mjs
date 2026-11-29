// fight_markers sync egress: the table is cursored on updated_at (its texts/summaries are ~700 KB, and a whole pull every 5 s
// exhausted the Supabase free-plan egress quota). Server-side updates and deletes must still reach the client.
// Chromium, fake Supabase that keeps a mutable fight_markers table and records every request.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const UID = 'u-me', PID = 'u-her';
const BIG = (c) => c.repeat(5000);
const mk = (id, upd, texts) => ({ id, couple_id: 'c1', logged_by: PID, at: '2026-11-01T12:00:00Z', created_at: '2026-11-01T12:00:00Z', updated_at: upd, repaired_at: null, hit_self: null, hit_related: null, summary: null, texts });

describe('fight_markers egress', () => {
  let browser;
  before(async () => { browser = await chromium.launch({ headless: true }); });
  after(async () => { await browser.close(); });

  // `cached`: rows already on the phone from before the cursor existed (no cursors in the saved state), including one the server dropped.
  async function open(server, cached) {
    const sh = {
      couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
      members: [{ user_id: UID, name: 'Alex', checkin_time: '21:00', hits_self: false }, { user_id: PID, name: 'Sam', checkin_time: '21:00', hits_self: true }],
      rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_markers: cached, fight_notes: {}, fight_ratings: {}, rewards: {}, redemptions: {}, challenges: {}, challenge_days: {}, challenge_breaks: {} },
      cursors: {}, outbox: [],
    };
    const seed = { session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } }, ['shared.' + UID]: sh, ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} } };
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript((sd) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: '' };
      if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    }, seed);
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    const markerGets = [];
    await context.route('https://x.test/**', (route) => {
      const req = route.request(), u = new URL(req.url()), t = u.pathname.replace('/rest/v1/', '');
      if (req.method() !== 'GET') return route.fulfill({ status: 201, body: '' });
      let body = [];
      if (t === 'couples') body = [sh.couple];
      else if (t === 'members') body = sh.members;
      else if (t === 'fight_markers') {
        let rows = Object.values(server.markers);
        const gte = u.searchParams.get('updated_at');
        if (gte) rows = rows.filter((r) => r.updated_at >= gte.replace(/^gte\./, ''));
        if (u.searchParams.get('select') === 'id') rows = rows.map((r) => ({ id: r.id }));
        body = rows;
        markerGets.push({ search: u.search, bytes: JSON.stringify(rows).length });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    return { context, page, markerGets };
  }
  const idle = (page) => page.waitForFunction(() => !CycleStore.S.syncing);
  const syncOnce = async (page) => { await idle(page); await page.evaluate(() => CycleStore.sync()); await idle(page); };
  const rows = (page) => page.evaluate(() => JSON.parse(JSON.stringify(CycleStore.S.rows.fight_markers)));

  test('an idle sync pulls no marker texts, and a server update and a server delete both arrive', async () => {
    const server = { markers: { m1: mk('m1', '2026-11-10T00:00:00.000000+00:00', BIG('a')), m2: mk('m2', '2026-11-11T00:00:00.000000+00:00', BIG('b')), m3: mk('m3', '2026-11-12T00:00:00.000000+00:00', BIG('c')) } };
    // phone cached m1 and a row the server deleted while the phone ran the old build; no cursor yet
    const { context, page, markerGets } = await open(server, { m1: server.markers.m1, ghost: mk('ghost', '2026-11-01T00:00:00.000000+00:00', 'x') });
    await page.waitForFunction(() => CycleStore.S.cursors.fight_markers);
    assert.deepEqual(Object.keys(await rows(page)).sort(), ['m1', 'm2', 'm3'], 'first sync pulls everything and drops the ghost');
    assert.equal(await page.evaluate(() => CycleStore.S.cursors.fight_markers), '2026-11-12T00:00:00.000000+00:00');

    // idle: nothing changed on the server
    markerGets.length = 0;
    await syncOnce(page);
    assert.ok(markerGets.length >= 2, 'a cursored pull and an id pass ran');
    for (const g of markerGets) assert.ok(/updated_at=gte\./.test(g.search) || /select=id/.test(g.search), 'no whole-table select=*: ' + g.search);
    const bytes = markerGets.reduce((n, g) => n + g.bytes, 0);
    assert.ok(bytes < 8000, 'idle sync downloads only the the boundary row (one 5 KB row, not all three), got ' + bytes);
    assert.equal((await rows(page)).m1.texts, BIG('a'), 'older rows keep their texts locally');

    // server-side update (box server regenerating a summary, partner edit): trigger bumps updated_at
    server.markers.m2 = { ...server.markers.m2, texts: BIG('B'), updated_at: '2026-11-13T00:00:00.000000+00:00' };
    // server-side delete
    delete server.markers.m1;
    await syncOnce(page);
    const after = await rows(page);
    assert.equal(after.m2.texts, BIG('B'), 'updated row arrived');
    assert.equal(after.m1, undefined, 'deleted row dropped');
    assert.deepEqual(Object.keys(after).sort(), ['m2', 'm3']);
    await context.close();
  });
});
