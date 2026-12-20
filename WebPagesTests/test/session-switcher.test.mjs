// Session switcher row + queue mode in session.html (docked above the reply row in the detail view).
// Same harness as session.test.mjs: mocked GL bridge, page.route() for /sessions/*, file:// page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildMockBridgeScript } from './mock-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SESSION_URL = 'file://' + path.join(HERE, '../../Modules/WebPages/session.html');
const API_BASE = 'http://192.0.2.77:8302';
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => { const c = await newContext(options); c.setDefaultTimeout(8000); return c; };
});
after(async () => { await browser.close(); });

const NOW = Date.now();
const S = (id, name, state, ageMin, over = {}) => ({
  id, sessionId: id, name, project: 'p', state, kind: 'background',
  startedAt: NOW - 3 * 3600e3, activityAt: NOW - ageMin * 60e3, ...over,
});
// Oldest first inside a group: blocked-old before blocked-new; done-old before done-new.
const BLOCKED_NEW = S('b-new', 'launcher - session toggle design', 'blocked', 5);
const BLOCKED_OLD = S('b-old', 'together - add chips button', 'blocked', 50);
const DONE_NEW = S('d-new', 'launcher - icon picker', 'done', 10);
const DONE_OLD = S('d-old', 'scenario simulator eval calibration', 'done', 40);
const WORKING = S('w-1', 'picnic - did we actually delete the photos', 'working', 1);

async function setup(sessions, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  if (opts.initScript) await context.addInitScript(opts.initScript);
  const h = { sessions: sessions.map((s) => ({ ...s })), replies: [], offline: false };
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/recent*`, (r) => {
    if (h.offline) return r.abort('connectionrefused');
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: h.sessions, live: h.sessions.map((s) => s.sessionId) }) });
  });
  await context.route(new RegExp(`${API_BASE}/sessions/[^/]+/transcript`), (r) => {
    if (h.offline) return r.abort('connectionrefused');
    const id = r.request().url().split('/sessions/')[1].split('/')[0];
    const s = h.sessions.find((x) => x.sessionId === id);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      session: s, truncated: false,
      messages: [{ uuid: 'm-' + id, role: 'assistant', text: 'transcript of ' + id, tools: [], at: '2026-10-04T10:01:00Z' }],
    }) });
  });
  await context.route(new RegExp(`${API_BASE}/sessions/[^/]+/reply`), (r) => {
    const id = r.request().url().split('/sessions/')[1].split('/')[0];
    h.replies.push({ id, ...JSON.parse(r.request().postData()) });
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, id: 'r1' }) });
  });
  const page = await context.newPage();
  await page.goto(SESSION_URL);
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  return { context, page, h };
}

async function openRow(page, name) {
  await page.locator('#session-recent-list .gl-row', { hasText: name }).click();
  await page.waitForSelector('#detail-scroll .gl-msg');
}
const cellIds = (page) => page.$$eval('#sw-cells .gl-sw-cell', (els) => els.map((e) => e.dataset.sessionId));
const curId = (page) => page.$eval('#sw-cells .gl-sw-cell.cur', (e) => e.dataset.sessionId);
const cell = (page, id) => page.locator(`#sw-cells .gl-sw-cell[data-session-id="${id}"]`);

const ALL = [WORKING, DONE_NEW, BLOCKED_NEW, DONE_OLD, BLOCKED_OLD];

test('row order: blocked then done, oldest first, working dimmed last; labels and avatars derived', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  assert.deepEqual(await cellIds(page), ['b-old', 'b-new', 'd-old', 'd-new', 'w-1']);
  assert.equal(await curId(page), 'b-new');
  assert.deepEqual(await page.$$eval('.gl-sw-label', (els) => els.map((e) => e.textContent)), ['chips', 'toggle', 'scenario', 'icon', 'actually']);
  assert.equal(await cell(page, 'w-1').evaluate((e) => e.classList.contains('dim')), true);
  assert.equal(await cell(page, 'b-old').evaluate((e) => e.classList.contains('dim')), false);
  // avatar: project letter; same project -> same color; no project -> gray with the name's first letter
  assert.equal(await cell(page, 'b-new').locator('.gl-av').textContent(), 'L');
  const colors = await page.$$eval('.gl-sw-cell .gl-av', (els) => els.map((e) => e.style.background));
  assert.equal(colors[1], colors[3], 'launcher sessions share a color');
  assert.notEqual(colors[0], colors[1]);
  assert.equal(await cell(page, 'd-old').locator('.gl-av').textContent(), 'S');
  assert.equal(await page.locator('#detail-avatar .gl-av').textContent(), 'L');
  await context.close();
});

test('tapping a cell switches the session at once and each session keeps its own draft', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await page.fill('#detail-reply', 'draft for b-new');
  await cell(page, 'd-old').click();
  assert.equal(await page.locator('#detail-name').textContent(), 'scenario simulator eval calibration');
  assert.equal(await page.locator('#detail-reply').inputValue(), '');
  assert.equal(await page.locator('#gl-launcher').isVisible(), false, 'no launcher flash');
  await page.fill('#detail-reply', 'draft for d-old');
  await cell(page, 'b-new').click();
  assert.equal(await page.locator('#detail-reply').inputValue(), 'draft for b-new');
  await cell(page, 'd-old').click();
  assert.equal(await page.locator('#detail-reply').inputValue(), 'draft for d-old');
  await context.close();
});

test('offline, tapping a cell still switches and shows the cached transcript', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'd-old').click(); // fetches + caches d-old's transcript
  await page.waitForSelector('#detail-scroll .gl-msg');
  await cell(page, 'b-new').click();
  h.offline = true;
  await context.setOffline(true);
  await cell(page, 'd-old').click();
  assert.equal(await page.locator('#detail-name').textContent(), 'scenario simulator eval calibration');
  assert.match(await page.locator('#detail-scroll').textContent(), /transcript of d-old/);
  await context.close();
});

