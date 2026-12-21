// Private per-fight Context (Oliver only): the chat answer's fightCtx rows, and the Context section on the fight page (GET /insights/fight-context,
// optimistic edit/delete via POST, cached in S.priv.fightCtx). The box is faked; every Supabase request is recorded and aborted.
// GL_WEBKIT_PW / GL_WEBKIT_EXEC (see ~/.claude/bin/cycle-webkit.sh) switch this file to WebKit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const WK = process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC ? (await import(process.env.GL_WEBKIT_PW)).webkit : null;

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const URL_ = 'https://app.test/index.html';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const CSS = fs.readFileSync(path.join(WEB, 'cycle.css'), 'utf8') + '\n#fx{display:none}';
const SHOTS = process.env.CTX_SHOTS; // directory for the demo screenshots, when set
const OLIVER = '78b76b33-e11c-4491-baa4-28aa38bd17c6', HER = 'u-her';
const HOUR = 36e5, ago = (h) => new Date(Date.now() - h * HOUR).toISOString();
const marker = (id, o = {}) => ({ id, couple_id: 'c1', logged_by: OLIVER, at: ago(5), repaired_at: null, hit_self: null, hit_related: null, summary: null, summary_notes_at: null, ...o });
const T1 = 'Dec 21: Alex says the dishes were the last straw', T2 = 'Dec 21: Sam felt unheard about the weekend plans';
const items = () => [{ id: 'c1', at: ago(4), text: T1, source: 'chat' }, { id: 'c2', at: ago(3), text: T2, source: 'texts' }];
const seed = (uid) => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: uid, email: 'me@x.test' } },
  ['shared.' + uid]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: OLIVER, name: 'Alex', checkin_time: '21:00', hits_self: false }, { user_id: HER, name: 'Sam', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: { f1: marker('f1', { summary: 'The dishes argument' }) }, fight_notes: {} }, cursors: {}, outbox: [],
  },
  ['priv.' + uid]: { fights: [], affirmations: [], prefs: {} },
});

let browser;
before(async () => { browser = WK ? await WK.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }) : await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

// box: net (false = the request fails like offline), list = what GET returns, gets / posts = requests seen, hold = a promise POSTs wait on,
// postStatus, postItems = what a good POST returns (default: the list after applying the op), sb = every Supabase request body
let box;
async function open(opts = {}) {
  const uid = opts.uid || OLIVER;
  box = { net: true, list: items(), gets: [], posts: [], hold: null, postStatus: 200, postItems: null, sb: [] };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript((sd) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [] };
    if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    const real = window.fetch;
    window.fetch = (u, o) => {
      if (String(u).endsWith('/insights') && o && o.method === 'POST' && localStorage.getItem('mock:live')) {
        return Promise.resolve(new Response(new ReadableStream({ start(c) { window.__sc = c; } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
      }
      return real.call(window, u, o);
    };
    window.__feed = (ev) => { window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(ev) + '\n\n')); if (ev.t === 'done') window.__sc.close(); };
  }, seed(uid));
  if (opts.live) await context.addInitScript(() => localStorage.setItem('mock:live', '1'));
  await context.route('https://app.test/**', (route) => {
    const f = path.join(WEB, new URL(route.request().url()).pathname);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  });
  await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
  await context.route('https://x.test/**', (route) => { box.sb.push(route.request().url() + ' ' + (route.request().postData() || '')); return route.abort(); });
  await context.route('https://box.test/**', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.pathname === '/insights/fight-context') {
      if (!box.net) return route.abort();
      if (req.method() === 'GET') {
        box.gets.push(u.searchParams.get('fight'));
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: box.list }) });
      }
      const b = JSON.parse(req.postData()); box.posts.push(b);
      if (box.hold) await box.hold;
      if (box.postStatus !== 200) return route.fulfill({ status: box.postStatus, contentType: 'application/json', body: '{"error":"x"}' });
      const next = box.postItems || (b.op === 'del' ? box.list.filter((x) => x.id !== b.id) : box.list.map((x) => (x.id === b.id ? { ...x, text: b.text } : x)));
      box.list = next;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: next }) });
    }
    if (u.pathname === '/insights/conversations') return route.fulfill({ contentType: 'application/json', body: '{"conversations":[]}' });
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tabbar');
  return { context, page };
}
const openFight = async (page) => { await page.click('[data-a="tab:fights"]'); await page.click('.rf[data-a="openfight:f1"]'); await page.waitForSelector('.fd'); };
const ctxTexts = (page) => page.$$eval('.fcx .fct', (els) => els.map((e) => e.textContent));
const gate = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };

