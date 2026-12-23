// Oliver's "Cranky hours · up Nh" line: pure window logic, then (WebKit only, set GL_WEBKIT_PW/GL_WEBKIT_EXEC) the rendered line.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import C from './cycle-load.mjs';

const H = 3600000, MIN = 60000, W = 1_000_000_000_000;

test('cranky: off before 4h, on from 4h, up hours floored', () => {
  assert.equal(C.cranky(W + 4 * H - MIN, W, null), null, '3h59 off');
  assert.deepEqual(C.cranky(W + 4 * H, W, null), { upMin: 240 });
  assert.deepEqual(C.cranky(W + 5 * H + 59 * MIN, W, null), { upMin: 359 });
});
test('cranky: a nap after waking ends it, a nap before waking is ignored', () => {
  assert.equal(C.cranky(W + 6 * H, W, W + 5 * H), null);
  assert.deepEqual(C.cranky(W + 6 * H, W, W - H), { upMin: 360 });
  assert.deepEqual(C.cranky(W + 6 * H, W, null), { upMin: 360 });
});
test('cranky: stale data (18h+) and missing data are off', () => {
  assert.deepEqual(C.cranky(W + 18 * H - MIN, W, null), { upMin: 1079 });
  assert.equal(C.cranky(W + 18 * H, W, null), null);
  assert.equal(C.cranky(W + 6 * H, null, null), null);
  assert.equal(C.cranky(W + 6 * H, undefined, null), null);
});

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const haveWebkit = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC);
const pw = haveWebkit ? await import(process.env.GL_WEBKIT_PW) : null;
const OLIVER = 'u-me', ESME = 'u-her';
const seed = (uid, cached) => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'x@x.test' } },
  ['shared.' + uid]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: OLIVER, name: 'Me', checkin_time: '21:00', hits_self: false }, { user_id: ESME, name: 'Her', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_notes: {}, rewards: {}, redemptions: {}, acks: {}, fight_markers: {}, challenges: {} },
    cursors: {}, outbox: [],
  },
  ['priv.' + uid]: { fights: [], affirmations: [], prefs: {} },
  ...(cached ? { ['cranky.' + uid]: cached } : {}),
});

describe('webkit', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // cached: device-stored {wakeAt,napAt}; box: body the box's /cranky answers with (200), or null for the unknown-route 404.
  async function open({ uid = OLIVER, cached = null, box = null, width = 390 }) {
    const context = await browser.newContext({ viewport: { width, height: 812 }, hasTouch: width < 600 });
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test/cycle' };
      if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    }, { sd: seed(uid, cached) });
    await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
    const cors = { 'Access-Control-Allow-Origin': '*' };
    await context.route('https://box.test/cycle/**', (route) => {
      const u = route.request().url();
      if (u.endsWith('/cranky')) return box ? route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(box) }) : route.fulfill({ status: 404, headers: cors, body: '{"error":"not found"}' });
      return route.fulfill({ status: 404, headers: cors, body: '' });
    });
    await context.route('https://x.test/**', (route) => route.abort());
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    await page.waitForTimeout(800);
    return { context, page };
  }
  const line = (page) => page.$eval('.cranky', (n) => n.textContent).catch(() => null);

  test('a cached wake time 5h ago shows the line on every tab, even with the box unreachable', async () => {
    const { context, page } = await open({ cached: { wakeAt: Date.now() - 5.5 * H, napAt: null } });
    assert.equal(await line(page), 'Cranky hours \u00b7 up 5h');
    for (const tab of ['fights', 'progress']) { await page.click(`[data-a="tab:${tab}"]`); assert.equal(await line(page), 'Cranky hours \u00b7 up 5h', tab); }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'cranky.png') });
    await context.close();
  });

  test('the box answer is fetched, shown, and kept on the device', async () => {
    const { context, page } = await open({ box: { wakeAt: Date.now() - 4.2 * H, napAt: null } });
    assert.equal(await line(page), 'Cranky hours \u00b7 up 4h');
    assert.ok(await page.evaluate(() => localStorage.getItem('cycle:cranky.u-me')), 'stored under the device key');
    await context.close();
  });

  test('no line before 4h, after a nap, or with no data; Esme gets none and stores nothing', async () => {
    for (const cached of [{ wakeAt: Date.now() - 3 * H, napAt: null }, { wakeAt: Date.now() - 6 * H, napAt: Date.now() - 2 * H }, null]) {
      const { context, page } = await open({ cached });
      assert.equal(await line(page), null, JSON.stringify(cached));
      await context.close();
    }
    const { context, page } = await open({ uid: ESME });
    assert.equal(await line(page), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('cycle:cranky.u-her')), null);
    await context.close();
  });
});
