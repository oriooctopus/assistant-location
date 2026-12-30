// Chat as journal (Oliver-only, tab renamed Chat): save a sent message to the journal or as a tweet (optimistic, durable queue, flushed on online),
// the saved state surviving a reload, and the shell's live dictation text (cycleNative.speechText) in the composer. The box (/insights/journal) is faked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
// GL_WEBKIT_PW / GL_WEBKIT_EXEC (see cycle-actions.test.mjs) switch this file to WebKit.
const WK = process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC ? (await import(process.env.GL_WEBKIT_PW)).webkit : null;

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const URL_ = 'https://app.test/index.html';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const CSS = fs.readFileSync(path.join(WEB, 'cycle.css'), 'utf8') + '\n#fx{display:none}';
const UID = '78b76b33-e11c-4491-baa4-28aa38bd17c6'; // Oliver: the only account with an Insights tab
const seed = () => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: UID, name: 'Oliver', checkin_time: '21:00', hits_self: false }, { user_id: 'u-her', name: 'Esme', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: {}, fight_notes: {} }, cursors: {}, outbox: [],
  },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
});

let browser;
before(async () => { browser = WK ? await WK.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }) : await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

// box state, reset per open(): said = what /transcribe returns ('' = 422), tstatus, delay, net (false = the request fails like offline), asks = POST /insights bodies,
// tts = texts sent for speech, ttsFail, jr = POST /insights/journal bodies, jrStatus
let box;
async function open(opts = {}) {
  box = { said: '', tstatus: 200, delay: 0, net: true, asks: [], tts: [], uploads: 0, ttsFail: false, answer: null, jr: [], jrStatus: 200 };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript((sd) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test', insAutoDelays: [] };
    if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    Object.defineProperty(Navigator.prototype, 'onLine', { get() { return !window.__off; }, configurable: true });
    window.__bridge = []; window.__played = []; window.__paused = 0;
    // The recorded clip is the same bytes every time; the shell keeps it on disk under an id until speech.ack.
    window.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => {
      window.__bridge.push(cmd);
      setTimeout(() => {
        let r = null;
        if (cmd === 'store.get') r = localStorage.getItem('cycle:' + args.key);
        else if (cmd === 'store.set') localStorage.setItem('cycle:' + args.key, args.value);
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.startsWith('cycle:' + args.prefix)).map((k) => k.slice(6));
        else if (cmd === 'notify.status') r = 'granted';
        else if (cmd === 'lock.get') r = false;
        else if (cmd === 'speech.stop') { r = { audio: 'QVVESU8=', mime: 'audio/mp4', id: 'n-' + Math.random().toString(36).slice(2) }; localStorage.setItem('mock:disk', JSON.stringify([...JSON.parse(localStorage.getItem('mock:disk') || '[]'), r])); }
        else if (cmd === 'app.info') r = { shell: 4, native: 0 };
        else if (cmd === 'speech.ack') localStorage.setItem('mock:disk', JSON.stringify(JSON.parse(localStorage.getItem('mock:disk') || '[]').filter((c) => c.id !== args.id)));
        else if (cmd === 'speech.orphans') r = JSON.parse(localStorage.getItem('mock:disk') || '[]');
        window.__cycleReply(id, r, null);
      }, 0);
    } } } };
    // A fake Audio: "plays" for mock:playms, then ends. The silent unlock clip is not counted as speech.
    window.Audio = class { constructor() { this.src = ''; } play() { if (this.src.startsWith('data:')) return Promise.resolve(); window.__played.push(this.src); this.t = setTimeout(() => this.onended && this.onended(), +localStorage.getItem('mock:playms') || 30); return Promise.resolve(); } pause() { clearTimeout(this.t); window.__paused++; } };
    // POST /insights answers a stream the test feeds by hand (window.__feed), so a half-finished answer can be looked at.
    const real = window.fetch;
    window.fetch = (u, o) => {
      if (String(u).endsWith('/insights') && o && o.method === 'POST' && localStorage.getItem('mock:live')) {
        window.__posts = (window.__posts || []).concat(JSON.parse(o.body));
        return Promise.resolve(new Response(new ReadableStream({ start(c) { window.__sc = c; } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
      }
      return real.call(window, u, o);
    };
    window.__feed = (ev) => { window.__sc.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(ev) + '\n\n')); if (ev.t === 'done') window.__sc.close(); }; // the box ends the stream after done
  }, seed());
  if (opts.playms) await context.addInitScript((m) => localStorage.setItem('mock:playms', String(m)), opts.playms);
  if (opts.live) await context.addInitScript(() => localStorage.setItem('mock:live', '1'));
  await context.route('https://app.test/**', (route) => {
    const f = path.join(WEB, new URL(route.request().url()).pathname);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  });
  await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
  await context.route('https://x.test/**', (route) => route.abort());
  await context.route('https://box.test/**', async (route) => {
    const req = route.request(), p = new URL(req.url()).pathname;
    if (p === '/transcribe') {
      box.uploads++;
      if (box.delay) await new Promise((r) => setTimeout(r, box.delay));
      if (!box.net) return route.abort();
      if (box.tstatus >= 500) return route.fulfill({ status: box.tstatus, contentType: 'application/json', body: '{"error":"down"}' });
      return box.said ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: box.said, held: [new URL(req.url()).searchParams.get('clip')] }) }) : route.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"no speech"}' });
    }
    if (p === '/insights/journal') {
      if (!box.net) return route.abort();
      box.jr.push(JSON.parse(req.postData()));
      return route.fulfill({ status: box.jrStatus, contentType: 'application/json', body: '{"saved":"x.txt"}' });
    }
    if (p === '/insights/tts') {
      box.tts.push(JSON.parse(req.postData()).text);
      if (box.ttsFail) return route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"x"}' });
      return route.fulfill({ status: 200, contentType: 'audio/mpeg', body: Buffer.from('ID3fake') });
    }
    if (p === '/insights' && req.method() === 'POST') {
      box.asks.push(JSON.parse(req.postData()));
      const text = box.answer || 'Mostly money.';
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: [{ t: 'start', mode: 'normal', model: 'opus' }, { t: 'd', text }, { t: 'done', conversation_id: 'x', answer: text, mode: 'normal', model: 'opus', stopped: false, vers: 1, sel: 0 }].map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
    }
    if (p === '/insights/conversations') return route.fulfill({ contentType: 'application/json', body: '{"conversations":[]}' });
    return route.abort(); // the rest of /insights (gems, followup, lists) and /backup: refused as when offline
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tabbar');
  await page.click('[data-a="tab:insights"]');
  await page.waitForSelector('.insbar');
  return { context, page };
}
const bridge = (page, cmd) => page.evaluate((c) => window.__bridge.filter((x) => x === c).length, cmd);
const clips = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cycle:voiceclips') || '[]').length);
const ask = (page) => page.inputValue('[data-d="ins_msg"]');
async function dictate(page) { // tap the Ask mic to start, tap again to stop
  await page.click('.insbar .mic');
  await page.waitForSelector('.insbar .mic.rec');
  await page.click('.insbar .mic');
}
// A relaunch on the same storage: the old page closes, a new one boots from what it saved.
async function relaunch(context, page, hash = '') {
  const next = await context.newPage();
  next.on('pageerror', (e) => { throw e; });
  await page.close();
  await next.goto(URL_ + hash, { waitUntil: 'domcontentloaded' });
  return next;
}


