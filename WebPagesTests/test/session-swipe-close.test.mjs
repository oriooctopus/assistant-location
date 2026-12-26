// Swipe a session row left to close it (session.html): optimistic hide + Undo toast, the close
// request only after the undo window, 4xx brings the row back with the reason, offline and reload
// keep the close pending. Harness as session-switcher.test.mjs; the 5 s window is driven with
// Playwright's fake clock, so the page needs no test hook.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildMockBridgeScript } from './mock-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SESSION_URL = 'file://' + path.join(HERE, '../../Modules/WebPages/session.html');
const API_BASE = 'http://192.0.2.77:8302';
const CLOSES_KEY = 'gl-session-closes-v1';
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
const BLOCKED = S('b0000000-0000-4000-8000-000000000001', 'launcher - session toggle design', 'blocked', 5);
const DONE = S('d0000000-0000-4000-8000-000000000002', 'launcher - icon picker', 'done', 10);
const DONE2 = S('d0000000-0000-4000-8000-000000000003', 'scenario simulator eval calibration', 'done', 40);
const WORKING = S('a0000000-0000-4000-8000-000000000004', 'picnic - did we actually delete the photos', 'working', 1);
const TERMINAL = S('e0000000-0000-4000-8000-000000000005', 'a terminal session', 'idle', 20, { kind: 'interactive' });
const ALL = [BLOCKED, DONE, DONE2, WORKING, TERMINAL];

