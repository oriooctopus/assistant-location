// "From the web": a background search's row under an answer. It is patched in place while he types, survives leaving and reopening, and can be retried.
// SHOTS=<dir> also writes screenshots at 390 and 1440 wide.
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

describe('insights web row (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, auto = [], width = 390 } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width, height: width > 800 ? 900 : 844 }, hasTouch: width <= 800 });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd, auto }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: auto, insWebMs: 80 };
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
    page.on('pageerror', boom); if (process.env.DBG) page.on('console', (m) => console.log('CONSOLE', m.text()));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tabbar');
    return { context, page, boxCalls };
  }
  const answer = (text, mode, model, extra) => ({ sse: [{ t: 'start', mode, model }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode, model, stopped: false, vers: 1, sel: 0, ...extra }] });
  const ITEM = { text: 'Say when you will be back before stepping away.', strength: 'Clinical guidance', url: 'https://www.example.org/time-outs' };
  const WEB = (status, id = 'w1') => ({ id, status, ...(status === 'done' ? { items: [ITEM, { text: 'Some couples agree the word for a pause in advance.', strength: 'People’s experience on Reddit · a few comments', url: 'https://www.reddit.com/r/example/comments/1' }] } : {}) });
  const ANSWER = 'Keep it short tonight: say you heard her, then ask what would help.\n\nIf it heats up, take twenty minutes apart.';
  const chat = (web) => ({ title: 'Evening plans', model: 'opus', updated_at: NOW, messages: [{ role: 'user', text: 'We keep looping on the same point about weekend plans.', at: NOW }, { role: 'assistant', text: ANSWER, mode: 'normal', model: 'opus', at: NOW, web }] });
  const box = (state, seen = []) => async (req) => {
    const id = req.path.match(/^\/insights\/conversations\/(.+)$/)?.[1];
    if (id) { state.id = id; return { status: 200, body: { ...chat(state.web), id, busy: false } }; }
    if (req.path === '/insights/conversations') return { status: 200, body: { conversations: state.id ? [{ id: state.id, title: 'Evening plans', updated_at: NOW }] : [] } };
    if (req.path === '/insights/web') { seen.push(req.body); state.web = WEB('searching', 'w2'); return { status: 200, body: { web: state.web } }; }
    if (req.method === 'POST' && req.path === '/insights') return answer(ANSWER, 'normal', 'opus', { web: state.web });
  };
  async function ask(o) {
    await o.page.click('[data-a="tab:insights"]');
    await o.page.fill('[data-d="ins_msg"]', 'We keep looping on the same point about weekend plans.');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.iweb');
  }
  // Closing or reloading aborts a poll in flight, which WebKit reports as a page error; any other page error fails the test.
  const boom = (e) => { throw e; };
  const shut = async (o) => { o.page.off('pageerror', boom); await o.context.close(); };
  const shot = async (o, name) => { if (process.env.SHOTS) await o.page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
  const row = (page) => page.$eval('.iweb', (e) => e.innerText);

  for (const width of [390, 1440]) test(`searching, then added in place without touching his typing (${width})`, async () => {
    const state = { web: WEB('searching') };
    const o = await open({ width, box: box(state) });
    await ask(o);
    assert.match(await row(o.page), /^Searching the web/);
    assert.equal(await o.page.$$eval('.iweb .spin', (e) => e.length), 1);
    await shot(o, `searching-${width}`);
    await o.page.fill('[data-d="ins_msg"]', 'half typed');
    await o.page.focus('[data-d="ins_msg"]');
    const top = await o.page.$eval('.scr', (e) => e.scrollTop);
    state.web = WEB('done');
    await o.page.waitForSelector('.iweb .iwa');
    assert.equal(await o.page.$eval('.scr', (e) => e.scrollTop), top, 'he is not scrolled');
    assert.deepEqual(await o.page.evaluate(() => [document.activeElement.getAttribute('data-d'), document.activeElement.value]), ['ins_msg', 'half typed']);
    assert.match(await row(o.page), /FROM THE WEB|From the web/);
    assert.deepEqual(await o.page.$$eval('.iweb .iwa', (a) => a.map((x) => [x.textContent, x.dataset.a])), [['example.org \u2197', `weblink:${ITEM.url}`], ['reddit.com \u2197', 'weblink:https://www.reddit.com/r/example/comments/1']]);
    await o.page.evaluate(() => { window.__opened = []; window.open = (u) => window.__opened.push(u); });
    await o.page.click('.iweb .iwa');
    assert.deepEqual(await o.page.evaluate(() => window.__opened), [ITEM.url]);
    await o.page.$eval('.scr', (e) => { e.scrollTop = e.scrollHeight; });
    await shot(o, `added-${width}`);
    await shut(o);
  });

  test('a search still running when the app is reopened is picked up; nothing found takes the row away', async () => {
    const state = { web: WEB('searching') };
    const o = await open({ box: box(state) });
    await ask(o);
    o.page.off('pageerror', boom);
    await o.page.reload({ waitUntil: 'domcontentloaded' });
    o.page.on('pageerror', boom);
    await o.page.waitForSelector('.tabbar');
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="go:inslist"]');
    await o.page.click(`[data-a="insopen:${state.id}"]`);
    await o.page.waitForSelector('.iweb .spin');
    state.web = WEB('none');
    await o.page.waitForFunction(() => document.querySelector('.iweb') && !document.querySelector('.iweb').innerText && !document.querySelector('.iweb .spin'));
    await shut(o);
  });

  for (const width of [390, 1440]) test(`a failed search shows Retry, which spins at once (${width})`, async () => {
    const state = { web: WEB('searching') }, seen = [];
    const o = await open({ width, box: box(state, seen) });
    await ask(o);
    state.web = WEB('failed');
    await o.page.waitForSelector('.iweb [data-a^="inswebretry"]');
    assert.match(await row(o.page), /Web search failed/);
    await shot(o, `failed-${width}`);
    await o.page.click('.iweb [data-a^="inswebretry"]');
    await o.page.waitForSelector('.iweb .spin');
    await o.page.waitForSelector('.iweb[data-web="w2"]');
    assert.deepEqual(seen, [{ conversation_id: state.id, id: 'w1' }]);
    state.web = WEB('done', 'w2');
    await o.page.waitForSelector('.iweb .iwa');
    await shut(o);
  });
});
