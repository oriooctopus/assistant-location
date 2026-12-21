// Chat bubbles: answer text and Oliver's own message text are selectable (body is user-select:none app-wide).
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

describe('insights select (webkit)', { skip: !haveWebkit }, () => {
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

  const hold = async (page, sel, word) => {
    await page.evaluate(({ sel, word }) => {
      const root = document.querySelector(sel), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n, r;
      while ((n = w.nextNode())) { const k = n.textContent.indexOf(word); if (k >= 0) { r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 2); break; } }
      const b = r.getBoundingClientRect(), x = b.left + 2, y = b.top + b.height / 2, t = document.createTouch(window, root, 1, x, y, x, y);
      const ev = new TouchEvent('touchstart', { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'touches', { value: document.createTouchList(t) }); root.dispatchEvent(ev);
      window.__lift = () => { const e = new TouchEvent('touchend', { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: document.createTouchList() }); document.dispatchEvent(e); };
    }, { sel, word });
    await page.waitForTimeout(650);
  };

  test('own message text is selectable; an answer is not (its long-press is the flag hold)', async () => {
    const o = await open({ box: async (req) => { if (req.method === 'POST' && req.path === '/insights') return answer('Copy this answer sentence please.'); } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'my own question words');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a');
    assert.equal(await o.page.$eval('.im.u', (e) => getComputedStyle(e).webkitUserSelect), 'text');
    assert.equal(await o.page.$eval('.im.a', (e) => getComputedStyle(e).webkitUserSelect), (await o.page.evaluate(() => matchMedia('(hover:hover) and (pointer:fine)').matches)) ? 'text' : 'none', 'touch (no hover): a native selection gesture would race the 500ms flag hold on iOS');
    const bb = await o.page.locator('.im.u').boundingBox();
    await o.page.mouse.move(bb.x + 3, bb.y + bb.height / 2); await o.page.mouse.down();
    await o.page.mouse.move(bb.x + bb.width - 3, bb.y + bb.height / 2, { steps: 5 }); await o.page.mouse.up();
    assert.ok((await o.page.evaluate(() => String(getSelection()))).trim().length > 3, 'drag selects own text');
    await o.context.close();
  });

  test('latest answer with a Logged card: hold on a sentence opens the flag sheet, Save stores flags and PATCHes the box', async () => {
    const o = await open({ box: async (req) => {
      if (req.method === 'PATCH') return { status: 200, body: {} };
      if (req.method === 'POST' && req.path === '/insights') return answer('That sounds hard. Give her some space first.', { logged: ['Esme went quiet after the call.'] });
    } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'she went quiet');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.inslog');
    await hold(o.page, '.im.a', 'Give her some space first.');
    await o.page.waitForSelector('.bs.flgs .flq');
    assert.equal(await o.page.textContent('.bs.flgs .flq'), 'Give her some space first.');
    await o.page.evaluate(() => window.__lift());
    await o.page.fill('[data-d="flag_reason"]', 'too pushy');
    await o.page.tap('[data-a="flagsave:0"]');
    await o.page.waitForSelector('mark.flg');
    await o.page.waitForFunction(() => document.querySelector('.bs.flgs') === null);
    await o.page.waitForTimeout(300);
    const patch = o.boxCalls.filter((c) => c.method === 'PATCH' && c.body.flag).map((c) => c.body.flag);
    assert.deepEqual(patch, [{ index: 1, quote: 'Give her some space first.', reason: 'too pushy' }]);
    const stored = await o.page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('cycle:ins.')); return JSON.stringify(JSON.parse(localStorage.getItem(k))); });
    assert.match(stored, /"flags":\[\{"id":"[^"]+","quote":"Give her some space first\.","reason":"too pushy"/, 'flag persisted on the stored message');
    await o.context.close();
  });
});

// Desktop (mouse): a real drag across an assistant bubble selects its text. Chromium, fine pointer.
describe('answer select with a mouse (chromium)', () => {
  test('drag across .im.a selects text; the More chip stays unselectable', async () => {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(OLIVER) });
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('couples') ? [COUPLE] : new URL(r.request().url()).pathname.endsWith('members') ? MEMBERS : []) }));
    const text = 'Copy this answer sentence please.';
    const sse = [{ t: 'start', mode: 'normal', model: 'opus' }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0 }];
    await context.route('https://box.test/**', async (route) => {
      const req = route.request();
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/insights') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    await page.click('[data-a="tab:insights"]');
    await page.fill('[data-d="ins_msg"]', 'my own question words');
    await page.click('[data-a="inssend"]');
    await page.waitForSelector('.im.a');
    assert.equal(await page.$eval('.im.a', (e) => getComputedStyle(e).userSelect), 'text');
    assert.equal(await page.$eval('.aiw .more', (e) => getComputedStyle(e).userSelect), 'none', 'chip stays unselectable');
    const bb = await page.locator('.im.a').boundingBox();
    await page.mouse.move(bb.x + 3, bb.y + bb.height / 2); await page.mouse.down();
    await page.mouse.move(bb.x + bb.width - 3, bb.y + bb.height / 2, { steps: 8 }); await page.mouse.up();
    const sel = await page.evaluate(() => String(getSelection()));
    assert.ok(sel.trim().length > 5, 'mouse drag selected: ' + JSON.stringify(sel));
    if (process.env.SHOT) await page.locator('.im.a').screenshot({ path: process.env.SHOT });
    await browser.close();
  });

  test('Chips page: bullets are drag-selectable, dragging across a row header selects without toggling it, a plain click still toggles', async () => {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(OLIVER) });
    await context.route('**/cycle.css', (r) => r.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('couples') ? [COUPLE] : new URL(r.request().url()).pathname.endsWith('members') ? MEMBERS : []) }));
    const chips = [{ label: 'Calm down', body: 'Why this helps.\n- Breathe slowly for a minute.\n- Go for a short walk outside.' }];
    await context.route('https://box.test/**', async (route) => {
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/insights/chips') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chips }) });
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    await page.click('[data-a="tab:insights"]');
    await page.click('[data-a="insto:chips"]');
    await page.waitForSelector('.chiph');
    await page.click('.chiph');
    await page.waitForSelector('.chipb');
    const drag = async (loc) => {
      const bb = await loc.boundingBox();
      await page.mouse.move(bb.x + 2, bb.y + bb.height / 2); await page.mouse.down();
      await page.mouse.move(bb.x + bb.width - 2, bb.y + bb.height / 2, { steps: 8 }); await page.mouse.up();
    };
    const sel = () => page.evaluate(() => String(getSelection()));
    const li = page.locator('.chipb li').first();
    assert.equal(await li.evaluate((e) => getComputedStyle(e).userSelect), 'text');
    await drag(li);
    assert.ok((await sel()).trim().length > 5, 'bullet drag selected: ' + JSON.stringify(await sel()));
    // Drag inside the header label: selects its text, does not toggle the row.
    await page.evaluate(() => getSelection().removeAllRanges());
    await drag(page.locator('.chiph b'));
    assert.ok((await sel()).trim().length > 3, 'header drag selected: ' + JSON.stringify(await sel()));
    assert.equal(await page.locator('.chipb').count(), 1, 'drag did not toggle the row');
    // A plain click still toggles.
    await page.evaluate(() => getSelection().removeAllRanges());
    await page.click('.chiph');
    await page.waitForFunction(() => !document.querySelector('.chipb'));
    if (process.env.SHOT2) {
      await page.click('.chiph'); await page.waitForSelector('.chipb');
      await drag(page.locator('.chipb li').first());
      await page.screenshot({ path: process.env.SHOT2 });
    }
    await browser.close();
  });
});
