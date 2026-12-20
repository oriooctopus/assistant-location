// Evals screen on the real page (WebKit): grouped list, pick/drop shows before the box answers, +New and typed fields autosave and survive a reload, a failed save keeps the text and shows Retry.
// WebKit only (GL_WEBKIT_PW/GL_WEBKIT_EXEC, see ~/.claude/bin/cycle-webkit.sh); skipped without it.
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

describe('evals (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = process.env.EV_ENGINE === 'chromium' ? await pw.chromium.launch({ headless: true }) : await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); }); // EV_ENGINE=chromium: the desktop-Chrome run
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, wide } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, hasTouch: !wide });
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
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; }); if (process.env.DBG) page.on('console', (m) => console.log('CONSOLE', m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, boxCalls };
  }

  const sc = (id, status, title, message, o = {}) => ({ id, status, title, situation: '', message, fields: [], source: '', created_at: '2026-11-20T10:00:0' + id.slice(-1) + 'Z', updated_at: '2026-11-20T10:00:00Z', history: [{ at: '2026-11-20T10:00:00.000Z', change: 'created' }], ...o });
  const A = '00000000-0000-4000-8000-000000000001', B = '00000000-0000-4000-8000-000000000002', C = '00000000-0000-4000-8000-000000000003', D = '00000000-0000-4000-8000-000000000004';
  const seedX = (evals) => ({ convs: [], byId: {}, x: { gems: [], techniques: [], rules: {}, changelog: [], lessons: [], text: 'Rita', followup: null, views: [], therapy: [], evals } });
  const NOWISO = '2026-11-23T15:00:00.000Z';
  // The fake box keeps the scenarios and applies what the page sends, so a reload reads what was persisted.
  const boxFor = (state) => async (req) => {
    if (req.method === 'GET' && req.path === '/insights/evals') return { status: 200, body: { scenarios: state.list } };
    if (req.path === '/insights/evals/derive') return { status: 200, body: state.derive || { picks: 3, needs: 22, run: null, note: '' } };
    if (req.method === 'GET' && req.path.endsWith('/conversation')) { state.convCalls = (state.convCalls || 0) + 1; const g = state.list.find((x) => req.path.includes(x.id)); if (state.convHold) await state.convHold; return { status: 200, body: { messages: g.conv || null, index: g.conv ? g.conv.length - 1 : 0 } }; }
    if (req.path.endsWith('/tldr')) { if (state.tldrHold) await state.tldrHold; const g = state.list.find((x) => req.path.includes(x.id)); state.tldrCalls = (state.tldrCalls || 0) + 1; g.tldr = 'They argued about money. He felt unheard and wanted a plan.'; g.tldr_stale = false; return { status: 200, body: { scenario: g } }; }
    if (req.path.endsWith('/gists')) { if (state.gistHold) await state.gistHold; const g = state.list.find((x) => req.path.includes(x.id)); g.cands.forEach((c, i) => { c.gist = 'Gist ' + 'ABCD'[i]; }); state.gistCalls = (state.gistCalls || 0) + 1; return { status: 200, body: { scenario: g } }; }
    if (req.path.endsWith('/generate')) { const g = state.list.find((x) => req.path.includes(x.id)); g.gen = { status: 'running', done: 1, total: 4 }; state.genCalls = (state.genCalls || 0) + 1; setTimeout(() => { g.gen = { status: 'done', total: 4 }; g.cands = state.newCands; }, 300); return { status: 200, body: { scenario: g } }; }
    if (req.method === 'GET') { const k = { '/insights/views': 'views', '/insights/gems': 'gems', '/insights/techniques': 'techniques', '/insights/lessons': 'lessons', '/insights/changelog': 'changelog', '/insights/followup': 'followup', '/insights/therapy': 'therapy' }[req.path]; return k ? { status: 200, body: { [k]: k === 'followup' ? null : [] } } : undefined; }
    if (!req.path.startsWith('/insights/evals')) return undefined;
    if (req.path === '/insights/evals/context') {
      if (state.ctxHold) await state.ctxHold;
      if (req.body.source === 'fight-list') return { status: 200, body: { fights: [{ file: '2026-11-23-aaaa1111.md', label: 'Fight Nov 23, 9:59am' }] } };
      if (req.body.source === 'fight') return { status: 200, body: { text: '# Fight 2026-11-23 09:59\nbody', label: 'Fight Nov 23, 9:59am' } };
      return { status: 200, body: { text: '[2026-11-23 09:00 Esme] pulled ' + req.body.source + ' ' + req.body.from + '..' + req.body.to, label: 'Texts' } };
    }
    if (req.path === '/insights/evals/import-chats') {
      if (state.impHold) await state.impHold;
      state.imported.forEach((x) => state.list.push(x));
      return { status: 200, body: { created: state.imported.length, merged: 0, alreadyImported: 0, skipped: { contentFree: 0 } } };
    }
    if (state.hold) await state.hold;
    if (state.fail) return { status: 502, body: { error: 'down' } };
    if (req.method === 'POST') { const s = { ...sc(req.body.id, req.body.status, '', ''), ...req.body, history: [{ at: NOWISO, change: 'created' }] }; state.list.push(s); return { status: 200, body: { scenario: s } }; }
    const s = state.list.find((x) => req.path.endsWith(x.id));
    if (req.method === 'PATCH') { Object.assign(s, req.body); s.history.push({ at: NOWISO, change: 'edited' }); return { status: 200, body: { scenario: s } }; }
    if (req.method === 'DELETE') { state.list.splice(state.list.indexOf(s), 1); return { status: 200, body: { ok: true } }; }
  };
  const openEvals = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:evals"]'); await o.page.waitForSelector('.evrow'); };
  const titles = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.querySelector('.grow').firstChild.textContent), sel);

  test('list groups Picked / Seeds, Dropped is collapsed; Pick shows on the tap while the box is held and PATCHes the status', async () => {
    const state = { list: [sc(A, 'picked', 'Late again', 'she was late'), sc(B, 'seed', 'Seed one', 'first seed msg'), sc(C, 'seed', 'Seed two', 'second'), sc(D, 'dropped', 'Old one', 'x')] };
    let release; state.hold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    assert.deepEqual(await o.page.evaluate(() => [...document.querySelectorAll('.insgh')].map((h) => h.textContent.trim())), ['Picked 1', 'Seeds 2', 'Dropped 1 +']);
    assert.deepEqual(await titles(o.page, '.evrow'), ['Late again', 'Seed one', 'Seed two']);
    assert.match(await o.page.textContent('.evrow[data-ev="' + A + '"] small'), /she was late/);
    await o.page.click('[data-a="evstatus:' + B + '|picked"]');
    assert.deepEqual(await titles(o.page, '.evrow'), ['Late again', 'Seed one', 'Seed two'], 'still three rows');
    assert.equal(await o.page.textContent('.insgh'), 'Picked 2', 'moved to Picked on the tap, box still held');
    release();
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => [c.path.slice(-1), c.body]), [['2', { status: 'picked' }]]);
    await o.page.click('[data-a="evdroptog"]');
    assert.deepEqual(await titles(o.page, '.evrow'), ['Late again', 'Seed one', 'Seed two', 'Old one']);
    await o.context.close();
  });

  test('list groups each section by source chat: chat title, rows under it, a picked count on the seed group, chatless ones last', async () => {
    const X = 'cx', Y = 'cy';
    const state = { list: [sc(A, 'picked', 'Beta', 'm1', { origin: { conv: X, index: 0 } }), sc(B, 'seed', 'Later turn', 'm2', { origin: { conv: X, index: 2 } }), sc(C, 'seed', 'Manual', 'm3'), sc(D, 'seed', 'Other chat', 'm4', { origin: { conv: Y, index: 0 } })] };
    const convs = { ...seedX(undefined), convs: [{ id: X, title: 'Overwhelmed', updated_at: NOWISO }, { id: Y, title: 'Going away', updated_at: NOWISO }] };
    const o = await open({ convs, box: boxFor(state) });
    await openEvals(o);
    const groups = await o.page.evaluate(() => [...document.querySelectorAll('.evcg')].map((g) => [g.querySelector('h4').textContent, [...g.querySelectorAll('.evrow')].map((r) => r.dataset.ev.slice(-1))]));
    assert.deepEqual(groups, [['Overwhelmed', ['1']], ['Overwhelmed 1 picked', ['2']], ['Going away', ['4']], ['No chat', ['3']]]);
    await o.context.close();
  });

  test('+New opens a blank picked scenario; typed title and a chip field autosave to the box and survive a reload', async () => {
    const state = { list: [] };
    const o = await open({ convs: seedX([]), box: boxFor(state) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:evals"]');
    await o.page.click('[data-a="evnew"]');
    await o.page.waitForSelector('[data-d$=":title"]');
    await o.page.fill('[data-d$=":title"]', 'Money fight');
    await o.page.fill('[data-d$=":message"]', 'I need the money back');
    assert.equal(await o.page.locator('[data-a^="evfadd:"]:has-text("Ideal"), [data-a="evfadd:Good answer"]').count(), 0, 'no chip for the answer box');
    assert.equal(await o.page.locator('textarea[aria-label="Good answer"]').count(), 1, 'a manual scenario has the one Good answer box');
    await o.page.click('textarea[aria-label="Good answer"]');
    await o.page.keyboard.type('Ask what happened first');
    await o.page.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'TEXTAREA' && /first$/.test(document.activeElement.value));
    await o.page.waitForTimeout(900);
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.equal(state.list.length, 1);
    const s = state.list[0];
    assert.equal(s.status, 'picked'); assert.equal(s.title, 'Money fight'); assert.equal(s.message, 'I need the money back');
    assert.deepEqual(s.fields.map((f) => [f.label, f.text]), [['Good answer', 'Ask what happened first']]);
    assert.equal(o.boxCalls.filter((c) => c.method === 'POST').length, 1, 'created once');
    await o.page.reload(); await o.page.waitForSelector('.tabbar');
    await openEvals(o);
    await o.page.click('.evrow .grow');
    await o.page.waitForSelector('[data-d$=":title"]');
    assert.equal(await o.page.inputValue('[data-d$=":title"]'), 'Money fight');
    assert.match(await o.page.textContent('.evf .evrend'), /Ask what happened first/); // an answer field comes back rendered
    await o.page.click('.evf .evrend');
    assert.equal(await o.page.inputValue('.evf textarea'), 'Ask what happened first');
    assert.ok((await o.page.textContent('.evp')).includes('created'), 'history shows');
    await o.context.close();
  });

  test('a failed save keeps the typed text and shows Retry; Retry sends it; delete asks twice then removes', async () => {
    const state = { list: [sc(A, 'picked', 'Late again', 'she was late')] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.click('.evrow .grow');
    state.fail = true;
    await o.page.fill('[data-d$=":situation"]', 'typed while the box is down');
    await o.page.waitForSelector('.im.err');
    assert.equal(await o.page.inputValue('[data-d$=":situation"]'), 'typed while the box is down');
    state.fail = false;
    await o.page.click('.im.err');
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.equal(state.list[0].situation, 'typed while the box is down');
    await o.page.click('[data-a="evdel"]');
    assert.equal(state.list.length, 1, 'first tap only asks');
    assert.equal((await o.page.textContent('[data-a="evdel"]')).trim(), 'Confirm delete');
    await o.page.click('[data-a="evdel"]');
    await o.page.waitForSelector('.evp .empty');
    await o.page.waitForTimeout(300);
    assert.equal(state.list.length, 0);
    await o.context.close();
  });

  test('Context: +Texts shows a spinner while pulling, the snapshot is trimmed, the window re-pulls, all of it persists through a reload; delete removes it', async () => {
    const state = { list: [sc(A, 'picked', 'Late again', 'she was late', { at: '2026-11-23T14:00:00.000Z' })] };
    let release; state.ctxHold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.click('.evrow .grow');
    await o.page.click('[data-a="evcadd:texts"]');
    await o.page.waitForSelector('.evc .im.ld .spin');
    assert.equal(await o.page.locator('.evc textarea').count(), 0, 'no text yet, spinner in place');
    release();
    await o.page.waitForSelector('.evc textarea');
    const q = o.boxCalls.find((c) => c.path === '/insights/evals/context').body;
    assert.deepEqual([q.source, q.to, q.from], ['texts', '2026-11-23T14:00:00.000Z', '2026-11-23T08:00:00.000Z'], 'default window: 6h before at');
    assert.match(await o.page.inputValue('.evc textarea'), /^\[2026-11-23 09:00 Esme\] pulled texts/);
    await o.page.fill('.evc textarea', '[2026-11-23 09:00 Esme] only this line');
    await o.page.waitForTimeout(900);
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.equal(state.list[0].context.length, 1);
    assert.equal(state.list[0].context[0].text, '[2026-11-23 09:00 Esme] only this line');
    assert.equal(state.list[0].context[0].kind, 'texts');
    await o.page.fill('.evc [data-d$=".from"]', '2026-11-23T05:00');
    await o.page.click('[data-a^="evcpull:"]');
    await o.page.waitForFunction(() => /pulled texts/.test(document.querySelector('.evc textarea')?.value || ''));
    await o.page.waitForTimeout(900);
    assert.match(state.list[0].context[0].text, /pulled texts/);
    assert.equal(state.list[0].context[0].from, new Date('2026-11-23T05:00').toISOString());
    await o.page.reload(); await o.page.waitForSelector('.tabbar');
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evc textarea');
    assert.match(await o.page.inputValue('.evc textarea'), /pulled texts/);
    await o.page.click('[data-a^="evcdel:"]');
    assert.equal(await o.page.locator('.evc').count(), 0);
    await o.page.waitForTimeout(900);
    assert.equal(state.list[0].context.length, 0);
    await o.context.close();
  });

  test('Import chats: spinner while the box imports, then the list re-reads and shows the new count; an imported scenario opens on Message then the one Good answer box', async () => {
    const imp = { ...sc(C, 'seed', 'Chat A · first', 'what do I do'), at: '2026-11-22T10:00:00Z', origin: { conv: 'x', index: 0 }, fields: [{ id: 'f1', label: 'Good answer', text: '' }, { id: 'f2', label: 'Actual answer', text: 'it said this' }], context: [] };
    const state = { list: [sc(A, 'picked', 'Late again', 'she was late'), sc(B, 'seed', 'Seed one', 'first seed msg')], imported: [imp] };
    let release; state.impHold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    assert.deepEqual(await o.page.evaluate(() => [...document.querySelectorAll('.insgh')].map((h) => h.textContent.trim())), ['Picked 1', 'Seeds 1']);
    await o.page.click('[data-a="evimport"]');
    assert.equal(await o.page.locator('[data-a="evimport"] .spin').count(), 1, 'spinner on the button while the box works');
    assert.equal(o.boxCalls.filter((c) => c.path === '/insights/evals/import-chats' && c.method === 'POST').length, 1);
    release();
    await o.page.waitForFunction(() => /Seeds 2/.test(document.body.textContent));
    assert.equal(await o.page.locator('[data-a="evimport"] .spin').count(), 0);
    await o.page.click('.evrow[data-ev="' + C + '"] .grow');
    await o.page.waitForSelector('.evideal');
    const y = await o.page.evaluate(() => { const top = (s) => document.querySelector(s).getBoundingClientRect().top; return { msg: top('[data-d$=":message"]'), ideal: top('.evideal textarea'), at: top('[data-d$=":at"]') }; });
    assert.ok(y.msg < y.ideal && y.ideal < y.at, JSON.stringify(y));
    assert.equal(await o.page.inputValue('[data-d$=":message"]'), 'what do I do');
    assert.equal(await o.page.locator('textarea[aria-label="Good answer"]').count(), 1, 'one Good answer box on an imported scenario');
    assert.deepEqual(await o.page.locator('.evmode span').allTextContents(), ['Answer criteria', 'Pick from 4'], 'one answer block with the two tabs');
    assert.equal(await o.page.locator('.evideal .evfh').count(), 0, 'no second label row');
    await o.context.close();
  });

  test('+ Fight lists the fights the box offers and the attachment keeps that label (Mon D, time), not the file date', async () => {
    const state = { list: [{ ...sc(A, 'picked', 'T', 'm'), at: '2026-11-23T15:00:00Z', context: [] }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.click('.evrow .grow');
    await o.page.click('[data-a="evcfights"]');
    await o.page.click('[data-a^="evcfight:"]');
    await o.page.waitForFunction(() => /body/.test((document.querySelector('.evc textarea') || {}).value || ''));
    assert.equal(await o.page.textContent('.evc .evcl'), 'Fight Nov 23, 9:59am');
    await o.context.close();
  });

  test('entering the screens re-reads the box: a context item added on the box shows when you come back in, and a pending local edit survives the merge', async () => {
    const state = { list: [{ ...sc(A, 'picked', 'T', 'm'), at: '2026-11-23T15:00:00Z', context: [] }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.click('.evrow .grow');
    await o.page.waitForSelector('[data-d$=":situation"]');
    state.fail = true; // the save of the typed text is refused, so it stays a pending local edit
    await o.page.fill('[data-d$=":situation"]', 'typed here');
    await o.page.waitForSelector('.im.err');
    assert.equal(await o.page.locator('.evc').count(), 0);
    state.list[0].context = [{ id: 'srv1', kind: 'fight', label: 'Fight Nov 23, 9:59am', from: '', to: '', text: '# Fight\nadded on the box' }]; // import-chats ran meanwhile
    await o.page.click('[data-a="back"]');
    await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evc');
    assert.equal(await o.page.textContent('.evc .evcl'), 'Fight Nov 23, 9:59am');
    assert.equal(await o.page.inputValue('[data-d$=":situation"]'), 'typed here');
    await o.context.close();
  });
  const MARK = 'Start with the feeling.\n<example>Say: I hear you.</example>\n<why>She needs to be heard first.</why>';
  test('answer fields render as in chat: chips expand, tapping the text opens the raw box, an edit + blur re-renders and saves', async () => {
    const state = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', fields: [{ id: 'f1', label: 'Good answer', text: MARK }, { id: 'f3', label: 'Custom', text: 'plain <example>x</example>' }] }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evrend');
    assert.equal(await o.page.locator('.evrend .xchip').count(), 2);
    assert.equal(await o.page.locator('.evrend').count(), 1, 'the custom field stays a textarea');
    assert.equal(await o.page.locator('.xpn').count(), 0);
    await o.page.click('.evrend .xchip >> nth=0');
    assert.match(await o.page.textContent('.xpn.example'), /I hear you/);
    assert.equal(await o.page.locator('.evrend textarea').count(), 0, 'the chip tap did not open the editor');
    await o.page.click('.evrend');
    await o.page.waitForSelector('[data-f="f1"] textarea');
    assert.equal(await o.page.inputValue('[data-f="f1"] textarea'), MARK);
    await o.page.fill('[data-f="f1"] textarea', 'Short.\n<why>Because.</why>');
    await o.page.evaluate(() => document.activeElement.blur());
    await o.page.waitForSelector('.evrend .xchip');
    assert.equal(await o.page.locator('.evrend .xchip').count(), 1);
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.equal(state.list[0].fields[0].text, 'Short.\n<why>Because.</why>');
    await o.context.close();
  });

  test('best of 4: Generate 4 spins then shows 4 cards; ratings show instantly even while the box refuses; Bad opens its reason; several Good; reasons save', async () => {
    const T = (n) => ({ id: 'cand000' + n, text: 'Answer ' + 'ABCD'[n] + ' <example>ex' + n + '</example>' });
    const state = { newCands: [0, 1, 2, 3].map(T), list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', cands: [], gen: null }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.click('[data-a^="evmode:"][data-a$="|p"]'); // empty Good answer, no candidates: opens on Write, Generate 4 is on Pick
    await o.page.click('[data-a^="evgen:"]');
    await o.page.waitForSelector('.evgen .spin');
    await o.page.waitForFunction(() => document.querySelectorAll('.evtab').length === 4, null, { timeout: 8000 });
    assert.equal(await o.page.locator('.evgen .spin').count(), 0);
    // tabs: one candidate shown full-width at a time, a gist under each letter (labelled lazily by the box), switching is client-only
    await o.page.waitForFunction(() => [...document.querySelectorAll('.evtab small')].every((e) => e.textContent), null, { timeout: 4000 });
    assert.equal(state.gistCalls, 1);
    assert.deepEqual(await o.page.evaluate(() => [...document.querySelectorAll('.evtab')].map((e) => e.textContent)), ['AGist A', 'BGist B', 'CGist C', 'DGist D']);
    assert.equal(await o.page.locator('.evcand').count(), 1); assert.match(await o.page.textContent('.evcand'), /Answer A/);
    assert.equal(await o.page.locator('.evcand .xchip').count(), 1, 'cards go through the chat renderer');
    const before = o.boxCalls.length;
    await o.page.click('.evtab >> nth=2');
    assert.match(await o.page.textContent('.evcand'), /Answer C/); assert.equal(await o.page.locator('.evtab.act').count(), 1);
    assert.equal(o.boxCalls.length, before, 'switching tabs makes no request');
    assert.doesNotMatch(await o.page.evaluate(() => document.body.innerText), /shorter|validating|practical|actual/i, 'candidates stay blind');
    // the chip in a card is the same pill + v/^ chevron as in chat
    const chip = await o.page.evaluate(() => { const c = document.querySelector('.evcand .xchip'), cs = getComputedStyle(c), ic = getComputedStyle(c.querySelector('.ic')); return { disp: cs.display, br: cs.borderTopLeftRadius, tf: ic.transform }; });
    assert.equal(chip.disp, 'flex', 'a flex item of the chip row (blockified inline-flex)'); assert.equal(chip.br, '11px'); assert.equal(chip.tf, 'matrix(0, -1, 1, 0, 0, 0)', 'collapsed chevron points right-ish (rotate -90), like chat');
    await o.page.click('.evcand .xchip'); assert.equal(await o.page.locator('.evcand .xchip.on').count(), 1);
    await o.page.click('.evtab >> nth=1');
    state.fail = true; // the box refuses: the tap still shows
    // ratings: each tap shows on the same frame (card, tab label, reason box) before any box answer
    const rated = () => o.page.evaluate(() => ({ cls: document.querySelector('.evcand').className, tab: [...document.querySelectorAll('.evtab')].map((e) => e.querySelector('b').textContent.trim()), reason: !!document.querySelector('.evwrong'), focused: document.activeElement && document.activeElement.className }));
    assert.deepEqual(await rated(), { cls: 'evcand', tab: ['A', 'B', 'C', 'D'], reason: false, focused: '' }, 'unrated by default');
    await o.page.evaluate(() => document.querySelector('.evrb.good').click()); // B Good: read in the same task as the tap, before any await
    const g = await rated();
    assert.equal(g.cls, 'evcand good'); assert.deepEqual(g.tab, ['A', 'B ✓', 'C', 'D']); assert.equal(g.reason, true); assert.match(await o.page.getAttribute('.evwrong', 'placeholder'), /Why good/);
    assert.equal(await o.page.locator('.evtab.good').count(), 1); assert.equal(await o.page.locator('.evrb.good.on').count(), 1);
    await o.page.click('.evtab >> nth=0');
    await o.page.evaluate(() => document.querySelector('.evrb.bad').click());
    const b = await rated();
    assert.equal(b.cls, 'evcand bad'); assert.deepEqual(b.tab, ['A ✗', 'B ✓', 'C', 'D']); assert.match(b.focused, /evwrong/, 'Bad opens its reason with focus');
    assert.match(await o.page.getAttribute('.evwrong', 'placeholder'), /What’s wrong/);
    await o.page.fill('.evwrong', 'too cold');
    await o.page.click('.evtab >> nth=1'); await o.page.fill('.evwrong', 'warm opener');
    await o.page.click('.evtab >> nth=2'); await o.page.click('.evrb.good'); // several Good together
    assert.deepEqual((await rated()).tab, ['A ✗', 'B ✓', 'C ✓', 'D']);
    await o.page.click('.evrb.good'); // same rating again clears it
    assert.deepEqual((await rated()).tab, ['A ✗', 'B ✓', 'C', 'D']);
    await o.page.click('.evrb.good');
    state.fail = false;
    await o.page.waitForTimeout(900);
    await o.page.click('.evtab >> nth=3'); await o.page.click('.evrb.bad');
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.equal(await o.page.locator('.evnone').count(), 0, 'None are good is gone'); assert.equal(await o.page.locator('textarea[aria-label="Why this one"]').count(), 0);
    const sent = state.list[0];
    assert.deepEqual(sent.ratings, { cand0000: 'bad', cand0001: 'good', cand0002: 'good', cand0003: 'bad' });
    assert.equal(sent.notes.good.cand0001, 'warm opener'); assert.equal(sent.notes.wrong.cand0000, 'too cold');
    await o.context.close();
  });

  test('the Earlier turns field is gone from the editor; "Earlier answer changed" shows only when the box marks the candidates stale', async () => {
    const turns = { id: 'ctx0000T', kind: 'turns', label: 'Earlier turns', from: '', to: '', text: 'Oliver: hi\n\nAssistant (your pick on "She is sad"): The picked reply text.' };
    const cands = [0, 1, 2, 3].map((n) => ({ id: 'cand000' + n, gist: 'Gist ' + n, text: 'Answer ' + n }));
    const state = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', context: [turns], cands, gen: { status: 'done' }, stale: true }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evstale');
    assert.equal(await o.page.locator('.evc').count(), 0, 'no Earlier turns field in the editor');
    assert.equal(await o.page.locator('.evcl:has-text("Earlier turns")').count(), 0);
    assert.equal(await o.page.textContent('.evstale'), 'Earlier answer changed, regenerate');
    await o.context.close();
    const state2 = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', cands, gen: { status: 'done' }, stale: false }] };
    const o2 = await open({ convs: seedX(undefined), box: boxFor(state2) });
    await openEvals(o2); await o2.page.click('.evrow .grow');
    await o2.page.waitForSelector('.evcand');
    assert.equal(await o2.page.locator('.evstale').count(), 0);
    await o2.context.close();
  });

  test('Conversation panel: spinner, then the chat bubbles cut at the scenario message, scrolled to the bottom, message marked, fetched once, focus kept; absent on a manual scenario', async () => {
    const long = 'word '.repeat(60), conv = [];
    for (let i = 0; i < 8; i++) { conv.push({ role: 'user', text: 'Oliver turn ' + i + ' ' + long }); conv.push({ role: 'assistant', text: 'Advisor turn ' + i + ' ' + long }); }
    conv.push({ role: 'user', text: 'I had to take a beta blocker' }); conv[3].pick = true;
    let release; const hold = new Promise((r) => { release = r; });
    const state = { convHold: hold, list: [{ ...sc(A, 'seed', 'Linked', 'I had to take a beta blocker'), at: '2026-11-23T15:00:00Z', origin: { conv: 'x', index: 16 }, conv }, sc(B, 'seed', 'Manual', 'm')] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await o.page.setViewportSize({ width: 390, height: 844 });
    await openEvals(o); await o.page.click('.evrow[data-ev="' + A + '"] .grow');
    await o.page.waitForSelector('.evconv .spin');
    await o.page.click('[data-d$=":title"]'); await o.page.keyboard.type('xy');
    release();
    await o.page.waitForSelector('.evconv .im.a');
    assert.equal(await o.page.evaluate(() => document.activeElement.getAttribute('data-d')), 'ev:' + A + ':title', 'the fetch landing did not take focus');
    assert.equal(await o.page.inputValue('[data-d$=":title"]'), 'Linkedxy');
    const g = await o.page.evaluate(() => { const c = document.querySelector('.evconv'); return { n: c.querySelectorAll('.im.u').length, a: c.querySelectorAll('.im.a').length, gap: c.scrollHeight - c.clientHeight - c.scrollTop, scrollable: c.scrollHeight > c.clientHeight + 50, h: c.clientHeight, vh: innerHeight, at: [...c.querySelectorAll('.evcm')].map((e) => e.classList.contains('evat')), pick: c.querySelectorAll('.evpkd').length, last: c.querySelector('.evat').textContent }; });
    assert.equal(g.n, 9); assert.equal(g.a, 8); assert.ok(g.scrollable); assert.ok(g.gap <= 2, 'scrolled to the bottom: ' + g.gap); assert.ok(g.h <= g.vh * 0.46, 'about 45vh');
    assert.deepEqual([g.at.filter(Boolean).length, g.at.at(-1), g.pick], [1, true, 1]); assert.match(g.last, /beta blocker/);
    await o.page.evaluate(() => { document.querySelector('.evconv').scrollTop = 0; }); await o.page.keyboard.type('z'); // a repaint keeps where he scrolled
    assert.equal(await o.page.evaluate(() => document.querySelector('.evconv').scrollTop), 0);
    assert.equal(state.convCalls, 1, 'fetched once per open');
    await o.context.close();
    const o2 = await open({ convs: seedX(undefined), box: boxFor({ list: [sc(B, 'seed', 'Manual', 'm')] }) });
    await openEvals(o2); await o2.page.click('.evrow .grow'); await o2.page.waitForSelector('.evstatus, .seg');
    assert.equal(await o2.page.locator('.evconv').count(), 0, 'no panel without a source chat');
    await o2.context.close();
  });

  test('Conversation panel bubbles sit exactly where the Insights chat screen puts them: his on the right edge, the advisor on the left, no tick badge', async () => {
    const msgs = [{ role: 'user', text: 'I feel overwhelmed', at: '2026-11-23T10:00:00Z' }, { role: 'assistant', text: 'Breathe first.', mode: 'normal', model: 'opus', at: '2026-11-23T10:00:05Z', logged: [{ id: 'l1' }] }, { role: 'user', text: 'I had to take a beta blocker', at: '2026-11-23T10:05:00Z' }];
    const base = seedX(undefined);
    const geo = (sel) => { const c = document.querySelector(sel), cs = getComputedStyle(c), r = c.getBoundingClientRect(), cr = r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth), cl = r.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth); const u = document.querySelector(sel + ' .im.u'), a = document.querySelector(sel + ' .im.a'); const ub = u.getBoundingClientRect(), ab = a.getBoundingClientRect(); return { uRight: Math.round(cr - ub.right), aLeft: Math.round(ab.left - cl), uSelf: getComputedStyle(u).alignSelf, aSelf: getComputedStyle(a).alignSelf, parent: getComputedStyle(u.parentElement.classList.contains('evcm') ? u.parentElement.parentElement : u.parentElement).flexDirection, badge: !![...document.querySelectorAll(sel + ' .lgbadge')].some((b) => b.getBoundingClientRect().width) }; };
    const oc = await open({ convs: { convs: [{ id: 'c1', title: 'T', updated_at: '2026-11-24T10:00:00Z' }], byId: { c1: { id: 'c1', title: 'T', created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T10:00:00Z', model: 'opus', messages: msgs } }, x: base.x }, box: boxFor({ list: [] }) });
    await oc.page.click('[data-a="tab:insights"]'); await oc.page.click('[data-a="go:inslist"]'); await oc.page.click('[data-a="insopen:c1"]'); await oc.page.waitForSelector('.im.a');
    const chat = await oc.page.evaluate(geo, '.ins');
    await oc.context.close();
    const o = await open({ convs: base, box: boxFor({ list: [{ ...sc(A, 'seed', 'Linked', 'I had to take a beta blocker'), origin: { conv: 'x', index: 2 }, conv: msgs }] }) });
    await openEvals(o); await o.page.click('.evrow .grow'); await o.page.waitForSelector('.evconv .im.a');
    const panel = await o.page.evaluate(geo, '.evconv');
    await o.context.close();
    assert.equal(chat.uRight, 0, 'chat: his bubble on the right edge'); assert.equal(panel.uRight, chat.uRight, 'panel: same right edge as the chat');
    assert.equal(panel.aLeft, chat.aLeft); assert.equal(panel.uSelf, chat.uSelf); assert.equal(panel.aSelf, chat.aSelf); assert.equal(panel.uSelf, 'flex-end');
    assert.equal(panel.parent, chat.parent); assert.equal(panel.badge, false, 'no tick badge leaking in');
  });

  test('a fight the box marks late shows "logged after your message"; one that is not, does not', async () => {
    const f = (late) => ({ id: late ? 'ctx0000L' : 'ctx0000E', kind: 'fight', label: 'Fight Nov 23, 9:59am', from: '', to: '', text: '# Fight 2026-11-23 09:59\nid: x\nbody', ...(late ? { late: true } : {}) });
    const state = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', context: [f(false), f(true)] }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evc');
    assert.deepEqual(await o.page.evaluate(() => [...document.querySelectorAll('.evc')].map((e) => !!e.querySelector('.evlate'))), [false, true]);
    assert.equal(await o.page.textContent('.evlate'), 'logged after your message');
    await o.context.close();
  });

  test('flag a span on a candidate: long-press marks it before the network, saves a critique under the answer that survives a reload; picking is not triggered', async () => {
    const T = (n) => ({ id: 'cand000' + n, gist: 'Gist ' + n, text: n ? 'Other answer ' + n : 'Give her space with the door open. Then check in later.' });
    const state = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', cands: [0, 1, 2, 3].map(T), gen: { status: 'done' } }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evcand');
    await o.page.evaluate(() => {
      const root = document.querySelector('.evcb'); root.scrollIntoView({ block: 'center' }); const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n, r;
      while ((n = w.nextNode())) { const k = n.textContent.indexOf('Give her'); if (k >= 0) { r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 2); break; } }
      const b = r.getBoundingClientRect(), x = b.left + 2, y = b.top + b.height / 2, t = document.createTouch(window, root, 1, x, y, x, y), ev = new TouchEvent('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: document.createTouchList(t) }); root.dispatchEvent(ev);
    });
    await o.page.waitForTimeout(650);
    await o.page.waitForSelector('.bs.flgs .flq');
    assert.equal(await o.page.textContent('.bs.flgs .flq'), 'Give her space with the door open.');
    await o.page.fill('[data-d="flag_reason"]', 'she likes privacy when overwhelmed');
    await o.context.setOffline(true);
    await o.page.tap('[data-a="flagsave:0"]');
    await o.page.waitForSelector('mark.flg');
    assert.equal(await o.page.textContent('mark.flg'), 'Give her space with the door open.', 'marked on the same frame, offline');
    assert.equal(await o.page.locator('.evcand.good, .evcand.bad').count(), 0, 'the long-press did not rate the card');
    await o.page.waitForSelector('.im.err');
    await o.context.setOffline(false);
    await o.page.click('.im.err');
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    const c = state.list[0].critiques;
    assert.equal(c.length, 1); assert.equal(c[0].target, 'cand0000'); assert.equal(c[0].quote, 'Give her space with the door open.'); assert.equal(c[0].reason, 'she likes privacy when overwhelmed');
    assert.match(await o.page.textContent('.evcw'), /she likes privacy when overwhelmed/, 'critique row under the answer');
    await o.page.reload({ waitUntil: 'domcontentloaded' }); await o.page.waitForSelector('.tabbar');
    await openEvals(o); await o.page.click('.evrow .grow'); await o.page.waitForSelector('.evcand');
    assert.match(await o.page.textContent('.evcw'), /she likes privacy when overwhelmed/);
    await o.context.close();
  });

  test('desktop 1440: the Evals list and detail use a wide column with the tab bar lined up; Home keeps its phone-width column; phone width unchanged', async () => {
    const state = { list: [{ ...sc(A, 'seed', 'T', 'm'), at: '2026-11-23T15:00:00Z', cands: [0, 1, 2, 3].map((n) => ({ id: 'cand000' + n, gist: 'Gist ' + n, text: 'Answer ' + n })), gen: { status: 'done' } }] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state), wide: true });
    const w = () => o.page.evaluate(() => ({ app: document.querySelector('#app').getBoundingClientRect().width, tab: document.querySelector('.tabbar').getBoundingClientRect().width, main: document.querySelector('.evp main, main').getBoundingClientRect().width }));
    const home = await w(); assert.equal(home.app, 430); // another screen keeps the old width
    await openEvals(o);
    let e = await w(); assert.ok(e.app >= 1000 && e.main >= 900, JSON.stringify(e)); assert.ok(Math.abs(e.tab - e.app) <= 2, 'tab bar lines up with the content');
    await o.page.click('.evrow .grow'); await o.page.waitForSelector('.evtab');
    e = await w(); assert.ok(e.app >= 1000 && e.main >= 900, 'detail ' + JSON.stringify(e)); assert.ok(Math.abs(e.tab - e.app) <= 2);
    await o.context.close();
  });

  test('Derive rules panel: plain "needs more rated" state', async () => {
    const state = { list: [sc(A, 'picked', 'T', 'm')] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.waitForSelector('.evder');
    assert.match(await o.page.textContent('.evder'), /Derive rules\s*Needs 22 more rated/);
    await o.context.close();
  });

  test('list row shows the rated count; a finished derive run shows per-answer agreement and the top-choice rate', async () => {
    const state = { list: [sc(A, 'picked', 'T', 'm', { ratings: { c1: 'good', c2: 'good', c3: 'bad' } }), sc(B, 'seed', 'U', 'n')],
      derive: { picks: 30, needs: 0, note: '', run: { status: 'done', agreement: 0.75, rated_candidates: 40, top_rate: 0.6, rulebook_file: 'R.md', alongside: false, items: [],
        misses: [{ id: A, title: 'T', wrong_labels: [{ text: 'x', human: 'good', grader: 'bad', why: 'warm' }], top_ok: false, rationale: 'short' }] } } };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.waitForSelector('.evder .evmiss');
    assert.equal(await o.page.textContent('.evrow .evrc'), '2 good · 1 bad'); assert.equal(await o.page.locator('.evrow .evrc').count(), 1, 'only the rated scenario');
    const d = await o.page.textContent('.evder');
    assert.match(d, /Agreed on 75% of 40 rated answers/); assert.match(d, /Goods 60%/); assert.match(d, /You: good, grader: bad \(warm\)/); assert.match(d, /top choice was not one of your Goods/);
    await o.context.close();
  });

  test('TL;DR: the list row shows its first sentence; the detail page writes a missing one once, shows it above the message, and an edit autosaves', async () => {
    const state = { list: [sc(A, 'picked', 'Has one', 'm1', { tldr: 'Late again, again. He was hurt.', tldr_stale: false }), sc(B, 'picked', 'Needs one', 'm2', { tldr: '', tldr_stale: true })] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    await o.page.waitForSelector('.evrow .evtl');
    assert.deepEqual(await o.page.locator('.evrow .evtl').allTextContents(), ['Late again, again.'], 'one line, first sentence, only where it exists');
    await o.page.click('.evrow >> nth=1 >> .grow');
    await o.page.waitForFunction(() => document.querySelector('.evtldr') && document.querySelector('.evtldr').value.startsWith('They argued about money.'));
    assert.equal(state.tldrCalls, 1);
    const order = await o.page.evaluate(() => { const t = document.querySelector('.evtldr'), m = document.querySelector('[data-d$=":message"]'); return !!(t.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING); });
    assert.equal(order, true, 'above the message');
    await o.page.fill('.evtldr', 'My own summary.'); await o.page.waitForTimeout(900);
    assert.equal(state.list[1].tldr, 'My own summary.'); assert.equal(state.tldrCalls, 1, 'his edit does not trigger another write');
    await o.context.close();
  });

  test('typing in the Good answer field keeps focus, caret and every character while an autosave answer, a gists fetch and a TL;DR fetch resolve mid-typing', async () => {
    const T = (n) => ({ id: 'cand000' + n, text: 'Answer ' + n });
    const fld = { id: 'fld0001', label: 'Good answer', text: 'Start.' };
    const state = { list: [sc(A, 'picked', 'T', 'm', { at: '2026-11-23T15:00:00Z', context: [], fields: [fld], cands: [0, 1, 2, 3].map(T), tldr: '', tldr_stale: true })] };
    let rel = {}; for (const k of ['gist', 'tldr', 'patch']) state[k === 'patch' ? 'hold' : k + 'Hold'] = new Promise((r) => { rel[k] = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state), wide: true });
    await openEvals(o); await o.page.click('.evrow .grow');
    await o.page.waitForSelector('.evrend'); await o.page.click('.evrend');
    const SEL = '[data-d="ev:' + A + ':f.fld0001.text"]';
    await o.page.waitForFunction((s) => document.activeElement === document.querySelector(s), SEL);
    const active = () => o.page.evaluate((s) => ({ onField: document.activeElement === document.querySelector(s), v: document.querySelector(s) && document.querySelector(s).value, caret: document.querySelector(s) && document.querySelector(s).selectionStart }), SEL);
    let typed = 'Start.';
    const type = async (x) => { await o.page.keyboard.type(x, { delay: 25 }); typed += x; };
    await o.page.keyboard.press('End');
    await type(' first part'); await o.page.waitForTimeout(900); // past the autosave debounce: a save goes out and is held
    await type(' second'); rel.patch(); await o.page.waitForTimeout(250); // the save answers mid-typing
    await type(' third'); rel.gist(); await o.page.waitForTimeout(250); // gists come back mid-typing
    await type(' fourth'); rel.tldr(); await o.page.waitForTimeout(250); // the TL;DR comes back mid-typing
    await type(' fifth'); await o.page.waitForTimeout(900);
    await type(' sixth');
    const a = await active();
    assert.deepEqual(a, { onField: true, v: typed, caret: typed.length }, 'focus, full text and caret kept');
    await o.page.waitForTimeout(900);
    assert.equal(state.list[0].fields[0].text, typed, 'the box got everything');
    assert.equal(state.gistCalls, 1); assert.equal(state.tldrCalls, 1);
    await o.context.close();
  });

  test('answer block: the default tab follows the rules, switching shows/hides the right content and keeps text, tabs carry markers, the choice sticks per scenario', async () => {
    const fld = (id, text) => ({ id, label: 'Good answer', text });
    const cands = [{ id: 'c1', text: 'a', gist: 'g1' }, { id: 'c2', text: 'b', gist: 'g2' }, { id: 'c3', text: 'c', gist: 'g3' }, { id: 'c4', text: 'd', gist: 'g4' }];
    const mk = (id, title, o) => sc(id, 'picked', title, 'm', { at: '2026-11-23T15:00:00Z', ...o });
    const state = { list: [
      mk(A, 'Rated', { fields: [fld('fa', 'Normalizes shutdown.')], cands, ratings: { c1: 'good', c2: 'good', c3: 'bad' } }),
      mk(B, 'Written', { fields: [fld('fb', 'Normalizes shutdown.')], cands }),
      mk(C, 'Cands only', { fields: [fld('fc', '')], cands }),
      mk(D, 'Empty', { fields: [fld('fd', '')] }),
    ] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state), wide: true });
    await openEvals(o);
    const tab = () => o.page.evaluate(() => ({ on: document.querySelector('.evmode span.on').textContent, labels: [...document.querySelectorAll('.evmode span')].map((e) => e.textContent), mode: document.querySelector('.evmw').dataset.mode, good: !!document.querySelector('textarea[aria-label="Good answer"], .evideal .evrend'), pick: !!document.querySelector('.evcands') || !!document.querySelector('[data-a^="evgen:"]') }));
    const openEv = async (id) => { await o.page.click('[data-ev="' + id + '"] .grow'); await o.page.waitForSelector('.evmode'); };
    await openEv(A); let s = await tab();
    assert.deepEqual([s.mode, s.labels], ['p', ['Answer criteria ✓', 'Pick from 4 · 2 good']], 'anything rated: Pick, both markers');
    assert.ok(s.pick && !s.good);
    await o.page.click('[data-a="evmode:' + A + '|w"]'); s = await tab(); // changes the view on that frame
    assert.ok(s.good && !s.pick && s.mode === 'w');
    await o.page.click('[data-a="evmode:' + A + '|p"]'); await o.page.waitForSelector('.evcands');
    assert.equal(await o.page.locator('.evtab.good').count(), 2, 'ratings kept on the hidden tab');
    await o.page.click('[data-a="evmode:' + A + '|w"]'); await o.page.click('.evrend'); // opens the raw box
    assert.equal(await o.page.inputValue('textarea[aria-label="Good answer"]'), 'Normalizes shutdown.', 'text kept across tabs');
    await o.page.evaluate(() => document.activeElement.blur());
    await o.page.click('[data-a="back"]'); await openEv(A); s = await tab();
    assert.equal(s.mode, 'w', 'his choice sticks for this scenario');
    await o.page.click('[data-a="back"]'); await openEv(B); s = await tab();
    assert.deepEqual([s.mode, s.labels], ['w', ['Answer criteria ✓', 'Pick from 4']], 'written, nothing rated: Write; no Pick marker');
    await o.page.click('[data-a="back"]'); await openEv(C); s = await tab();
    assert.deepEqual([s.mode, s.labels], ['p', ['Answer criteria', 'Pick from 4']], 'candidates only: Pick, no markers');
    await o.page.click('[data-a="back"]'); await openEv(D); s = await tab();
    assert.deepEqual([s.mode, s.labels], ['w', ['Answer criteria', 'Pick from 4']], 'nothing: Write');
    await o.page.click('[data-a="evmode:' + D + '|p"]');
    assert.equal(await o.page.locator('[data-a="evgen:' + D + '"]').count(), 1, 'Generate 4 lives on the Pick tab; no fold');
    assert.equal(await o.page.locator('[data-a^="evg4tog:"]').count(), 0);
    await o.context.close();
  });

  test('written Good answer: the row says Criteria (with ratings when both)', async () => {
    const fld = { id: 'fld0009', label: 'Good answer', text: 'Normalizes shutdown; one step for tonight.' };
    const state = { list: [sc(A, 'picked', 'Written one', 'm', { at: '2026-11-23T15:00:00Z', fields: [fld], tldr: 'x', tldr_stale: false }), sc(B, 'picked', 'Both', 'm2', { at: '2026-11-23T15:00:00Z', fields: [fld], cands: [{ id: 'c1', text: 'a', gist: 'g' }, { id: 'c2', text: 'b', gist: 'g' }], ratings: { c1: 'good', c2: 'bad' }, tldr: 'x', tldr_stale: false })] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state), wide: true });
    await openEvals(o);
    const small = await o.page.evaluate(() => [...document.querySelectorAll('.evrow')].map((r) => r.querySelector('.evrc') && r.querySelector('.evrc').textContent));
    assert.deepEqual(small, ['Criteria', 'Criteria · 1 good · 1 bad']);
    await o.context.close();
  });

  test('Feeling better: the filter lists only feel scenarios with the count (unanswered first), sticks across a reload of the screen, and the detail toggle flips membership and saves feelBy him', async () => {
    const mk = (id, title, o) => sc(id, 'picked', title, 'm', { at: '2026-11-23T15:00:00Z', ...o });
    const fld = { id: 'fa', label: 'Good answer', text: 'Written.' };
    const state = { list: [mk(A, 'Answered feel', { feel: true, feelBy: 'auto', fields: [fld] }), mk(B, 'Open feel', { feel: true, feelBy: 'auto' }), mk(C, 'Logistics', { feel: false, feelBy: 'auto' }), mk(D, 'Other', { feel: false, feelBy: 'auto' })] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openEvals(o);
    const rows = () => o.page.evaluate(() => [...document.querySelectorAll('.evrow .grow')].map((e) => e.firstChild.textContent));
    assert.deepEqual(await o.page.locator('.evfilt span').allTextContents(), ['All', 'Feeling better (2)']);
    assert.equal((await rows()).length, 4);
    await o.page.click('[data-a="evfeel:1"]');
    assert.deepEqual(await rows(), ['Open feel', 'Answered feel'], 'only feel scenarios, unanswered first');
    assert.equal(await o.page.evaluate(() => localStorage.getItem('cycle.evfeel')), '1');
    await o.page.click('[data-a="evopen:' + A + '"]'); await o.page.waitForSelector('.evfeelrow');
    await o.page.click('[data-a="back"]'); await o.page.waitForSelector('.evfilt');
    assert.equal(await o.page.locator('.evfilt .on').textContent(), 'Feeling better (2)', 'the choice sticks');
    await o.page.click('[data-a="evopen:' + A + '"]');
    await o.page.click('[data-a="evfeeltog:' + A + '"]'); // off: shown at once
    assert.equal(await o.page.locator('.evfeelrow .on').count(), 0);
    await o.page.waitForFunction((id) => !document.querySelector('.im.err'), A);
    await o.page.waitForTimeout(900);
    assert.equal(state.list[0].feel, false); assert.ok(o.boxCalls.some((c) => c.method === 'PATCH' && c.body && c.body.feel === false), 'the toggle PATCHes feel');
    await o.page.click('[data-a="back"]'); await o.page.waitForSelector('.evfilt');
    assert.deepEqual(await rows(), ['Open feel'], 'toggled out of the filter');
    assert.equal(await o.page.locator('.evfilt span').nth(1).textContent(), 'Feeling better (1)');
    await o.page.click('[data-a="evfeel:0"]');
    await o.page.click('[data-a="evopen:' + C + '"]'); await o.page.click('[data-a="evfeeltog:' + C + '"]');
    await o.page.waitForTimeout(900);
    await o.page.click('[data-a="back"]'); await o.page.waitForSelector('.evfilt');
    assert.equal(await o.page.locator('.evfilt span').nth(1).textContent(), 'Feeling better (2)', 'toggled in');
    assert.equal(state.list.find((x) => x.id === C).feel, true);
    await o.context.close();
  });
});
