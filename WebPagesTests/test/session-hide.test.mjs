// Hide button on Recent rows (session.html): tap hides at once with an Undo toast, long press
// picks a time, the Hidden group unhides one or all, and a non-interactive session's hide is
// mirrored to Claude Code's pin through POST /sessions/<id>/claude-pin (queued offline, reconciled
// from /sessions/recent). Harness as session-swipe-close.test.mjs; time is Playwright's fake clock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildMockBridgeScript } from './mock-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SESSION_URL = 'file://' + path.join(HERE, '../../Modules/WebPages/session.html');
const API_BASE = 'http://192.0.2.77:8302';
const HIDDEN = 'gl-session-hidden-v1';
const UNTIL = 'gl-session-hide-until-v1';
const QUEUE = 'gl-session-claude-pin-queue-v1';
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => { const c = await newContext(options); c.setDefaultTimeout(8000); return c; };
});
after(async () => { await browser.close(); });

const NOW = Date.now();
const S = (id, name, state, ageMin, over = {}) => ({
  id: id.slice(0, 8), sessionId: id, name, project: 'p', state, kind: 'background',
  startedAt: NOW - 3 * 3600e3, activityAt: NOW - ageMin * 60e3, ...over,
});
const DONE = S('d0000000-0000-4000-8000-000000000002', 'launcher - icon picker', 'done', 10);
const DONE2 = S('d0000000-0000-4000-8000-000000000003', 'scenario simulator eval calibration', 'done', 40);
const WORKING = S('a0000000-0000-4000-8000-000000000004', 'picnic - did we actually delete the photos', 'working', 1);
const TERMINAL = S('e0000000-0000-4000-8000-000000000005', 'a terminal session', 'idle', 20, { kind: 'interactive' });
const ALL = [WORKING, DONE, DONE2, TERMINAL];

const seedHidden = (rows) => `(function () {
  if (localStorage.getItem('${HIDDEN}') !== null) return;
  var rows = ${JSON.stringify(rows)};
  var m = {}; rows.forEach(function (r) { m[r.sessionId] = r; });
  localStorage.setItem('${HIDDEN}', JSON.stringify(m));
  localStorage.setItem('gl-session-claude-pin-migrated-v1', '1');
  localStorage.setItem('gl-session-collapsed-v1', JSON.stringify({ Hidden: 1 }));
})();`;

/** h.pins collects every claude-pin POST as {id, on}; h.pinStatus decides the reply (0 = network failure). */
async function setup(sessions, { seed, viewport = { width: 390, height: 844 } } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  if (seed) await context.addInitScript(seed);
  const h = { sessions: sessions.map((s) => ({ ...s })), pins: [], pinStatus: 200 };
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/recent*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: h.sessions, live: h.sessions.map((s) => s.sessionId) }) }));
  await context.route(new RegExp(`${API_BASE}/sessions/[^/]+/claude-pin`), (r) => {
    const id = r.request().url().split('/sessions/')[1].split('/')[0];
    h.pins.push({ id, on: JSON.parse(r.request().postData()).on });
    if (h.pinStatus === 0) return r.abort('connectionrefused');
    return r.fulfill({ status: h.pinStatus, contentType: 'application/json', body: JSON.stringify(h.pinStatus === 200 ? { ok: true } : { error: 'bad' }) });
  });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(SESSION_URL);
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  return { context, page, h };
}

const row = (page, name) => page.locator('#session-recent-list .gl-row', { hasText: name });
const groupOf = (page, name) => page.evaluate((n) => {
  const r = [...document.querySelectorAll('#session-recent-list .gl-row')].find((e) => e.textContent.includes(n));
  return r ? r.closest('.gl-recent-group').querySelector('.gl-recent-group-label').textContent : null;
}, name);
const toast = (page) => page.locator('#gl-close-toast');
const store = (page, k) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), k);
const hideBtn = (page, name) => row(page, name).locator('.gl-row-hide');
const until = async (fn) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('condition never held'); };
const refresh = async (page) => { await page.click('#gl-refresh-btn'); await page.waitForFunction(() => !document.getElementById('gl-refresh-btn').classList.contains('spinning')); };
const detailOpen = (page) => page.evaluate(() => document.body.classList.contains('detail-mode'));
const longPress = async (page, name) => {
  const b = await hideBtn(page, name).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.clock.fastForward(500);
};

