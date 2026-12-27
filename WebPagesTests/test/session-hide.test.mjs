// Hiding Recent rows (session.html): swiping right hides at once with an Undo toast, long press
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
/** Mouse drag across a row, starting at `from` (fraction of the row width) and moving dx. */
async function dragRow(page, name, dx, { from = 0.25, release = true } = {}) {
  const b = await row(page, name).boundingBox();
  const x = b.x + b.width * from;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  if (release) await page.mouse.up();
}
const swipeHide = (page, name) => dragRow(page, name, 260);
const until = async (fn) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('condition never held'); };
const refresh = async (page) => { await page.click('#gl-refresh-btn'); await page.waitForFunction(() => !document.getElementById('gl-refresh-btn').classList.contains('spinning')); };
const detailOpen = (page) => page.evaluate(() => document.body.classList.contains('detail-mode'));
/** Types into the search popup, opening it from the header first. */
const search = async (page, q) => { if (!await page.locator('#search-pop').isVisible()) await page.click('#list-search-btn'); await page.fill('#session-recent-search', q); };
const menuLabel = (page) => page.locator('#list-menu-btn b').textContent();
const longPress = async (page, name) => {
  const b = await row(page, name).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await page.mouse.down();
  await page.clock.fastForward(500);
};

test('swipe right hides at once into Hidden with a toast, sends claude-pin on, and Undo reverses both', async () => {
  const { context, page, h } = await setup(ALL);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await swipeHide(page, DONE.name);
  assert.equal(await groupOf(page, DONE.name), 'Hidden');
  assert.match(await toast(page).textContent(), /^Hidden launcher - icon picker\s*Undo$/);
  assert.equal(await detailOpen(page), false, 'the swipe must not open the session');
  assert.deepEqual(await store(page, UNTIL), {});
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins, [{ id: DONE.sessionId, on: true }]);
  await toast(page).locator('button').click();
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins[1], { id: DONE.sessionId, on: false });
  await context.close();
});

test('offline: the hide still shows at once, the write stays queued, and goes out after online', async () => {
  const { context, page, h } = await setup(ALL);
  h.pinStatus = 0;
  await swipeHide(page, DONE.name);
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
  await swipeHide(page, DONE.name);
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
  assert.deepEqual(await menu.allTextContents(), ['No limit', '1 hour', '3 hours', 'Tomorrow', '1 week']);
  await page.mouse.up();
  assert.equal(await groupOf(page, DONE.name), 'Completed', 'releasing the long press must not also hide');
  assert.equal(await page.locator('#hide-menu-backdrop').isVisible(), true);
  await menu.nth(1).click();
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

test('swipe right on a hidden row unhides just that row, with an Unhid toast and Undo', async () => {
  const { context, page } = await setup(ALL, { seed: seedHidden([DONE, DONE2]) });
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  await swipeHide(page, DONE.name);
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
  await swipeHide(page, DONE2.name);
  await until(() => h.pins.length === 1);
  h.sessions = h.sessions.map((s) => ({ ...s, claudePinned: false }));
  await refresh(page);
  assert.equal(await groupOf(page, DONE2.name), 'Hidden');
  await context.close();
});

test('a colored session goes to Hidden and comes back when the color is cleared, background and Terminal, nothing written back', async () => {
  const { context, page, h } = await setup(ALL.map((s) => ({ ...s, claudePinned: false, colorHidden: false })));
  const shown = [await groupOf(page, DONE.name), await groupOf(page, TERMINAL.name)];
  assert.ok(!shown.includes('Hidden'));
  const color = (on) => { h.sessions = h.sessions.map((s) => ([DONE.sessionId, TERMINAL.sessionId].includes(s.sessionId) ? { ...s, colorHidden: on } : s)); };
  color(true);
  await refresh(page);
  assert.deepEqual([await groupOf(page, DONE.name), await groupOf(page, TERMINAL.name)], ['Hidden', 'Hidden']);
  color(false);
  await refresh(page);
  assert.deepEqual([await groupOf(page, DONE.name), await groupOf(page, TERMINAL.name)], shown);
  assert.deepEqual(h.pins, []);
  await context.close();
});

test('unhiding a colored Terminal row sends on:false and holds against a stale read; a hand-hidden Terminal row is never unhidden by the box', async () => {
  const { context, page, h } = await setup(ALL.map((s) => ({ ...s, claudePinned: false, colorHidden: s.sessionId === TERMINAL.sessionId })));
  assert.equal(await groupOf(page, TERMINAL.name), 'Hidden');
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  h.pinStatus = 0;
  await swipeHide(page, TERMINAL.name);
  assert.notEqual(await groupOf(page, TERMINAL.name), 'Hidden');
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins[0], { id: TERMINAL.sessionId, on: false });
  await refresh(page);
  assert.notEqual(await groupOf(page, TERMINAL.name), 'Hidden', 'the queued unhide wins over the stale colorHidden');
  h.pinStatus = 200;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => Object.keys(await store(page, QUEUE)).length === 0);
  const color = (on) => { h.sessions = h.sessions.map((s) => ({ ...s, colorHidden: on && s.sessionId === TERMINAL.sessionId })); };
  color(false);
  await refresh(page);
  await swipeHide(page, TERMINAL.name);
  await refresh(page);
  assert.equal(await groupOf(page, TERMINAL.name), 'Hidden');
  color(true); // hidden by hand, colored later: the unhide must still reach the box, or the next read hides it again
  await refresh(page);
  const sent = h.pins.length;
  await page.locator('#recent-list, body').getByText('Unhide all').first().click();
  await until(() => h.pins.length > sent);
  assert.deepEqual(h.pins[h.pins.length - 1], { id: TERMINAL.sessionId, on: false });
  await context.close();
});

