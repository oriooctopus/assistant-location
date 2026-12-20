// Insights answer chips (<example>/<why>/<remember>): every real stored answer renders with no raw tag text, and the Remember chip lists all his Me nudges.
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

describe('insights chips (webkit)', { skip: !haveWebkit }, () => {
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
  const conv = () => ({ convs: [{ id: 'c1', title: 'T', updated_at: '2026-11-24T10:00:00Z' }], byId: {}, x: {} });
  const CHIPS = [
    { conv: 'c1', title: 'Money talk', mi: 3, at: '2026-11-24T10:00:00Z', kind: 'why', label: null, body: 'Because **pausing** calms it.', point: 'Pause before replying' },
    { conv: 'c1', title: 'Money talk', mi: 3, at: '2026-11-24T10:00:00Z', kind: 'remember', label: null, body: 'You are safe here.\nYou can wait.', point: 'Pause before replying' },
    { conv: 'c2', title: 'Trip', mi: 1, at: '2026-11-20T09:00:00Z', kind: 'options', label: 'Ways to ask', body: '- one\n- two', point: 'Pick one' },
  ];
  const openChips = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.chipr'); };

  test('landing has a Chips pill; the screen lists every chip newest first with a label tag, point and chat/day', async () => {
    const o = await open({ convs: conv(), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: CHIPS } } : undefined) });
    await o.page.click('[data-a="tab:insights"]');
    assert.equal(await o.page.textContent('[data-a="insto:chips"]'), 'Chips');
    await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.chipr');
    const rows = await o.page.$$eval('.chipr', (els) => els.map((e) => [[...e.querySelectorAll('.chipk')].map((k) => k.textContent), e.querySelector('b').textContent, e.querySelector('small').textContent]));
    assert.deepEqual(rows, [[['Why', 'Remember'], 'Pause before replying', 'Money talk \u00b7 Tue 24 Nov'], [['Ways to ask'], 'Pick one', 'Trip \u00b7 Fri 20 Nov']], 'same-point chips share one row');
    assert.equal(await o.page.$('.chipb'), null, 'bodies start collapsed');
    await o.context.close();
  });

  test('filter pills narrow the list; tapping a row opens its body, a second tap closes it', async () => {
    const o = await open({ convs: conv(), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: CHIPS } } : undefined) });
    await openChips(o);
    await o.page.click('[data-a="chipf:remember"]');
    assert.equal((await o.page.$$('.chipr')).length, 1);
    assert.equal(await o.page.textContent('.chipf .on'), 'Remember');
    assert.equal((await o.page.$$('.chipr .chipk')).length, 1);
    await o.page.click('.chiph');
    assert.deepEqual(await o.page.$$eval('.chipb .remlist li', (l) => l.map((e) => e.textContent)), ['You are safe here.', 'You can wait.']);
    assert.equal(await o.page.textContent('.chipb .txtbtn'), 'Open chat');
    await o.page.click('.chiph'); assert.equal(await o.page.$('.chipb'), null);
    await o.page.click('[data-a="chipf:all"]'); await o.page.click('.chipk >> text=Why');
    assert.match(await o.page.innerHTML('.chipb'), /<b>pausing<\/b>/);
    await o.page.click('.chipk >> text=Remember'); assert.equal((await o.page.$$('.chipb')).length, 1, 'each tag opens its own body, one at a time');
    assert.equal(await o.page.$eval('.chipf', (e) => getComputedStyle(e).flexWrap), 'nowrap');
    await o.context.close();
  });

  test('no chips shows None', async () => {
    const o = await open({ convs: conv(), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [] } } : undefined) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.empty');
    assert.equal(await o.page.textContent('.empty'), 'None');
    await o.context.close();
  });
});