test('tap hides at once into Hidden with a toast, sends claude-pin on, and Undo reverses both', async () => {
  const { context, page, h } = await setup(ALL);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await hideBtn(page, DONE.name).click();
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  assert.match(await toast(page).textContent(), /^Hidden launcher - icon picker\s*Undo$/);
  assert.equal(await detailOpen(page), false, 'the tap must not open the session');
  assert.deepEqual(await store(page, UNTIL), {});
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins, [{ id: DONE.sessionId, on: true }]);
  await toast(page).locator('button').click();
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins[1], { id: DONE.sessionId, on: false });
  await context.close();
});

test('the hide button is at least 44 wide and tall and never makes a row taller', async () => {
  const { context, page } = await setup(ALL);
  const withBtn = await row(page, DONE.name).boundingBox();
  const b = await hideBtn(page, DONE.name).boundingBox();
  assert.ok(b.width >= 44 && b.height >= 44, JSON.stringify(b));
  await page.evaluate(() => document.querySelectorAll('.gl-row-hide').forEach((e) => { e.style.display = 'none'; }));
  const without = await row(page, DONE.name).boundingBox();
  assert.equal(withBtn.height, without.height);
  await context.close();
});

test('offline: the hide still shows at once, the write stays queued, and goes out after online', async () => {
  const { context, page, h } = await setup(ALL);
  h.pinStatus = 0;
  await hideBtn(page, DONE.name).click();
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  assert.deepEqual(Object.keys(await store(page, QUEUE)), [DONE.sessionId]);
  await until(() => h.pins.length >= 1);
  h.pinStatus = 200;
  const sent = h.pins.length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(() => h.pins.length > sent);
  assert.deepEqual(h.pins[h.pins.length - 1], { id: DONE.sessionId, on: true });
  await until(async () => Object.keys(await store(page, QUEUE)).length === 0);
  await context.close();
});

test('a 5xx keeps the queued write; a 404 drops it', async () => {
  const { context, page, h } = await setup(ALL);
  h.pinStatus = 500;
  await hideBtn(page, DONE.name).click();
  await until(() => h.pins.length === 1);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(Object.keys(await store(page, QUEUE)), [DONE.sessionId]);
  h.pinStatus = 404;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => Object.keys(await store(page, QUEUE)).length === 0);
  await context.close();
});

test('long press opens the time menu without hiding; 1 hour hides until then, shows the time left, and the row returns on expiry', async () => {
  const { context, page, h } = await setup(ALL);
  await longPress(page, DONE.name);
  const menu = page.locator('#hide-menu button');
  assert.deepEqual(await menu.allTextContents(), ['1 hour', '3 hours', 'Tomorrow', '1 week']);
  await page.mouse.up();
  assert.equal(await groupOf(page, DONE.name), 'Completed', 'releasing the long press must not also hide');
  assert.equal(await page.locator('#hide-menu-backdrop').isVisible(), true);
  await menu.nth(0).click();
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  const end = (await store(page, UNTIL))[DONE.sessionId];
  const now = await page.evaluate(() => Date.now());
  assert.ok(end > now + 3500e3 && end <= now + 3600e3 + 1000);
  assert.equal(await row(page, DONE.name).locator('.gl-recent-until').textContent(), '1h');
  await until(() => h.pins.length === 1);
  await page.clock.fastForward(3600e3 + 2000);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.deepEqual(await store(page, UNTIL), {});
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins[1], { id: DONE.sessionId, on: false });
  await context.close();
});

