// Hot gallery (Oliver-only photo screen) on the real page: flame button on the Chat landing, photos fill in, viewer, retry.
// WebKit only (GL_WEBKIT_PW/GL_WEBKIT_EXEC, see ~/.claude/bin/cycle-webkit.sh); skipped without it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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
function seed(uid, convs) {
  const rows = Object.fromEntries(EMPTY.map((t) => [t, {}]));
  const sd = {
    session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'x@x.test' } },
    ['shared.' + uid]: { couple: COUPLE, members: MEMBERS, rows, cursors: {}, outbox: [], deadLetters: [] },
    ['priv.' + uid]: { fights: [], nudges: [], nudge_sends: [], prefs: {}, queued: [], drafts: {} },
  };
  if (convs) sd['ins.' + uid] = convs;
  return sd;
}

describe('hot gallery (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [] };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, convs) });
    // live: POST /insights answers with a stream the test feeds by hand (window.__sc), so a half-finished answer can be looked at.
    if (live) await context.addInitScript(() => {
      const real = window.fetch; window.__posts = [];
      window.fetch = (u, o) => {
        if (String(u).endsWith('/insights') && o && o.method === 'POST') {
          window.__posts.push(JSON.parse(o.body));
          return Promise.resolve(new Response(new ReadableStream({ start(c) { window.__sc = c; } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
        }
        return real.call(window, u, o);
      };
    });
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('couples') ? [COUPLE] : new URL(r.request().url()).pathname.endsWith('members') ? MEMBERS : []) }));
    await context.route('https://box.test/**', async (route) => {
      const req = route.request(), u = new URL(req.url()), rec = { method: req.method(), path: u.pathname, query: u.search, body: req.postData() ? JSON.parse(req.postData()) : null };
      boxCalls.push(rec);
      const r = box && u.pathname.startsWith('/insights') ? await box(rec) : undefined; // other box paths (state backups) are refused, as when offline
      if (!r) return route.abort();
      if (r.sse) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: r.sse.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
      if (r.raw) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: r.raw });
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; }); if (process.env.DBG) page.on('console', (m) => console.log('CONSOLE', m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, boxCalls };
  }
  const tabs = (page) => page.$$eval('.tabbar .tab', (els) => els.map((e) => e.getAttribute('data-a')));
  // A solid-colour PNG (the picker hands the page whatever the photo library has; the page re-encodes it as JPEG).
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(4); o.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([o, b, c]); };
  const png = (w, h, rgb) => {
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
  };
  const file = (name, w, h, rgb) => ({ name, mimeType: 'image/png', buffer: png(w, h, rgb) });

  const flame = (o) => o.page.$('.insmenu .hotb');
  const hotBox = (names, fail) => async (req) => {
    if (req.path === '/insights/hot') return fail ? { status: 500, body: { error: 'x' } } : { status: 200, body: { photos: names } };
    if (req.path.startsWith('/insights/hot/')) return { status: 200, raw: png(60, 80, [200, 40, 120]) };
  };

  test('hot: the Chat landing shows a flame button; tap opens the Hot screen with every photo, tap a photo opens the viewer, tap closes it', async () => {
    const names = ['1.jpg', '2.jpg', '3.jpg'];
    const o = await open({ box: hotBox(names) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.waitForSelector('.insmenu .hotb');
    assert.equal(await o.page.$eval('.insmenu .hotb', (e) => e.getAttribute('aria-label')), 'Hot');
    assert.equal((await o.page.$eval('.insmenu .hotb', (e) => e.textContent.trim())), '');
    // Same colours as the other chips: the flame shape is the only distinction.
    const [hot, chip] = await o.page.$$eval('.insmenu span', (els) => [els[0], els[1]].map((e) => { const c = getComputedStyle(e); return { border: c.borderColor, color: c.color, stroke: e.querySelector('.ic') ? getComputedStyle(e.querySelector('.ic')).stroke : null }; }));
    assert.equal(hot.border, chip.border);
    assert.equal(hot.stroke, chip.color);
    await o.page.click('.insmenu .hotb');
    await o.page.waitForSelector('.hotg');
    assert.equal(await o.page.$eval('.hd h2', (e) => e.textContent), 'Hot');
    await o.page.waitForFunction(() => document.querySelectorAll('.hotg img.hotp').length === 3 && [...document.querySelectorAll('.hotg img.hotp')].every((i) => i.complete && i.naturalWidth > 0));
    const gap = await o.page.evaluate(() => document.querySelector('.hotg img.hotp').getBoundingClientRect().top - document.querySelector('.hd').getBoundingClientRect().bottom);
    assert.ok(gap >= 0 && gap <= 40, 'first photo sits right under the header, gap=' + gap);
    assert.deepEqual(o.boxCalls.filter((c) => c.path.startsWith('/insights/hot')).map((c) => c.path), ['/insights/hot', '/insights/hot/1.jpg', '/insights/hot/2.jpg', '/insights/hot/3.jpg']);
    await o.page.click('.hotg img.hotp >> nth=1');
    await o.page.waitForSelector('.inslb img');
    await o.page.click('.inslb');
    assert.equal(await o.page.$('.inslb'), null);
    // back, then in again: photos are cached, so no second fetch of any photo
    await o.page.click('.hd [data-a="back"]');
    await o.page.waitForSelector('.insmenu .hotb');
    await o.page.click('.insmenu .hotb');
    assert.equal(await o.page.$$eval('.hotg img.hotp', (l) => l.length), 3);
    assert.equal(o.boxCalls.filter((c) => c.path.startsWith('/insights/hot/')).length, 3);
    await o.context.close();
  });

  test('hot: a photo that fails shows an error with Retry, and Retry loads it; a loading photo shows a spinner placeholder', async () => {
    let bad = true;
    const o = await open({ box: async (req) => { if (req.path === '/insights/hot') return { status: 200, body: { photos: ['1.jpg', '2.jpg'] } }; if (req.path === '/insights/hot/2.jpg' && bad) return { status: 500, body: {} }; if (req.path.startsWith('/insights/hot/')) return new Promise((r) => setTimeout(() => r({ status: 200, raw: png(60, 80, [1, 2, 3]) }), 400)); } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('.insmenu .hotb');
    await o.page.waitForSelector('.hotph .spin');
    await o.page.waitForSelector('.hotph.err');
    assert.match(await o.page.$eval('.hotph.err', (e) => e.textContent), /Retry/);
    bad = false;
    await o.page.click('.hotph.err');
    await o.page.waitForFunction(() => document.querySelectorAll('.hotg img.hotp').length === 2);
    await o.context.close();
  });

  test('hot: list failure shows a visible error with Retry; the flame is absent for Esme (no insights tab)', async () => {
    let fail = true;
    const o = await open({ box: async (req) => hotBox(['1.jpg'], fail)(req) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('.insmenu .hotb');
    await o.page.waitForSelector('.im.err');
    fail = false;
    await o.page.click('.im.err');
    await o.page.waitForSelector('.hotg img.hotp');
    await o.context.close();
    const e = await open({ uid: ESME, box: hotBox(['1.jpg']) });
    assert.ok(!(await tabs(e.page)).includes('tab:insights'));
    await e.context.close();
  });
});
