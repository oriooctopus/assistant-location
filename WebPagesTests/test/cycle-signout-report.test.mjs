// Forced sign-outs are reported to the box (POST /signout/report) so Oliver hears when Esme is signed out. Loads cycle-store.js with
// a fake native bridge (or plain web mode) and a fake box. A tap on Sign out reports nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './cycle-load.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web');
const user = { id: 'u1', email: 'a@b.test' };
const flush = () => new Promise((r) => setTimeout(r, 60));

// opts: platform 'native'|'web', refresh 'reject'|'ok', creds, pwd, box 'up'|'down'|status number
function load({ platform = 'native', refresh = 'reject', creds = null, pwd = 'reject', box = 'up', kv0 = {}, session = true } = {}) {
  const reports = [], native = { creds, kv: { ...kv0 } };
  globalThis.window = globalThis;
  globalThis.addEventListener = () => {}; globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
  globalThis.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test/cycle' };
  if (platform === 'native') {
    globalThis.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => queueMicrotask(() => {
      let r = null;
      if (cmd === 'store.get') r = native.kv[args.key] ?? null;
      else if (cmd === 'store.set') native.kv[args.key] = args.value;
      else if (cmd === 'creds.get') r = native.creds;
      else if (cmd === 'creds.clear') native.creds = null;
      else if (cmd === 'notify.cancel') { /* nothing scheduled */ }
      else if (cmd === 'app.info') r = { native: 7 };
      else throw new Error('unexpected bridge cmd ' + cmd);
      globalThis.__cycleReply(id, r, null);
    }) } } };
  } else {
    delete globalThis.webkit;
    const ls = {};
    for (const k in native.kv) ls['cycle:' + k] = native.kv[k];
    globalThis.localStorage = { getItem: (k) => ls[k] ?? null, setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; }};
    Object.defineProperty(globalThis.localStorage, 'length', { get: () => Object.keys(ls).length });
    native.kv = new Proxy({}, { get: (_, k) => ls['cycle:' + k] ?? null });
  }
  const st = { box };
  globalThis.fetch = async (url, o) => {
    if (url.includes('/auth/v1/token?grant_type=refresh_token')) return refresh === 'reject'
      ? { ok: false, status: 400, json: async () => ({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }) }
      : { ok: true, status: 200, json: async () => ({ access_token: 'n', refresh_token: 'n', expires_in: 3600, user }) };
    if (url.includes('/auth/v1/token?grant_type=password')) return { ok: false, status: 400, json: async () => ({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }) };
    if (url === 'https://box.test/cycle/signout/report') {
      if (st.box === 'down') throw new TypeError('Load failed');
      reports.push(JSON.parse(o.body));
      return { ok: typeof st.box !== 'number', status: typeof st.box === 'number' ? st.box : 200, json: async () => ({}) };
    }
    if (url.includes('/rest/v1/') || url.includes('box.test')) return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '[]', json: async () => [] };
    throw new Error('unexpected fetch ' + url);
  };
  vm.runInThisContext(fs.readFileSync(path.join(dir, 'cycle-store.js'), 'utf8') + '\n;globalThis.__store = CycleStore;', { filename: 'cycle-store.js' });
  const store = globalThis.__store;
  if (session) store.S.session = { access_token: 'old', refresh_token: 'rtOld', expires_at: Date.now() / 1000 + 5, user };
  globalThis.__native = native;
  return { store, reports, native, ctl: st };
}

test('forced sign-out (refresh rejected, no password) reports uid, reason, platform and app version once, and empties the queue', async () => {
  const { store, reports, native } = load();
  await assert.rejects(store.api('GET', 'items?select=*'), /Invalid Refresh Token/);
  await flush();
  assert.equal(reports.length, 1);
  const { opId, at, ...rest } = reports[0];
  assert.deepEqual(rest, { uid: 'u1', reason: 'refresh rejected: refresh_token_not_found', platform: 'native', appVersion: '7' });
  assert.ok(opId && Date.parse(at));
  assert.equal(native.kv.signoutReports, '[]');
});

test('forced sign-out because the stored password was rejected reports that reason', async () => {
  const { store, reports } = load({ creds: { email: 'a@b.test', password: 'old' } });
  await assert.rejects(store.api('GET', 'items?select=*'), /Invalid login credentials/);
  await flush();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reason, 'stored password rejected: invalid_credentials');
});

test('web build reports platform web with no app version', async () => {
  const { store, reports } = load({ platform: 'web' });
  await assert.rejects(store.api('GET', 'items?select=*'), /Invalid Refresh Token/);
  await flush();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].platform, 'web'); assert.equal(reports[0].appVersion, null);
});

test('box unreachable: the report stays queued in kv, and is delivered once, later', async () => {
  const { store, reports, native, ctl } = load({ box: 'down' });
  await assert.rejects(store.api('GET', 'items?select=*'), /Invalid Refresh Token/);
  await flush();
  assert.equal(reports.length, 0);
  assert.equal(JSON.parse(native.kv.signoutReports).length, 1);
  ctl.box = 'up';
  await store.flushSignoutReports();
  assert.equal(reports.length, 1);
  assert.equal(native.kv.signoutReports, '[]');
});

test('a 5xx from the box keeps the report queued; a 400 drops it', async () => {
  const a = load({ box: 503 });
  await assert.rejects(a.store.api('GET', 'items?select=*'), /Invalid Refresh Token/); await flush();
  assert.equal(JSON.parse(a.native.kv.signoutReports).length, 1);
  const b = load({ box: 400 });
  await assert.rejects(b.store.api('GET', 'items?select=*'), /Invalid Refresh Token/); await flush();
  assert.equal(b.native.kv.signoutReports, '[]');
});

test('tapping Sign out reports nothing', async () => {
  const { store, reports, native } = load({ refresh: 'ok' });
  await store.signOut();
  await flush();
  assert.equal(reports.length, 0);
  assert.equal(native.kv.signoutReports ?? null, null);
  assert.equal(native.kv.lastUid ?? null, null);
});

test('start with no session but a remembered signed-in user reports session missing, once', async () => {
  const { store, reports, native } = load({ session: false, kv0: { lastUid: 'u9' } });
  await store.boot(); await flush();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].uid, 'u9'); assert.equal(reports[0].reason, 'session missing on start');
  assert.equal(native.kv.lastUid ?? null, null);
  await store.boot(); await flush();
  assert.equal(reports.length, 1);
});

test('a fresh install with no session and no remembered user reports nothing', async () => {
  const { store, reports } = load({ session: false });
  await store.boot(); await flush();
  assert.equal(reports.length, 0);
});
