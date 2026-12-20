// My rules + Reflect on the real page (WebKit): seeded rules, add/edit/delete show before the box answers and persist via PATCH/POST/DELETE; Reflect shows tense thoughts when calm, calm thoughts when tense, rebuttal autosaves.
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

describe('my rules + reflect (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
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

  const R1 = '10000000-0000-4000-8000-000000000001', R2 = '10000000-0000-4000-8000-000000000002';
  const rule = (id, when, remind) => ({ id, when, remind, created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-20T10:00:00Z', history: [{ at: '2026-11-20T10:00:00Z', change: 'created' }] });
  const th = (id, text, tone, at, rebuttal = '') => ({ id, text, tone, at, rebuttal, conv: 'c', index: 0, hard: false });
  const seedX = () => ({ convs: [], byId: {}, x: { gems: [], techniques: [], rules: {}, changelog: [], lessons: [], text: 'Rita', followup: null, views: [], therapy: [], evals: [] } });
  const boxFor = (st) => async (req) => {
    if (req.method === 'GET' && req.path === '/insights/my-rules') return { status: 200, body: { rules: st.rules } };
    if (req.path === '/insights/my-rules' && req.method === 'POST') { st.calls.push(['POST', req.body]); const r = rule(req.body.id, req.body.when, req.body.remind); st.rules.push(r); return { status: 200, body: { rule: r } }; }
    let m = req.path.match(/^\/insights\/my-rules\/(.+)$/);
    if (m) { st.calls.push([req.method, req.body]); const r = st.rules.find((x) => x.id === m[1]); if (req.method === 'PATCH') Object.assign(r, req.body); else st.rules.splice(st.rules.indexOf(r), 1); return { status: 200, body: { rule: r, ok: true } }; }
    if (req.path === '/insights/suggestions') return { status: 200, body: { suggestions: st.sug || [] } };
    m = req.path.match(/^\/insights\/suggestions\/(.+)$/);
    if (m) { if (st.hold) await st.hold; st.calls.push(['SUG', req.body]); if (req.body.action === 'accept') st.rules.push(rule('20000000-0000-4000-8000-00000000000' + st.rules.length, req.body.when, req.body.remind)); return { status: 200, body: { rule: st.rules.at(-1), ok: true } }; }
    if (req.path === '/insights/reflect') return { status: 200, body: st.reflect };
    m = req.path.match(/^\/insights\/thoughts\/(.+)$/);
    if (m) { st.calls.push(['PATCH', req.body]); st.reflect.thoughts.find((x) => x.id === m[1]).rebuttal = req.body.rebuttal; return { status: 200, body: { thought: {} } }; }
    if (req.method === 'GET') return { status: 200, body: [] };
  };
  const go = async (o, name) => { await o.page.click('[data-a="tab:insights"]'); if (name === 'reflect') await o.page.click('[data-a="inslinks"]'); await o.page.click(`[data-a="insto:${name}"]`); };
  const reflect = (tense) => ({ tense, stretch: null, last_stretch_thoughts: ['t1'], pending: 0, thoughts: [
    th('t1', "I don't find her attractive", 'tense', '2026-11-20T21:00:00Z'), th('t0', 'I could do better', 'tense', '2026-10-01T21:00:00Z'),
    th('c1', "She's really attractive", 'calm', '2026-11-10T12:00:00Z', 'yes, usually') ] });

  test('rules: two seeds show; add, edit and delete update the screen first and reach the box', async () => {
    const st = { calls: [], rules: [rule(R1, 'I find her unattractive', 'I generally find her very attractive.'), rule(R2, 'I feel so done / want out', 'After 24 hours without tension I always feel different.')] };
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'myrules'); await o.page.waitForSelector('.mrrule');
    assert.equal(await o.page.locator('.mrrule').count(), 2);
    assert.equal(await o.page.inputValue(`[data-d="mr:${R1}:remind"]`), 'I generally find her very attractive.');
    await o.page.fill(`[data-d="mr:${R1}:remind"]`, 'She is lovely.');
    await o.page.waitForTimeout(900);
    assert.deepEqual(st.calls.at(-1), ['PATCH', { remind: 'She is lovely.' }]);
    await o.page.click('[data-a="mrnew"]');
    assert.equal(await o.page.locator('.mrrule').count(), 3, 'new row on the tap');
    await o.page.keyboard.type('I want to stonewall');
    await o.page.waitForTimeout(900);
    assert.equal(st.calls.find((c) => c[0] === 'POST')[1].when, 'I want to stonewall');
    await o.page.click(`[data-a="mrdel:${R2}"]`);
    assert.equal(await o.page.locator('.mrrule').count(), 2, 'row gone on the tap');
    await o.page.waitForTimeout(300);
    assert.equal(st.calls.at(-1)[0], 'DELETE'); assert.equal(st.rules.length, 2);
    await o.context.close();
  });

  test('rules: leaving the page and coming back re-reads the box, so rules added meanwhile show (not the copy from the first visit)', async () => {
    const st = { calls: [], rules: [rule(R1, 'one', 'r1'), rule(R2, 'two', 'r2')] };
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'myrules'); await o.page.waitForSelector('.mrrule');
    assert.equal(await o.page.locator('.mrrule').count(), 2);
    await o.page.click('.hd [data-a="back"]');
    await o.page.waitForSelector('[data-a="insto:myrules"]');
    for (let i = 0; i < 12; i++) st.rules.push(rule('30000000-0000-4000-8000-0000000000' + String(10 + i), 'w' + i, 'm' + i));
    await o.page.click('[data-a="insto:myrules"]');
    await o.page.waitForFunction(() => document.querySelectorAll('.mrrule').length === 14);
    await o.context.close();
  });

  test('reflect: calm now shows the last tense stretch with rebuttal autosave; tense now opens on calm-time thoughts with their rebuttal', async () => {
    const st = { calls: [], rules: [], reflect: reflect(false) };
    let o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'reflect'); await o.page.waitForSelector('.mrth');
    assert.equal((await o.page.textContent('.insgh')).trim(), 'From your last tense stretch 1');
    assert.deepEqual(await o.page.locator('.mrth p').allTextContents(), ["I don't find her attractive"]);
    await o.page.fill('[data-d="rb:t1"]', 'I do, usually.'); await o.page.waitForTimeout(900);
    assert.deepEqual(st.calls.at(-1), ['PATCH', { rebuttal: 'I do, usually.' }]); assert.equal(st.reflect.thoughts[0].rebuttal, 'I do, usually.');
    await o.page.click('[data-a="mrtab:calm"]');
    assert.deepEqual(await o.page.locator('.mrth p').allTextContents(), ["She's really attractive"], 'both lists browsable while calm');
    await o.context.close();
    st.reflect = reflect(true);
    o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'reflect'); await o.page.waitForSelector('.mrth');
    assert.equal((await o.page.textContent('.insgh')).trim(), 'From calm times 1');
    assert.equal(await o.page.inputValue('[data-d="rb:c1"]'), 'yes, usually');
    await o.context.close();
  });

  test('suggested: cards render above the rules with quotes linking to the chat; Accept shows the rule on the same frame; Edit then accept sends the edit; Dismiss removes', async () => {
    const q = (id, text, conv) => ({ id, text, at: '2026-12-01T21:00:00Z', conv, index: 0 });
    const sug = (id, when, remind) => ({ id, when, remind, status: 'pending', basis: { tense: [q('a', 'I could do better', 'conv-1')], calm: [q('b', 'She is lovely', 'conv-2')] } });
    const st = { calls: [], rules: [rule(R1, 'seed when', 'seed remind')], sug: [sug('30000000-0000-4000-8000-000000000001', 'I think I could do better', 'She is lovely'), sug('30000000-0000-4000-8000-000000000002', 'Money spiral', 'We are fine')] };
    let release; st.hold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'myrules'); await o.page.waitForSelector('.mrsug');
    assert.equal(await o.page.locator('.mrsug').count(), 2);
    assert.equal((await o.page.textContent('.insgh')).trim(), 'Suggested 2');
    assert.equal(await o.page.locator('.mrq').count(), 0, 'Based on is collapsed');
    await o.page.click('[data-a="mrbasis:30000000-0000-4000-8000-000000000001"]');
    assert.deepEqual(await o.page.locator('.mrq .txtbtn').evaluateAll((e) => e.map((x) => x.getAttribute('data-a'))), ['insopen:conv-1', 'insopen:conv-2']);
    await o.page.click('[data-a="mrsugok:30000000-0000-4000-8000-000000000001"]'); // box is held: the frame after the tap already shows it
    assert.equal(await o.page.locator('.mrsug').count(), 1); assert.equal(await o.page.locator('.mrrule:not(.mrsug)').count(), 2);
    assert.equal(await o.page.inputValue('[data-d="mr:30000000-0000-4000-8000-000000000001:when"]'), 'I think I could do better');
    release(); await o.page.waitForTimeout(300);
    assert.deepEqual(st.calls.at(-1), ['SUG', { action: 'accept', when: 'I think I could do better', remind: 'She is lovely' }]);
    await o.page.click('[data-a="mrsugedit:30000000-0000-4000-8000-000000000002"]');
    await o.page.fill('[data-d="sg:30000000-0000-4000-8000-000000000002:remind"]', 'We are fine, I checked.');
    await o.page.click('[data-a="mrsugok:30000000-0000-4000-8000-000000000002"]'); await o.page.waitForTimeout(300);
    assert.deepEqual(st.calls.at(-1), ['SUG', { action: 'accept', when: 'Money spiral', remind: 'We are fine, I checked.' }]);
    assert.equal(await o.page.locator('.mrsug').count(), 0);
    await o.context.close();
    st.sug = [sug('30000000-0000-4000-8000-000000000003', 'x', 'y')];
    const o2 = await open({ convs: seedX(), box: boxFor(st) });
    await go(o2, 'myrules'); await o2.page.waitForSelector('.mrsug');
    await o2.page.click('[data-a="mrsugno:30000000-0000-4000-8000-000000000003"]');
    assert.equal(await o2.page.locator('.mrsug').count(), 0); await o2.page.waitForTimeout(300);
    assert.deepEqual(st.calls.at(-1), ['SUG', { action: 'dismiss' }]);
    await o2.context.close();
  });

  test('source labels: Reflect cards and Based-on quotes show the source label and date; only chat quotes link', async () => {
    const st = { calls: [], rules: [], reflect: reflect(false) };
    st.reflect.thoughts[0] = { ...th('t1', 'I need to decide whether to stay', 'tense', '2026-12-03T15:00:00Z'), label: 'Therapy (Irene) Dec 3', source: 'note' };
    const q = (id, text, label, conv) => ({ id, text, label, at: '2026-12-01T21:00:00Z', ...(conv ? { conv, index: 0 } : {}) });
    st.sug = [{ id: '40000000-0000-4000-8000-000000000001', when: 'w', remind: 'r', status: 'pending', other_sources: true, basis: { tense: [q('a', 'I could do better', 'Text to Esme Dec 1'), q('b', 'In chat', 'Chat', 'conv-9')], calm: [] } }];
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await go(o, 'reflect'); await o.page.waitForSelector('.mrth');
    assert.match(await o.page.textContent('.mrsrc'), /^Therapy \(Irene\) Dec 3$/);
    await o.page.click('[data-a="back"]'); await go(o, 'myrules'); await o.page.waitForSelector('.mrsug');
    await o.page.click('[data-a="mrbasis:40000000-0000-4000-8000-000000000001"]');
    assert.deepEqual(await o.page.locator('.mrq small').allTextContents().then((l) => l.map((s) => s.split(' \u00b7 ')[0])), ['Text to Esme Dec 1', 'Chat']);
    assert.equal(await o.page.locator('.mrq .txtbtn').count(), 1, 'only the chat quote links');
    await o.context.close();
  });
});
