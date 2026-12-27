// Therapy brief on the real page (WebKit): ticking persists across reload and shows before the box answers, edit/delete/add, and the phone (B) vs wide (G) layout.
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

// The band is .hd::before (no rect of its own), so read its box from computed left/width relative to the header, then keep only
// what shows (#app clips it). Oliver's Mac showed the band running past the card on both sides and clipping REGENERATE.
async function bandGeo(page) {
  return page.evaluate(() => {
    const hd = document.querySelector('.thb main > .hd'), cs = getComputedStyle(hd, '::before'), h = hd.getBoundingClientRect();
    const app = document.querySelector('#app').getBoundingClientRect(), col = document.querySelector('.thb .thblk.cur').getBoundingClientRect();
    const pl = h.left + parseFloat(cs.left), pr = pl + parseFloat(cs.width), g = document.querySelector('.thgen').getBoundingClientRect();
    return { bandL: Math.max(pl, app.left), bandR: Math.min(pr, app.right), appL: app.left, appR: app.right, colT: col.top, colL: col.left, colR: col.right, vw: innerWidth,
      g: { l: g.left, r: g.right, t: g.top, b: g.bottom }, hdTop: h.top + parseFloat(cs.top), hdH: parseFloat(cs.height), thd: cs.clipPath, tf: cs.transform };
  });
}

// Perpendicular clearance (css px) between the progress label's nearest corner and the rotated band's slanted bottom edge, for the longest count.
async function labelClearance(page, text, sel = '.thpl', corners = 'bottom') {
  return page.evaluate(([t, sel, corners]) => {
    const l = document.querySelector(sel); if (t) l.textContent = t;
    const hd = document.querySelector('.thb main > .hd'), cs = getComputedStyle(hd, '::before'), h = hd.getBoundingClientRect();
    const w = parseFloat(cs.width), bh = parseFloat(cs.height), cx = h.left + parseFloat(cs.left) + w / 2, cy = h.top + parseFloat(cs.top) + bh / 2, a = 5 * Math.PI / 180;
    const r = l.getBoundingClientRect();
    // rotate(-5deg) about the box centre: undo it (rotate +5deg) to get box-local y, then the distance to the bottom edge is bh/2 - y.
    // 'below' = a label under the band: its top corners must be this far BELOW the edge (negative of the above).
    return corners === 'bottom' ? Math.min(...[[r.left, r.bottom], [r.right, r.bottom]].map(([x, y]) => bh / 2 - ((x - cx) * Math.sin(a) + (y - cy) * Math.cos(a))))
      : Math.min(...[[r.left, r.top], [r.right, r.top]].map(([x, y]) => ((x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)) - bh / 2));
  }, [text, sel, corners]);
}

// Notes use the app's standard note box (.ta around a textarea, Save only once there is text), not a raw textarea.
async function noteBox(page) {
  return page.evaluate(() => {
    const sec = [...document.querySelectorAll('.thb .thblk.cur .thsec')].pop(), ta = sec.querySelector('.ta'), sv = sec.querySelector('[data-a^="thnote:"]');
    return { hasTa: !!ta, taW: ta && ta.getBoundingClientRect().width, secW: sec.getBoundingClientRect().width, tag: ta && ta.querySelector('textarea') ? 'textarea' : null, gap: ta ? ta.getBoundingClientRect().top - sec.querySelector('.lab').getBoundingClientRect().bottom : null, saveHidden: sv ? getComputedStyle(sv).display === 'none' : null };
  });
}

