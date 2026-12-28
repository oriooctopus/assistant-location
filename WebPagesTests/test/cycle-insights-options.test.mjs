// Insights <options label=".."> chip: the label is the chip, a tap opens the line and its bullets, the tag never shows raw (also mid-stream).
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

describe('insights (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, auto = [], nudges = [] } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd, auto }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: auto };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, convs, nudges), auto });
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
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; }); if (process.env.DBG) page.on('console', (m) => console.log('CONSOLE', m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, boxCalls };
  }
  const tabs = (page) => page.$$eval('.tabbar .tab', (els) => els.map((e) => e.getAttribute('data-a')));
  const posts = (o) => o.boxCalls.filter((c) => c.method === 'POST' && c.path === '/insights');

  const conv = (messages) => ({ convs: [{ id: 'c1', title: 'T', updated_at: '2026-11-24T10:00:00Z' }], byId: { c1: { id: 'c1', title: 'T', created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T10:00:00Z', model: 'opus', messages } }, x: {} });
  const openChat = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="go:inslist"]'); await o.page.click('[data-a="insopen:c1"]'); await o.page.waitForSelector('.im.a'); };
  const TEXT = 'Show her some warmth. <options label="Make her feel better">You can break the cycle. Warm, not fake.\n- Kiss her\n- Make her tea\n- Say "I love you"\n- Hug her</options>';

  test('options chip: label is the chip, tap opens the line and the bullets, no raw tag', async () => {
    const o = await open({ convs: conv([{ role: 'assistant', text: TEXT, mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    assert.deepEqual(await o.page.$$eval('.im.a .xchip', (e) => e.map((x) => x.textContent)), ['Make her feel better']);
    assert.equal(await o.page.$('.im.a .xpn.options'), null, 'collapsed by default');
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip');
    assert.match(await o.page.$eval('.im.a .xpn.options', (e) => e.textContent), /You can break the cycle\. Warm, not fake\./);
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.options li', (e) => e.map((x) => x.textContent)), ['Kiss her', 'Make her tea', 'Say \u201cI love you\u201d', 'Hug her']);
    const t = await o.page.$eval('.im.a', (e) => e.textContent);
    assert.doesNotMatch(t, /<\/?options|label=|\u27e6|\u27e7/);
    await o.context.close();
  });

  test('a bullet naming another options chip opens that chip', async () => {
    const T2 = 'Calm yourself first. <options label="Calm down">A few minutes for you.\n- Set a check-in\n- Make yourself tea\n- Make her feel better</options> ' + TEXT;
    const o = await open({ convs: conv([{ role: 'assistant', text: T2, mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip >> text=Calm down');
    assert.equal(await o.page.$$eval('.im.a .xpn.options', (e) => e.length), 1);
    await o.page.tap('.im.a .xpn.options .xlink');
    const open2 = await o.page.$$eval('.im.a .xpn.options', (e) => e.map((x) => x.textContent));
    assert.equal(open2.length, 2);
    assert.match(open2[1], /Kiss her/);
    assert.equal(await o.page.$eval('.im.a .xchip >> nth=1', (e) => e.getAttribute('aria-expanded')), 'true');
    await o.context.close();
  });

  test('a bullet that mentions another chip\'s label inside a longer sentence still opens that chip', async () => {
    const T3 = 'Stay warm. <options label="Why not be cold">It hurts you both.\n- There are ways to get closure and trust yourself without it\n- It makes you feel bad</options> <options label="Get closure">Close it out.\n- Set a check-in\n- Write how you feel</options>';
    const o = await open({ convs: conv([{ role: 'assistant', text: T3, mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip >> text=Why not be cold');
    // Only the first bullet names another chip; "It makes you feel bad" stays plain text.
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.options .xlink', (e) => e.map((x) => x.textContent)), ['There are ways to get closure and trust yourself without it \u2192']);
    await o.page.tap('.im.a .xpn.options .xlink');
    const open3 = await o.page.$$eval('.im.a .xpn.options', (e) => e.map((x) => x.textContent));
    assert.equal(open3.length, 2);
    assert.match(open3[1], /Write how you feel/);
    await o.context.close();
  });

  test('a Nots bullet shows last in an options panel, whatever order the answer has', async () => {
    const o = await open({ convs: conv([{ role: 'assistant', text: 'Hm. <options label="Cons">Why.\n- one\n- Nots\n- two</options>', mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    await o.page.tap('.im.a .xchip >> text=Cons');
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.options li', (e) => e.map((x) => x.textContent)), ['one', 'two', 'Nots']);
    await o.context.close();
  });

  test('options chip streaming: cut at every character, the tag, its attribute and the bullets never show before the chip is complete', async () => {
    const o = await open({ live: true, box: async () => ({ status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'q');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.st.ld .spin');
    const r = await o.page.evaluate(async (t) => {
      const send = (x) => window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(x) + '\n\n'));
      send({ t: 'start', mode: 'normal', model: 'opus' });
      const bad = []; let longest = 0;
      for (let n = 0; n < t.length; n++) {
        send({ t: 'd', text: t[n] });
        await new Promise((r) => setTimeout(r, 12));
        const el = document.querySelector('.im.st'), s = el ? el.textContent : '';
        longest = Math.max(longest, s.length);
        if (/[<>\u27e6\u27e7]|label=|Kiss her/.test(s)) bad.push({ n, s: s.slice(-60) });
      }
      return { bad: bad.slice(0, 5), longest };
    }, TEXT);
    assert.deepEqual(r.bad, []);
    assert.ok(r.longest > 15, 'the streaming bubble showed text (' + r.longest + ')');
    await o.context.close();
  });
});
