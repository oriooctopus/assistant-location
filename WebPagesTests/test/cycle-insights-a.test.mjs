// Insights batch A on the real page: gem tiles and reorder, gem edit, learned rules/changelog/Rita, techniques and trials, thumbs.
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

describe('insights batch A (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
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
  const posts = (o) => o.boxCalls.filter((c) => c.method === 'POST' && c.path === '/insights');
  const answer = (text, mode = 'normal', model = 'opus', extra = {}) => ({ sse: [{ t: 'start', mode, model }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode, model, stopped: false, vers: 1, sel: 0, ...extra }] });

  const GEMS = [
    { id: 'g1', name: 'I’m upset', icon: 'i-fight', instructions: 'calm', files: [], model: null, history: [{ at: '2026-11-20T10:00:00Z', what: 'created' }] },
    { id: 'g2', name: 'Get my mind off it', icon: 'i-moon', instructions: 'distract', files: [], model: 'sonnet', history: [{ at: '2026-11-20T10:00:00Z', what: 'created' }] },
    { id: 'g3', name: 'Money talk', icon: 'bolt', instructions: 'money', files: [], model: null, history: [] },
  ];
  const TECHS = [
    { id: 't1', name: 'Time-out with a return time', how: 'Say when you will be back.', source: 'Rita, Apr 28', tags: ['mid-fight'], status: 'untried', trials: [], history: [{ at: '2026-11-20T10:00:00Z', what: 'created' }] },
    { id: 't2', name: 'Plain sorry', how: 'Sorry for my part.', source: 'Fight patterns', tags: ['after-fight'], status: 'works', trials: [{ at: '2026-11-21T10:00:00Z', verdict: 'works', note: 'calmer' }], history: [] },
  ];
  const RULES = { global: [{ id: 'r1', text: 'Keep answers short.' }], 'gem:g2': [{ id: 'r2', text: 'One thing to do, not a list.' }] };
  const LOG = [{ id: 'l1', at: '2026-11-22T10:00:00Z', scope: 'global', kind: 'review', reasoning: 'He asked for shorter.', ops: [{ op: 'add', id: 'r1', after: 'Keep answers short.' }], reverted: false }];
  const LESSONS = [{ id: 'x1', at: '2026-11-22T09:00:00Z', scope: 'global', polarity: '-', text: 'too long' }];
  const ALL = { gems: GEMS, techniques: TECHS, rules: RULES, changelog: LOG, lessons: LESSONS, text: '# Rita\nTake space.', followup: null };
  const seedX = () => ({ convs: [], byId: {}, x: JSON.parse(JSON.stringify({ gems: GEMS, techniques: TECHS, rules: RULES, changelog: LOG, lessons: LESSONS, text: 'Rita', followup: null })) });
  // Routes every GET to its list; `mut(req)` handles writes and records through boxCalls.
  const boxFor = (mut) => async (req) => {
    if (req.method === 'GET') {
      const k = { '/insights/gems': 'gems', '/insights/techniques': 'techniques', '/insights/rules': 'rules', '/insights/lessons': 'lessons', '/insights/changelog': 'changelog', '/insights/rita': 'text', '/insights/followup': 'followup' }[req.path];
      return k ? { status: 200, body: { [k]: ALL[k] } } : undefined;
    }
    return mut ? mut(req) : undefined;
  };
  const writes = (o, m) => o.boxCalls.filter((c) => c.method === m);

  test('landing: Therapy, Evals, Rules, More and one WhatsApp pill; Therapy opens the dashboard; a gem from the Gems screen starts a chat in that gem', async () => {
    const o = await open({ convs: seedX(), box: boxFor((req) => (req.path === '/insights' ? answer('ok') : undefined)) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.waitForSelector('.insmenu [data-a="insto:therapy"]');
    assert.equal((await o.page.$$('.ins.empty .gt')).length, 0, 'no tiles');
    assert.deepEqual(await o.page.$$eval('.insmenu [data-a^="insto:"]', (els) => els.map((e) => e.textContent)), ['Therapy', 'Evals', 'Rules']);
    await o.page.click('[data-a="inslinks"]');
    assert.deepEqual(await o.page.$$eval('.insmenu [data-a^="insto:"]', (els) => els.map((e) => e.textContent)), ['Therapy', 'Evals', 'Rules', 'Reflect', 'Learned', 'Techniques']);
    await o.page.click('[data-a="inslinks"]');
    assert.deepEqual(await o.page.$$eval('.chips .chip', (els) => els.map((e) => e.textContent)), ['Check the WhatsApp']);
    await o.page.click('[data-a="insto:therapy"]');
    await o.page.waitForFunction(() => !document.querySelector('.ins.empty'));
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:gems"]');
    await o.page.click('[data-a="insgem:g2"]');
    assert.match(await o.page.textContent('.gems.gsel .gt.on'), /Get my mind off it/);
    await o.page.fill('[data-d="ins_msg"]', 'help');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('.im.a');
    assert.equal(posts(o)[0].body.gem, 'g2');
    assert.equal(posts(o)[0].body.model, 'sonnet');
    await o.context.close();
  });

  test('empty chat: tapping a gem opens a chat with the picked gem (gsel), focuses the composer, and the x clears it', async () => {
    const o = await open({ convs: seedX(), box: boxFor((req) => (req.path === '/insights' ? answer('ok') : undefined)) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:gems"]');
    await o.page.waitForSelector('.gems .gt');
    assert.equal((await o.page.$$('.gems .gt')).length, 3);
    await o.page.click('[data-a="insgem:g2"]');
    await o.page.waitForSelector('.gems.gsel .gt.on');
    assert.equal(await o.page.textContent('.insp .hd h2'), 'Chat', 'the card carries the gem name; the header does not repeat it truncated');
    assert.equal((await o.page.$$('.gems .gt')).length, 1, 'other gem tiles are gone');
    assert.match(await o.page.textContent('.gems.gsel .gt.on'), /Get my mind off it/);
    assert.ok(await o.page.evaluate(() => document.activeElement === document.querySelector('.insbar textarea')), 'composer focused');
    await o.page.click('[data-a="insgemx"]');
    await o.page.waitForFunction(() => !document.querySelector('.gems.gsel'));
    await o.context.close();
  });

  test('gem edit: the new name shows before the box answers, PATCH carries it; hold-drag reorders and PUTs the new order', async () => {
    let release; const gate = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(), box: boxFor(async (req) => { if (req.method === 'PATCH') { await gate; return { status: 200, body: { gem: { ...GEMS[0], name: 'Calm down' } } }; } if (req.method === 'PUT') return { status: 200, body: { gems: [] } }; }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="insto:gems"]');
    await o.page.waitForSelector('.gems.ed .gt');
    await o.page.click('[data-a="gemedit:g1"]');
    await o.page.fill('[data-d="gem_name"]', 'Calm down');
    await o.page.click('[data-a="gemsave"]');
    await o.page.waitForFunction(() => document.querySelector('.gems.ed .gt b').textContent === 'Calm down');
    release();
    // hold the first tile, drag it over the third, release
    const box = async (sel) => (await (await o.page.$(sel)).boundingBox());
    await o.page.waitForTimeout(150); // let the PATCH answer finish its re-render before measuring
    const a = await box('[data-gem="g1"]'), c = await box('[data-gem="g3"]');
    await o.page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 10); await o.page.mouse.down();
    await o.page.waitForTimeout(500);
    await o.page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 6 });
    await o.page.mouse.up();
    await o.page.waitForFunction(() => document.querySelectorAll('.gems.ed .gt').length === 3);
    await o.page.waitForTimeout(200);
    assert.deepEqual(writes(o, 'PUT')[0].body.ids, ['g2', 'g3', 'g1']);
    assert.deepEqual(await o.page.$$eval('.gems.ed .gt', (els) => els.map((e) => e.getAttribute('data-gem'))), ['g2', 'g3', 'g1']);
    assert.equal(writes(o, 'PATCH')[0].body.name, 'Calm down');
    await o.context.close();
  });

  test('a quick tap on a gem tile still starts the chat (no accidental drag)', async () => {
    const o = await open({ convs: seedX(), box: boxFor() });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="insto:gems"]');
    await o.page.click('[data-a="insgem:g3"]');
    assert.match(await o.page.textContent('.gems.gsel .gt.on'), /Money talk/);
    assert.equal(writes(o, 'PUT').length, 0);
    await o.context.close();
  });

  test('learned: Rita read-only, rules per scope, edit and delete show first, changelog revert, lessons', async () => {
    const o = await open({ convs: seedX(), box: boxFor((req) => ({ status: 200, body: { rules: RULES } })) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="inslinks"]'); await o.page.click('[data-a="insto:learned"]');
    await o.page.waitForSelector('.rt');
    assert.equal(await o.page.$('[data-a^="rita"] ~ .rita'), null);
    await o.page.click('[data-a="ritatog"]');
    assert.match(await o.page.textContent('.rita'), /Rita/);
    assert.equal(await o.page.$('.rita [data-a]'), null, 'no edit controls on Rita');
    assert.deepEqual(await o.page.$$eval('.rt', (e) => e.map((x) => x.textContent)), ['Keep answers short.', 'One thing to do, not a list.']);
    await o.page.click('[data-a="ruleedit:r1"]');
    await o.page.fill('[data-d="rule_edit"]', 'Keep answers very short.');
    await o.page.click('[data-a="rulesave:global|r1"]');
    await o.page.waitForFunction(() => document.querySelector('.rt').textContent === 'Keep answers very short.');
    await o.page.click('[data-a="ruledel:gem:g2|r2"]');
    await o.page.waitForFunction(() => document.querySelectorAll('.rt').length === 1);
    await o.page.click('[data-a="logrev:l1"]');
    await o.page.waitForFunction(() => /reverted/.test(document.querySelector('.lg .meta').textContent));
    const w = o.boxCalls.filter((c) => c.method !== 'GET');
    assert.deepEqual(w.map((c) => c.method + ' ' + c.path + c.query), ['PATCH /insights/rules/r1?scope=global', 'DELETE /insights/rules/r2?scope=gem%3Ag2', 'POST /insights/changelog/l1/revert']);
    assert.equal(w[0].body.text, 'Keep answers very short.');
    assert.match(await o.page.textContent('.insp'), /too long/);
    await o.context.close();
  });

  test('techniques: status filter, detail, a trial verdict changes the status before the box answers and POSTs it with the note', async () => {
    let release; const gate = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(), box: boxFor(async (req) => { if (req.path === '/insights/techniques/t1/trial') { await gate; return { status: 200, body: { technique: { ...TECHS[0], status: 'doesnt' } } }; } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="inslinks"]'); await o.page.click('[data-a="insto:techs"]');
    await o.page.waitForSelector('[data-a^="techopen:"]');
    assert.equal((await o.page.$$('[data-a^="techopen:"]')).length, 2);
    // Each filter set is one scrolling line, never wrapped chips (five wrapped lines read as cramped).
    const fh = await o.page.$$eval('.insmenu.techf', (e) => e.map((x) => x.getBoundingClientRect().height));
    assert.equal(fh.length, 2); assert.ok(fh.every((h) => h < 50), 'filter rows wrapped: ' + fh);
    await o.page.click('[data-a="techfs:works"]');
    assert.deepEqual(await o.page.$$eval('[data-a^="techopen:"]', (e) => e.map((x) => x.getAttribute('data-a'))), ['techopen:t2']);
    await o.page.click('[data-a="techfs:"]'); await o.page.click('[data-a="techft:mid-fight"]');
    assert.equal((await o.page.$$('[data-a^="techopen:"]')).length, 1);
    await o.page.click('[data-a="techopen:t1"]');
    await o.page.fill('[data-d="tech_note"]', 'she left the room');
    await o.page.click('[data-a="techtrial:doesnt"]');
    await o.page.waitForFunction(() => /Doesn.t work/.test(document.querySelector('.st').textContent));
    release();
    await o.page.waitForFunction(() => document.querySelectorAll('.insp .row.hist').length >= 2);
    const tr = writes(o, 'POST')[0];
    assert.equal(tr.path, '/insights/techniques/t1/trial');
    assert.deepEqual(tr.body, { verdict: 'doesnt', note: 'she left the room' });
    await o.context.close();
  });

  test('follow-up card for an open experiment: Worked clears it and posts the verdict', async () => {
    const x = seedX(); x.x.followup = { id: 't1', name: 'Time-out with a return time', since: '2026-11-20T10:00:00Z' }; x.x.techniques[0].status = 'trying';
    const o = await open({ convs: x, box: async (req) => { if (req.method === 'GET') return req.path === '/insights/followup' ? { status: 200, body: { followup: { id: 't1', name: 'Time-out with a return time', since: '2026-11-20T10:00:00Z' } } } : boxFor()(req); return { status: 200, body: { technique: { ...TECHS[0], status: 'works' } } }; } });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.waitForSelector('.tfu');
    assert.match(await o.page.textContent('.tfu'), /Trying · since .*Time-out with a return time.*Say when you will be back\./);
    // cycle.base.css has an older `.p2 .fu` row rule that zeroed this card's side padding when it shared the class name.
    assert.equal(await o.page.locator('.tfu').evaluate((e) => getComputedStyle(e).paddingLeft), '14px');
    await o.page.click('[data-a="insfu:works"]');
    await o.page.waitForFunction(() => !document.querySelector('.tfu'));
    assert.deepEqual(writes(o, 'POST')[0].body, { verdict: 'works', note: '' });
    await o.context.close();
  });

  const ITEMS = [{ id: 'a1', label: 'Take a walk', kind: 'advice' }, { id: 'a2', label: 'Say sorry first', kind: 'advice' }, { id: 's-length', label: 'Length', kind: 'style' }, { id: 's-tone', label: 'Tone', kind: 'style' }];
  const fbConv = () => {
    const conv = { id: 'cv1', title: 'hi', created_at: NOW, updated_at: NOW, model: 'opus', messages: [{ role: 'user', text: 'q', at: NOW }, { role: 'assistant', text: 'a long answer', model: 'opus', at: NOW }] };
    const x = seedX(); x.convs = [{ id: 'cv1', title: 'hi', updated_at: NOW, model: 'opus' }]; x.byId = { cv1: conv }; return x;
  };
  const openConv = async (o) => {
    await o.page.click('[data-a="tab:insights"]');
    await o.page.click('[data-a="go:inslist"]'); await o.page.click('[data-a="insopen:cv1"]');
    await o.page.waitForSelector('.im.a');
    await o.page.click('[data-a="insmore:1"]');
  };

  test('feedback sheet: thumb opens it with a spinner at once, items arrive, vote + item note, Send paints the dots, reopen shows them saved', async () => {
    let release; const gate = new Promise((r) => { release = r; });
    const o = await open({ convs: fbConv(), box: boxFor(async (req) => {
      if (req.path === '/insights/feedback/items') { await gate; return { status: 200, body: { items: ITEMS, fbd: null } }; }
      if (req.path === '/insights/feedback') return { status: 200, body: { ok: true, lesson: 'l1', lessons: ['l1'] } };
    }) });
    await openConv(o);
    await o.page.click('[data-a="insfb:1:-"]');
    await o.page.waitForSelector('.bs.fbs .fbl .spin');
    assert.ok(await o.page.$('.bs.fbs .fbseg .dn.on'), 'overall Bad is lit on that frame');
    await o.page.fill('.bs.fbs [data-d="fb_note"]', 'too long overall');
    release();
    await o.page.waitForSelector('.bs.fbs .fbi');
    assert.equal((await o.page.$$('.bs.fbs .fbi')).length, 4);
    assert.equal(await o.page.$('.bs.fbs .fbl'), null, 'spinner gone');
    assert.equal(await o.page.inputValue('.bs.fbs [data-d="fb_note"]'), 'too long overall', 'overall note survived the items arriving');
    await o.page.click('[data-a="fbiv:a1:+"]');
    await o.page.click('[data-a="fbiv:s-length:-"]');
    await o.page.click('[data-a="fbpen:s-length"]');
    await o.page.fill('[data-d="fbi_s-length"]', 'half this');
    const r = await o.page.$eval('[data-a="fbsend"]', (e) => { const b = e.getBoundingClientRect(); return { b: b.bottom, h: innerHeight, ht: b.height }; });
    assert.ok(r.b <= r.h && r.ht >= 44, 'Send pinned on screen ' + JSON.stringify(r));
    await o.page.click('[data-a="fbsend"]');
    await o.page.waitForSelector('.bs.fbs', { state: 'detached' });
    assert.deepEqual(await o.page.$$eval('.fbdots i', (xs) => xs.map((x) => x.className)), ['l', '', 'd n', '']);
    const post = writes(o, 'POST').find((c) => c.path === '/insights/feedback');
    assert.deepEqual(post.body, { conversation_id: 'cv1', index: 1, polarity: '-', note: 'too long overall', items: { a1: { p: '+', note: '' }, 's-length': { p: '-', note: 'half this' } } });
    await o.page.click('.fbdots');
    await o.page.waitForSelector('.bs.fbs .fbi');
    assert.equal(writes(o, 'POST').filter((c) => c.path === '/insights/feedback/items').length, 1, 'items come from the cache on reopen');
    assert.ok(await o.page.$('.bs.fbs .fbseg .dn.on'));
    assert.equal(await o.page.inputValue('.bs.fbs [data-d="fb_note"]'), 'too long overall');
    assert.ok(await o.page.$('.bs.fbs .fbi .fbseg .u.on'), 'item up kept');
    assert.match(await o.page.textContent('.bs.fbs .fbq'), /half this/);
    assert.match(await o.page.textContent('.bs.fbs .acts'), /Clear[\s\S]*Update/);
    await o.page.click('[data-a="fbclear"]');
    await o.page.waitForSelector('.fbdots', { state: 'detached' });
    const last = writes(o, 'POST').filter((c) => c.path === '/insights/feedback').pop();
    assert.deepEqual(last.body, { conversation_id: 'cv1', index: 1, polarity: null, items: {} });
    await o.context.close();
  });

  test('feedback sheet: a failed items load shows Retry; a failed send shows the retry bar and the dots stay', async () => {
    let itemsOk = false, sendOk = false;
    const o = await open({ convs: fbConv(), box: boxFor((req) => {
      if (req.path === '/insights/feedback/items') return itemsOk ? { status: 200, body: { items: ITEMS, fbd: null } } : { status: 500, body: { error: 'boom' } };
      if (req.path === '/insights/feedback') return sendOk ? { status: 200, body: { ok: true } } : { status: 500, body: { error: 'boom' } };
    }) });
    await openConv(o);
    await o.page.click('[data-a="insfb:1:+"]');
    await o.page.waitForSelector('.bs.fbs .fbl.err');
    itemsOk = true;
    await o.page.click('[data-a="fbretry"]');
    await o.page.waitForSelector('.bs.fbs .fbi');
    await o.page.click('[data-a="fbiv:a2:-"]');
    await o.page.click('[data-a="fbsend"]');
    await o.page.waitForSelector('.im.err');
    assert.equal((await o.page.$$('.fbdots i')).length, 4, 'dots painted before the server answered');
    sendOk = true;
    await o.page.click('.im.err');
    await o.page.waitForSelector('.im.err', { state: 'detached' });
    await o.context.close();
  });

  test('Read texts: idle tap toggles it on and the next send carries texts:true once; while an answer runs a tap calls /insights/texts with a spinner until it answers', async () => {
    let release; const held = new Promise((r) => { release = r; });
    const o = await open({ live: true, convs: seedX(), box: async (req) => (req.path === '/insights/texts' ? held.then(() => ({ status: 200, body: { ok: true } })) : req.method === 'GET' ? undefined : { status: 200, body: { ok: true } }) });
    await o.page.click('[data-a="tab:insights"]');
    await o.page.waitForSelector('[data-a="instexts"]');
    assert.equal(await o.page.getAttribute('[data-a="instexts"]', 'aria-label'), 'Read texts');
    await o.page.click('[data-a="instexts"]');
    assert.ok(await o.page.evaluate(() => document.querySelector('[data-a="instexts"]').classList.contains('on')), 'on, same frame');
    await o.page.fill('[data-d="ins_msg"]', 'what did she say');
    await o.page.click('[data-a="inssend"]');
    await o.page.waitForSelector('[data-a="insstop"]');
    assert.equal((await o.page.evaluate(() => window.__posts))[0].texts, true);
    assert.ok(!(await o.page.evaluate(() => document.querySelector('[data-a="instexts"]').classList.contains('on'))), 'spent by that send');
    await o.page.click('[data-a="instexts"]'); // mid-answer
    await o.page.waitForSelector('[data-a="instexts"].busy .spin');
    assert.equal(o.boxCalls.filter((c) => c.path === '/insights/texts').length, 1);
    assert.equal(o.boxCalls.find((c) => c.path === '/insights/texts').body.conversation_id, await o.page.evaluate(() => window.__posts[0].conversation_id));
    release();
    await o.page.waitForSelector('[data-a="instexts"]:not(.busy)');
    await o.context.close();
  });
});