describe('therapy brief (webkit)', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // box(req) -> {status, body}; held answers: return a promise to keep the request open. Every box call lands in `boxCalls`.
  async function open({ uid = OLIVER, box, convs, live, stubNative } = {}) {
    const boxCalls = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.clock.setFixedTime(new Date(NOW));
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [] };
      if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k])); }
    }, { sd: seed(uid, convs) });
    // stubNative (shots only): a bridge that serves the store from localStorage and answers everything else with null, so St.hasNative is true and the mic renders.
    if (stubNative) await context.addInitScript(() => {
      const P = 'cycle:';
      window.webkit = { messageHandlers: { cycle: { postMessage({ id, cmd, args }) {
        let r = null;
        if (cmd === 'store.get') r = localStorage.getItem(P + args.key);
        else if (cmd === 'store.set') { if (args.value === null) localStorage.removeItem(P + args.key); else localStorage.setItem(P + args.key, args.value); }
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.startsWith(P + args.prefix)).map((k) => k.slice(P.length));
        setTimeout(() => window.__cycleReply(id, r), 0);
      } } } };
    });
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

  const item = (id, section, title, o = {}) => ({ id, key: id, section, title, quote: '', at: '2026-11-29T07:39:00.000Z', chips: [], href: null, done: false, manual: false, deleted: false, history: [], ...o });
  const brief = () => ({
    id: '2026-11-30', session: { start: '2026-11-30T17:00:00.000Z', end: '2026-11-30T18:00:00.000Z' }, prev_session: '2026-11-25T17:00:00.000Z', generated_at: '2026-11-30T16:00:00.000Z', created_at: '2026-11-30T16:00:00.000Z', notes: [],
    last_link: { date: '2026-11-17', label: 'Boundaries with Rita', href: 'obsidian://open?vault=obsidian-vault&file=x' },
    items: [
      item('a1', 'raise', 'Integrating therapy', { quote: 'Something I want to talk about with the therapist is how it fits.', chips: [{ kind: 'tg', label: 'Therapy Integration Priorities · 29 Nov 8:16pm', href: '#/insights?i=32c84dc4' }] }),
      item('a2', 'raise', 'Papers I sent', { chips: [{ kind: 'im', label: 'PMC3509999', href: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3509999/' }] }),
      item('s1', 'since', 'Woke her up', { chips: [{ kind: 'fd', label: 'Fight detail', href: '#/fightdetail?f=5379' }] }),
      item('l1', 'last', 'Set a boundary on money'),
    ],
  });
  const older = () => ({ ...brief(), id: '2026-11-25', session: { start: '2026-11-25T17:00:00.000Z', end: '2026-11-25T18:00:00.000Z' }, items: [item('o1', 'raise', 'Old topic', { done: true })], notes: [] });
  const seedX = (therapy) => ({ convs: [], byId: {}, x: { gems: [], techniques: [], rules: {}, changelog: [], lessons: [], text: 'Rita', followup: null, views: [], therapy } });
  // The fake box keeps the briefs and applies the ops the page sends, so a reload reads what was persisted. hold: a promise that delays every PATCH answer.
  const boxFor = (state) => async (req) => {
    if (req.method === 'GET' && req.path === '/insights/therapy') return { status: 200, body: { therapy: state.briefs } };
    if (req.method === 'GET') { const k = { '/insights/views': 'views', '/insights/gems': 'gems', '/insights/techniques': 'techniques', '/insights/lessons': 'lessons', '/insights/changelog': 'changelog', '/insights/followup': 'followup' }[req.path]; return k ? { status: 200, body: { [k]: k === 'followup' ? null : [] } } : undefined; }
    const m = req.path.match(/^\/insights\/therapy\/(.+)$/);
    if (req.method === 'PATCH' && m) {
      if (state.hold) await state.hold;
      if (state.fail) return { status: 502, body: { error: 'down' } };
      const b = state.briefs.find((x) => x.id === m[1]), op = req.body, it = b.items.find((i) => i.id === op.item);
      if (op.op === 'tick') it.done = op.done;
      if (op.op === 'edit') { it.history.push({ at: '2026-11-30T16:31:00.000Z', kind: 'edit', from: { title: it.title, quote: it.quote } }); it.title = op.title; it.quote = op.quote; }
      if (op.op === 'delete') it.deleted = true;
      if (op.op === 'move') { const same = b.items.filter((i) => i.section === it.section && !i.deleted), to = same[same.indexOf(it) + op.dir]; if (to) { const x = b.items.indexOf(it), y = b.items.indexOf(to); [b.items[x], b.items[y]] = [to, it]; } }
      if (op.op === 'add') b.items.push(item(op.id, op.section, op.title, { manual: true }));
      if (op.op === 'comment') it.comments = [...(it.comments || []), { id: op.id, text: op.text, at: '2026-11-30T16:31:00.000Z' }];
      if (op.op === 'delcomment') it.comments = it.comments.filter((c) => c.id !== op.id);
      return { status: 200, body: { brief: b } };
    }
  };
  const openTherapy = async (o) => { await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="insto:therapy"]'); await o.page.waitForSelector('.thblk.cur .throw'); };
  const vis = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; }, sel);

  test('tick shows before the box answers, PATCHes the op, and is still ticked after a reload; a failure shows Retry', async () => {
    const state = { briefs: [brief(), older()] }; let release; state.hold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    assert.equal((await o.page.textContent('.thpl')).trim(), '0 of 2 discussed');
    await o.page.click('.throw[data-it="a1"] .thtk');
    assert.equal(await o.page.locator('.throw[data-it="a1"]').count(), 0, 'gone on the tap, while the box request is still held');
    assert.equal((await o.page.textContent('.thpl')).trim(), '1 of 2 discussed');
    release();
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body), [{ op: 'tick', item: 'a1', done: true }]);
    await o.page.reload(); await o.page.click('[data-a="thshow:2026-11-30|raise"]'); await o.page.waitForSelector('.throw[data-it="a1"].thdn');
    assert.equal((await o.page.textContent('.thpl')).trim(), '1 of 2 discussed');
    state.hold = null; state.fail = true;
    await o.page.click('.throw[data-it="a2"] .thtk');
    await o.page.waitForSelector('.im.err [class="txtbtn"]');
    assert.ok(await o.page.$('.throw[data-it="a2"].thdn'), 'the change stays while Retry shows');
    await o.context.close();
  });

  test('edit keeps the original, delete removes the row, add creates a manual item; each PATCHes and survives a reload', async () => {
    const state = { briefs: [brief()] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    await o.page.click('.throw[data-it="a1"] .thti');
    await o.page.click('[data-a="thedit:2026-11-30|a1"]');
    await o.page.fill('[data-d="th_title"]', 'My wording');
    await o.page.click('[data-a="thsave:2026-11-30|a1"]');
    await o.page.waitForFunction(() => document.querySelector('.throw[data-it="a1"] b').textContent === 'My wording');
    assert.match(await o.page.textContent('.throw[data-it="a1"] .thwas'), /Was: Integrating therapy/);
    await o.page.click('.throw[data-it="s1"] .thti'); await o.page.click('[data-a="thdel:2026-11-30|s1"]');
    await o.page.waitForFunction(() => !document.querySelector('.throw[data-it="s1"]'));
    await o.page.fill('[data-d="th_add_last"]', 'Ask about sleep'); await o.page.click('[data-a^="thadd:2026-11-30|last"]');
    await o.page.waitForFunction(() => [...document.querySelectorAll('.throw b')].some((b) => b.textContent === 'Ask about sleep'));
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body.op), ['edit', 'delete', 'add']);
    await o.page.reload(); await o.page.waitForSelector('.throw[data-it="a1"]');
    assert.equal(await o.page.textContent('.throw[data-it="a1"] b'), 'My wording');
    assert.equal(await o.page.$('.throw[data-it="s1"]'), null);
    assert.ok(await o.page.evaluate(() => [...document.querySelectorAll('.throw b')].some((b) => b.textContent === 'Ask about sleep')));
    await o.context.close();
  });

  test('a ticked AND expanded row keeps its row layout at 900px: body under the header inside the row, title not an outlined uppercase pill (the app-wide .p2 .done class once leaked in)', async () => {
    const b = brief(); b.items[0].done = true; b.items[0].quote = 'Esme plans things with her friend without telling me first and I find out later.';
    const state = { briefs: [b, older()] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await o.page.setViewportSize({ width: 900, height: 1150 });
    await openTherapy(o);
    await o.page.click('[data-a="thshow:2026-11-30|raise"]');
    await o.page.click('.throw[data-it="a1"] .thti');
    await o.page.waitForSelector('.throw[data-it="a1"] .thbd');
    if (process.env.SHOT) await o.page.locator('.throw[data-it="a1"]').screenshot({ path: process.env.SHOT });
    const g = await o.page.evaluate(() => {
      const r = (q) => document.querySelector('.throw[data-it="a1"] ' + q).getBoundingClientRect(), row = document.querySelector('.throw[data-it="a1"]').getBoundingClientRect(), hd = r('.thhd'), bd = r('.thbd'), ti = r('.thti'), cs = getComputedStyle(document.querySelector('.throw[data-it="a1"] .thti b')), rs = getComputedStyle(document.querySelector('.throw[data-it="a1"]'));
      return { hdB: hd.bottom, bdT: bd.top, bdB: bd.bottom, bdL: bd.left, bdR: bd.right, rowT: row.top, rowB: row.bottom, rowL: row.left, rowR: row.right, tiW: ti.width, rowW: row.width, tt: cs.textTransform, radius: rs.borderTopLeftRadius, borderW: rs.borderTopWidth, disp: rs.display };
    });
    assert.ok(g.bdT >= g.hdB - 1 && g.bdB <= g.rowB + 1 && g.bdL >= g.rowL && g.bdR <= g.rowR + 1, 'body sits below the header, inside the row: ' + JSON.stringify(g));
    assert.ok(g.tiW > g.rowW / 2, 'title column is not squeezed: ' + JSON.stringify(g));
    assert.ok(g.tt === 'none' && g.radius === '0px' && g.disp === 'block', 'row is a plain list row, not the outlined pill: ' + JSON.stringify(g));
    await o.context.close();
  });

  test('layout: 390px is the phone view (newest brief is the page, date in the band); 1280px is the wide view (date only in the block header, a summary row per date, centred column)', async () => {
    const state = { briefs: [brief(), older()] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    assert.equal(await vis(o.page, '.thdate'), true, 'phone shows the date in the band');
    assert.equal(await vis(o.page, '.thblk.cur .thsum'), false);
    assert.equal(await vis(o.page, '.thblk:not(.cur) .thsum'), true, 'older brief is a collapsed row');
    const label = await o.page.evaluate(() => { const l = document.querySelector('.thpl').getBoundingClientRect(); return { r: l.right, w: innerWidth, fits: document.querySelector('.thpl').scrollWidth <= document.querySelector('.thpl').clientWidth }; });
    assert.ok(label.r <= label.w - 16 && label.fits, 'progress label is not clipped: ' + JSON.stringify(label));
    const g390 = await bandGeo(o.page);
    assert.ok(Math.abs(g390.bandL - g390.appL) <= 1 && Math.abs(g390.bandR - g390.appR) <= 1, 'phone band is full width of the screen: ' + JSON.stringify(g390));
    assert.ok(g390.g.l >= g390.bandL && g390.g.r <= g390.bandR && g390.g.r <= g390.vw, 'phone REGENERATE inside band and viewport: ' + JSON.stringify(g390));
    const clr = await labelClearance(o.page, '10 of 12 discussed');
    assert.ok(clr >= 8, 'phone progress label (longest count) is >= 8px above the band bottom edge, got ' + clr);
    const lg = await o.page.evaluate(() => { const lab = document.querySelector('.thb .thsec .lab'), rg = document.createRange(); rg.selectNodeContents(lab); return lab.getBoundingClientRect().bottom - parseFloat(getComputedStyle(lab).borderBottomWidth) - rg.getBoundingClientRect().bottom; });
    assert.ok(lg >= 7, 'phone section heading text (text box; ink is ~3.7px further) >= 10px ink above its divider, got ' + lg);
    const nb = await noteBox(o.page);
    assert.ok(nb.hasTa && nb.tag === 'textarea' && Math.abs(nb.taW - nb.secW) <= 1 && nb.saveHidden === true && nb.gap >= 10, 'phone: note box is a full-width .ta and Save is hidden while empty: ' + JSON.stringify(nb));
    const below = await labelClearance(o.page, '', '.thb .thsec .lab', 'top');
    assert.ok(below >= 8, 'phone first section heading is >= 8px below the band edge, got ' + below);
    await o.page.setViewportSize({ width: 1280, height: 900 });
    await o.page.waitForFunction(() => document.querySelector('.thb .thdate') && getComputedStyle(document.querySelector('.thb .thdate')).display === 'none');
    assert.equal(await o.page.$('.thcrumb'), null, 'no breadcrumb');
    assert.equal(await vis(o.page, '.thblk.cur .thsum'), true);
    const w = await o.page.evaluate(() => ({ app: document.querySelector('#app').getBoundingClientRect().width, main: document.querySelector('.thb main').getBoundingClientRect().width }));
    assert.ok(w.app > 800 && w.main <= 820 && w.main > 700, JSON.stringify(w));
    for (const vw of [1280, 1100]) {
      await o.page.setViewportSize({ width: vw, height: 900 });
      await o.page.waitForTimeout(100);
    const nb = await noteBox(o.page);
    assert.ok(nb.hasTa && nb.tag === 'textarea' && Math.abs(nb.taW - nb.secW) <= 1 && nb.saveHidden === true, vw + ': note box is a full-width .ta and Save is hidden while empty: ' + JSON.stringify(nb));
      const x = await o.page.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), sec = r('.thb .thsec'), tb = r('.tabbar'), lab = document.querySelector('.thb .thsec .lab'), ls = getComputedStyle(lab);
        const hd = document.querySelector('.thb main > .hd'), cs = getComputedStyle(hd, '::before'), h = hd.getBoundingClientRect(), card = r('.thblk.cur');
        return { secL: sec.left, secR: sec.right, titleL: r('.thb h2').left, genR: r('.thgen').right, tbL: tb.left, tbR: tb.right, cardL: card.left, cardR: card.right, notch: card.top - (h.top + parseFloat(cs.top) + parseFloat(cs.height)), labBorder: parseFloat(ls.borderBottomWidth), labGap: (() => { const rg = document.createRange(); rg.selectNodeContents(lab); return lab.getBoundingClientRect().bottom - parseFloat(ls.borderBottomWidth) - rg.getBoundingClientRect().bottom; })() }; });
      assert.ok(Math.abs(x.titleL - x.secL) <= 1 && Math.abs(x.genR - x.secR) <= 1, vw + ': title and REGENERATE share the card content edges: ' + JSON.stringify(x));
      assert.ok(Math.abs(x.tbL - x.cardL) <= 1 && Math.abs(x.tbR - x.cardR) <= 1, vw + ': tab bar spans the card column: ' + JSON.stringify(x));
      assert.ok(x.notch >= 8 && x.notch <= 12, vw + ': 8-12px gap between the band low point and the card: ' + JSON.stringify(x));
      assert.ok(x.labGap >= 7, vw + ': section heading text box (ink ~3.7px further) >= 10px ink above its divider, got ' + x.labGap);
      assert.ok(x.labBorder >= 1, vw + ': section heading carries its own divider (empty sections too): ' + JSON.stringify(x));
    }
    for (const vw of [1280, 1100]) {
      await o.page.setViewportSize({ width: vw, height: 900 });
      await o.page.waitForTimeout(100);
      const g = await bandGeo(o.page);
      assert.ok(Math.abs(g.bandL - g.colL) <= 1 && Math.abs(g.bandR - g.colR) <= 1, vw + ': band edges match the content column: ' + JSON.stringify(g));
      const rise = Math.min(68, (vw - 44) * 0.0875); // the wedge's right edge ends this far above the box bottom
      assert.ok(g.g.b + 8 <= g.hdTop + g.hdH - rise && g.hdTop + g.hdH <= g.colT + 1, vw + ': REGENERATE >= 8px above the wedge low right end and band not over the card: ' + JSON.stringify(g));
      assert.ok(g.g.l >= g.bandL && g.g.r <= g.bandR && g.g.r <= g.vw, vw + ': REGENERATE inside band and viewport: ' + JSON.stringify(g));
    }
    await o.page.setViewportSize({ width: 1280, height: 900 });
    if (process.env.SHOT) { await o.page.screenshot({ path: process.env.SHOT + '-1280.png' }); await o.page.setViewportSize({ width: 390, height: 844 }); await o.page.screenshot({ path: process.env.SHOT + '-390.png' }); await o.page.setViewportSize({ width: 1280, height: 900 }); }
    await o.page.fill('.thb .thblk.cur .thsec:last-child .ta textarea', 'x');
    await o.page.dispatchEvent('.thb .thblk.cur .thsec:last-child .ta textarea', 'input');
    assert.equal((await noteBox(o.page)).saveHidden, false, 'Save appears once the note has text');
    await o.page.click('[data-a="thblk:2026-11-25"]');
    await o.page.waitForSelector('.thblk[data-brief="2026-11-25"] .thshow');
    await o.context.close();
  });
  // ---- vent replies and the chat's "Reply to N vents" card ----
  const withVents = (...vs) => { const b = brief(); b.items.push(...vs); return b; };
  const vent = (id, title, o = {}) => item(id, 'vent', title, { quote: 'Placeholder complaint text.', at: '2026-11-28T15:00:00.000Z', ...o });

  test('Vents start closed; the heading opens and closes them; a vent ticks like a topic without moving the To raise progress', async () => {
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one'), vent('v2', 'Placeholder vent two'))] }; let release; state.hold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    const head = o.page.locator('[data-a="thvents:2026-11-30"]'), rows = () => o.page.locator('.throw[data-it^="v"]').count();
    assert.equal(await rows(), 0); assert.equal((await head.textContent()).trim(), 'Vents \u00b7 2'); assert.equal(await head.getAttribute('aria-expanded'), 'false');
    assert.ok((await head.boundingBox()).height >= 44);
    await head.click(); assert.equal(await rows(), 2);
    const prog = await o.page.textContent('.thpl');
    await o.page.click('.throw[data-it="v1"] .thtk');
    assert.equal(await rows(), 1, 'gone before the box answers'); assert.equal((await head.textContent()).trim(), 'Vents \u00b7 1');
    assert.equal(await o.page.textContent('.thpl'), prog);
    release();
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body), [{ op: 'tick', item: 'v1', done: true }]);
    await head.click(); assert.equal(await rows(), 0);
    await head.click(); await o.page.click('[data-a="thshow:2026-11-30|vent"]');
    assert.equal(await o.page.locator('.throw[data-it="v1"] .thtk.on').count(), 1, 'still ticked after closing and reopening');
    await o.context.close();
  });

  test('a ticked topic disappears with an Undo toast that brings it back; Show N discussed reveals and hides it; leaving the screen drops the toast', async () => {
    const state = { briefs: [brief()] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    const row = (id) => o.page.locator('.throw[data-it="' + id + '"]').count(), show = o.page.locator('[data-a="thshow:2026-11-30|raise"]');
    assert.equal(await show.count(), 0, 'no toggle while nothing is ticked');
    await o.page.click('.throw[data-it="a1"] .thtk');
    assert.equal(await row('a1'), 0); assert.equal((await show.textContent()).trim(), 'Show 1 discussed');
    await o.page.click('.ign-toast b');
    assert.equal(await row('a1'), 1); assert.equal(await o.page.locator('.ign-toast').count(), 0); assert.equal(await show.count(), 0);
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body.done), [true, false]);
    await o.page.click('.throw[data-it="a1"] .thtk');
    await show.click(); assert.equal(await o.page.locator('.throw[data-it="a1"].thdn').count(), 1); assert.equal((await show.textContent()).trim(), 'Hide discussed');
    await show.click(); assert.equal(await row('a1'), 0);
    await o.page.click('[data-a="back"]'); await o.page.waitForFunction(() => !document.querySelector('.thb') && !document.querySelector('.ign-toast'));
    await o.context.close();
  });

  test('Up moves a topic past a hidden discussed one, so the tap visibly reorders the list', async () => {
    const b = brief(); b.items = [item('m1', 'raise', 'One'), item('m2', 'raise', 'Two', { done: true }), item('m3', 'raise', 'Three')];
    const o = await open({ convs: seedX(undefined), box: boxFor({ briefs: [b] }) });
    await openTherapy(o);
    await o.page.click('.throw[data-it="m3"] .thti'); await o.page.click('[data-a="thmove:2026-11-30|m3|-1"]');
    assert.deepEqual(await o.page.$$eval('.throw', (e) => e.map((x) => x.dataset.it)), ['m3', 'm1']);
    await o.context.close();
  });

  test('vent reply: Save appears while typing, the comment shows at once with the PATCH held, sends the comment op, Delete removes it; non-vent rows have no reply box', async () => {
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one'))] }; let release; state.hold = new Promise((r) => { release = r; });
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    await o.page.click('.throw[data-it="a1"] .thti');
    assert.equal(await o.page.locator('.throw[data-it="a1"] [data-d^="th_cm_"]').count(), 0, 'only vents take replies');
    await o.page.click('[data-a="thvents:2026-11-30"]');
    await o.page.click('.throw[data-it="v1"] .thti');
    assert.equal(await vis(o.page, '[data-a="thcm:2026-11-30|v1"]'), false, 'Save hidden while the reply box is empty');
    await o.page.fill('[data-d="th_cm_v1"]', 'Placeholder reply');
    await o.page.dispatchEvent('[data-d="th_cm_v1"]', 'input');
    assert.equal(await vis(o.page, '[data-a="thcm:2026-11-30|v1"]'), true, 'Save appears without a re-render');
    await o.page.click('[data-a="thcm:2026-11-30|v1"]');
    await o.page.waitForSelector('.throw[data-it="v1"] .thcm');
    assert.match(await o.page.textContent('.throw[data-it="v1"] .thcm'), /Placeholder reply/);
    assert.match(await o.page.textContent('.throw[data-it="v1"] .thti small'), /^Sat 28 Nov \u00b7 1 reply$/, 'collapsed date line counts the reply');
    release();
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    const sent = o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body);
    assert.equal(sent.length, 1); assert.deepEqual({ ...sent[0], id: 'x' }, { op: 'comment', item: 'v1', id: 'x', text: 'Placeholder reply' });
    await o.page.click('.throw[data-it="v1"] [data-a^="thcmdel:"]');
    await o.page.waitForFunction(() => !document.querySelector('.throw[data-it="v1"] .thcm'));
    await o.page.waitForFunction(() => !document.querySelector('.im.err'));
    assert.deepEqual(o.boxCalls.filter((c) => c.method === 'PATCH').map((c) => c.body.op), ['comment', 'delcomment']);
    assert.match(await o.page.textContent('.throw[data-it="v1"] .thti small'), /^Sat 28 Nov$/);
    await o.context.close();
  });

  test('a reply saved while the box is down stays on screen with Retry', async () => {
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one'))], fail: true };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    await o.page.click('[data-a="thvents:2026-11-30"]');
    await o.page.click('.throw[data-it="v1"] .thti');
    await o.page.fill('[data-d="th_cm_v1"]', 'Offline reply'); await o.page.dispatchEvent('[data-d="th_cm_v1"]', 'input');
    await o.page.click('[data-a="thcm:2026-11-30|v1"]');
    await o.page.waitForSelector('.im.err [class="txtbtn"]');
    assert.match(await o.page.textContent('.throw[data-it="v1"] .thcm'), /Offline reply/);
    await o.context.close();
  });

  test('chat card "Reply to 2 vents" renders from the cached chat; tapping opens Therapy on that brief with the first unanswered vent open, Back returns to the chat', async () => {
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one'), vent('v2', 'Placeholder vent two', { at: '2026-11-29T15:00:00.000Z' }))] };
    const conv = { id: 'c1', title: 'T', created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T10:00:00Z', model: 'opus', messages: [{ role: 'user', text: 'Placeholder question' }, { role: 'assistant', text: 'Placeholder answer.', mode: 'normal', ventNudge: { brief: '2026-11-30', n: 2 } }] };
    const x = seedX(undefined).x;
    const o = await open({ convs: { convs: [{ id: 'c1', title: 'T', updated_at: conv.updated_at }], byId: { c1: conv }, x }, box: boxFor(state) });
    await o.page.click('[data-a="tab:insights"]'); await o.page.click('[data-a="go:inslist"]'); await o.page.click('[data-a="insopen:c1"]');
    await o.page.waitForSelector('.inslog[data-a="insvent:2026-11-30"]');
    assert.equal((await o.page.textContent('.inslog[data-a="insvent:2026-11-30"]')).trim(), 'Reply to 2 vents');
    if (process.env.SHOTDIR) { for (const w of [390, 1440]) { await o.page.setViewportSize({ width: w, height: 900 }); await o.page.screenshot({ path: process.env.SHOTDIR + '/chat-card-' + w + '.png' }); } await o.page.setViewportSize({ width: 390, height: 844 }); }
    await o.page.click('.inslog[data-a="insvent:2026-11-30"]');
    await o.page.waitForSelector('.throw[data-it="v1"].open');
    assert.equal(await o.page.locator('.throw[data-it="v2"].open').count(), 0, 'only the first unanswered vent opens');
    assert.ok(await o.page.$('.thblk[data-brief="2026-11-30"].open'));
    await o.page.click('[data-a="back"]');
    await o.page.waitForSelector('.inslog[data-a="insvent:2026-11-30"]');
    await o.context.close();
  });

  test('an unsent reply survives a reload: the same vent is open with the text still in the field', async () => {
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one'), vent('v2', 'Placeholder vent two'))] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state) });
    await openTherapy(o);
    await o.page.click('[data-a="thvents:2026-11-30"]');
    await o.page.click('.throw[data-it="v2"] .thti');
    await o.page.fill('[data-d="th_cm_v2"]', 'Half-written reply'); await o.page.dispatchEvent('[data-d="th_cm_v2"]', 'input');
    await o.page.reload(); await o.page.waitForSelector('.throw[data-it="v2"].open');
    assert.equal(await o.page.inputValue('[data-d="th_cm_v2"]'), 'Half-written reply');
    assert.equal(await o.page.locator('.throw[data-it="v1"].open').count(), 0);
    assert.equal(await vis(o.page, '[data-a="thcm:2026-11-30|v2"]'), true, 'Save is shown for the restored text');
    await o.page.click('[data-a="thcm:2026-11-30|v2"]');
    await o.page.waitForSelector('.throw[data-it="v2"] .thcm');
    await o.page.reload(); await o.page.waitForSelector('[data-a="thvents:2026-11-30"]');
    if (!await o.page.locator('.throw[data-it="v2"]').count()) await o.page.click('[data-a="thvents:2026-11-30"]');
    await o.page.waitForSelector('.throw[data-it="v2"]');
    assert.equal(await o.page.locator('[data-d="th_cm_v2"]').count() ? await o.page.inputValue('[data-d="th_cm_v2"]') : '', '', 'a saved reply leaves no draft behind');
    await o.context.close();
  });

  test('screenshots: vent open with a chips row, two replies (one long), a typed draft and the mic', { skip: !process.env.SHOTDIR }, async () => {
    const long = 'Placeholder reply that runs long enough to wrap onto three or more lines on a phone so the wrapped layout is visible here, with nothing real in it, only neutral filler words to fill the space.';
    const state = { briefs: [withVents(vent('v1', 'Placeholder vent one', { chips: [{ kind: 'tg', label: 'Placeholder chat \u00b7 28 Nov 10:00am', href: '#/insights?i=c1' }], comments: [{ id: 'cm-0001-a', text: 'Short placeholder reply.', at: '2026-11-30T15:00:00.000Z' }, { id: 'cm-0002-a', text: long, at: '2026-11-30T16:00:00.000Z' }] }))] };
    const o = await open({ convs: seedX(undefined), box: boxFor(state), stubNative: true });
    await openTherapy(o);
    await o.page.click('[data-a="thvents:2026-11-30"]');
    await o.page.click('.throw[data-it="v1"] .thti');
    await o.page.fill('[data-d="th_cm_v1"]', 'Placeholder draft reply'); await o.page.dispatchEvent('[data-d="th_cm_v1"]', 'input');
    for (const w of [390, 1440]) { await o.page.setViewportSize({ width: w, height: 900 }); await o.page.waitForTimeout(150); await o.page.locator('.throw[data-it="v1"]').scrollIntoViewIfNeeded(); await o.page.screenshot({ path: process.env.SHOTDIR + '/vent-reply-' + w + '.png' }); }
    await o.context.close();
  });
});
