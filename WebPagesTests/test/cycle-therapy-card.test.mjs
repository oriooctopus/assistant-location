// A "discuss X with my therapist" message gets a card: spinner while the box builds the brief, then Added to therapy (opens Therapy) or Not added.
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

describe('therapy card under a flagged chat message (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, auto = [] } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd, auto }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: auto };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, convs), auto });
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
  const answer = (text, extra = {}) => ({ sse: [{ t: 'start', mode: 'normal', model: 'opus' }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0, ...extra }] });

  // The box answers the POST with done.therapy = 'pending' and later serves the chat with the resolved field; the card follows it.
  async function flagged(th) {
    const text = 'I want to talk with my therapist about the criteria for breaking up';
    const o = await open({ box: async (req) => {
      if (req.method === 'POST' && req.path === '/insights') return answer('That is worth bringing up.', { therapy: 'pending' });
      if (req.method === 'GET' && req.path.startsWith('/insights/conversations/')) return { status: 200, body: { id: 'x', messages: [{ role: 'user', text, therapy: th }, { role: 'assistant', text: 'That is worth bringing up.' }] } };
    } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', text);
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.inslog .spin');
    assert.match(await o.page.textContent('.inslog'), /Adding to therapy/);
    return o;
  }

  test('added: spinner first, then "Added to therapy · Mon 21 Dec" with the item title, tapping opens Therapy', async () => {
    const o = await flagged({ state: 'added', brief: '2026-12-21', item: 'chat:x:1', title: 'Deciding breakup criteria', session_start: '2026-12-21T19:00:00.000Z' });
    await o.page.waitForSelector('.inslog[data-a="insto:therapy"]', { timeout: 8000 });
    const t = await o.page.textContent('.inslog');
    assert.match(t, /Added to therapy \u00b7 Mon 21 Dec/); assert.match(t, /Deciding breakup criteria/);
    assert.equal(await o.page.locator('.inslog .spin').count(), 0);
    await o.context.close();
  });

  test('a topic for Rita says Added for Rita, with no session date', async () => {
    const o = await flagged({ state: 'added', who: 'rita', brief: '2026-12-21', item: 'chat:x:1', title: 'Money rules together', session_start: '2026-12-21T19:00:00.000Z' });
    await o.page.waitForSelector('.inslog[data-a="insto:therapy"]', { timeout: 8000 });
    const t = await o.page.textContent('.inslog');
    assert.match(t, /Added for Rita/); assert.match(t, /Money rules together/); assert.doesNotMatch(t, /21 Dec/);
    await o.context.close();
  });

  test('a topic for both says Added for Irene and Rita', async () => {
    const o = await flagged({ state: 'added', who: 'both', brief: '2026-12-21', item: 'chat:x:1', title: 'Food and willpower', session_start: '2026-12-21T19:00:00.000Z' });
    await o.page.waitForSelector('.inslog[data-a="insto:therapy"]', { timeout: 8000 });
    assert.match(await o.page.textContent('.inslog'), /Added for Irene and Rita/);
    await o.context.close();
  });

  test('Therapy brief: the newest brief has a For Rita section with a tickable topic; an older brief without Rita topics has none', async () => {
    const it = (id, section, title) => ({ id, key: id, section, title, quote: '', at: '2026-11-22T15:00:00Z', chips: [], href: null, done: false, manual: false, deleted: false, history: [] });
    const brief = (id, items) => ({ id, session: { start: id + 'T19:00:00.000Z', end: id + 'T20:00:00.000Z' }, items, notes: [], last_link: null });
    const bs = [brief('2026-11-24', [it('i-irene-1', 'raise', 'Breakup criteria'), it('i-rita-1', 'rita', 'Money rules')]), brief('2026-11-17', [it('i-irene-0', 'raise', 'Old one')])];
    const o = await open({ box: async (req) => {
      if (req.method === 'GET' && req.path === '/insights/therapy') return { status: 200, body: { therapy: bs } };
      if (req.method === 'PATCH') { bs[0].items[1].done = req.body.done; return { status: 200, body: { brief: bs[0] } }; }
    } });
    await o.page.setViewportSize({ width: 1000, height: 900 });
    await o.page.evaluate(() => { location.hash = '#/therapy'; });
    await o.page.waitForSelector('[data-it="i-rita-1"]');
    await o.page.click('[data-a="thblk:2026-11-17"]');
    await o.page.waitForSelector('[data-it="i-irene-0"]');
    const labs = (id) => o.page.$$eval('[data-brief="' + id + '"] .thsec > .lab', (e) => e.map((x) => x.textContent));
    assert.deepEqual((await labs('2026-11-24')).slice(0, 3), ['To raise', 'For Rita', 'Vents']);
    assert.ok(!(await labs('2026-11-17')).includes('For Rita'));
    await o.page.click('[data-it="i-rita-1"] .thtk');
    await o.page.click('[data-a="thshow:2026-11-24|rita"]');
    await o.page.waitForSelector('[data-it="i-rita-1"] .thtk.on');
    const patch = o.boxCalls.find((c) => c.method === 'PATCH');
    assert.deepEqual([patch.path, patch.body], ['/insights/therapy/2026-11-24', { op: 'tick', item: 'i-rita-1', done: true }]);
    await o.context.close();
  });

  test('with no session booked the card says the topic is saved', async () => {
    const o = await flagged({ state: 'none', waiting: true });
    await o.page.waitForFunction(() => /Saved for therapy · no session booked/.test(document.querySelector('.inslog').textContent), null, { timeout: 8000 });
    await o.context.close();
  });

  test('a message the classifier left out says Not added to therapy', async () => {
    const o = await flagged({ state: 'none', brief: '2026-12-21' });
    await o.page.waitForFunction(() => /Not added to therapy/.test(document.querySelector('.inslog').textContent), null, { timeout: 8000 });
    assert.equal(await o.page.locator('.inslog[data-a="insto:therapy"]').count(), 0);
    await o.context.close();
  });
});