test('chat: a done event with fightCtx draws one row per entry; tapping it opens that fight; a gone fight is a plain row', async () => {
  const { context, page } = await open({ live: true });
  await page.click('[data-a="tab:insights"]'); await page.waitForSelector('.insbar');
  await page.fill('[data-d="ins_msg"]', 'We fought about the dishes again');
  await page.click('[data-a="inssend"]');
  await page.waitForSelector('.im.u');
  await page.evaluate(([a, b]) => { window.__feed({ t: 'start', mode: 'normal', model: 'opus' }); window.__feed({ t: 'd', text: 'That sounds hard.' }); window.__feed({ t: 'done', conversation_id: 'x', answer: 'That sounds hard.', mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0, fightCtx: [{ id: 'c1', fight: 'f1', text: a }, { id: 'c9', fight: 'gone', text: b }] }); }, [T1, T2]);
  await page.waitForSelector('.inslog[aria-label="Fight context"]');
  const rows = await page.$$('.inslog[aria-label="Fight context"]');
  assert.equal(rows.length, 2);
  assert.equal((await rows[0].textContent()).trim(), T1);
  assert.equal(await rows[1].getAttribute('data-a'), null, 'unknown fight: not tappable');
  assert.equal(await rows[1].$('.chv'), null);
  if (SHOTS) { const box_ = await (await page.$('.im.a')).boundingBox(); const last = await rows[1].boundingBox(); await page.screenshot({ path: path.join(SHOTS, 'ctx-row.png'), clip: { x: 0, y: Math.max(0, box_.y - 16), width: 390, height: last.y + last.height - box_.y + 40 } }); }
  await rows[0].click();
  await page.waitForSelector('.fd');
  assert.equal(await page.evaluate(() => document.querySelector('.hd h2').textContent), 'Fight');
  await context.close();
});

test('fight page: opening it GETs the list for that fight and shows time, source and text per entry', async () => {
  const { context, page } = await open();
  await openFight(page);
  await page.waitForSelector('.fcx .fct');
  assert.deepEqual(box.gets, ['f1']);
  assert.deepEqual(await ctxTexts(page), [T1, T2]);
  const metas = await page.$$eval('.fcx .fcm', (els) => els.map((e) => e.textContent));
  assert.match(metas[0], /· Chat$/); assert.match(metas[1], /· Texts$/); assert.match(metas[0], /\d:\d\d [ap]m/);
  assert.equal(await page.$eval('.fcx .lab', (e) => e.textContent.trim()), 'Context');
  if (SHOTS) { const el = await page.$('.fcx'); await el.scrollIntoViewIfNeeded(); const b = await el.boundingBox(); await page.screenshot({ path: path.join(SHOTS, 'ctx-fight.png'), clip: { x: 0, y: b.y - 12, width: 390, height: b.height + 24 } }); }
  await context.close();
});

test('edit: the new text shows on the tap frame while the POST is held, then the box items replace it', async () => {
  const { context, page } = await open();
  await openFight(page); await page.waitForSelector('.fcx .fct');
  const g = gate(); box.hold = g.p;
  await page.click('[data-a="fcopen:c1"]');
  await page.fill('[data-d="fcedit"]', 'Edited by hand');
  await page.click('[data-a="fcsave"]');
  assert.equal((await ctxTexts(page))[0], 'Edited by hand', 'optimistic');
  assert.equal(await page.$('.bs'), null, 'sheet closed');
  await page.waitForFunction(() => true); await page.waitForTimeout(100);
  assert.deepEqual(box.posts, [{ fight: 'f1', op: 'edit', id: 'c1', text: 'Edited by hand' }]);
  box.postItems = [{ id: 'c1', at: ago(4), text: 'Server says this', source: 'chat' }, items()[1]];
  g.go();
  await page.waitForFunction(() => document.querySelector('.fcx .fct').textContent === 'Server says this');
  await context.close();
});