async function send(page, text) {
  await page.fill('[data-d="ins_msg"]', text);
  await page.click('[data-a="inssend"]');
  await page.waitForSelector('.im.u');
  await page.waitForSelector('.im.a');
}

test('rename: the tab and the default header say Chat; the route id stays insights', async () => {
  const { context, page } = await open();
  assert.equal((await page.textContent('[data-a="tab:insights"] b')).trim(), 'Chat');
  assert.equal((await page.textContent('.hd h2')).trim(), 'Chat');
  await context.close();
});

test('save as tweet: saved state paints at once with the network blocked, the queue flushes on online with {key,text,tweet:true}, a reload keeps the saved state, a second tap does nothing', async () => {
  const { context, page } = await open();
  await send(page, 'I want to tweet this one');
  box.net = false; await page.evaluate(() => { window.__off = true; });
  await page.click('[data-a^="jrnl:"][data-a$=":t"]');
  assert.ok(await page.$('[data-a$=":t"].ibtn.on'), 'saved state shows immediately');
  assert.equal(await page.getAttribute('[data-a$=":t"].ibtn', 'data-tip'), 'Saved');
  assert.equal(box.jr.length, 0, 'nothing sent while offline');
  await page.click('[data-a$=":t"].ibtn'); // no unsave
  assert.ok(await page.$('[data-a$=":t"].ibtn.on'));
  assert.equal(await page.$('[data-a$=":j"].ibtn.on'), null, 'the journal button is its own state');
  box.net = true; await page.evaluate(() => { window.__off = false; window.dispatchEvent(new Event('online')); });
  await page.waitForFunction(() => true); await page.waitForTimeout(500);
  assert.equal(box.jr.length, 1);
  assert.equal(box.jr[0].text, 'I want to tweet this one'); assert.equal(box.jr[0].tweet, true);
  assert.match(box.jr[0].key, /^jr-[\w-]+-0-t$/); assert.equal(typeof box.jr[0].ts, 'number');
  await page.click('[data-a$=":t"].ibtn'); await page.waitForTimeout(300);
  assert.equal(box.jr.length, 1, 'a saved one is never re-sent');
  const hash = await page.evaluate(() => location.hash); // a reload keeps the same chat id in the hash
  const next = await relaunch(context, page, hash); // the hash is in the URL before boot reads it; setting it after load races the boot's route
  await next.waitForSelector('.im.u'); await next.waitForTimeout(500); // the hash reopens the chat; tapping the showing Chat tab would open a fresh one
  assert.equal((await next.$$('[data-a$=":t"].ibtn.on')).length, 1, 'saved state survives the reload');
  assert.equal(box.jr.length, 1, 'and nothing replays');
  await context.close();
});

