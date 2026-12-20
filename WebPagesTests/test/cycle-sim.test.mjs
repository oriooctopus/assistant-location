// Sim (chat simulator) on the real page (WebKit): Options shows 3 cards, a tap creates the sim and opens it with the opener in the composer, Send shows the spinner then the answer, Correct saves an eval and opens it at the Your answer box.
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

describe('sim (webkit)', { skip: !haveWebkit }, () => {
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

  const seedX = () => ({ convs: [], byId: {}, x: { gems: [], techniques: [], rules: {}, changelog: [], lessons: [], text: 'Rita', followup: null, views: [], therapy: [], evals: [] } });
  const OPTS = [1, 2, 3].map((n) => ({ title: 'Option ' + n, situation: 'Situation text ' + n + ' '.repeat(1) + 'x'.repeat(200), opener: 'Opener ' + n }));
  const SID = '11111111-1111-4111-8111-111111111111', EID = '22222222-2222-4222-8222-222222222222';
  // The fake box: one sim; Send answers after sendHold resolves (pending shows meanwhile), Eval returns a scenario.
  const boxFor = (st) => async (req) => {
    if (req.method === 'GET' && req.path === '/insights/sims') return { status: 200, body: { sims: st.sim ? [{ id: SID, title: st.sim.title, n: st.sim.messages.length, pending: st.sim.pending }] : [] } };
    if (req.path === '/insights/sims/generate') { st.gen = req.body; if (st.genHold) await st.genHold; return { status: 200, body: { options: OPTS.slice(0, req.body.count) } }; }
    if (req.method === 'POST' && req.path === '/insights/sims') { st.sim = { id: SID, ...req.body, messages: [], pending: false, error: null, evals: {} }; return { status: 200, body: { sim: st.sim } }; }
    if (req.path === '/insights/sims/' + SID + '/send') {
      st.sim.messages.push({ role: 'user', text: req.body.text }); st.sim.pending = true;
      st.sendHold.then(() => { st.sim.messages.push({ role: 'assistant', text: st.answer || 'Real advice here.' }); st.sim.pending = false; });
      return { status: 200, body: { sim: st.sim } };
    }
    if (req.path === '/insights/sims/' + SID + '/eval') { st.sim.evals[req.body.index] = EID; st.evalBody = req.body; return { status: 200, body: { scenario: { id: EID, status: 'seed', title: st.sim.title, situation: st.sim.situation, message: 'm', fields: [{ id: 'g1', label: 'Good answer', text: '' }, { id: 'a1', label: 'Actual answer', text: 'Real advice here.' }], source: 'Simulator', sim: SID, created_at: '2026-11-23T15:00:00Z', updated_at: '2026-11-23T15:00:00Z', history: [], context: [] }, sim: st.sim } }; }
    if (req.method === 'GET' && req.path === '/insights/sims/' + SID) return { status: 200, body: { sim: st.sim } };
    if (req.method === 'GET' && req.path === '/insights/evals') return { status: 200, body: { scenarios: st.sim && st.sim.evals[1] ? [{ id: EID, status: 'seed', title: st.sim.title, situation: '', message: 'm', fields: [{ id: 'g1', label: 'Good answer', text: '' }, { id: 'a1', label: 'Actual answer', text: 'Real advice here.' }], source: 'Simulator', sim: SID, created_at: '2026-11-23T15:00:00Z', updated_at: '2026-11-23T15:00:00Z', history: [], context: [] }] : [] } };
    if (req.method === 'GET') { const k = { '/insights/views': 'views', '/insights/gems': 'gems', '/insights/techniques': 'techniques', '/insights/lessons': 'lessons', '/insights/changelog': 'changelog', '/insights/followup': 'followup' }[req.path]; return { status: 200, body: { [k]: [] } }; }
    return undefined;
  };

  // Regression (2026-12-20): Generate/Options reused the header pill (dark text, dark spinner) on the black body, so the ~8s generate
  // showed nothing and the buttons read as plain text. Assert the computed look while the box call is held, not just that a .spin exists.
  test('Generate shows a visible pill and a light spinner while the box generates', async () => {
    let release; const st = { sim: null, genHold: new Promise((r) => { release = r; }) }; st.sendHold = new Promise(() => {});
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:sims"]');
    await o.page.fill('[data-d="sim:seed"]', 'just had a fight');
    const look = (sel) => o.page.$eval(sel, (el) => { const c = getComputedStyle(el); return { border: c.borderTopColor, bg: c.backgroundColor, w: c.borderTopWidth }; });
    for (const a of ['simgen:1', 'simgen:3']) assert.notEqual((await look('[data-a="' + a + '"]')).w, '0px', a + ' has a border');
    await o.page.click('[data-a="simgen:3"]');
    await o.page.waitForSelector('[data-a="simgen:3"] .spin');
    const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return (r + g + b) / 3; };
    assert.ok(lum((await look('[data-a="simgen:3"] .spin')).border) > 200, 'spinner arc is light on the black body');
    if (process.env.SHOT_DIR) for (const [w, h] of [[390, 844], [1440, 900]]) { await o.page.setViewportSize({ width: w, height: h }); await o.page.screenshot({ path: process.env.SHOT_DIR + '/sim-gen-' + w + '.png' }); }
    release(); await o.page.waitForSelector('.simopt');
    await o.context.close();
  });

  test('Options -> 3 cards -> tap makes the sim with the opener in the composer -> Send spins then answers -> Correct opens the eval at the Your answer box', async () => {
    const st = { sim: null }; let release; st.sendHold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(), box: boxFor(st) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:sims"]');
    await o.page.fill('[data-d="sim:seed"]', 'she was upset I did not text back');
    await o.page.click('[data-a="simgen:3"]');
    await o.page.waitForSelector('.simopt');
    assert.equal(await o.page.locator('.simopt').count(), 3);
    assert.deepEqual(st.gen, { seed: 'she was upset I did not text back', count: 3 });
    await o.page.click('[data-a="simpick:1"]');
    await o.page.waitForSelector('[data-d="sim:msg"]');
    assert.equal(await o.page.inputValue('[data-d="sim:msg"]'), 'Opener 2');
    await o.page.click('[data-a="simsend"]');
    await o.page.waitForSelector('.im.u');                      // his message shows on the tap, before the box answers
    assert.equal(await o.page.locator('.im.ld .spin').count(), 1, 'spinner while the advisor runs');
    release();
    await o.page.waitForSelector('.aiw .im.a', { timeout: 6000 });
    assert.match(await o.page.locator('.aiw .im.a').innerText(), /Real advice here/);
    // One tap: Correct saves the eval and opens it with the Your answer box ready (was Eval -> Saved -> tap again).
    assert.equal(await o.page.locator('[data-a="simeval:1"]').innerText(), 'Correct');
    assert.notEqual(await o.page.$eval('[data-a="simeval:1"]', (el) => getComputedStyle(el).borderTopWidth), '0px', 'Correct reads as a button');
    await o.page.click('[data-a="simeval:1"]');
    await o.page.waitForSelector('.evp textarea[aria-label="Good answer"]');
    assert.equal((await o.page.locator('.evp h2').innerText()).toLowerCase(), 'eval');
    assert.deepEqual(st.evalBody, { index: 1 });
    assert.equal(await o.page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Good answer', 'lands focused on the box');
    const r = await o.page.$eval('.evp textarea[aria-label="Good answer"]', (el) => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; });
    assert.ok(r, 'box is on screen');
    await o.context.close();
  });

  test('Example, Why, Remember and options chips on a sim answer each open their panel on tap', async () => {
    const st = { sim: null, sendHold: Promise.resolve(), answer: 'Answer her now.\n<example>Back in 20 min.</example>\n<why>Silence reads as leaving.</why>\n\nCalm down first.\n<options label="Ways to calm">\n- Walk\n- Breathe\n</options>\n<remember>She is kind</remember>' };
    const o = await open({ convs: seedX(), box: boxFor(st) });
    // Cold open of the sim's deep link (how a shared link opens it), answer already saved.
    st.sim = { id: SID, title: 'T', situation: 'S', messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: st.answer }], pending: false, error: null, evals: {} };
    await o.page.evaluate((id) => { location.hash = '#/simdetail?s=' + id; location.reload(); }, SID);
    await o.page.waitForSelector('.aiw .im.a .xchip', { timeout: 6000 });
    const chips = o.page.locator('.aiw .im.a .xchip');
    assert.deepEqual((await chips.allInnerTexts()).map((t) => t.trim()), ['Example', 'Why', 'Ways to calm', 'Remember']);
    for (const [label, kind, body] of [['Example', 'example', 'Back in 20 min.'], ['Why', 'why', 'Silence reads as leaving.'], ['Ways to calm', 'options', 'Breathe'], ['Remember', 'remember', 'She is kind']]) {
      await o.page.locator('.aiw .im.a .xchip', { hasText: label }).click();
      await o.page.waitForSelector('.aiw .xpn.' + kind, { timeout: 2000 });
      assert.match(await o.page.locator('.aiw .xpn.' + kind).innerText(), new RegExp(body), label + ' panel shows its text');
      assert.equal(await o.page.locator('.aiw .im.a .xchip', { hasText: label }).getAttribute('aria-expanded'), 'true');
    }
    await o.context.close();
  });
});