test('Undo of a colored Terminal row\'s unhide puts the color hide back: clearing the color still unhides it', async () => {
  const { context, page, h } = await setup(ALL.map((s) => ({ ...s, claudePinned: false, colorHidden: s.sessionId === TERMINAL.sessionId })));
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  await swipeHide(page, TERMINAL.name);
  await until(() => h.pins.length === 1);
  await toast(page).getByText('Undo').click();
  await until(() => h.pins.length === 2);
  assert.deepEqual(h.pins.map((p) => p.on), [false, true]);
  assert.equal(await groupOf(page, TERMINAL.name), 'Hidden');
  h.sessions = h.sessions.map((s) => ({ ...s, colorHidden: false }));
  await refresh(page);
  assert.notEqual(await groupOf(page, TERMINAL.name), 'Hidden');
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
  assert.deepEqual(order.slice(-3), ['gl-recent-until', 'gl-recent-glyph', 'gl-recent-age']);
  assert.equal(await page.locator('.gl-row-hide').count(), 0, 'no eye buttons');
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
  await search(page, 'icon picker');
  const action = page.locator('#session-search-results .gl-recent-group-head.static .gl-recent-group-action');
  assert.equal(await action.count(), 1);
  await action.click();
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.equal(await page.locator('.gl-recent-group-label', { hasText: 'Hidden' }).count(), 0);
  await context.close();
});

test('while the toast shows the list gets bottom padding of toast height + 16, and loses it when the toast goes', async () => {
  const { context, page } = await setup(ALL);
  await swipeHide(page, DONE.name);
  const pad = await page.locator('#session-recent-list').evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom));
  const th = await toast(page).evaluate((e) => e.offsetHeight);
  assert.equal(pad, th + 16);
  await page.clock.fastForward(10000);
  assert.equal(await page.locator('#session-recent-list').evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom)), 0);
  await context.close();
});