test('Tomorrow ends at the next day 9:00 local; 1 week shows as 7d', async () => {
  const { context, page } = await setup(ALL);
  await longPress(page, DONE.name);
  await page.mouse.up();
  await page.locator('#hide-menu button', { hasText: 'Tomorrow' }).click();
  const t = new Date((await store(page, UNTIL))[DONE.sessionId]);
  const now = new Date(await page.evaluate(() => Date.now()));
  assert.equal(t.getHours(), 9);
  assert.equal(t.getMinutes(), 0);
  assert.equal(t.getDate(), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getDate());
  await longPress(page, DONE2.name);
  await page.mouse.up();
  await page.locator('#hide-menu button', { hasText: '1 week' }).click();
  assert.equal(await row(page, DONE2.name).locator('.gl-recent-until').textContent(), '7d');
  await context.close();
});

test('an expiry already in the past is undone on load, and on:false is sent', async () => {
  const seed = `(function () {
    if (localStorage.getItem('${HIDDEN}') !== null) return;
    var r = ${JSON.stringify(DONE)};
    localStorage.setItem('${HIDDEN}', JSON.stringify({ [r.sessionId]: r }));
    localStorage.setItem('${UNTIL}', JSON.stringify({ [r.sessionId]: Date.now() - 1000 }));
    localStorage.setItem('gl-session-claude-pin-migrated-v1', '1');
  })();`;
  const { context, page, h } = await setup(ALL, { seed });
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins[0], { id: DONE.sessionId, on: false });
  await context.close();
});

test('Unhide all empties Hidden and sends on:false for each non-interactive row only', async () => {
  const { context, page, h } = await setup(ALL, { seed: seedHidden([DONE, DONE2, TERMINAL]) });
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  // Folded, the header (with Unhide all) still shows.
  assert.equal(await page.locator('.gl-recent-group.collapsed .gl-recent-group-action').isVisible(), true);
  await page.locator('.gl-recent-group-action', { hasText: 'Unhide all' }).click();
  assert.equal(await page.locator('.gl-recent-group-label', { hasText: 'Hidden' }).count(), 0);
  assert.deepEqual(Object.keys(await store(page, HIDDEN)), []);
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins.map((p) => p.id).sort(), [DONE.sessionId, DONE2.sessionId].sort());
  assert.ok(h.pins.every((p) => p.on === false));
  await context.close();
});

test('Unhide on a hidden row unhides just that row', async () => {
  const { context, page } = await setup(ALL, { seed: seedHidden([DONE, DONE2]) });
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  await hideBtn(page, DONE.name).click();
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.equal(await groupOf(page, DONE2.name), 'Hidden');
  await context.close();
});

test('reconcile: a fresh list hides claudePinned:true rows, unhides claudePinned:false ones, and a queued write blocks it', async () => {
  const { context, page, h } = await setup(ALL);
  h.sessions = h.sessions.map((s) => (s.sessionId === DONE.sessionId ? { ...s, claudePinned: true } : s));
  await refresh(page);
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  assert.deepEqual(h.pins, [], 'a box-driven hide is not written back');
  h.sessions = h.sessions.map((s) => (s.sessionId === DONE.sessionId ? { ...s, claudePinned: false } : s));
  await refresh(page);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  // A phone hide whose write the box has not taken: the stale claudePinned:false must not undo it.
  h.pinStatus = 0;
  await hideBtn(page, DONE2.name).click();
  await until(() => h.pins.length === 1);
  h.sessions = h.sessions.map((s) => ({ ...s, claudePinned: false }));
  await refresh(page);
  assert.equal(await groupOf(page, DONE2.name), 'Hidden');
  await context.close();
});

test('migration: rows hidden before the box mirrored it get on:true queued, a Terminal row does not', async () => {
  const seed = `(function () {
    if (localStorage.getItem('${HIDDEN}') !== null) return;
    var rows = ${JSON.stringify([DONE, TERMINAL])};
    var m = {}; rows.forEach(function (r) { m[r.sessionId] = r; });
    localStorage.setItem('${HIDDEN}', JSON.stringify(m));
  })();`;
  const { context, page, h } = await setup(ALL.map((s) => ({ ...s, claudePinned: false })), { seed });
  assert.equal(await groupOf(page, DONE.name), 'Hidden', 'the first reconcile must not unhide it');
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins, [{ id: DONE.sessionId, on: true }]);
  await context.close();
});

