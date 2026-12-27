// Ready-only funnel on the Sessions list in session.html. Same harness as session-sort.test.mjs.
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
const ASK = S('q1', 'alpha - needs answer', 'blocked', 90, 20);
const DONE = S('d1', 'alpha - finished', 'done', 60, 30);
const BUSY = S('w1', 'beta - still going', 'working', 5, 1);
const TERM_BUSY = { ...S('t1', 'terminal busy', 'busy', 50, 2), kind: 'interactive' };
const TERM_IDLE = { ...S('t2', 'terminal idle', 'idle', 50, 40), kind: 'interactive' };

async function setup(rows) {
  const context = await browser.newContext({ viewport: { width: Number(process.env.W || 390), height: 844 } });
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
  await context.route(`${API_BASE}/sessions/recent*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: rows, live: rows.map((s) => s.sessionId) }) }));
  const page = await context.newPage();
  const open = async () => {
    await page.goto(SESSION_URL);
    await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
    await page.click('#gl-tab-list');
    await page.waitForFunction(() => document.querySelector('#session-recent-list .gl-row') || document.querySelector('#session-recent-empty:not(.gl-hidden)'));
  };
  await open();
  return { context, page, open };
}

const names = (page) => page.$$eval('#session-recent-list .gl-row .gl-row-label', (els) => els.map((e) => e.textContent));
const READY = '#list-ready-btn';
const pressed = (page) => page.getAttribute(READY, 'aria-pressed');
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null);

test('funnel hides working and busy sessions, survives reload, and a second tap restores them', async () => {
  const rows = [ASK, DONE, BUSY, TERM_BUSY, TERM_IDLE];
  const { context, page, open } = await setup(rows);
  const all = await names(page);
  assert.equal(all.length, 5);
  assert.equal(await pressed(page), 'false');
  await shot(page, 'off');

  const ready = ['alpha - needs answer', 'alpha - finished', 'terminal idle'];
  await page.click(READY);
  assert.equal(await pressed(page), 'true');
  assert.deepEqual(await names(page), ready);
  await shot(page, 'on');

  await open();
  assert.equal(await pressed(page), 'true');
  assert.deepEqual(await names(page), ready);

  // A session that finishes joins the list on the next load.
  rows[2] = { ...BUSY, state: 'done' };
  await page.click('#gl-refresh-btn');
  await page.waitForFunction(() => document.querySelectorAll('#session-recent-list .gl-row').length === 4);

  rows[2] = BUSY;
  await page.click(READY);
  await page.click('#gl-refresh-btn');
  await page.waitForFunction(() => document.querySelectorAll('#session-recent-list .gl-row').length === 5 && document.querySelector('#session-recent-list .gl-recent-group:last-child .gl-row-label').textContent === 'beta - still going');
  assert.deepEqual(await names(page), all);
  await open();
  assert.equal(await pressed(page), 'false', 'off survives a reload too');
  assert.deepEqual(await names(page), all);
  await context.close();
});

test('nothing ready says so, and the filter combines with the project strip', async () => {
  const { context, page } = await setup([ASK, BUSY]);
  await page.click(READY);
  await page.click('#recent-projects .gl-sw-cell[data-project="beta"]');
  assert.deepEqual(await names(page), []);
  assert.equal(await page.locator('#session-recent-empty').isVisible(), true);
  assert.equal(await page.locator('#session-recent-empty').innerText(), 'No ready sessions');
  await shot(page, 'empty');
  await page.click(READY);
  assert.deepEqual(await names(page), ['beta - still going']);
  assert.equal(await page.locator('#session-recent-empty').isVisible(), false);
  await context.close();
});

test('an empty list keeps its own message', async () => {
  const { context, page } = await setup([]);
  await page.click(READY);
  assert.equal(await page.locator('#session-recent-empty').innerText(), 'No sessions yet.');
  await context.close();
});

test('search still finds a working session, and select mode hides the funnel', async () => {
  const { context, page } = await setup([ASK, BUSY]);
  await page.click(READY);
  await page.click('#list-search-btn');
  await page.fill('#session-recent-search', 'still going');
  await page.locator('#search-pop').getByText('beta - still going').waitFor();
  await page.mouse.click(5, 830);
  await page.click('#list-menu-btn');
  await page.click('#list-select');
  assert.equal(await page.locator(READY).isVisible(), false);
  await context.close();
});

test('the tabs stay clear of the icons at phone widths with the widest menu pill, and the funnel takes the tap', async () => {
  const { context, page, open } = await setup([ASK, BUSY]);
  await page.evaluate(() => localStorage.setItem('gl-session-hide-time-v1', 'Tomorrow'));
  let on = false;
  for (const width of [320, 360, 374, 375, 390]) {
    await page.setViewportSize({ width, height: 640 });
    await open();
    await page.waitForTimeout(400); // gl-bridge.js drops a tap this close to the tab tap that switched views
    await page.click(READY);
    on = !on;
    assert.equal(await pressed(page), String(on), `tap registers at ${width}`);
    await shot(page, `narrow-${width}`);
    const box = await page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { tab: r('gl-tab-list').right, search: r('list-search-btn').left, refresh: r('gl-refresh-btn').right };
    });
    assert.ok(box.tab <= box.search, `${width}: Sessions tab ends ${box.tab}, search starts ${box.search}`);
    assert.ok(box.refresh <= width, `${width}: refresh ends ${box.refresh}`);
  }
  await context.close();
});
