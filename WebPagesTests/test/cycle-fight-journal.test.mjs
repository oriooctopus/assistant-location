// Oliver's own journal entries on the fight page ("Journal / Just me", above the Summary). Privacy is the point: with the box answering
// 200 the entries show and are cached for offline; with 404 (Esme, or Funnel) nothing renders at all; and the text never reaches Supabase,
// a shared row, the outbox, the backup, or any request at all: it only ever arrives, in the GET /fight-journal response.
// Runs in WebKit only (set GL_WEBKIT_PW/GL_WEBKIT_EXEC, e.g. via ~/.claude/bin/cycle-webkit.sh); skipped without it.
// SHOTS=<dir> also writes screenshots of the section at 390 and 1440.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const srv = http.createServer((req, res) => {
  const f = path.join(WEB, new URL(req.url, 'http://x').pathname);
  fs.readFile(f, (e, b) => { if (e) { res.statusCode = 404; res.end(); } else { res.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream'); res.end(b); } });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.unref();
const URL_ = 'http://127.0.0.1:' + srv.address().port + '/index.html';
// The #fx effects canvas keeps headless WebKit's main thread busy forever; every WebKit cycle test hides it.
const CSS = fs.readFileSync(path.join(WEB, 'cycle.css'), 'utf8') + '\n#fx{display:none}';
const engines = {};
if (process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC) {
  const pw = await import(process.env.GL_WEBKIT_PW);
  engines.webkit = { launch: (o) => pw.webkit.launch({ ...o, executablePath: process.env.GL_WEBKIT_EXEC }) };
}

const UID = 'u-me', PID = 'u-her', HOUR = 36e5;
const FIGHT = Date.now() - 72 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Content-Type', 'access-control-allow-methods': 'GET, PUT, OPTIONS' };
const PARA1 = 'INVENTED-ALPHA-ZQX we planned a picnic and it rained <b>hard</b> & nobody had a coat.';
const LONG = [PARA1, 'INVENTED-BRAVO-ZQX '.repeat(60).trim(), 'INVENTED-CHARLIE-ZQX then we went home and made soup.'].join('\n\n');
const SHORT = 'INVENTED-DELTA-ZQX short one.';
const SECRETS = ['INVENTED-ALPHA-ZQX', 'INVENTED-BRAVO-ZQX', 'INVENTED-CHARLIE-ZQX', 'INVENTED-DELTA-ZQX'];
const ENTRIES = [{ key: '2026-11-05 22:10#0', at: iso(FIGHT + HOUR), text: LONG }, { key: '2026-11-06 09:00#0', at: iso(FIGHT + 12 * HOUR), text: SHORT }];
const OLIVER = '78b76b33-e11c-4491-baa4-28aa38bd17c6'; // the one account with the Chat tab
const seed = (UID = 'u-me', fightJournal) => {
  const sh = {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: UID, name: 'Alex', checkin_time: '21:00', hits_self: false }, { user_id: PID, name: 'Sam', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_notes: {}, fight_ratings: {}, fight_vents: {}, rewards: {}, redemptions: {}, nudges: {}, nudge_sends: {}, nudge_replies: {}, nudge_awards: {}, todo_comments: {}, todo_nudges: {}, challenges: {}, challenge_breaks: {}, challenge_days: {}, challenge_nudges: {},
      fight_markers: { f1: { id: 'f1', couple_id: 'c1', logged_by: UID, at: iso(FIGHT), repaired_at: null, hit_self: null, hit_related: null, summary: 'Shared summary', summary_beats: [{ who: 'both', text: 'A shared beat' }], summary_notes_at: iso(FIGHT), text_on: false, texts: null, texts_wider: 0, texts_grabbed_wider: 0 } } },
    cursors: {}, outbox: [],
  };
  return { session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } }, ['shared.' + UID]: sh, ['priv.' + UID]: { fights: [], affirmations: [], prefs: {}, ...(fightJournal && { fightJournal }) } };
};

