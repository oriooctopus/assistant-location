// Sort switch on the Sessions list in session.html (Last used / Launched). Same harness as session-project-filter.test.mjs.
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
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

const NOW = Date.now();
const S = (id, name, state, launchedMin, usedMin) => ({
  id, sessionId: id, name, project: 'p', state, kind: 'background',
  startedAt: NOW - launchedMin * 60e3, activityAt: NOW - usedMin * 60e3,
});
// OLD was launched long ago and used just now; FRESH was launched just now; MID sits between on both.
const OLD = S('o1', 'old launch', 'done', 600, 1);
const FRESH = S('f1', 'fresh launch', 'working', 4, 3);
const MID = S('m1', 'mid launch', 'done', 60, 30);

async function setup() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  context.setDefaultTimeout(8000);
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/icons`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: {}, saved: [], jobs: [] }) }));
  const rows = [OLD, FRESH, MID];
  await context.route(`${API_BASE}/sessions/recent*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: rows, live: rows.map((s) => s.sessionId) }) }));
  const page = await context.newPage();
  const open = async () => {
    await page.goto(SESSION_URL);
    await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
    await page.click('#gl-tab-list');
    await page.waitForSelector('#session-recent-list .gl-row');
  };
  await open();
  return { context, page, open };
}

const names = (page) => page.$$eval('#session-recent-list .gl-row .gl-row-label', (els) => els.map((e) => e.textContent));
const ages = (page) => page.$$eval('#session-recent-list .gl-row .gl-recent-age', (els) => els.map((e) => e.textContent));
const heads = (page) => page.$$eval('#session-recent-list .gl-recent-group-label', (els) => els.map((e) => e.textContent));
/** The marked sort chip, read with the menu open. */
const pressed = async (page) => {
  await page.click('#list-menu-btn');
  const label = await page.locator('#list-sort .list-chip.cur').textContent();
  await page.mouse.click(5, 5);
  return label;
};
const sortBy = async (page, label) => {
  await page.click('#list-menu-btn');
  await page.locator('#list-sort .list-chip', { hasText: label }).click();
  await page.mouse.click(5, 5);
};

test('Launched: flat list by start time, ages show launch time; survives reload; Last used restores groups', async () => {
  const { context, page, open } = await setup();
  assert.equal(await pressed(page), 'Last used');
  assert.deepEqual(await names(page), ['old launch', 'mid launch', 'fresh launch']); // Completed by activity, Working last
  assert.deepEqual(await heads(page), ['Completed', 'Working']);

  await sortBy(page, 'Launched');
  assert.equal(await pressed(page), 'Launched');
  assert.deepEqual(await names(page), ['fresh launch', 'mid launch', 'old launch']);
  assert.deepEqual(await ages(page), ['4m', '1h', '10h']);
  assert.deepEqual(await heads(page), []);

  await open();
  assert.equal(await pressed(page), 'Launched');
  assert.deepEqual(await names(page), ['fresh launch', 'mid launch', 'old launch']);

  await sortBy(page, 'Last used');
  assert.deepEqual(await names(page), ['old launch', 'mid launch', 'fresh launch']);
  assert.deepEqual(await ages(page), ['1m', '30m', '3m']);
  await context.close();
});
