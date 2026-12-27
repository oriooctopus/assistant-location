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

async function setup(sessions, icons = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/icons`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: {}, saved: [], jobs: [], ...icons }) }));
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

test('alias names share one cell, icon and filter', async () => {
  const { context, page } = await setup(
    [S('l1', 'listen - video import', 'working', 5), S('l2', 'podcast - flashcards', 'done', 10), B1],
    { projects: { podcast: { id: 'i', kind: 'emoji', text: '🎧', color: '#c25b8e' } }, aliases: { listen: 'podcast' } });
  await page.waitForFunction(() => document.querySelectorAll('#recent-projects .gl-sw-cell').length === 2);
  assert.deepEqual((await projects(page)).sort(), ['beta', 'podcast']);
  assert.equal(await page.locator('#session-recent-list .gl-av', { hasText: '🎧' }).count(), 2);
  await cellFor(page, 'podcast').click();
  const names = await rowNames(page);
  assert.equal(names.length, 2);
  assert.ok(has(names, 'video import') && has(names, 'flashcards'));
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
  await page.click('#list-search-btn');
  await page.fill('#session-recent-search', 'thing');
  await page.waitForFunction(() => document.querySelector('#session-recent-search').value === 'thing');
  await page.waitForTimeout(1200); // debounce + server query round trip
  const names = await page.locator('#session-search-results .gl-row-label').allTextContents();
  assert.ok(has(names, 'first thing') && has(names, 'second thing'));
  assert.ok(!has(names, 'only thing') && !has(names, 'gamma thing'), 'other projects absent: ' + names.join('|'));
  await context.close();
});

// --- long press on a cell: bulk hide ---
async function holdCell(page, p) {
  const b = await cellFor(page, p).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForSelector('#hide-menu-backdrop:not([hidden])');
  await page.waitForTimeout(400); // the backdrop ignores the release's click for 350ms
  await page.mouse.up();
}
async function reopen(page) {
  await page.reload();
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
}
const menu = (page) => page.$$eval('#hide-menu button', (els) => els.map((e) => e.textContent));
const held = (page) => page.$$eval('#recent-projects .held', (els) => els.map((e) => e.dataset.project));
const pick = (page, i) => page.locator('#hide-menu button').nth(i).click();
const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), key);
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null);
const HIDDEN = 'gl-session-hidden-v1', UNTIL = 'gl-session-hide-until-v1', PINS = 'gl-session-pins-v1', QUEUE = 'gl-session-claude-pin-queue-v1';

test('long press opens two buttons without filtering; Hide hides only that project, Undo restores pins too', async () => {
  const { context, page } = await setup(ALL); // claude-pin is not routed: the writes stay queued, as offline
  await page.evaluate(([k, s]) => localStorage.setItem(k, JSON.stringify({ a1: s })), [PINS, A1]);
  await reopen(page);
  await holdCell(page, 'alpha');
  assert.deepEqual(await menu(page), ['Hide all', 'Snooze all']);
  assert.equal(await cellFor(page, 'alpha').getAttribute('aria-pressed'), 'false');
  await shot(page, 'menu');
  await pick(page, 0);
  assert.deepEqual(Object.keys(await stored(page, HIDDEN)).sort(), ['a1', 'a2']);
  assert.deepEqual(await stored(page, UNTIL), {});
  assert.deepEqual(await stored(page, PINS), {});
  const q = await stored(page, QUEUE);
  assert.deepEqual([q.a1.on, q.a2.on, Object.keys(q).length], [true, true, 2]);
  assert.equal(await page.textContent('#gl-close-toast-text'), 'Hidden 2 in alpha');
  await page.click('#gl-close-toast-undo');
  assert.deepEqual(await stored(page, HIDDEN), {});
  assert.deepEqual(Object.keys(await stored(page, PINS)), ['a1']);
  await cellFor(page, 'alpha').click(); // a tap after a long press still filters
  assert.equal(await cellFor(page, 'alpha').getAttribute('aria-pressed'), 'true');
  await context.close();
});

test('Snooze all swaps to the times and covers the whole project, whose cell leaves the strip until Undo', async () => {
  const { context, page } = await setup(ALL);
  await holdCell(page, 'alpha');
  await pick(page, 1);
  assert.deepEqual(await menu(page), ['1 hour', '3 hours', 'Tomorrow', '1 week']);
  assert.deepEqual(await held(page), ['alpha'], 'the cell stays marked while its menu is open');
  await shot(page, 'times');
  const t0 = Date.now();
  await pick(page, 1);
  const until = await stored(page, UNTIL);
  assert.deepEqual(Object.keys(until).sort(), ['a1', 'a2']);
  Object.values(until).forEach((u) => assert.ok(Math.abs(u - t0 - 3 * 3600e3) < 5000));
  assert.deepEqual(await held(page), []);
  await shot(page, 'hidden');
  assert.deepEqual(await projects(page), ['beta', 'gamma']);
  await page.click('#gl-close-toast-undo');
  assert.deepEqual(await stored(page, UNTIL), {});
  assert.deepEqual(await projects(page), ['beta', 'gamma', 'alpha']);
  await context.close();
});

test('Hide all on the project being filtered drops its cell and the filter; Unhide all brings the cell back', async () => {
  const { context, page } = await setup(ALL);
  await cellFor(page, 'alpha').click();
  await holdCell(page, 'alpha');
  await pick(page, 0);
  assert.deepEqual(await projects(page), ['beta', 'gamma']);
  assert.ok(has(await rowNames(page), 'only thing'), 'other projects show again');
  await page.getByText('Unhide all', { exact: true }).click();
  assert.deepEqual(await projects(page), ['beta', 'gamma', 'alpha']);
  await context.close();
});

test('hiding down to one project clears a filter on the one left, since its cell goes too', async () => {
  const { context, page } = await setup([A1, B1, PLAIN]);
  await cellFor(page, 'beta').click();
  await holdCell(page, 'alpha');
  await pick(page, 0);
  assert.equal(await page.locator('#recent-projects').isVisible(), false);
  assert.ok(has(await rowNames(page), 'no project prefix'));
  await context.close();
});

test('a project with one row hidden already hides only the rest, leaving that row its time', async () => {
  const { context, page } = await setup(ALL);
  const end = Date.now() + 3600e3;
  await page.evaluate(([h, u, m, s, e]) => {
    localStorage.setItem(h, JSON.stringify({ a1: s })); localStorage.setItem(u, JSON.stringify({ a1: e })); localStorage.setItem(m, '1');
  }, [HIDDEN, UNTIL, 'gl-session-claude-pin-migrated-v1', A1, end]);
  await reopen(page);
  await holdCell(page, 'alpha');
  assert.deepEqual(await menu(page), ['Hide all', 'Snooze all']);
  await pick(page, 0);
  assert.deepEqual(Object.keys(await stored(page, HIDDEN)).sort(), ['a1', 'a2']);
  assert.deepEqual(await stored(page, UNTIL), { a1: end });
  await context.close();
});

test('a press that moves (scrolling the strip) opens nothing', async () => {
  const { context, page } = await setup(ALL);
  const b = await cellFor(page, 'alpha').boundingBox();
  await page.mouse.move(b.x + 20, b.y + 20);
  await page.mouse.down();
  await page.mouse.move(b.x + 32, b.y + 20, { steps: 3 });
  await page.waitForTimeout(700);
  assert.equal(await page.locator('#hide-menu-backdrop').isHidden(), true);
  await page.mouse.up();
  await context.close();
});

test('the menu text is not selectable, and a lock-screen launch to New closes the menu', async () => {
  const { context, page } = await setup(ALL);
  await holdCell(page, 'alpha');
  await page.evaluate(() => window.focusTextMode());
  await shot(page, 'new-after-menu');
  assert.equal(await page.locator('#hide-menu-backdrop').isHidden(), true);
  assert.equal(await page.locator('#gl-tab-new').getAttribute('aria-selected'), 'true');
  await page.click('#gl-tab-list');
  assert.deepEqual(await held(page), []);
  await holdCell(page, 'alpha');
  assert.equal(await page.locator('#hide-menu button').first().evaluate((e) => getComputedStyle(e).webkitUserSelect), 'none');
  await context.close();
});

if (process.env.SHOTS) test('desktop shot', async () => {
  const { context, page } = await setup(ALL);
  await page.setViewportSize({ width: 1440, height: 900 });
  await holdCell(page, 'alpha');
  await shot(page, 'menu-desktop');
  await pick(page, 0);
  await shot(page, 'hidden-desktop');
  await context.close();
});