test('delete: the entry leaves on the tap frame while the POST is held; the last one removes the section', async () => {
  const { context, page } = await open();
  await openFight(page); await page.waitForSelector('.fcx .fct');
  const g = gate(); box.hold = g.p;
  await page.click('[data-a="fcopen:c1"]'); await page.click('[data-a="fcdel"]');
  assert.deepEqual(await ctxTexts(page), [T2], 'optimistic');
  await page.waitForTimeout(100);
  assert.deepEqual(box.posts, [{ fight: 'f1', op: 'del', id: 'c1' }]);
  g.go(); await page.waitForTimeout(200);
  assert.deepEqual(await ctxTexts(page), [T2]);
  box.hold = null;
  await page.click('[data-a="fcopen:c2"]'); await page.click('[data-a="fcdel"]');
  await page.waitForFunction(() => !document.querySelector('.fcx'));
  await context.close();
});

test('a failed POST restores the entry and shows the error; same for delete', async () => {
  const { context, page } = await open();
  await openFight(page); await page.waitForSelector('.fcx .fct');
  box.postStatus = 502;
  await page.click('[data-a="fcopen:c1"]'); await page.fill('[data-d="fcedit"]', 'Will not stick'); await page.click('[data-a="fcsave"]');
  await page.waitForSelector('.errbar, .err, [data-a="errx"]');
  assert.deepEqual(await ctxTexts(page), [T1, T2], 'edit restored');
  await page.click('[data-a="fcopen:c2"]'); await page.click('[data-a="fcdel"]');
  await page.waitForFunction((t) => [...document.querySelectorAll('.fcx .fct')].length === 2 && document.querySelector('.fcx .fct:last-child'), T2);
  assert.deepEqual(await ctxTexts(page), [T1, T2], 'delete restored');
  assert.equal(box.posts.length, 2);
  await context.close();
});

test('cache: a reload with the box offline still lists the last entries, and no spinner shows', async () => {
  const { context, page } = await open();
  await openFight(page); await page.waitForSelector('.fcx .fct');
  box.net = false;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tabbar');
  await openFight(page);
  await page.waitForSelector('.fcx .fct');
  assert.deepEqual(await ctxTexts(page), [T1, T2]);
  assert.equal(await page.$('.fcx .spin'), null);
  await context.close();
});

test('first load of an uncached fight shows the header spinner, then the list', async () => {
  const { context, page } = await open();
  await context.route('https://box.test/insights/fight-context*', async (route) => { await new Promise((r) => setTimeout(r, 600)); return route.fallback(); }, { times: 1 });
  await openFight(page);
  await page.waitForSelector('.fcx .lab .spin');
  assert.equal((await ctxTexts(page)).length, 0);
  await page.waitForSelector('.fcx .fct');
  assert.equal(await page.$('.fcx .spin'), null);
  await context.close();
});

test('owner only: her account never asks the box and the page has no Context section', async () => {
  const { context, page } = await open({ uid: HER });
  await openFight(page);
  await page.waitForTimeout(400);
  assert.deepEqual(box.gets, []);
  assert.equal(await page.$('.fcx'), null);
  await context.close();
});

test('nothing about the context reaches Supabase or the outbox, through load, edit and delete', async () => {
  const { context, page } = await open();
  await openFight(page); await page.waitForSelector('.fcx .fct');
  await page.click('[data-a="fcopen:c1"]'); await page.fill('[data-d="fcedit"]', 'Secret edited context'); await page.click('[data-a="fcsave"]');
  await page.waitForTimeout(300);
  await page.click('[data-a="fcopen:c2"]'); await page.click('[data-a="fcdel"]');
  await page.waitForTimeout(400);
  const leaked = box.sb.filter((r) => /dishes|unheard|Secret edited|Dec 21/.test(r));
  assert.deepEqual(leaked, []);
  const shared = await page.evaluate(() => localStorage.getItem('cycle:shared.78b76b33-e11c-4491-baa4-28aa38bd17c6'));
  assert.doesNotMatch(shared, /dishes were|unheard|Secret edited/);
  const priv = await page.evaluate(() => localStorage.getItem('cycle:priv.78b76b33-e11c-4491-baa4-28aa38bd17c6'));
  assert.match(priv, /Secret edited context/, 'it lives in the private tier');
  await context.close();
});