test('save failure leaves the queue and shows Retry; Retry resends the same key and clears it; no save-to-journal (book) button is offered', async () => {
  const { context, page } = await open();
  await send(page, 'private thought');
  // Only the star is offered: journal -> Together matters, Together -> journal was dropped (2026-12-21).
  assert.equal(await page.locator('[data-a^="jrnl:"][data-a$=":j"]').count(), 0, 'no book button on his message');
  box.jrStatus = 502;
  await page.click('[data-a^="jrnl:"][data-a$=":t"]');
  await page.waitForSelector('.im.err[data-a="insredo"]');
  const key = box.jr[0].key;
  box.jrStatus = 200;
  await page.click('[data-a="insredo"]');
  await page.waitForFunction(() => !document.querySelector('[data-a="insredo"]'));
  assert.equal(box.jr.length, 2); assert.equal(box.jr[1].key, key, 'same idempotency key on every resend');
  assert.equal(box.jr[1].tweet, true);
  await page.click('[data-a="tab:todo"]'); await page.click('[data-a="tab:insights"]');
  await page.waitForTimeout(400);
  assert.equal(box.jr.length, 2, 'queue empty after 2xx: nothing replays');
  await context.close();
});

test('live speech text: speechText shows in the composer while recording, in place, and clears when the transcript lands', async () => {
  const { context, page } = await open();
  box.said = 'final words'; box.delay = 300;
  await page.click('.insbar .mic');
  await page.waitForSelector('.insbar .mic.rec');
  await page.evaluate(() => { window.__tag = document.querySelector('[data-d="ins_msg"]'); window.cycleNative.speechText('why do we'); });
  assert.equal((await page.textContent('.rvlive')).trim(), 'why do we');
  await page.evaluate(() => window.cycleNative.speechText('why do we fight about money'));
  assert.equal((await page.textContent('.rvlive')).trim(), 'why do we fight about money');
  assert.ok(await page.evaluate(() => window.__tag === document.querySelector('[data-d="ins_msg"]')), 'no full render per token');
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => document.querySelector('[data-d="ins_msg"]').value === 'final words');
  assert.equal(await page.$('.recv'), null, 'the recording screen is gone once stopped');
  await context.close();
});

const S1 = 'I went to the shop this morning.', S2 = 'Then I came back and made coffee.', S3 = 'After that I sat down to write.';
test('live speech text: the recording screen keeps earlier sentences after the recogniser restarts, and does not duplicate a revision', async () => {
  const { context, page } = await open();
  await page.click('.insbar .mic');
  await page.waitForSelector('.insbar .mic.rec');
  const say = async (t) => { await page.evaluate((x) => window.cycleNative.speechText(x), t); };
  const strip = async () => (await page.textContent('.rvlive')).trim();
  await say('I want to'); await say('I want two go');
  assert.equal(await strip(), 'I want two go', 'a revision is not a restart');
  await say('I want two go home.');
  await say('And'); await say('And then I');
  assert.equal(await strip(), 'I want two go home. And then I');
  await context.close();
  const b = await open();
  await b.page.click('.insbar .mic'); await b.page.waitForSelector('.insbar .mic.rec');
  for (const t of [S1.slice(0, 20), S1, 'Then', S2.slice(0, 18), S2, 'After', S3]) await b.page.evaluate((x) => window.cycleNative.speechText(x), t);
  assert.equal((await b.page.textContent('.rvlive')).trim(), S1 + ' ' + S2 + ' ' + S3);
  await b.context.close();
});

test('live speech text: past a full screen it stays pinned to the newest words across a re-render with no speech event', async () => {
  const { context, page } = await open();
  await page.click('.insbar .mic'); await page.waitForSelector('.insbar .mic.rec');
  const segs = Array.from({ length: 24 }, (_, i) => 'Segment ' + (i + 1) + ' is that I went to the shop this morning and bought bread, milk and some coffee for later.');
  for (const t of segs) { await page.evaluate((x) => window.cycleNative.speechText(x), t); await page.evaluate((x) => window.cycleNative.speechText(x), 'And'); }
  const pinned = () => page.evaluate(() => { const e = document.querySelector('.rvbody'); return { gap: e.scrollHeight - e.scrollTop - e.clientHeight, over: e.scrollHeight - e.clientHeight }; });
  assert.ok((await pinned()).over > 40, 'text is past the cap');
  assert.ok((await pinned()).gap <= 2);
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); // the app re-renders on online; rebuilds the screen
  await page.waitForTimeout(100);
  assert.ok((await pinned()).gap <= 2, 'pinned to the newest words after a render');
  await context.close();
});

test('live speech text: with no recording nothing shows and no error', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.cycleNative.speechText('stray'));
  assert.equal(await page.$('.recv'), null);
  await context.close();
});
