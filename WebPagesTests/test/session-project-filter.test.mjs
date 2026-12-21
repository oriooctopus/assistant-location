// Project filter strip on the Sessions list in session.html. Same harness as session-switcher.test.mjs.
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
const S = (id, name, state, ageMin) => ({
  id, sessionId: id, name, project: 'p', state, kind: 'background',
  startedAt: NOW - 3 * 3600e3, activityAt: NOW - ageMin * 60e3,
});
const A1 = S('a1', 'alpha - first thing', 'done', 30);
const A2 = S('a2', 'alpha - second thing', 'blocked', 20);
const B1 = S('b1', 'beta - only thing', 'done', 5);
const C1 = S('c1', 'gamma - gamma thing', 'working', 10);
const PLAIN = S('p1', 'no project prefix here', 'done', 40);
const ALL = [A1, A2, B1, C1, PLAIN];

async function setup(sessions) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/icons`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: {}, saved: [], jobs: [] }) }));
  await context.route(`${API_BASE}/sessions/recent*`, (r) => {
    const q = (new URL(r.request().url()).searchParams.get('q') || '').toLowerCase();
    const rows = q ? sessions.filter((s) => s.name.toLowerCase().includes(q)) : sessions;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: rows, live: rows.map((s) => s.sessionId) }) });
  });
  const page = await context.newPage();
  await page.goto(SESSION_URL);
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  return { context, page };
}

const projects = (page) => page.$$eval('#recent-projects .gl-sw-cell', (els) => els.map((e) => e.dataset.project));
const rowNames = (page) => page.$$eval('#session-recent-list .gl-row', (els) => els.map((e) => e.textContent));
const cellFor = (page, p) => page.locator(`#recent-projects .gl-sw-cell[data-project="${p}"]`);
const has = (names, s) => names.some((n) => n.includes(s));

test('cells in newest-activity order; tap filters rows, second tap restores', async () => {
  const { context, page } = await setup(ALL);
  assert.deepEqual(await projects(page), ['beta', 'gamma', 'alpha']);
  assert.equal((await rowNames(page)).length, 5);
  await cellFor(page, 'alpha').click();
  assert.equal(await cellFor(page, 'alpha').getAttribute('aria-pressed'), 'true');
  assert.equal(await cellFor(page, 'alpha').evaluate((e) => e.classList.contains('cur')), true);
  const filtered = await rowNames(page);
  assert.equal(filtered.length, 2);
  assert.ok(has(filtered, 'first thing') && has(filtered, 'second thing'));
  assert.ok(!has(filtered, 'only thing') && !has(filtered, 'no project prefix'));
  await cellFor(page, 'alpha').click();
  assert.equal(await cellFor(page, 'alpha').getAttribute('aria-pressed'), 'false');
  assert.equal((await rowNames(page)).length, 5);
  await context.close();
});

test('strip hidden with only one project', async () => {
  const { context, page } = await setup([A1, A2, PLAIN]);
  assert.equal(await page.locator('#recent-projects').isVisible(), false);
  await context.close();
});

test('filter combined with a typed search only shows that project', async () => {
  const { context, page } = await setup(ALL);
  await cellFor(page, 'alpha').click();
  await page.fill('#session-recent-search', 'thing');
  await page.waitForFunction(() => document.querySelector('#session-recent-search').value === 'thing');
  await page.waitForTimeout(1200); // debounce + server query round trip
  const names = await rowNames(page);
  assert.ok(has(names, 'first thing') && has(names, 'second thing'));
  assert.ok(!has(names, 'only thing') && !has(names, 'gamma thing'), 'other projects absent: ' + names.join('|'));
  await context.close();
});