test('queue mode: Send posts the reply for A and shows the next ready session, A shows working at once', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'together - add chips button'); // b-old, first in queue
  await page.click('#sw-toggle');
  assert.equal(await page.locator('#sw-count').textContent(), '1/4');
  await page.fill('#detail-reply', 'go ahead');
  await page.click('#detail-send');
  assert.equal(await curId(page), 'b-new', 'advanced to the next ready session');
  assert.equal(await page.locator('#detail-name').textContent(), 'launcher - session toggle design');
  assert.equal(await cell(page, 'b-old').locator('.gl-sw-dot').evaluate((e) => e.className), 'gl-sw-dot working', 'replied-to session is working immediately');
  assert.equal(await cell(page, 'b-old').evaluate((e) => e.classList.contains('dim')), true);
  assert.equal(await page.locator('#sw-sent-text').textContent(), 'Sent to chips');
  await page.waitForTimeout(300);
  assert.deepEqual(h.replies.map((r) => [r.id, r.text]), [['b-old', 'go ahead']]);
  // Back returns to the session just sent to
  await page.click('#sw-sent-back');
  assert.equal(await curId(page), 'b-old');
  await context.close();
});

test('queue mode off: Send stays on the session and shows no advance', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await page.fill('#detail-reply', 'stay');
  await page.click('#detail-send');
  await page.waitForTimeout(300);
  assert.equal(await curId(page), 'b-old');
  assert.equal(await page.locator('#sw-sent').isVisible(), false);
  assert.equal(h.replies.length, 1);
  await context.close();
});

test('Skip moves to the next ready session without replying; blocked is never cleared', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await page.click('#sw-toggle');
  await page.click('#sw-skip');
  assert.equal(await curId(page), 'b-new');
  assert.deepEqual(await cellIds(page), ['b-old', 'b-new', 'd-old', 'd-new', 'w-1']);
  assert.equal(h.replies.length, 0);
  assert.equal(await cell(page, 'b-old').evaluate((e) => e.classList.contains('dim')), false, 'skipped blocked stays ready');
  await context.close();
});

test('a done session you Skip leaves the queue (dimmed), and comes back when its activityAt grows', async () => {
  const { context, page, h } = await setup([DONE_OLD, DONE_NEW, WORKING]);
  await openRow(page, 'scenario simulator eval calibration');
  await page.click('#sw-toggle');
  await page.click('#sw-skip');
  assert.equal(await curId(page), 'd-new');
  assert.equal(await cell(page, 'd-old').evaluate((e) => e.classList.contains('dim')), true, 'cleared');
  assert.equal(await page.locator('#sw-count').textContent(), '1/1');
  // a new turn finishes: activityAt grows past the cleared mark
  h.sessions.find((s) => s.id === 'd-old').activityAt = Date.now();
  await cell(page, 'w-1').click(); // opening a session fetches its transcript, and the row re-reads the list
  await page.waitForFunction(() => document.querySelector('#sw-cells .gl-sw-cell[data-session-id="d-old"]:not(.dim)'), null, { timeout: 8000 });
  await context.close();
});

test('all caught up when nothing is ready; a session that becomes ready appears in the row without a jump', async () => {
  const { context, page, h } = await setup([DONE_OLD, WORKING]);
  await openRow(page, 'scenario simulator eval calibration');
  await page.click('#sw-toggle');
  await page.click('#sw-skip');
  assert.equal(await page.locator('.gl-caught-title').textContent(), 'All caught up');
  assert.match(await page.locator('#detail-scroll').textContent(), /Working/);
  assert.match(await page.locator('#detail-scroll .gl-row').first().textContent(), /picnic/);
  assert.equal(await page.locator('#detail-reply').isVisible(), false);
  assert.equal(await page.locator('#sw-cells').isVisible(), true);
  // the working session can still be opened from the row
  await cell(page, 'w-1').click();
  assert.equal(await page.locator('#detail-name').textContent(), 'picnic - did we actually delete the photos');
  await context.close();
});

test('label override persists across reload; empty value removes it; hold menu offers Rename and Pin', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await page.locator('#detail-avatar').click();
  assert.deepEqual(await page.$$eval('#sw-menu button', (els) => els.map((e) => e.textContent)), ['Rename label', 'Pin']);
  await page.click('#sw-menu-rename');
  assert.equal(await page.inputValue('#sw-rename-input'), 'toggle');
  await page.fill('#sw-rename-input', 'toggler');
  await page.click('#sw-rename-save');
  assert.equal(await cell(page, 'b-new').locator('.gl-sw-label').textContent(), 'toggler');
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await openRow(page, 'launcher - session toggle design');
  assert.equal(await cell(page, 'b-new').locator('.gl-sw-label').textContent(), 'toggler');
  // long-press a cell -> menu; Pin pins it
  const box = await cell(page, 'd-old').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForSelector('#sw-menu-backdrop:not([hidden])');
  await page.mouse.up();
  await page.click('#sw-menu-pin');
  assert.ok(Object.keys(JSON.parse(await page.evaluate(() => localStorage.getItem('gl-session-pins-v1')))).includes('d-old'));
  // empty save removes the override
  await page.locator('#detail-avatar').click();
  await page.click('#sw-menu-rename');
  await page.fill('#sw-rename-input', '');
  await page.click('#sw-rename-save');
  assert.equal(await cell(page, 'b-new').locator('.gl-sw-label').textContent(), 'toggle');
  await context.close();
});