test('a short rightward drag snaps back and hides nothing', async () => {
  const { context, page, h } = await setup(ALL);
  await dragRow(page, DONE.name, 60);
  await page.waitForTimeout(300);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.equal(await row(page, DONE.name).evaluate((e) => e.style.transform), '');
  assert.equal(await detailOpen(page), false);
  assert.deepEqual(h.pins, []);
  await context.close();
});

test('the backing says Hide at the left on the accent colour while dragging right, Close on red at the right dragging left', async () => {
  const { context, page } = await setup(ALL);
  const other = await setup(ALL);
  const back = (pg) => row(pg, DONE.name).evaluate((e) => { const b = e.parentElement.querySelector('.gl-swipe-back'); const cs = getComputedStyle(b); return { text: b.textContent, justify: cs.justifyContent, bg: cs.backgroundColor }; });
  await dragRow(page, DONE.name, 120, { release: false });
  const hide = await back(page);
  await dragRow(other.page, DONE.name, -120, { from: 0.7, release: false });
  const close = await back(other.page);
  await other.context.close();
  assert.equal(hide.text, 'Hide');
  assert.equal(hide.justify, 'flex-start');
  assert.equal(close.text, 'Close');
  assert.equal(close.justify, 'flex-end');
  assert.notEqual(hide.bg, close.bg);
  await context.close();
});