for (const [name, type] of Object.entries(engines)) describe(name, () => {
  let browser;
  before(async () => { browser = await type.launch({ headless: true }); });
  after(async () => { await browser.close(); });

  // box.status: what GET /fight-journal answers (200 = Oliver, 404 = anyone else, 'down' = unreachable).
  async function open(box, width = 390, { uid, cached } = {}) {
    const context = await browser.newContext({ viewport: { width, height: width > 500 ? 900 : 844 }, hasTouch: width < 760 });
    await context.addInitScript(({ sd }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
      if (location.search === '?seed') for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    }, { sd: seed(uid, cached) });
    await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
    const reqs = [];
    context.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1')) reqs.push({ method: r.method(), url: r.url(), body: r.postData() || '', headers: JSON.stringify(r.headers()) }); });
    await context.route('https://x.test/**', (route) => route.abort());
    await context.route('https://box.test/**', async (route) => {
      const u = new URL(route.request().url()), m = route.request().method();
      if (box.status === 'down') return route.abort();
      if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const json = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
      if (u.pathname === '/fight-journal') {
        await box.hold; // a test can make the answer arrive late
        if (box.raw !== undefined) return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: box.raw });
        return box.status === 200 && u.searchParams.get('fight') === 'f1' ? json(200, { entries: box.entries || ENTRIES }) : json(404, { error: 'not found' });
      }
      if (u.pathname === '/backup') return m === 'GET' ? (box.backup ? json(200, box.backup) : json(404, { error: 'no backup' })) : json(200, { ok: true });
      if (u.pathname === '/talk') return json(200, { reply: 'INVENTED reply', draft: null });
      return json(404, {});
    });
    const page = await context.newPage();
    const logs = [];
    page.on('pageerror', (e) => logs.push(e.message));
    page.on('console', (m) => logs.push(m.text()));
    await page.goto(URL_ + '?seed', { waitUntil: 'domcontentloaded' });
    return { context, page, reqs, logs };
  }
  async function openFight(page) { await page.waitForSelector('[data-a="tab:fights"]'); await page.click('[data-a="tab:fights"]'); await page.click('.rf[data-a="openfight:f1"]'); await page.waitForSelector('.fd'); }
  const stored = (page, k) => page.evaluate((key) => JSON.parse(localStorage.getItem('cycle:' + key)), k);
  const more = (page) => page.$$eval('.jr .jrh', (e) => e.map((x) => (x.querySelector('.chv') ? x.getAttribute('aria-label') : null)));
  const top = (page, sel) => page.$eval(sel, (e) => Math.round(e.getBoundingClientRect().top));
  const heights = (page) => page.$$eval('.jr .jrt', (e) => e.map((x) => [x.clientHeight, x.scrollHeight]));

  test('200: entries sit above Summary, escaped with paragraphs; More/Less; offline from cache; nothing leaks', async () => {
    const box = { status: 200 };
    const { context, page, reqs, logs } = await open(box);
    await openFight(page);
    await page.waitForSelector('.fd .jr');
    assert.equal(await page.textContent('.jr > .lab'), 'JournalJust me');
    assert.ok(await page.$eval('.fd .jr', (e) => e.nextElementSibling.textContent.trim().startsWith('Summary')), 'directly above Summary');
    assert.equal(await page.$$eval('.jr .jrt', (e) => e[0].textContent), LONG, 'text is escaped and complete');
    assert.equal(await page.locator('.jr b').count(), 0);
    assert.equal(await page.$eval('.jr .jrt', (e) => getComputedStyle(e).whiteSpace), 'pre-wrap');
    assert.match(await page.textContent('.jr .fn .meta'), /· \d{1,2}:\d\d/);
    assert.equal(await page.locator('.jr textarea, .jr input').count(), 0, 'read only');

    // Long starts clamped at six lines with More; the short one has no button.
    assert.deepEqual(await more(page), ['More', null]);
    let h = await heights(page);
    const line = await page.$eval('.jr .jrt', (e) => parseFloat(getComputedStyle(e).lineHeight));
    assert.ok(h[0][0] <= line * 6 + 1 && h[0][1] > h[0][0], 'clamped ' + h[0] + ' line ' + line);
    const hit = await page.locator('.jr .jrh').first().boundingBox();
    assert.ok(hit.height >= 44 && hit.width >= 300, 'the whole date line is the control');
    assert.equal(await page.$eval('.jr .jrh', (e) => e.getAttribute('role')), 'button');
    // Read the DOM in the same task as the click: the change is on that frame.
    const open1 = await page.$eval('.jr .jrh', (b) => { b.click(); const t = document.querySelector('.jr .jrt'); return [document.querySelector('.jr .jrh').getAttribute('aria-label'), t.clientHeight >= t.scrollHeight - 1]; });
    assert.deepEqual(open1, ['Less', true]);
    await page.click('.jr .jrh');
    assert.deepEqual(await more(page), ['More', null]);
    h = await heights(page);
    assert.ok(h[0][1] > h[0][0], 'clamped again');

    await page.evaluate(() => CycleStore.backup());
    const pv = await stored(page, 'priv.' + UID);
    assert.deepEqual(pv.fightJournal.f1.entries, ENTRIES);

    // Offline: the box is unreachable, the cache still paints.
    box.status = 'down';
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await openFight(page);
    await page.waitForSelector('.fd .jr');
    assert.equal(await page.locator('.jr .fn').count(), 2);

    const sh = await stored(page, 'shared.' + UID);
    assert.deepEqual(sh.outbox, []);
    const all = (r) => decodeURIComponent(r.url) + '\n' + r.body + '\n' + r.headers;
    for (const s of SECRETS) assert.equal(JSON.stringify(sh).includes(s), false, 'shared state has ' + s);
    const carrying = reqs.filter((r) => SECRETS.some((s) => all(r).includes(s)));
    assert.ok(reqs.some((r) => r.method === 'PUT' && r.url === 'https://box.test/backup'), 'a backup did go out');
    assert.deepEqual(carrying, [], 'the text leaves the device by no request');
    const out = await page.evaluate(() => CycleStore.rawExport());
    assert.ok(out.includes('priv.u-me'));
    for (const s of SECRETS) assert.equal(out.includes(s), false, 'export has ' + s);
    // A restore from the box copy, which has no journal key, keeps this device's cache.
    box.status = 200;
    box.backup = { fights: [{ at: 1 }], nudges: [], nudge_sends: [], prefs: {}, savedAt: Date.now() + HOUR };
    await page.evaluate(async () => { await CycleStore.pullPriv(); await CycleStore.persistNow(); });
    const restored = await stored(page, 'priv.' + UID);
    assert.equal(restored.fights.length, 1, 'the box copy was taken');
    assert.deepEqual(restored.fightJournal.f1.entries, ENTRIES);
    assert.deepEqual(reqs.filter((r) => r.url.startsWith('https://x.test') && r.method !== 'GET'), []);
    for (const s of SECRETS) assert.equal(logs.join('\n').includes(s), false, 'console has ' + s);
    await context.close();
  });

  test('404: no section, no label, nothing stored or sent', async () => {
    const { context, page, reqs } = await open({ status: 404 });
    const answered = page.waitForResponse((r) => r.url().startsWith('https://box.test/fight-journal') && r.request().method() === 'GET');
    await openFight(page);
    await answered;
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.fd .jr').count(), 0);
    assert.equal(await page.locator('.fd .lab', { hasText: /Journal|Just me/ }).count(), 0);
    const pv = await stored(page, 'priv.' + UID);
    assert.equal(Object.keys(pv.fightJournal || {}).length, 0);
    // The app's own backup calls go on as usual; none of them may carry anything about the journal.
    const sent = reqs.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS');
    assert.deepEqual(sent.filter((r) => !/^https:\/\/box\.test\/(durable\/checkin|priv\/records)$/.test(r.url)), []);
    assert.doesNotMatch(sent.map((r) => r.body).join(''), /journal/i);
    assert.deepEqual((await stored(page, 'shared.' + UID)).outbox, []);
    assert.equal(await page.evaluate(() => (document.body.textContent + Object.values(localStorage).join('')).includes('fight-journal:')), false, 'the 404 surfaced as an error');
    await context.close();
  });

  test('with entries cached, Talk and Chat send none of it', async () => {
    const cached = { f1: { at: 1, entries: ENTRIES } };
    const { context, page, reqs } = await open({ status: 404 }, 390, { uid: OLIVER, cached });
    await openFight(page);
    await page.waitForSelector('.fd .jr');
    await page.locator('.fd [data-a^="talk:"]').first().click();
    await page.fill('[data-t="tk"]', 'INVENTED typed turn');
    const talked = page.waitForResponse('https://box.test/talk');
    await page.click('[data-a="tksend"]');
    await talked;
    await page.goto(URL_, { waitUntil: 'domcontentloaded' }); // Talk has no tab bar
    await page.click('[data-a="tab:insights"]');
    await page.fill('[data-d="ins_msg"]', 'INVENTED chat question');
    const asked = page.waitForRequest((r) => r.url() === 'https://box.test/insights' && r.method() === 'POST');
    await page.click('[data-a="inssend"]');
    await asked;
    await page.evaluate(() => CycleStore.backup());
    for (const u of ['/talk', '/insights', '/backup']) assert.ok(reqs.some((r) => r.method !== 'GET' && r.url === 'https://box.test' + u), 'nothing was sent to ' + u);
    for (const r of reqs) for (const s of SECRETS) assert.equal((decodeURIComponent(r.url) + r.body + r.headers).includes(s), false, s + ' in ' + r.method + ' ' + r.url);
    await context.close();
  });

  test('a 404 leaves the cached entries showing', async () => {
    const { context, page } = await open({ status: 404 }, 390, { cached: { f1: { at: 1, entries: ENTRIES } } });
    const answered = page.waitForResponse((r) => r.url().startsWith('https://box.test/fight-journal') && r.request().method() === 'GET');
    await openFight(page);
    await answered;
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.fd .jr .fn').count(), 2);
    assert.deepEqual((await stored(page, 'priv.u-me')).fightJournal.f1.entries, ENTRIES);
    await context.close();
  });

  // The error is what reaches the error bar and the on-device log, so it must name the failure and never quote the body.
  for (const [what, raw, error] of [
    ['an unreadable body', '{"entries":[{"text": INVENTEDUNQUOTEDWORD}]}', 'fight-journal: unreadable body'],
    ['entries that are not a list', '{"entries":"INVENTEDSTRING"}', 'fight-journal: bad body'],
    ['a null body', 'null', 'fight-journal: bad body'],
  ]) test(what + ' stores nothing and names no content', async () => {
    const { context, page, logs } = await open({ status: 200, raw });
    await openFight(page);
    await page.waitForFunction((e) => document.body.textContent.includes(e) || (localStorage.getItem('cycle:errlog.u-me') || '').includes(e), error, { timeout: 5000 });
    const seen = await page.evaluate(() => document.body.textContent + Object.values(localStorage).join('\n'));
    assert.equal((seen + logs.join('\n')).includes('INVENTED'), false, 'the body is quoted');
    assert.equal(await page.locator('.fd .jr').count(), 0);
    assert.equal(Object.keys((await stored(page, 'priv.u-me')).fightJournal || {}).length, 0);
    await context.close();
  });

  test('a tall entry: the tapped date line keeps its place through More and Less', async () => {
    const tall = Array.from({ length: 80 }, (_, i) => 'INVENTED line ' + i).join('\n');
    const { context, page } = await open({ status: 200, entries: [{ key: 'a', at: iso(FIGHT + HOUR), text: tall }] });
    await openFight(page);
    await page.waitForSelector('.fd .jr');
    await page.$eval('.scr', (sc) => { sc.scrollTop += sc.querySelector('.jrh').getBoundingClientRect().top - 334; });
    const y = await top(page, '.jr .jrh');
    await page.click('.jr .jrh');
    assert.equal(await top(page, '.jr .jrh'), y, 'More');
    // Read down through the entry and come back up: Less is on the date line, so it is where he taps it.
    await page.$eval('.scr', (sc) => { sc.scrollTop += 600; });
    await page.$eval('.scr', (sc) => { sc.scrollTop += sc.querySelector('.jrh').getBoundingClientRect().top - 334; });
    const y2 = await top(page, '.jr .jrh');
    await page.click('.jr [aria-label="Less"]');
    const after = await top(page, '.jr .jrh');
    console.log('# tap y ' + y + ' More ' + y + ', Less ' + y2 + ' -> ' + after);
    assert.equal(after, y2, 'Less');
    await context.close();
  });

  test('a late answer does not move what is on screen once he has scrolled; at the top it shows', async () => {
    for (const scrolled of [300, 0]) {
      let release;
      const { context, page } = await open({ status: 200, hold: new Promise((r) => { release = r; }) });
      await openFight(page);
      await page.$eval('.scr', (sc, n) => { sc.scrollTop = n; }, scrolled);
      const summary = () => page.$$eval('.fd .lab', (els) => Math.round(els.find((e) => e.textContent.startsWith('Summary')).getBoundingClientRect().top));
      const was = await summary();
      release();
      await page.waitForSelector('.fd .jr');
      const now = await summary();
      console.log('# late answer at scrollTop ' + scrolled + ': Summary y ' + was + ' -> ' + now);
      if (scrolled) assert.equal(now, was);
      else {
        assert.equal(await page.$eval('.scr', (sc) => sc.scrollTop), 0);
        assert.ok(now > was, 'inserted in view');
      }
      await context.close();
    }
  });

  test('clamps only when at least three lines would be hidden', async () => {
    const lines = (n) => Array.from({ length: n }, (_, i) => 'INVENTED line ' + i).join('\n');
    const { context, page } = await open({ status: 200, entries: [8, 9].map((n) => ({ key: 'k' + n, at: iso(FIGHT + n * HOUR), text: lines(n) })) });
    await openFight(page);
    await page.waitForSelector('.fd .jr');
    assert.deepEqual(await more(page), [null, 'More']);
    const h = await heights(page);
    assert.equal(h[0][0], h[0][1], 'eight lines show in full');
    assert.ok(h[1][0] < h[1][1], 'nine lines are clamped');
    assert.equal(await page.locator('.jr .jrh').first().getAttribute('data-a'), null);
    // Text to divider is the same under a clamped and an unclamped entry.
    const gap = await page.$$eval('.jr .fn', (f) => f.map((x) => x.getBoundingClientRect().bottom - x.querySelector('.jrt').getBoundingClientRect().bottom));
    console.log('# text-to-divider px ' + JSON.stringify(gap));
    assert.ok(Math.abs(gap[0] - gap[1]) <= 2.5, String(gap)); // the last entry has no 2px rule
    await context.close();
  });

  test('screenshots', { skip: !process.env.SHOTS }, async () => {
    for (const w of [390, 1440]) {
      const { context, page } = await open({ status: 200 }, w);
      await openFight(page);
      await page.waitForSelector('.fd .jr');
      await page.$eval('.scr', (sc) => { sc.scrollTop += sc.querySelector('.jr').getBoundingClientRect().top - 120; });
      await page.screenshot({ path: path.join(process.env.SHOTS, `fight-journal-${w}.png`) });
      await page.click('.jr .jrh');
      await page.screenshot({ path: path.join(process.env.SHOTS, `fight-journal-${w}-open.png`) });
      await context.close();
    }
  });
});