test('dragging from the hide button starts no row swipe and opens nothing', async () => {
  const { context, page } = await setup(ALL);
  const b = await hideBtn(page, DONE.name).boundingBox();
  await page.mouse.move(b.x + 20, b.y + 20);
  await page.mouse.down();
  await page.mouse.move(b.x - 200, b.y + 20, { steps: 6 });
  await page.mouse.up();
  assert.equal(await detailOpen(page), false);
  assert.equal(await row(page, DONE.name).count(), 1);
  await context.close();
});

const timedSeed = (rows, id, at) => seedHidden(rows) + `
(function () { if (!localStorage.getItem('${UNTIL}')) localStorage.setItem('${UNTIL}', JSON.stringify({ '${id}': ${at} })); })();`;

test('an untimed hidden row has no time-left element and its glyph and age sit where a shown row'+"'"+'s do; a timed one puts the time before the glyph', async () => {
  const { context, page } = await setup(ALL, { seed: timedSeed([DONE, DONE2], DONE2.sessionId, NOW + 2 * 3600e3) });
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  assert.equal(await row(page, DONE.name).locator('.gl-recent-until').count(), 0);
  const x = (name, sel) => row(page, name).locator(sel).evaluate((e) => e.getBoundingClientRect().left);
  const shown = await page.evaluate(() => [...document.querySelectorAll('#session-recent-list .gl-row')].find((r) => r.textContent.includes('a terminal session')).querySelector('.gl-recent-glyph').getBoundingClientRect().left);
  assert.equal(await x(DONE.name, '.gl-recent-glyph'), shown);
  assert.equal(await x(DONE2.name, '.gl-recent-glyph'), shown);
  const order = await row(page, DONE2.name).evaluate((r) => [...r.children].map((c) => c.className.split(' ')[0]));
  assert.deepEqual(order.slice(-4), ['gl-recent-until', 'gl-recent-glyph', 'gl-recent-age', 'gl-row-hide']);
  await context.close();
});

test('Unhide all shows Unhid n; Undo restores every row with its expiry and sends on:true', async () => {
  const end = NOW + 5 * 3600e3;
  const { context, page, h } = await setup(ALL, { seed: timedSeed([DONE, DONE2, TERMINAL], DONE.sessionId, end) });
  await page.locator('.gl-recent-group-action', { hasText: 'Unhide all' }).click();
  assert.match(await toast(page).textContent(), /^Unhid 3\s*Undo$/);
  assert.deepEqual(await store(page, UNTIL), {});
  await until(() => h.pins.length === 2);
  h.pins.length = 0;
  await toast(page).locator('button').click();
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  assert.equal(await groupOf(page, TERMINAL.name), 'Hidden');
  assert.deepEqual(await store(page, UNTIL), { [DONE.sessionId]: end });
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins.map((p) => p.id).sort(), [DONE.sessionId, DONE2.sessionId].sort());
  assert.ok(h.pins.every((p) => p.on === true));
  await context.close();
});

test('Unhide all is tappable under a search query (static header) and the folded Hidden group', async () => {
  const { context, page } = await setup(ALL, { seed: seedHidden([DONE, DONE2]) });
  await page.fill('#session-recent-search', 'icon picker');
  assert.equal(await page.locator('.gl-recent-group-head.static .gl-recent-group-action').count(), 1);
  await page.locator('.gl-recent-group-head.static .gl-recent-group-action').click();
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.equal(await page.locator('.gl-recent-group-label', { hasText: 'Hidden' }).count(), 0);
  await context.close();
});

test('while the toast shows the list gets bottom padding of toast height + 16, and loses it when the toast goes', async () => {
  const { context, page } = await setup(ALL);
  await hideBtn(page, DONE.name).click();
  const pad = await page.locator('#session-recent-list').evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom));
  const th = await toast(page).evaluate((e) => e.offsetHeight);
  assert.equal(pad, th + 16);
  await page.clock.fastForward(10000);
  assert.equal(await page.locator('#session-recent-list').evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom)), 0);
  await context.close();
});
