// The "New version" bar: shown only when the box's install page carries a newer NATIVE build (manifest.native) than the
// installed app reports through app.info; web-only changes never move that number. Quiet on every failure.
// The blocking "Update needed" overlay (#updreq, on <body>, over every screen incl. sign-in): shown when the box's live
// /app/config.js names another Supabase url than this build's, or shell.json minNative is above the installed native while the
// published build already meets it. Never for native 0 (dev) under the minNative rule, never when a fetch fails (offline).
// WebKit only (set GL_WEBKIT_PW/GL_WEBKIT_EXEC); skipped without it. The native bridge is a page-side stub.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const haveWebkit = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC);
const pw = haveWebkit ? await import(process.env.GL_WEBKIT_PW) : null;
const SHOTS = process.env.SHOTS;

const UID = 'u-me', PID = 'u-her';
const seed = () => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: UID, name: 'Me', checkin_time: '21:00', hits_self: false }, { user_id: PID, name: 'Her', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_notes: {}, rewards: {}, redemptions: {}, acks: {}, fight_markers: {}, challenges: {} },
    cursors: {}, outbox: [],
  },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
});

describe('webkit', { skip: !haveWebkit }, () => {
  let browser;
  before(async () => { browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC }); });
  after(async () => { await browser.close(); });

  // info: what app.info answers (an object), or null for an app too old to know the command (it answers with an error).
  // manifest: the box's /app/manifest.json body, or null to fail the fetch (offline).
  async function open({ info, manifest, config = 'https://x.test', shell = { minShell: 3 }, loggedOut = false, installKv = null, web = false }) {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
    await context.addInitScript(({ sd, info, loggedOut, installKv, web }) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test/cycle' };
      if (installKv) localStorage.setItem('cycle:installUrl', installKv);
      if (!loggedOut && !localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
      window.__calls = [];
      if (!web) window.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => {
        window.__calls.push({ cmd, args });
        let r = null, err = null;
        if (cmd === 'store.get') r = localStorage.getItem('cycle:' + args.key);
        else if (cmd === 'store.set') { if (args.value === null) localStorage.removeItem('cycle:' + args.key); else localStorage.setItem('cycle:' + args.key, args.value); }
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.indexOf('cycle:' + args.prefix) === 0).map((k) => k.slice(6));
        else if (cmd === 'notify.status') r = 'granted';
        else if (cmd === 'lock.get') r = false;
        else if (cmd === 'notify.permission') r = true;
        else if (cmd === 'app.info') { if (info) r = info; else err = 'unsupported bridge command app.info'; }
        else if (!['ready', 'notify.schedule', 'notify.cancel', 'app.openURL'].includes(cmd)) throw new Error('unexpected bridge cmd ' + cmd);
        setTimeout(() => window.__cycleReply(id, r, err), 0);
      } } } };
    }, { sd: seed(), info, loggedOut, installKv, web });
    await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (route) => route.abort());
    // Anything else the app asks the box for (backup, push register) gets a quiet 404 so it cannot fail the run.
    await context.route('https://box.test/cycle/backup', (route) => route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }));
    await context.route('https://box.test/cycle/app/manifest.json', (route) => manifest ? route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(manifest) }) : route.abort());
    const cors = { 'Access-Control-Allow-Origin': '*' };
    await context.route('https://box.test/cycle/app/config.js', (route) => config ? route.fulfill({ contentType: 'application/javascript', headers: cors, body: 'window.CYCLE_CONFIG = ' + JSON.stringify({ supabaseUrl: config, supabaseAnonKey: 'k', boxUrl: 'https://box.test/cycle' }) + ';' }) : route.abort());
    await context.route('https://box.test/cycle/app/shell.json', (route) => shell ? route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(shell) }) : route.abort());
    await context.route('https://box.test/cycle/install', (route) => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ url: 'https://box.test/cycle/get/tok/' }) }));
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(loggedOut ? '[data-a="signin"]' : '.tabbar');
    // The check is async after boot: wait for the app.info call, then let the manifest fetch and render settle.
    if (manifest !== undefined && !web) await page.waitForFunction(() => window.__calls.some((x) => x.cmd === 'app.info')).catch(() => {});
    await page.waitForTimeout(400);
    return { context, page };
  }
  const bar = (page) => page.$('.updbar');

  test('a newer native build on the install page shows the bar with New version and Install on every tab', async () => {
    const { context, page } = await open({ info: { shell: 3, native: 100 }, manifest: { version: 1, native: 200 } });
    const el = await bar(page);
    assert.ok(el, 'bar shown');
    assert.equal((await el.textContent()).replace(/\s+/g, ' ').trim(), 'New versionInstall');
    assert.ok(await el.evaluate((n) => n.classList.contains('in')), 'first show plays the entrance');
    for (const tab of ['fights', 'progress']) { await page.click(`[data-a="tab:${tab}"]`); assert.ok(await bar(page), 'bar on ' + tab); }
    assert.equal(await page.$eval('.updbar', (n) => n.classList.contains('in')), false, 'a re-render does not replay the entrance');
    // The loops' phase survives a re-render: a rebuilt bar's animation carries the bar's age as a negative delay, so its elapsed time (currentTime minus delay) is not back at 0.
    await page.waitForTimeout(1200);
    await page.click('[data-a="tab:home"]');
    assert.ok(await page.$eval('.updbar .ubtn', (n) => { const a = n.getAnimations()[0]; return a.currentTime - a.effect.getTiming().delay; }) >= 1000, 'a re-render does not restart the loops');
    if (SHOTS) { await page.click('[data-a="tab:home"]'); await page.screenshot({ path: path.join(SHOTS, 'banner-home.png') }); }
    await context.close();
  });

  test('Install asks the box for the install page url and opens it through the bridge', async () => {
    const { context, page } = await open({ info: { shell: 3, native: 100 }, manifest: { version: 1, native: 200 } });
    // Taps the label, not the pill: the whole bar is the target (a 32px pill alone is under the 44px minimum).
    await page.click('.updbar > span:first-child');
    await page.waitForFunction(() => window.__calls.some((x) => x.cmd === 'app.openURL'), null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__calls.filter((x) => x.cmd === 'app.openURL').map((x) => x.args)), [{ url: 'https://box.test/cycle/get/tok/' }]);
    assert.ok(await bar(page), 'the bar stays until the app is updated');
    await context.close();
  });

  test('the bar dismisses with its x, stays gone across reloads, and returns for a newer build', async () => {
    const { context, page } = await open({ info: { shell: 3, native: 100 }, manifest: { version: 1, native: 200 } });
    await page.click('.updbar [data-a="updhide"]');
    assert.equal(await bar(page), null, 'gone on tap');
    assert.equal(await page.evaluate(() => window.__calls.some((x) => x.cmd === 'app.openURL')), false, 'dismiss does not install');
    await page.reload(); await page.waitForSelector('.tabbar'); await page.waitForTimeout(600);
    assert.equal(await bar(page), null, 'stays dismissed after reload');
    await context.unroute('https://box.test/cycle/app/manifest.json');
    await context.route('https://box.test/cycle/app/manifest.json', (route) => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ version: 1, native: 300 }) }));
    await page.evaluate(() => window.cycleNative.foreground());
    await page.waitForSelector('.updbar');
    await context.close();
  });

  for (const [name, o] of [
    ['an equal native build', { info: { shell: 3, native: 200 }, manifest: { version: 1, native: 200 } }],
    ['an older native build on the box', { info: { shell: 3, native: 300 }, manifest: { version: 1, native: 200 } }],
    ['a web-only change (newer web version, same native)', { info: { shell: 3, native: 200 }, manifest: { version: 999, native: 200 } }],
    ['a manifest with no native field', { info: { shell: 3, native: 100 }, manifest: { version: 1 } }],
    ['an unstamped dev build (native 0)', { info: { shell: 3, native: 0 }, manifest: { version: 1, native: 200 } }],
    ['an app too old for app.info', { info: null, manifest: { version: 1, native: 200 } }],
    ['a failed manifest fetch', { info: { shell: 3, native: 100 }, manifest: null }],
  ]) test('no bar for ' + name, async () => {
    const { context, page } = await open(o);
    assert.equal(await bar(page), null);
    await context.close();
  });

  test('foreground re-checks: a build that lands while the app is open shows the bar', async () => {
    const { context, page } = await open({ info: { shell: 3, native: 100 }, manifest: { version: 1, native: 100 } });
    assert.equal(await bar(page), null);
    await context.unroute('https://box.test/cycle/app/manifest.json');
    await context.route('https://box.test/cycle/app/manifest.json', (route) => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ version: 1, native: 200 }) }));
    await page.evaluate(() => window.cycleNative.foreground());
    await page.waitForSelector('.updbar');
    await context.close();
  });

  const overlay = (page) => page.$('#updreq');
  const OK = { info: { shell: 3, native: 100 }, manifest: { version: 1, native: 200 } };

  test('a different box supabase url blocks, signed in and on the sign-in screen', async () => {
    for (const loggedOut of [false, true]) {
      const { context, page } = await open({ ...OK, config: 'https://new.test', loggedOut });
      assert.ok(await overlay(page), 'overlay shown, loggedOut=' + loggedOut);
      assert.match(await page.textContent('#updreq'), /Update neededThis version stopped working\. Install the new one to keep going\.(Install|Ask Oliver for the install link\.)/);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, loggedOut ? 'updreq-signin.png' : 'updreq-home.png') });
      await context.close();
    }
  });

  test('minNative above the installed build, met by the published one, blocks', async () => {
    const { context, page } = await open({ ...OK, shell: { minShell: 3, minNative: 150 } });
    assert.ok(await overlay(page));
    await context.close();
  });

  for (const [name, o] of [
    ['minNative above what the box publishes', { ...OK, shell: { minShell: 3, minNative: 300 } }],
    ['an unstamped dev build (native 0) under minNative', { ...OK, info: { shell: 3, native: 0 }, shell: { minShell: 3, minNative: 150 } }],
    ['a failed config and shell fetch (offline)', { ...OK, config: null, shell: null }],
    ['a matching config', { ...OK }],
    ['the web build (no bridge)', { web: true, config: 'https://new.test', shell: { minShell: 3, minNative: 150 } }],
  ]) test('no overlay for ' + name, async () => {
    const { context, page } = await open(o);
    assert.equal(await overlay(page), null);
    await context.close();
  });

  test('Install with a token the box rejects refreshes the session once and still opens the install url', async () => {
    const { context, page } = await open({ ...OK, config: 'https://new.test' });
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
    const seen = [];
    await context.route('https://box.test/cycle/install', (route) => {
      const tok = route.request().headers().authorization;
      seen.push(tok);
      return tok === 'Bearer t2' ? route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ url: 'https://box.test/cycle/get/tok/' }) })
        : route.fulfill({ status: 401, contentType: 'application/json', headers: cors, body: '{"error":"unauthorized"}' });
    });
    await context.route('https://x.test/auth/v1/token?grant_type=refresh_token', (route) => route.fulfill({ contentType: 'application/json', headers: cors,
      body: JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_in: 3600, user: { id: UID, email: 'me@x.test' } }) }));
    await page.click('#updreq .ubtn');
    await page.waitForFunction(() => window.__calls.some((x) => x.cmd === 'app.openURL'), null, { timeout: 3000 });
    assert.deepEqual(seen, ['Bearer t', 'Bearer t2']);
    assert.deepEqual(await page.evaluate(() => window.__calls.filter((x) => x.cmd === 'app.openURL').map((x) => x.args)), [{ url: 'https://box.test/cycle/get/tok/' }]);
    await context.close();
  });

  test('Install while signed in opens the install url and caches it for later logged-out use', async () => {
    const { context, page } = await open({ ...OK, config: 'https://new.test' });
    await page.click('#updreq .ubtn');
    await page.waitForFunction(() => window.__calls.some((x) => x.cmd === 'app.openURL'), null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__calls.filter((x) => x.cmd === 'app.openURL').map((x) => x.args)), [{ url: 'https://box.test/cycle/get/tok/' }]);
    assert.equal(await page.evaluate(() => localStorage.getItem('cycle:installUrl')), 'https://box.test/cycle/get/tok/');
    await context.close();
  });

  test('Install while logged out opens the cached url', async () => {
    const { context, page } = await open({ ...OK, config: 'https://new.test', loggedOut: true, installKv: 'https://box.test/cycle/get/cached/' });
    await page.click('#updreq .ubtn');
    await page.waitForFunction(() => window.__calls.some((x) => x.cmd === 'app.openURL'), null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__calls.filter((x) => x.cmd === 'app.openURL').map((x) => x.args)), [{ url: 'https://box.test/cycle/get/cached/' }]);
    await context.close();
  });

  test('logged out with no cached url shows the ask-Oliver line and no button', async () => {
    const { context, page } = await open({ ...OK, config: 'https://new.test', loggedOut: true });
    assert.equal(await page.$('#updreq .ubtn'), null);
    assert.match(await page.textContent('#updreq'), /Ask Oliver for the install link\./);
    await context.close();
  });

  test('foreground re-check removes the overlay once the config matches', async () => {
    const { context, page } = await open({ ...OK, config: 'https://new.test' });
    assert.ok(await overlay(page));
    await context.unroute('https://box.test/cycle/app/config.js');
    await context.route('https://box.test/cycle/app/config.js', (route) => route.fulfill({ contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: 'window.CYCLE_CONFIG = {"supabaseUrl":"https://x.test","boxUrl":"https://box.test/cycle"};' }));
    await page.evaluate(() => window.cycleNative.foreground());
    await page.waitForFunction(() => !document.getElementById('updreq'), null, { timeout: 3000 });
    await context.close();
  });
});