test('a rightward drag starting within 30px of the left edge does nothing', async () => {
  const { context, page, h } = await setup(ALL, { viewport: { width: 390, height: 844 } });
  const b = await row(page, DONE.name).boundingBox();
  await page.mouse.move(20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(280, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.deepEqual(h.pins, []);
  await context.close();
});

test('a busy row and a Terminal row can be hidden by swipe, but a left swipe does not close a Terminal row', async () => {
  const { context, page, h } = await setup(ALL);
  await dragRow(page, TERMINAL.name, -260, { from: 0.7 });
  assert.equal(await toast(page).isVisible(), false);
  assert.equal(await groupOf(page, TERMINAL.name) !== 'Hidden', true);
  await swipeHide(page, WORKING.name);
  await swipeHide(page, TERMINAL.name);
  assert.equal(await groupOf(page, WORKING.name), 'Hidden');
  assert.equal(await groupOf(page, TERMINAL.name), 'Hidden');
  await until(() => h.pins.length === 1);
  assert.deepEqual(h.pins, [{ id: WORKING.sessionId, on: true }], 'Terminal hides locally only');
  await context.close();
});

test('long press on the row opens the menu under the press point and the release does not open the session', async () => {
  const { context, page } = await setup(ALL);
  await longPress(page, DONE.name);
  assert.equal(await page.locator('#hide-menu-backdrop').isVisible(), true);
  const m = await page.locator('#hide-menu').boundingBox();
  const b = await row(page, DONE.name).boundingBox();
  assert.ok(m.y >= b.y, 'menu starts at the press, not above the row');
  await page.mouse.up();
  assert.equal(await detailOpen(page), false);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  await context.close();
});

test('a press that moves more than 10px is not a long press', async () => {
  const { context, page } = await setup(ALL);
  const b = await row(page, DONE.name).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2 + 14, { steps: 3 });
  await page.clock.fastForward(600);
  await page.mouse.up();
  assert.equal(await page.locator('#hide-menu-backdrop').isVisible(), false);
  await context.close();
});

const pickHideTime = async (page, label) => {
  await page.click('#list-menu-btn');
  await page.locator('#list-times .list-chip', { hasText: label }).click();
  await page.mouse.click(5, 5); // the backdrop, above the sheet
  assert.equal(await page.locator('#list-menu').isVisible(), false);
};

test('the menu time chips set the time every swipe hide uses, survives a reload, and No limit turns it off', async () => {
  const { context, page } = await setup(ALL);
  await pickHideTime(page, '1 hour');
  assert.equal(await menuLabel(page), '1h');
  assert.equal(await groupOf(page, DONE.name), 'Completed', 'setting the time hides nothing');
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await page.click('#gl-tab-list');
  assert.equal(await menuLabel(page), '1h');
  await dragRow(page, DONE.name, 260, { release: false });
  assert.equal(await row(page, DONE.name).evaluate((e) => e.parentElement.querySelector('.gl-swipe-back').textContent), 'Hide 1h');
  await page.mouse.up();
  assert.match(await toast(page).textContent(), /^Hidden 1h · launcher - icon picker/);
  const now = await page.evaluate(() => Date.now());
  const end = (await store(page, UNTIL))[DONE.sessionId];
  assert.ok(end > now + 3500e3 && end <= now + 3600e3);
  await pickHideTime(page, 'No limit');
  assert.equal(await menuLabel(page), '');
  await swipeHide(page, DONE2.name);
  assert.deepEqual(Object.keys(await store(page, UNTIL)), [DONE.sessionId], 'already hidden rows keep their time, new ones get none');
  await page.clock.fastForward(3600e3 + 2000);
  assert.equal(await groupOf(page, DONE.name), 'Completed');
  assert.equal(await groupOf(page, DONE2.name), 'Hidden');
  await context.close();
});

test('a hold on a switcher cell offers every hide time; one tap hides for that time, whatever the set time is, and Unhide brings it back', async () => {
  const { context, page } = await setup(ALL);
  await pickHideTime(page, '3 hours');
  await row(page, DONE.name).click();
  const hold = async () => {
    const b = await page.locator(`#sw-cells [data-session-id="${DONE2.sessionId}"]`).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.clock.fastForward(700);
    await page.mouse.up();
    await page.clock.fastForward(400);
  };
  await hold();
  const times = page.locator('#sw-menu-times button');
  assert.deepEqual(await times.allTextContents(), ['∞', '1h', '3h', 'Tmrw', '1w']);
  const boxes = await times.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width >= 44, r.height >= 44, r.top, r.right <= innerWidth - 16]; }));
  boxes.forEach((x) => assert.deepEqual(x, [true, true, boxes[0][2], true]));
  await times.filter({ hasText: '1w' }).click();
  assert.equal(await page.locator('#sw-menu').isVisible(), false);
  const now = await page.evaluate(() => Date.now());
  const end = (await store(page, UNTIL))[DONE2.sessionId];
  assert.ok(end > now + 7 * 86400e3 - 60e3 && end <= now + 7 * 86400e3);
  assert.equal(await menuLabel(page), '3h', 'the set time is untouched');
  await hold();
  assert.equal(await page.locator('#sw-menu-times').isVisible(), false);
  await page.click('#sw-menu-hide');
  assert.deepEqual(await store(page, UNTIL), {});
  await context.close();
});

test('Undo of an unhide puts the time left back', async () => {
  const end = NOW + 5 * 3600e3;
  const { context, page } = await setup(ALL, { seed: timedSeed([DONE], DONE.sessionId, end) });
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click();
  await swipeHide(page, DONE.name);
  assert.deepEqual(await store(page, UNTIL), {});
  await toast(page).locator('button').click();
  assert.deepEqual(await store(page, UNTIL), { [DONE.sessionId]: end });
  await context.close();
});

test('a long-press time is for that row only, and the menu chips afterwards sets the default without hiding a row', async () => {
  const { context, page } = await setup(ALL);
  await longPress(page, DONE.name);
  await page.mouse.up();
  await page.locator('#hide-menu button', { hasText: '1 hour' }).click();
  assert.equal(await menuLabel(page), '');
  await swipeHide(page, DONE2.name);
  assert.deepEqual(Object.keys(await store(page, UNTIL)), [DONE.sessionId]);
  const before = await store(page, UNTIL);
  await pickHideTime(page, '1 week');
  assert.deepEqual(await store(page, UNTIL), before);
  assert.equal(await menuLabel(page), '1w');
  await context.close();
});
