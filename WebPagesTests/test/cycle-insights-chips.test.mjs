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

  test('Nots is always the last bullet, in the read and edit views, and a row after it in the guide still edits by its guide index', async () => {
    const CONS = { label: 'Cons', body: 'Why.\n- one\n- Nots\n- two\n- three', subs: [{ label: 'Nots', body: 'Not true.\n- x' }] };
    const o = await open({ convs: conv(), nudges: NUDGES, box: async (r) => {
      if (r.path !== '/insights/chips') return undefined;
      if (r.method === 'POST') CONS.body += '\n- four'; // the box appends an add after the last bullet, so after Nots
      return { status: 200, body: { chips: [CONS], chiphist: [] } };
    } });
    const p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=Cons');
    assert.deepEqual(await p.$$eval('.chipb li', (l) => l.map((e) => e.textContent)), ['one', 'two', 'three', 'Nots \u2192']);
    await p.click('[data-a="chipedit:cons"]');
    const rows = () => p.$$eval('.chipb .rt, .chipb .subli .xlink', (l) => l.map((e) => e.textContent));
    assert.deepEqual(await rows(), ['one', 'two', 'three', 'Nots \u2192']);
    await p.fill('[data-d^="chipn:cons|"]', 'four'); await p.click('[data-a^="chipbadd:cons|"]');
    assert.deepEqual((await rows()).slice(-2), ['four', 'Nots \u2192'], 'an added bullet goes above Nots');
    await p.click('.chipb .row:has-text("two") >> text=Delete');
    const del = () => o.boxCalls.filter((c) => c.method === 'POST' && c.path === '/insights/chips').map((c) => c.body).find((b) => b.op === 'del');
    for (let i = 0; i < 40 && !del(); i++) await p.waitForTimeout(50);
    assert.deepEqual(del(), { chip: 'Cons', sub: null, op: 'del', index: 2, before: 'two' });
    await o.context.close();
  });

  // A box that holds every POST /insights/chips until `release()`, so the screen is read while the write is still in flight.
  const editBox = (fail = false, hist = []) => {
    let release; const gate = new Promise((r) => { release = r; });
    const chips = structuredClone(CHIPS);
    return { release, box: async (r) => {
      if (r.path === '/insights/chips/history') return { status: 200, body: { chiphist: hist } };
      if (r.path !== '/insights/chips') return undefined;
      if (r.method === 'GET') return { status: 200, body: { chips } };
      await gate; return fail ? { status: 500, body: { error: 'x' } } : { status: 200, body: { chips, chiphist: [] } };
    } };
  };
  const posts = (o) => o.boxCalls.filter((c) => c.method === 'POST' && c.path === '/insights/chips').map((c) => c.body);

  test('edit mode: add, edit and delete each show on screen before the box replies and POST the right body; the sub link opens its bullets inline and they edit too', async () => {
    const e = editBox(), o = await open({ convs: conv(), box: e.box, nudges: NUDGES }), p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=Make her feel better');
    assert.equal(await p.$('.chipb .remlist, .chipb input'), null, 'read view has no inputs');
    await p.click('[data-a^="chipedit:"]');
    assert.equal(await p.textContent('[data-a^="chipedit:"]'), 'Done');
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['one', 'two', 'three']);
    await p.fill('[data-d^="chipn:"]', 'four'); await p.click('[data-a^="chipbadd:"]');
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['one', 'two', 'three', 'four'], 'add shows before the reply');
    assert.equal(await p.inputValue('[data-d^="chipn:"]'), '', 'New input cleared');
    await p.click('.chipb .insrow:nth-of-type(2) [data-a^="chipbedit:"]');
    await p.fill('[data-d="chip_edit"]', 'TWO'); await p.click('[data-a^="chipbsave:"]');
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['one', 'TWO', 'three', 'four'], 'edit shows before the reply');
    await p.click('.chipb .insrow:nth-of-type(3) [data-a^="chipbdel:"]');
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['one', 'TWO', 'four'], 'delete shows before the reply');
    await p.waitForFunction(() => document.querySelectorAll('.chipb .rt').length === 3);
    assert.deepEqual(posts(o), [
      { chip: 'Make her feel better', sub: null, op: 'add', text: 'four' },
      { chip: 'Make her feel better', sub: null, op: 'edit', index: 1, text: 'TWO', before: 'two' },
      { chip: 'Make her feel better', sub: null, op: 'del', index: 2, before: 'three' }]);
    await p.click('.chiph >> text=Calm down');
    await p.click('[data-a^="chipedit:"]');
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['walk', 'Make her feel better']);
    assert.equal(await p.$('.chipsub'), null, 'the sub stays closed until its link is tapped');
    await p.click('.chipb .subli .xlink'); assert.equal(await p.$eval('.chipb .subli', (l) => l.querySelectorAll(':scope > .txtbtn').length), 0, 'the link to the sub has no Edit/Delete');
    assert.deepEqual(await p.$$eval('.chipsub .rt', (l) => l.map((e) => e.textContent)), ['Set a check-in', 'Write how you feel']);
    await p.fill('[data-d$="get%20closure|"], [data-d^="chipn:calm%20down|get"]', 'sub new'); await p.click('[data-a^="chipbadd:calm%20down|get"]');
    assert.equal(await p.$$eval('.chipsub .rt', (l) => l[l.length - 1].textContent), 'sub new');
    await p.waitForFunction(() => document.querySelectorAll('.chipb .rt').length === 5);
    assert.deepEqual(posts(o)[3], { chip: 'Calm down', sub: 'Get closure', op: 'add', text: 'sub new' });
    e.release(); await p.waitForTimeout(300);
    await o.context.close();
  });

  const GOOD = 'Good things about the relationship';
  const priv = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('cycle:priv.' + CycleStore.S.session.user.id)));
  const texts = (p, sel) => p.$$eval(sel, (l) => l.map((x) => x.textContent));

  test('Good things edits: a nudge changes in the private store and never reaches the box, a guide bullet and New go to the guide, and it survives a reload with its history', async () => {
    const chips = [CHIPS[0], { label: GOOD, body: 'Why.\n- She is kind\n- She laughs' }];
    const o = await open({ convs: conv(), nudges: NUDGES, box: async (r) => {
      if (r.path === '/insights/chips/history') return { status: 200, body: { chiphist: [] } };
      if (r.path !== '/insights/chips') return undefined;
      return r.method === 'GET' ? { status: 200, body: { chips } } : new Promise(() => {}); // writes never answered: the screen must not wait
    } }), p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=' + GOOD); await p.click('[data-a="chipedit:good"]');
    assert.deepEqual(await texts(p, '.chipb .rt'), ['You are safe here.', 'You can wait.', 'She is kind', 'She laughs']);
    await p.click('[data-a="chipbedit:nudge||n1"]'); await p.fill('[data-d="chip_edit"]', 'SECRET-EDIT'); await p.click('[data-a="chipbsave:nudge||n1"]');
    await p.click('[data-a="chipbdel:nudge||n4"]');
    assert.deepEqual(await texts(p, '.chipb .rt'), ['SECRET-EDIT', 'She is kind', 'She laughs']);
    assert.equal(posts(o).length, 0, 'nudge changes send nothing to the guide');
    await p.click('.chipb .insrow:has-text("She laughs") >> text=Delete');
    await p.fill('[data-d^="chipn:"]', 'New one'); await p.click('[data-a^="chipbadd:"]');
    assert.deepEqual(await texts(p, '.chipb .rt'), ['SECRET-EDIT', 'She is kind', 'New one']);
    for (let i = 0; i < 40 && !posts(o).length; i++) await p.waitForTimeout(50);
    assert.deepEqual(posts(o)[0], { chip: GOOD, sub: null, op: 'del', index: 1, before: 'She laughs' });
    assert.ok(!JSON.stringify(posts(o)).includes('SECRET'));
    await p.waitForTimeout(300); // persist() is debounced
    const pv = await priv(p);
    assert.equal(pv.nudges.find((n) => n.id === 'n1').body, 'SECRET-EDIT'); assert.ok(pv.nudges.find((n) => n.id === 'n4').deleted_at);
    await p.reload(); await p.waitForSelector('.tabbar');
    if (!(await p.$('.chipr'))) await openChips(o);
    if (!(await p.$('.chipb'))) await p.click('.chiph >> text=' + GOOD);
    assert.deepEqual((await texts(p, '.chipb .remlist li')).slice(0, 1), ['SECRET-EDIT']);
    assert.ok(!(await texts(p, '.chipb .remlist li')).includes('You can wait.'));
    await p.click('[data-a="chiphist:good"]');
    const lg = (await texts(p, '.chipr .lg')).join(' | ');
    assert.match(lg, /You can wait\./); assert.match(lg, /You are safe here\..*SECRET-EDIT/);
    await o.context.close();
  });

  test('Good things with no guide chip: New adds a Me nudge, and deleting every item keeps the list open to add to', async () => {
    const o = await open({ convs: conv(), nudges: NUDGES.slice(0, 1), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [CHIPS[0]] } } : undefined) }), p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=' + GOOD); await p.click('[data-a="chipedit:good"]');
    await p.click('[data-a="chipbdel:nudge||n1"]');
    await p.fill('[data-d="chipn:nudge|"]', 'Added'); await p.click('[data-a="chipbadd:nudge|"]');
    assert.deepEqual(await texts(p, '.chipb .rt'), ['Added']);
    await p.waitForTimeout(300);
    assert.deepEqual((await priv(p)).nudges.filter((n) => !n.deleted_at).map((n) => n.body), ['Added']);
    assert.equal(posts(o).length, 0);
    await o.context.close();
  });

  test('History lists that chip\'s entries newest first (edit shows both lines, sub label shown); None when empty', async () => {
    const H = [{ id: 'h2', at: '2026-11-22T12:00:00Z', chip: 'Calm down', sub: 'Get closure', op: 'edit', before: 'old', after: 'new' }, { id: 'h1', at: '2026-11-20T12:00:00Z', chip: 'Calm down', sub: null, op: 'del', before: 'gone', after: null }, { id: 'h0', at: '2026-11-19T12:00:00Z', chip: 'Why not be cold', sub: null, op: 'add', before: null, after: 'other chip' }];
    const o = await open({ convs: conv(), box: editBox(false, H).box }), p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=Calm down');
    await p.waitForFunction(() => window.CycleStore.ins.x('chiphist'));
    await p.click('[data-a^="chiphist:"]');
    const lg = await p.$$eval('.chipr .lg', (l) => l.map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
    assert.equal(lg.length, 2, 'only this chip\'s entries');
    assert.match(lg[0], /Sun 22 Nov · Get closure − old \+ new/i); assert.match(lg[1], /Fri 20 Nov − gone$/i);
    await p.click('.chiph >> text=Calm down'); await p.click('.chiph >> text=Make her feel better'); await p.click('[data-a^="chiphist:"]');
    assert.equal(await p.textContent('.chipr .empty'), 'None');
    await o.context.close();
  });

  test('a failing POST keeps the change on screen and shows Retry', async () => {
    const e = editBox(true), o = await open({ convs: conv(), box: e.box }), p = o.page;
    await openChips(o);
    await p.click('.chiph >> text=Make her feel better'); await p.click('[data-a^="chipedit:"]');
    await p.click('.chipb .insrow:nth-of-type(1) [data-a^="chipbdel:"]');
    e.release();
    await p.waitForSelector('[data-a="insredo"]');
    assert.match(await p.textContent('[data-a="insredo"]'), /Couldn’t save chip.*Retry/);
    assert.deepEqual(await p.$$eval('.chipb .rt', (l) => l.map((x) => x.textContent)), ['two', 'three']);
    await o.context.close();
  });

  test('no nudges and no guide chips shows None', async () => {
    const o = await open({ convs: conv(), box: async (r) => (r.path === '/insights/chips' ? { status: 200, body: { chips: [] } } : undefined) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:chips"]'); await o.page.waitForSelector('.empty');
    assert.equal(await o.page.textContent('.empty'), 'None');
    await o.context.close();
  });
});