/** closeReply(id) -> {status, body} decides each close POST; default 200 {ok:true}. */
async function setup(sessions, opts = {}) {
  const context = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 } });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  const h = { sessions: sessions.map((s) => ({ ...s })), closes: [], offline: false, closeReply: () => ({ status: 200, body: { ok: true } }) };
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/recent*`, (r) => {
    if (h.offline) return r.abort('connectionrefused');
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: h.sessions, live: h.sessions.map((s) => s.sessionId) }) });
  });
  await context.route(new RegExp(`${API_BASE}/sessions/[^/]+/transcript`), (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ session: h.sessions[0], truncated: false, messages: [] }) }));
  await context.route(new RegExp(`${API_BASE}/sessions/[^/]+/close`), (r) => {
    const id = r.request().url().split('/sessions/')[1].split('/')[0];
    h.closes.push(id);
    if (h.offline) return r.abort('connectionrefused');
    const { status, body } = h.closeReply(id);
    // A real close removes the session from the box's list, as `claude rm` does.
    if (status === 200) h.sessions = h.sessions.filter((s) => s.sessionId !== id);
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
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
const visible = (page, name) => row(page, name).count().then((n) => n > 0);
const toast = (page) => page.locator('#gl-close-toast');
const closeMap = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), CLOSES_KEY);

/** Mouse drag across a row: dx/dy relative to a start point 70% along the row. */
async function drag(page, name, dx, dy = 0, { release = true } = {}) {
  const box = await row(page, name).boundingBox();
  const x = box.x + box.width * 0.7;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  if (release) await page.mouse.up();
  return box;
}
const swipeClose = (page, name) => drag(page, name, -260);
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test('swipe past the threshold hides the row at once, shows the toast, and sends nothing yet', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, BLOCKED.name);
  assert.equal(await visible(page, BLOCKED.name), false);
  assert.equal(await toast(page).isVisible(), true);
  assert.match(await toast(page).textContent(), /^Closed launcher - session toggle design\s*Undo$/);
  assert.deepEqual(Object.keys(await closeMap(page)), [BLOCKED.sessionId]);
  assert.deepEqual(h.closes, []);
  // The group header count follows: Needs input had one member and is gone.
  assert.equal(await page.locator('.gl-recent-group-label', { hasText: 'Needs input' }).count(), 0);
  await context.close();
});

test('Undo brings the row back in its place and no close is ever sent', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, DONE.name);
  assert.equal(await visible(page, DONE.name), false);
  const undo = toast(page).locator('button');
  assert.ok((await undo.boundingBox()).height >= 44);
  await undo.click();
  assert.equal(await visible(page, DONE.name), true);
  assert.equal(await toast(page).isVisible(), false);
  assert.deepEqual(await closeMap(page), {});
  const names = await page.$$eval('#session-recent-list .gl-row-label', (els) => els.map((e) => e.textContent));
  assert.ok(names.indexOf(DONE.name) < names.indexOf(DONE2.name), 'newer Completed row stays above the older one');
  await page.clock.fastForward(8000);
  await settle(page);
  assert.deepEqual(h.closes, []);
  await context.close();
});

test('after the window the close is POSTed for the right id, the toast goes, and the row stays gone', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, DONE.name);
  await page.clock.fastForward(4000);
  assert.deepEqual(h.closes, []);
  await page.clock.fastForward(1200);
  await page.waitForFunction(() => document.getElementById('gl-close-toast').classList.contains('gl-hidden'));
  await page.waitForFunction((k) => Object.keys(JSON.parse(localStorage.getItem(k) || '{}')).length === 0, CLOSES_KEY, { timeout: 3000 }).catch(() => {});
  assert.deepEqual(h.closes, [DONE.sessionId]);
  assert.equal(await visible(page, DONE.name), false);
  await context.close();
});

test('a second close replaces the toast and the first still sends on its own timer', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, DONE.name);
  await page.clock.fastForward(3000);
  await swipeClose(page, DONE2.name);
  assert.match(await toast(page).textContent(), /^Closed scenario simulator/);
  await page.clock.fastForward(2200); // first window over, second not
  await page.waitForFunction(() => true);
  assert.deepEqual(h.closes, [DONE.sessionId]);
  await page.clock.fastForward(3000);
  await page.waitForFunction(() => true);
  await settle(page);
  assert.deepEqual(h.closes, [DONE.sessionId, DONE2.sessionId]);
  await context.close();
});

test('a 409 brings the row back with the box\'s message in the error banner', async () => {
  const { context, page, h } = await setup(ALL);
  h.closeReply = () => ({ status: 409, body: { error: 'worktree has unpushed commits' } });
  await swipeClose(page, DONE.name);
  await page.clock.fastForward(5200);
  await page.waitForSelector('#gl-error:not(.gl-hidden)');
  assert.equal(await page.locator('#gl-error-text').textContent(), 'worktree has unpushed commits');
  assert.equal(await visible(page, DONE.name), true);
  assert.deepEqual(await closeMap(page), {});
  assert.deepEqual(h.closes, [DONE.sessionId]);
  await context.close();
});

test('reload inside the window keeps the row hidden with no toast, and the close still fires', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, DONE.name);
  await page.clock.fastForward(1000);
  await page.reload();
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  assert.equal(await visible(page, DONE.name), false);
  assert.equal(await toast(page).isVisible(), false);
  assert.deepEqual(h.closes, []);
  await page.clock.fastForward(5000);
  await settle(page);
  assert.deepEqual(h.closes, [DONE.sessionId]);
  await context.close();
});

test('reload after the window sends the close at boot', async () => {
  const { context, page, h } = await setup(ALL);
  await swipeClose(page, DONE.name);
  await page.evaluate((k) => {
    const m = JSON.parse(localStorage.getItem(k));
    Object.values(m).forEach((e) => { e.at -= 60000; });
    localStorage.setItem(k, JSON.stringify(m));
  }, CLOSES_KEY);
  await page.reload();
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  await settle(page);
  assert.equal(await visible(page, DONE.name), false);
  assert.deepEqual(h.closes, [DONE.sessionId]);
  assert.equal(await toast(page).isVisible(), false);
  await context.close();
});

test('offline at commit time: the row still hides, the failed send is kept and goes once when back online', async () => {
  const { context, page, h } = await setup(ALL);
  h.offline = true;
  await context.setOffline(true);
  await swipeClose(page, DONE.name);
  assert.equal(await visible(page, DONE.name), false);
  assert.equal(await toast(page).isVisible(), true);
  await page.clock.fastForward(5200);
  await settle(page);
  assert.deepEqual(h.closes, [DONE.sessionId], 'one attempt, which failed');
  assert.deepEqual(Object.keys(await closeMap(page)), [DONE.sessionId], 'entry kept');
  assert.equal(await visible(page, DONE.name), false);
  h.offline = false;
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => true);
  await settle(page);
  await page.waitForTimeout(300);
  assert.deepEqual(h.closes, [DONE.sessionId, DONE.sessionId]);
  assert.equal(h.sessions.some((s) => s.sessionId === DONE.sessionId), false, 'the second attempt reached the box');
  await context.close();
});

test('a short drag snaps back, closes nothing and does not open the session', async () => {
  const { context, page, h } = await setup(ALL);
  await drag(page, DONE.name, -60);
  await settle(page);
  await page.waitForTimeout(300);
  assert.equal(await visible(page, DONE.name), true);
  assert.equal(await toast(page).isVisible(), false);
  assert.equal(await page.evaluate(() => document.body.classList.contains('detail-mode')), false);
  assert.equal(await row(page, DONE.name).evaluate((e) => e.style.transform), '');
  assert.deepEqual(h.closes, []);
  await context.close();
});

test('a vertical drag and a short rightward drag do not close, hide or move the row', async () => {
  const { context, page, h } = await setup(ALL);
  await drag(page, DONE.name, -3, 90);
  assert.equal(await visible(page, DONE.name), true);
  await drag(page, DONE.name, 40);
  await page.waitForTimeout(300);
  assert.equal(await visible(page, DONE.name), true);
  assert.equal(await row(page, DONE.name).evaluate((e) => e.style.transform), '');
  assert.equal(await toast(page).isVisible(), false);
  assert.deepEqual(await closeMap(page), {});
  assert.deepEqual(h.closes, []);
  await context.close();
});

test('a Terminal row cannot be closed by a left swipe; a working row and a done row can', async () => {
  const { context, page } = await setup(ALL);
  await drag(page, TERMINAL.name, -260);
  assert.equal(await visible(page, TERMINAL.name), true);
  assert.equal(await toast(page).isVisible(), false);
  assert.deepEqual(await closeMap(page), {});
  await swipeClose(page, WORKING.name);
  assert.equal(await visible(page, WORKING.name), false);
  assert.equal(Object.keys(await closeMap(page)).length, 1);
  await swipeClose(page, DONE.name);
  assert.equal(await visible(page, DONE.name), false);
  await context.close();
});

test('a poll re-render during a drag does not break it; the drag then commits', async () => {
  const { context, page, h } = await setup(ALL);
  const box = await drag(page, DONE.name, -120, 0, { release: false });
  const before = await row(page, DONE.name).evaluate((e) => e.style.transform);
  assert.match(before, /translateX\(-1\d\d/);
  await page.evaluate(() => document.getElementById('gl-refresh-btn').click());
  await page.waitForTimeout(300);
  assert.equal(await row(page, DONE.name).evaluate((e) => e.style.transform), before, 'same row element, still dragged');
  await page.mouse.move(box.x + box.width * 0.7 - 260, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.equal(await visible(page, DONE.name), false);
  assert.deepEqual(h.closes, []);
  await context.close();
});

test('pinned and searched rows close too, and the pinned saved copy stays hidden', async () => {
  const { context, page } = await setup(ALL);
  await page.evaluate(([k, s]) => localStorage.setItem(k, JSON.stringify({ [s.sessionId]: s })), ['gl-session-pins-v1', DONE]);
  await page.reload();
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  assert.equal(await row(page, DONE.name).evaluate((e) => !!e.closest('.gl-recent-group')?.textContent.startsWith('Pinned')), true);
  await swipeClose(page, DONE.name);
  assert.equal(await visible(page, DONE.name), false);
  await page.click('#list-search-btn');
  await page.fill('#session-recent-search', 'scenario');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#session-search-results .gl-row', { hasText: DONE2.name }).evaluate((e) => !!e.closest('.gl-swipe')), true);
  await context.close();
});

test('NET: a close answered 502 stays queued with no HTTP text and is retried', async () => {
  const { context, page, h } = await setup(ALL);
  h.closeReply = () => ({ status: 502, body: {} });
  await swipeClose(page, DONE.name);
  await page.clock.fastForward(8000);
  await settle(page);
  await page.waitForTimeout(300);
  assert.equal(h.closes.length, 1);
  assert.deepEqual(Object.keys(await closeMap(page)), [DONE.sessionId]);
  assert.equal(await visible(page, DONE.name), false);
  assert.doesNotMatch(await page.locator('body').innerText(), /HTTP 502/);
  h.closeReply = () => ({ status: 200, body: { ok: true } });
  await page.clock.fastForward(16000);
  await page.waitForFunction((k) => !localStorage.getItem(k) || localStorage.getItem(k) === '{}', CLOSES_KEY);
  assert.equal(h.closes.length, 2);
  await context.close();
});
