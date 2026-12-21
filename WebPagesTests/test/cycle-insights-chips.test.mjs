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
      const r = box && (u.pathname.startsWith('/insights') || u.pathname === '/nudges/inbox') ? await box(rec) : undefined; // other box paths (state backups) are refused, as when offline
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
    { label: 'Make her feel better', body: 'Break the cycle.\n- one\n- two\n- three' },
    { label: 'Calm down', body: 'Calm yourself first.\n- Get Closure\n- walk\n- Make her feel better', subs: [{ label: 'Get closure', body: 'Trust yourself.\n- Set a check-in\n- Write how you feel' }] },
    { label: 'Why not be cold', body: 'It hurts you both.\n- a' },
  ];
  const nd = (id, body, extra) => ({ id, body, pinned: false, sort_order: 0, created_at: '2026-11-01T00:00:00Z', deleted_at: null, archived_at: null, ...extra });
  const NUDGES = [nd('n1', 'You are safe here.'), nd('n2', 'Deleted one', { deleted_at: '2026-11-02T00:00:00Z' }), nd('n3', 'Archived one', { archived_at: '2026-11-02T00:00:00Z' }), nd('n4', 'You can wait.')];
  const openChips = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.chipr'); };
  const box = async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: CHIPS } } : undefined);

  test('landing has a Chips pill; collapsed rows: Good things about the relationship (live Me nudges) first, then one per guide chip in guide order; no filter row', async () => {
    const o = await open({ convs: conv(), box, nudges: NUDGES });
    await o.page.click('[data-a="tab:insights"]');
    assert.equal(await o.page.textContent('[data-a="insto:chips"]'), 'Chips');
    await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.chipr');
    const rows = await o.page.$$eval('.chipr', (els) => els.map((e) => [e.querySelector('b').textContent, e.querySelector('small').textContent]));
    assert.deepEqual(rows, [['Good things about the relationship', '2'], ['Make her feel better', '3'], ['Calm down', '3'], ['Why not be cold', '1']], 'deleted and archived nudges excluded; one row per guide chip, guide order');
    assert.equal(await o.page.$('.chipb'), null, 'bodies start collapsed');
    assert.equal(await o.page.$('.chipf'), null, 'no filter row');
    await o.context.close();
  });

  test('the guide chip labelled Good things about the relationship is merged into the single first row after the nudges, not a row of its own', async () => {
    const GOOD = { label: ' Good things about the Relationship ', body: 'Why line dropped.\n- She is kind\n* She <b>laughs</b>' };
    const o = await open({ convs: conv(), nudges: NUDGES, box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [CHIPS[0], GOOD, CHIPS[2]] } } : undefined) });
    await openChips(o);
    const rows = await o.page.$$eval('.chipr', (els) => els.map((e) => [e.querySelector('b').textContent, e.querySelector('small').textContent]));
    assert.deepEqual(rows, [['Good things about the relationship', '4'], ['Make her feel better', '3'], ['Why not be cold', '1']], 'one merged row first, count = 2 nudges + 2 bullets, no row for the guide chip');
    await o.page.click('.chiph >> text=Good things about the relationship');
    assert.deepEqual(await o.page.$$eval('.chipb .remlist li', (l) => l.map((e) => e.textContent)), ['You are safe here.', 'You can wait.', 'She is kind', 'She <b>laughs</b>'], 'nudges, then bullets, escaped, why line dropped');
    await o.context.close();
  });

  test('tapping a row expands it in place, a second tap closes it; no Open chat anywhere; Good things shows even with no chat chips', async () => {
    const o = await open({ convs: conv(), box, nudges: NUDGES });
    await openChips(o);
    await o.page.click('.chiph >> text=Good things about the relationship');
    assert.deepEqual(await o.page.$$eval('.chipb .remlist li', (l) => l.map((e) => [e.textContent, e.className])), [['You are safe here.', ''], ['You can wait.', '']], 'live nudges in order, no highlight');
    await o.page.click('.chiph >> text=Make her feel better');
    assert.equal((await o.page.$$('.chipb')).length, 1, 'one open at a time');
    assert.deepEqual(await o.page.$$eval('.chipb li', (l) => l.map((e) => e.textContent)), ['one', 'two', 'three'], 'guide chip bullets');
    assert.match(await o.page.textContent('.chipb'), /Break the cycle\./);
    assert.doesNotMatch(await o.page.textContent('.p2'), /open chat/i);
    assert.equal(await o.page.$('[data-a^="insopen"]'), null);
    await o.page.click('.chiph >> text=Make her feel better'); assert.equal(await o.page.$('.chipb'), null);
    await o.context.close();
    const e = await open({ convs: conv(), nudges: NUDGES, box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [] } } : undefined) });
    await openChips(e);
    assert.deepEqual(await e.page.$$eval('.chipr b', (l) => l.map((x) => x.textContent)), ['Good things about the relationship']);
    await e.context.close();
  });

  test('a box-delivered Me nudge appears in Good things about the relationship once, stays deleted after Oliver deletes it, and is in the persisted private store', async () => {
    const INBOX = [{ id: 'bn-1', body: 'FAKE-BOX-NUDGE-ZQX', created_at: '2026-12-21T10:00:00Z' }];
    const o = await open({ convs: conv(), nudges: NUDGES, box: async (r) => (r.path === '/nudges/inbox' ? { status: 200, body: { nudges: INBOX } } : r.path === '/insights/chips' ? { status: 200, body: { chips: CHIPS } } : undefined) });
    const p = o.page, stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('cycle:priv.' + CycleStore.S.session.user.id)));
    await openChips(o);
    await p.waitForFunction(() => document.querySelector('.chiph small') && document.querySelector('.chiph small').textContent === '3');
    await p.click('.chiph >> text=Good things about the relationship');
    assert.deepEqual(await p.$$eval('.remlist li', (l) => l.map((x) => x.textContent)), ['You are safe here.', 'You can wait.', 'FAKE-BOX-NUDGE-ZQX']);
    let pv = await stored(); // the persisted store, not memory
    const row = pv.nudges.find((n) => n.id === 'bn-1');
    assert.deepEqual([row.body, row.created_at, row.sort_order, row.deleted_at, pv.nudgeImported['bn-1']], ['FAKE-BOX-NUDGE-ZQX', '2026-12-21T10:00:00Z', 1, null, true]);
    // a second fetch does not duplicate it
    await p.evaluate(() => CycleStore.nudgeInbox());
    assert.equal((await stored()).nudges.filter((n) => n.id === 'bn-1').length, 1);
    // deleted on the phone (what the Me editor does), then a further fetch does not bring it back
    await p.evaluate(() => { CycleStore.S.priv.nudges.find((n) => n.id === 'bn-1').deleted_at = new Date().toISOString(); CycleStore.savePriv(); });
    await p.evaluate(() => CycleStore.nudgeInbox());
    await p.waitForTimeout(300); // persist() is debounced 50 ms
    pv = await stored();
    assert.equal(pv.nudges.filter((n) => n.id === 'bn-1').length, 1);
    assert.ok(pv.nudges.find((n) => n.id === 'bn-1').deleted_at, 'still deleted');
    assert.equal(await p.$$eval('.remlist li', (l) => l.some((x) => x.textContent.includes('ZQX'))), false);
    assert.equal(o.boxCalls.filter((c) => c.path === '/nudges/inbox').length >= 3, true);
    await o.context.close();
  });

  test('a sub-chip is not a top-level row; its bullet in the parent opens it inline and a second tap closes it; other bullets stay plain', async () => {
    const o = await open({ convs: conv(), box, nudges: NUDGES });
    await openChips(o);
    assert.equal(await o.page.$$eval('.chipr b', (l) => l.some((x) => x.textContent === 'Get closure')), false, 'sub is not a row');
    await o.page.click('.chiph >> text=Calm down');
    assert.equal(await o.page.$$eval('.chipb .xlink', (l) => l.length), 1, 'only the matching bullet is a link (Make her feel better stays plain)');
    assert.equal(await o.page.$('.chipsub'), null);
    const before = o.boxCalls.length;
    // Hit area: 12px above and below the link's text line still land on the link (>= 44px tall row); bullet pitch is uniform.
    const m = await o.page.evaluate(() => {
      const a = document.querySelector('.chipb .xlink'), r = a.getBoundingClientRect(), lis = [...document.querySelectorAll('.chipb li')].map((l) => l.getBoundingClientRect().top);
      const hit = (y) => document.elementFromPoint(r.left + 20, y);
      const tag = (y) => { const e = hit(y); return e ? e.tagName + '.' + e.className : null; }; return { tags: [tag(r.top + 1), tag(r.bottom - 1), tag(r.top + 20)], h: r.height, hitTop: hit(r.top + 1) === a, up: hit(r.top - 12) === a, down: hit(r.bottom + 12) === a, ...{ pitch: lis.slice(1).map((t, i) => Math.round(t - lis[i])) }, ay: scrollY, top: r.top };
    });
    assert.ok(m.up && m.down && m.h + 24 >= 43, 'link hit area reaches 12px above and below its line: ' + JSON.stringify(m));
    assert.deepEqual(m.tags.map((t) => t.split('.')[0] + (t.includes('xlink') ? '.xlink' : '')), ['SPAN.xlink', 'SPAN.xlink', 'SPAN.xlink'], 'top, bottom and middle of the link box all hit the link: ' + m.tags);
    assert.ok(m.pitch.every((p) => p === m.pitch[0]), 'uniform bullet pitch ' + m.pitch);
    console.log('METRICS closed', JSON.stringify(m));
    assert.match(await o.page.$eval('.chipb .subli', (l) => getComputedStyle(l).display), /list-item/, 'the link row keeps its bullet marker');
    await o.page.click('.chipb .xlink');
    const after = await o.page.evaluate(() => ({ ay: scrollY, top: document.querySelector('.chipb .xlink').getBoundingClientRect().top, ruleX: document.querySelector('.chipsub').getBoundingClientRect().left, textX: document.querySelector('.chipb .xlink').getBoundingClientRect().left }));
    console.log('METRICS open', JSON.stringify(after));
    assert.equal(after.ay, m.ay, 'scrollY unchanged on toggle'); assert.equal(after.top, m.top, 'tapped link does not move');
    assert.equal(after.ruleX, after.textX, 'sub rule aligns with parent bullet text');
    assert.deepEqual(await o.page.$$eval('.chipsub li', (l) => l.map((e) => e.textContent)), ['Set a check-in', 'Write how you feel']);
    assert.match(await o.page.textContent('.chipsub'), /Trust yourself\./);
    assert.equal(o.boxCalls.length, before, 'toggle is instant, no network');
    await o.page.click('.chipb .xlink'); assert.equal(await o.page.$('.chipsub'), null);
    await o.context.close();
  });

  test('no nudges and no guide chips shows None', async () => {
    const o = await open({ convs: conv(), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [] } } : undefined) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.empty');
    assert.equal(await o.page.textContent('.empty'), 'None');
    await o.context.close();
  });
});
