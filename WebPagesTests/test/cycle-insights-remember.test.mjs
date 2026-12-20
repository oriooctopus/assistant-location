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

  const CHIP = /<(example|why|remember)>[\s\S]*?<\/\1>/g;
  const conv = (messages) => ({ convs: [{ id: 'c1', title: 'T', updated_at: '2026-11-24T10:00:00Z' }], byId: { c1: { id: 'c1', title: 'T', created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T10:00:00Z', model: 'opus', messages } }, x: {} });
  const openChat = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="go:inslist"]'); await o.page.click('[data-a="insopen:c1"]'); await o.page.waitForSelector('.im.a'); };
  const DIR = path.join(process.env.HOME, '.local/share/cycle-server/insights');
  const corpus = () => {
    assert.ok(fs.existsSync(DIR), 'corpus dir missing: ' + DIR);
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));
    assert.ok(files.length > 0, 'corpus dir empty: ' + DIR);
    return files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).messages.filter((m) => m.role === 'assistant' && m.text).map((m) => ({ f, text: m.text })));
  };

  test('corpus: every stored assistant answer renders with no raw chip tag or token, and one .xchip per chip tag', async () => {
    const msgs = corpus();
    const o = await open({ convs: conv(msgs.map((m) => ({ role: 'assistant', text: m.text, mode: 'normal', model: 'opus', at: 'x' }))) });
    await openChat(o);
    const out = await o.page.$$eval('.im.a', (els) => els.map((e) => ({ text: e.textContent, chips: e.querySelectorAll('.xchip').length, html: e.innerHTML })));
    assert.equal(out.length, msgs.length, 'every answer is rendered');
    let chips = 0;
    out.forEach((r, i) => {
      const want = (msgs[i].text.match(CHIP) || []).length; chips += want;
      assert.doesNotMatch(r.text, /<\/?(example|why|remember)|<\/|\u27e6|\u27e7/, msgs[i].f + ' #' + i + ' shows raw tag text');
      assert.doesNotMatch(r.html, /&lt;\/?(example|why|remember)|\u27e6/, msgs[i].f + ' #' + i + ' has escaped tag text');
      assert.equal(r.chips, want, msgs[i].f + ' #' + i + ' chips');
    });
    assert.ok(chips > 0, 'the corpus has chips to check (' + msgs.length + ' answers)');
    console.log('corpus: ' + msgs.length + ' answers, ' + chips + ' chips');
    await o.context.close();
  });

  test('corpus streaming: cut at every character, a partial chip tag is never shown', async () => {
    const withChips = corpus().filter((m) => CHIP.test(m.text) || (CHIP.lastIndex = 0, false)).filter((m) => m.text.replace(CHIP, '').indexOf('<') < 0).slice(0, 4);
    assert.ok(withChips.length > 0, 'no corpus answer with chips');
    let cuts = 0, longest = 0;
    for (const m of withChips) {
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
          if (/[<>\u27e6\u27e7]/.test(s)) bad.push({ n, s: s.slice(-60) });
        }
        return { bad: bad.slice(0, 5), longest };
      }, m.text);
      assert.deepEqual(r.bad, [], m.f);
      cuts += m.text.length; longest = Math.max(longest, r.longest);
      await o.context.close();
    }
    assert.ok(longest > 20, 'the streaming bubble actually showed text (' + longest + ')');
    console.log('streaming: ' + cuts + ' cut points');
  });

  test('Remember chip lists all his Me nudges: the picked one first and marked, the rest in order, no duplicate, deleted and archived left out', async () => {
    const N = (body, extra = {}) => ({ id: body, body, deleted_at: null, archived_at: null, ...extra });
    const nudges = [N('She is kind.'), N('She is genuinely funny.'), N('Old one', { deleted_at: 'x' }), N('Archived one', { archived_at: 'x' }), N('She tries.')];
    const text = 'Hold on a second. <why>Anger narrows memory.</why> Keep her whole. <remember>She is genuinely funny.</remember>';
    const o = await open({ nudges, convs: conv([{ role: 'assistant', text, mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    assert.deepEqual(await o.page.$$eval('.im.a .xchip', (e) => e.map((x) => x.textContent)), ['Why', 'Remember']);
    assert.equal(await o.page.$('.im.a .xpn.remember'), null, 'collapsed by default');
    await o.context.setOffline(true);
    await o.page.tap('.im.a .xchip >> nth=1');
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.remember li', (e) => e.map((x) => x.textContent)), ['She is genuinely funny.', 'She is kind.', 'She tries.']);
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.remember li', (e) => e.map((x) => x.classList.contains('rpick'))), [true, false, false]);
    assert.ok(await o.page.$eval('.im.a .xpn.remember li.rpick', (e) => +getComputedStyle(e).fontWeight >= 700), 'the picked one is bold');
    assert.ok(await o.page.$eval('.im.a .xpn.remember li.rpick', (e) => { const c = getComputedStyle(e); return c.textTransform === 'none' && c.borderTopWidth === '0px'; }), 'the picked one is plain text, not a global .pick pill');
    await o.context.close();
  });
  test('Remember chip with no Me nudges loaded still shows the picked one', async () => {
    const o = await open({ convs: conv([{ role: 'assistant', text: 'Hi. <remember>She is kind.</remember>', mode: 'normal', model: 'opus', at: 'x' }]) });
    await openChat(o);
    await o.page.tap('.im.a .xchip');
    assert.deepEqual(await o.page.$$eval('.im.a .xpn.remember li', (e) => e.map((x) => x.textContent)), ['She is kind.']);
    await o.context.close();
  });
});
