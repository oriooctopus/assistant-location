// The Sessions header (session.html): the ⋯ menu, the search popup, select mode with Hide N and
// Show only N, and the running Show only on the first group heading. Harness as session-hide.test.mjs.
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
const PINS = 'gl-session-pins-v1';
const ONLY = 'gl-session-only-v1';
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => { const c = await newContext(options); c.setDefaultTimeout(8000); return c; };
});
after(async () => { await browser.close(); });

const NOW = Date.now();
const S = (n, name, state, ageMin) => ({
  id: `s000000${n}`, sessionId: `s000000${n}-0000-4000-8000-000000000000`, name, project: 'p', state, kind: 'interactive',
  startedAt: NOW - 3 * 3600e3, activityAt: NOW - ageMin * 60e3,
});
const A = S(1, 'alpha - first', 'done', 5);
const B = S(2, 'alpha - second', 'done', 10);
const C = S(3, 'beta - third', 'done', 20);
const D = S(4, 'beta - fourth', 'done', 30);
const E = S(5, 'gamma - fifth', 'done', 40);
const ALL = [A, B, C, D, E];
const ids = (...rows) => rows.map((s) => s.sessionId).sort();

/** seed: localStorage key -> value, written once before the first load. */
async function setup({ seed = {}, sessions = ALL, viewport = { width: 390, height: 844 } } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(buildMockBridgeScript({
    boot: { palette: null, mode: 'dark', themeId: null, platform: 'ios', apiBase: API_BASE },
    responses: {
      getApiToken: { token: 'test-token' }, goBack: {}, getPref: { value: null }, setPref: {}, voiceStart: {},
      voiceStop: { text: 'x' }, voicePending: { ready: [], failed: [], pending: [], waiting: 0 }, voiceAck: {}, voiceCancel: {},
    },
  }));
  await context.addInitScript(`(function () {
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', '1');
    var seed = ${JSON.stringify(seed)};
    Object.keys(seed).forEach(function (k) { localStorage.setItem(k, typeof seed[k] === 'string' ? seed[k] : JSON.stringify(seed[k])); });
  })();`);
  const h = { sessions: [...sessions] };
  await context.route(`${API_BASE}/sessions/projects*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: ['project-01'] }) }));
  await context.route(`${API_BASE}/sessions/search/related*`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"sessions":[]}' }));
  await context.route(`${API_BASE}/sessions/recent*`, (r) => {
    const rows = new URL(r.request().url()).searchParams.get('q') ? [] : h.sessions;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: rows, live: h.sessions.map((s) => s.sessionId) }) });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install();
  await page.goto(SESSION_URL);
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
  const done = async () => { assert.deepEqual(errors, []); await context.close(); };
  return { page, h, done };
}
const pinned = (...rows) => ({ [PINS]: Object.fromEntries(rows.map((s) => [s.sessionId, s])) });
const hiddenSeed = (...rows) => ({ [HIDDEN]: Object.fromEntries(rows.map((s) => [s.sessionId, s])) });

const row = (page, s) => page.locator('#session-recent-list .gl-row', { hasText: s.name });
const listed = (page) => page.locator('#session-recent-list .gl-row-label').allTextContents();
const groupOf = (page, s) => page.evaluate((n) => {
  const r = [...document.querySelectorAll('#session-recent-list .gl-row')].find((e) => e.textContent.includes(n));
  return r ? r.closest('.gl-recent-group').querySelector('.gl-recent-group-label').textContent : null;
}, s.name);
const store = (page, k) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null'), k);
const keys = async (page, k) => Object.keys(await store(page, k) || {}).sort();
const snapshot = async (page) => ({ hidden: await keys(page, HIDDEN), until: await store(page, UNTIL) || {}, pins: await keys(page, PINS), only: await store(page, ONLY) });
const toast = (page) => page.locator('#gl-close-toast');
const undoToast = (page) => toast(page).locator('button').click();
const only = (page) => page.locator('#session-recent-list .gl-only');
const showAll = (page) => only(page).locator('[aria-label="Show all"]').click();
const selecting = async (page) => { await page.click('#list-menu-btn'); await page.click('#list-select'); };
const pick = async (page, ...rows) => { for (const s of rows) await row(page, s).click(); };
const count = (page) => page.locator('#select-count').textContent();
const hideTime = async (page, label) => {
  await page.click('#list-menu-btn');
  await page.locator('#list-times .list-chip', { hasText: label }).click();
  await page.mouse.click(5, 5);
};
const showOnly = async (page, ...rows) => { await selecting(page); await pick(page, ...rows); await page.click('#select-only'); };
const poll = (page) => page.evaluate(() => document.getElementById('gl-refresh-btn').click());
const hold = async (page, locator) => {
  const b = await locator.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.clock.fastForward(700);
};

test('header holds search, menu and Refresh only on the list; the menu button shows the hide time', async () => {
  const { page, done } = await setup();
  for (const sel of ['#list-search-btn', '#list-menu-btn', '#gl-refresh-btn']) {
    const b = await page.locator(sel).boundingBox();
    assert.ok(b.width >= 44 && b.height >= 44, `${sel} ${b.width}x${b.height}`);
  }
  assert.equal(await page.locator('#list-menu-btn').evaluate((e) => e.classList.contains('on')), false);
  // The project strip under the header keeps its round avatar cells.
  assert.equal(await page.locator('#recent-projects .gl-av').first().evaluate((e) => getComputedStyle(e).borderRadius), '50%');
  await hideTime(page, '1 hour');
  assert.equal(await page.locator('#list-menu-btn b').textContent(), '1h');
  assert.equal(await page.locator('#list-menu-btn').evaluate((e) => e.classList.contains('on')), true);
  await page.click('#gl-tab-new');
  assert.equal(await page.locator('#list-search-btn').isVisible(), false);
  assert.equal(await page.locator('#list-menu-btn').isVisible(), false);
  await done();
});

test('menu chips apply at once and are marked; the backdrop closes it', async () => {
  const { page, done } = await setup();
  await page.click('#list-menu-btn');
  assert.deepEqual(await page.locator('#list-times .list-chip').allTextContents(), ['No limit', '1 hour', '3 hours', 'Tomorrow', '1 week']);
  await page.locator('#list-times .list-chip', { hasText: '3 hours' }).click();
  assert.equal(await page.locator('#list-times .cur').textContent(), '3 hours');
  await page.locator('#list-sort .list-chip', { hasText: 'Launched' }).click();
  assert.equal(await page.locator('#list-sort .cur').textContent(), 'Launched');
  assert.equal(await page.evaluate(() => localStorage.getItem('gl-session-sort-v1')), 'launched');
  await page.mouse.click(5, 5);
  assert.equal(await page.locator('#list-menu').isVisible(), false);
  await done();
});

test('holding an icon button shows its name, and the release does not press it', async () => {
  const { page, done } = await setup();
  for (const [sel, name, opens] of [['#list-search-btn', 'Search', '#search-pop'], ['#list-menu-btn', 'Menu', '#list-menu']]) {
    await hold(page, page.locator(sel));
    assert.match(await page.locator('#gl-tip').textContent(), new RegExp(name));
    await page.mouse.up();
    assert.equal(await page.locator(opens).isVisible(), false, sel);
    assert.equal(await page.locator('#gl-tip').isVisible(), false);
  }
  await done();
});

test('search is a popup: focused, list unfiltered, results survive opening a session and coming back; X then X, or outside, closes', async () => {
  const { page, done } = await setup({ seed: hiddenSeed(E) });
  const before = await listed(page);
  await page.click('#list-search-btn');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'session-recent-search');
  assert.equal(await page.locator('#list-search-btn.on').count(), 1, 'the magnifier looks active');
  await page.fill('#session-recent-search', 'fifth');
  const results = page.locator('#session-search-results .gl-row-label');
  assert.deepEqual(await results.allTextContents(), [E.name], 'hidden sessions are found');
  assert.deepEqual(await listed(page), before, 'the list underneath is not filtered');
  await page.locator('#session-search-results .gl-row').click();
  await page.waitForFunction(() => document.body.classList.contains('detail-mode'));
  assert.equal(await page.locator('#search-pop').isVisible(), false);
  await page.click('#gl-tab-list');
  assert.equal(await page.locator('#search-pop').isVisible(), true);
  assert.equal(await page.inputValue('#session-recent-search'), 'fifth');
  assert.deepEqual(await results.allTextContents(), [E.name]);
  await page.click('#session-recent-search-clear');
  assert.equal(await page.inputValue('#session-recent-search'), '');
  assert.equal(await page.locator('#search-pop').isVisible(), true);
  await page.click('#session-recent-search-clear');
  assert.equal(await page.locator('#search-pop').isVisible(), false);
  await page.click('#list-search-btn');
  await page.fill('#session-recent-search', 'fifth');
  await page.mouse.click(5, 830);
  assert.equal(await page.locator('#search-pop').isVisible(), false);
  assert.equal(await page.inputValue('#session-recent-search'), '');
  await done();
});

test('select mode: a tap picks and never opens; swipe and long presses are off; X leaves', async () => {
  const { page, done } = await setup();
  await selecting(page);
  assert.equal(await count(page), '0 picked');
  assert.equal(await page.locator('#select-hide').isDisabled(), true);
  assert.equal(await page.locator('#select-only').isDisabled(), true);
  await pick(page, A, B);
  assert.equal(await count(page), '2 picked');
  assert.equal(await page.locator('#select-hide').textContent(), 'Hide 2');
  assert.equal(await page.locator('#select-only').textContent(), 'Show only 2');
  assert.equal(await row(page, A).getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => document.body.classList.contains('detail-mode')), false);
  await pick(page, B);
  assert.equal(await count(page), '1 picked');

  const b = await row(page, C).boundingBox();
  await page.mouse.move(b.x + 40, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 320, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.deepEqual(await keys(page, HIDDEN), [], 'swipe is off');
  await hold(page, row(page, D));
  await page.mouse.up();
  assert.equal(await page.locator('#hide-menu').isVisible(), false, 'row long press is off');
  await hold(page, page.locator('#recent-projects .gl-sw-cell[data-project="alpha"]'));
  await page.mouse.up();
  assert.equal(await page.locator('#hide-menu').isVisible(), false, 'project long press is off');

  await page.click('#select-cancel');
  assert.equal(await page.locator('#select-bar').isVisible(), false);
  assert.equal(await page.locator('.gl-pick').count(), 0);
  await done();
});

test('picks survive a poll and the project filter, a gone session drops out, a reload keeps them, leaving the list ends it', async () => {
  const { page, h, done } = await setup();
  await selecting(page);
  await pick(page, A, C, E);
  const F = S(6, 'alpha - sixth', 'done', 1);
  h.sessions = [F, A, B, C, D, E];
  await poll(page);
  await row(page, F).waitFor();
  assert.equal(await count(page), '3 picked');
  assert.equal(await row(page, C).getAttribute('aria-checked'), 'true');

  await page.click('#recent-projects .gl-sw-cell[data-project="alpha"]');
  assert.equal(await row(page, C).count(), 0);
  assert.equal(await count(page), '3 picked');
  await page.click('#recent-projects .gl-sw-cell[data-project="alpha"]');
  assert.equal(await row(page, C).getAttribute('aria-checked'), 'true');

  h.sessions = [F, A, B, C, D];
  await poll(page);
  await row(page, E).waitFor({ state: 'detached' });
  assert.equal(await count(page), '2 picked');

  await page.reload();
  await page.waitForSelector('#session-recent-list .gl-row.picked');
  assert.equal(await count(page), '2 picked');
  assert.equal(await row(page, C).getAttribute('aria-checked'), 'true');

  // The tabs are off screen while selecting; anything that changes the view must still end the mode.
  await page.evaluate(() => document.getElementById('gl-tab-new').click());
  await page.click('#gl-tab-list');
  assert.equal(await page.locator('#select-bar').isVisible(), false);
  await done();
});

test('Hide N hides the picks for the time, hidden rows can be picked, and Undo puts it all back', async () => {
  const { page, done } = await setup({ seed: { ...pinned(A), ...hiddenSeed(E) } });
  await hideTime(page, '1 hour');
  const before = await snapshot(page);
  await selecting(page);
  await pick(page, A, B, E);
  await page.click('#select-hide');
  assert.equal(await page.locator('#select-bar').isVisible(), false);
  assert.match(await toast(page).textContent(), /^Hidden 1h · 3 sessions/);
  assert.deepEqual(await keys(page, HIDDEN), ids(A, B, E));
  assert.deepEqual(await keys(page, UNTIL), ids(A, B, E));
  assert.deepEqual(await keys(page, PINS), []);
  await undoToast(page);
  assert.deepEqual(await snapshot(page), before);
  assert.equal(await groupOf(page, A), 'Pinned');
  await done();
});

test('the bar clock sets the one stored hide time', async () => {
  const { page, done } = await setup();
  await selecting(page);
  await page.click('#select-time');
  await page.locator('#hide-menu button', { hasText: '3 hours' }).click();
  await page.click('#select-cancel');
  assert.equal(await page.locator('#list-menu-btn b').textContent(), '3h');
  await done();
});

test('Show only hides the rest; Show all leaves earlier-hidden sessions hidden and puts pins back', async () => {
  const { page, done } = await setup({ seed: { ...pinned(A, B), ...hiddenSeed(E) } });
  await hideTime(page, '1 hour');
  await showOnly(page, A);
  assert.deepEqual(await keys(page, HIDDEN), ids(B, C, D, E));
  assert.deepEqual(await keys(page, PINS), ids(A));
  assert.deepEqual([...(await store(page, ONLY)).ids].sort(), ids(B, C, D));
  assert.match(await only(page).textContent(), /^3 until (?:\w{3} )?\d{1,2}:\d{2} [AP]M$/);
  assert.equal(await page.locator('#session-recent-list .gl-recent-group-head').first().locator('.gl-only').count(), 1);
  assert.match(await toast(page).textContent(), /^Showing only 1/);
  await showAll(page);
  assert.deepEqual(await keys(page, HIDDEN), ids(E));
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  assert.equal(await store(page, ONLY), null);
  assert.equal(await only(page).count(), 0);
  await done();
});

test('Show only ignores the project filter and unhides a picked hidden session', async () => {
  const { page, done } = await setup({ seed: hiddenSeed(B) });
  await page.click('#recent-projects .gl-sw-cell[data-project="alpha"]');
  await selecting(page);
  await pick(page, B);
  await page.click('#select-only');
  assert.deepEqual(await keys(page, HIDDEN), ids(A, C, D, E));
  assert.equal(await groupOf(page, B), 'Terminal');
  await done();
});

test('timer expiry brings the batch back with its pins and leaves an open-ended hide alone', async () => {
  const { page, done } = await setup({ seed: { ...pinned(A, B), ...hiddenSeed(E) } });
  await hideTime(page, '1 hour');
  await showOnly(page, A);
  await page.clock.fastForward(3600e3 + 2000);
  assert.deepEqual(await keys(page, HIDDEN), ids(E));
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  assert.equal(await only(page).count(), 0);
  assert.equal(await store(page, ONLY), null);
  await done();
});

test('the toast Undo restores exactly the earlier hides, times, pins and batch', async () => {
  const { page, done } = await setup({ seed: { ...pinned(A, B), ...hiddenSeed(E) } });
  await hideTime(page, '3 hours');
  await showOnly(page, A, B, C);
  const before = await snapshot(page);
  await page.clock.fastForward(6000);
  await hideTime(page, '1 week');
  await page.locator('#session-recent-list .gl-recent-group-head', { hasText: 'Hidden' }).click(); // Show only folded it
  await showOnly(page, C, E);
  assert.deepEqual(await keys(page, HIDDEN), ids(A, B, D));
  assert.deepEqual([...(await store(page, ONLY)).ids].sort(), ids(A, B, D), 'still-hidden old ids plus the new ones, minus picks');
  const untils = await store(page, UNTIL);
  assert.equal(new Set(Object.values(untils)).size, 1, 'all on the new time');
  assert.deepEqual(Object.keys(untils).sort(), ids(A, B, D));
  await undoToast(page);
  assert.deepEqual(await snapshot(page), before);
  await showAll(page);
  assert.deepEqual(await keys(page, HIDDEN), ids(E));
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  await done();
});

test('a session that starts during Show only just appears, and Show all leaves it', async () => {
  const { page, h, done } = await setup();
  await showOnly(page, A);
  assert.equal(await only(page).textContent(), '4', 'no limit: the count alone');
  h.sessions = [S(6, 'alpha - sixth', 'done', 1), ...ALL];
  await poll(page);
  await row(page, h.sessions[0]).waitFor();
  assert.equal(await groupOf(page, h.sessions[0]), 'Terminal');
  assert.deepEqual(await keys(page, HIDDEN), ids(B, C, D, E));
  assert.equal(await only(page).textContent(), '4');
  await done();
});

test('another day reads with the weekday; unhiding the whole batch by hand ends it', async () => {
  const { page, done } = await setup({ sessions: [A, B] });
  await hideTime(page, 'Tomorrow');
  await showOnly(page, A);
  assert.match(await only(page).textContent(), /^1 until [A-Z][a-z]{2} 9 AM$/);
  await page.locator('.gl-recent-group-action').click();
  assert.equal(await only(page).count(), 0);
  await done();
});

test('Undo of Unhide all brings the batch back', async () => {
  const { page, done } = await setup({ seed: { ...pinned(B), ...hiddenSeed(E) } });
  await hideTime(page, '1 hour');
  await showOnly(page, A);
  const before = await snapshot(page);
  await page.locator('.gl-recent-group-action').click();
  assert.deepEqual(await keys(page, HIDDEN), []);
  assert.deepEqual(await keys(page, PINS), ids(B));
  assert.equal(await only(page).count(), 0);
  await undoToast(page);
  assert.deepEqual(await snapshot(page), before);
  assert.equal(await only(page).count(), 1);
  await done();
});

test('the flat Launched list and a lone Hidden group both carry the running Show only', async () => {
  const { page, done } = await setup({ seed: { 'gl-session-sort-v1': 'launched' } });
  await showOnly(page, A);
  assert.deepEqual(await page.locator('#session-recent-list .gl-recent-group-label').allTextContents(), ['Launched', 'Hidden']);
  assert.equal(await page.locator('.gl-recent-group', { hasText: 'Launched' }).locator('.gl-only').count(), 1);
  await selecting(page);
  await page.locator('.gl-recent-group-head', { hasText: 'Hidden' }).click(); // starts folded
  await pick(page, B);
  await page.click('#select-hide');
  await selecting(page);
  await pick(page, A);
  await page.click('#select-hide');
  assert.deepEqual(await page.locator('#session-recent-list .gl-recent-group-label').allTextContents(), ['Hidden']);
  assert.equal(await only(page).count(), 1);
  assert.equal(await only(page).textContent(), '3');
  await done();
});

test('Show only folds the Hidden group; Undo puts the earlier fold state back', async () => {
  const { page, done } = await setup({ seed: hiddenSeed(E) });
  assert.equal(await row(page, E).isVisible(), true);
  await showOnly(page, A);
  for (const s of [B, C, D, E]) assert.equal(await row(page, s).isVisible(), false, s.name);
  await undoToast(page);
  assert.equal(await row(page, E).isVisible(), true, 'open again');
  assert.equal(await store(page, 'gl-session-collapsed-v1'), null, 'no fold was stored before');
  await done();
});

/** Right and bottom edges included: a neighbour painted over an edge shrinks the target. */
const hitsAll = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.width >= 44 && r.height >= 44 && [1, r.width / 2, r.width - 1].every((x) => [1, r.height / 2, r.height - 1].every((y) => el.contains(document.elementFromPoint(r.left + x, r.top + y))));
});

test('phone: menu, search and select bar keep the cards\' 16px edges, and the icons are 44px targets', async () => {
  const { page, done } = await setup();
  assert.equal(await hitsAll(page.locator('#list-menu-btn')), true, 'menu button');
  await page.click('#list-search-btn');
  const pop = await page.locator('#search-pop').boundingBox();
  assert.deepEqual([pop.x, pop.x + pop.width], [16, 374]);
  await page.mouse.click(5, 830);
  await page.click('#list-menu-btn');
  const left = (sel) => page.locator(sel).first().evaluate((e) => e.getBoundingClientRect().left);
  for (const sel of ['#list-menu .list-label', '#list-sort .list-chip', '#list-times .list-chip', '#list-select']) assert.equal(await left(sel), 16, sel);
  await page.click('#list-select');
  assert.equal(await page.locator('#select-count').evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }), 16);
  assert.equal(await page.locator('#select-count').evaluate((e) => getComputedStyle(e).fontFamily === getComputedStyle(document.body).fontFamily), true);
  assert.equal(await left('#select-time'), 16);
  const last = await page.locator('#select-only').boundingBox();
  assert.equal(last.x + last.width, 374);
  await pick(page, A);
  await page.click('#select-only');
  assert.equal(await hitsAll(page.locator('#session-recent-list .gl-only-undo')), true, 'Show all');
  await done();
});

test('wide screen: the menu drops from its button and search sits under its icon', async () => {
  const { page, done } = await setup({ viewport: { width: 1440, height: 900 } });
  for (const [btn, panel] of [['#list-menu-btn', '#list-menu'], ['#list-search-btn', '#search-pop']]) {
    await page.click(btn);
    const b = await page.locator(btn).boundingBox();
    const m = await page.locator(panel).boundingBox();
    assert.ok(Math.abs(m.x + m.width - (b.x + b.width)) < 1, `${panel} right edge ${m.x + m.width} vs ${b.x + b.width}`);
    assert.ok(m.y >= b.y + b.height && m.y < b.y + b.height + 12, `${panel} top ${m.y}`);
    await page.mouse.click(5, 880);
    assert.equal(await page.locator(panel).isVisible(), false);
  }
  await done();
});

test('a search error on a scrolled list stays on screen, with the popup below it', async () => {
  const { page, done } = await setup({ viewport: { width: 390, height: 300 } });
  await page.context().route(`${API_BASE}/sessions/recent?*q=*`, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  assert.ok(await page.evaluate(() => window.scrollY) > 100);
  await page.click('#list-search-btn');
  await page.fill('#session-recent-search', 'yyyy');
  await page.clock.runFor(2000);
  await page.locator('#gl-error:not(.gl-hidden)').waitFor();
  const banner = await page.locator('#gl-error').boundingBox();
  const pop = await page.locator('#search-pop').boundingBox();
  assert.ok(banner.y >= 0 && pop.y >= banner.y + banner.height, `banner ${banner.y}+${banner.height}, popup ${pop.y}`);
  await done();
});

const swipe = async (page, s, dx) => {
  const b = await row(page, s).boundingBox();
  const from = b.x + (dx > 0 ? 40 : b.width - 40);
  await page.mouse.move(from, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(from + dx, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
};

const openHidden = (page) => page.locator('#session-recent-list .gl-recent-group-head', { hasText: 'Hidden' }).click();

const reopen = async (page) => {
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await page.click('#gl-tab-list');
  await page.waitForSelector('#session-recent-list .gl-row');
};

// A and B pinned, only A shown, so the Show only holds B's pin and hides B to E.
const batchWithPin = async (opts = {}) => {
  const t = await setup({ seed: { ...pinned(A, B), [HIDDEN]: {} }, ...opts });
  await showOnly(t.page, A);
  await openHidden(t.page);
  return t;
};

test('a pinned batch session unhidden by swipe is back in Pinned; Undo puts heading and count back', async () => {
  const { page, done } = await batchWithPin();
  await swipe(page, B, 280);
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  assert.equal(await groupOf(page, B), 'Pinned');
  assert.equal(await only(page).textContent(), '3');
  await undoToast(page);
  assert.equal(await only(page).textContent(), '4');
  assert.deepEqual(await keys(page, PINS), ids(A));
  await showAll(page);
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  await done();
});

test('background sessions: Show only and Show all mirror to claude-pin, and a box unhide keeps the pin', async () => {
  const bg = ALL.map((s) => ({ ...s, kind: 'background' }));
  const { page, h, done } = await setup({ seed: { ...pinned(bg[1]), [HIDDEN]: {}, 'gl-session-claude-pin-migrated-v1': '1' }, sessions: bg });
  const posts = [];
  await page.context().route(new RegExp(`${API_BASE}/sessions/[^/]+/claude-pin`), (r) => {
    posts.push(r.request().url().split('/sessions/')[1].slice(0, 8) + ':' + JSON.parse(r.request().postData()).on);
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  const posted = async (on) => { while (posts.length < 4) await page.waitForTimeout(20); assert.deepEqual(posts.splice(0).sort(), [B, C, D, E].map((s) => `${s.id}:${on}`)); };
  await showOnly(page, A);
  await posted(true);
  // Later the box reports B unpinned (unpinned in Claude Code itself): the reconcile unhides it.
  await page.clock.fastForward(5000);
  h.sessions = bg.map((s) => ({ ...s, claudePinned: s.id !== A.id && s.id !== B.id }));
  await poll(page);
  await page.waitForFunction(([k, id]) => !JSON.parse(localStorage.getItem(k))[id], [HIDDEN, B.sessionId]);
  assert.deepEqual(await keys(page, PINS), ids(B));
  await showAll(page);
  while (posts.length < 3) await page.waitForTimeout(20);
  assert.deepEqual(posts.sort(), [C, D, E].map((s) => `${s.id}:false`));
  await done();
});

test('a batch session hidden again by hand, from its row or its project, stays hidden after Show all', async () => {
  const { page, done } = await setup({ seed: { ...pinned(A, B), [HIDDEN]: {} } });
  await showOnly(page, A, E); // two projects left on the strip, so it shows
  await openHidden(page);
  // Hidden rows have no long press: each is unhidden first, then hidden by hand.
  await swipe(page, C, 280);
  await hold(page, row(page, C));
  await page.mouse.up();
  await page.locator('#hide-menu button', { hasText: '1 hour' }).click();
  await swipe(page, B, 280);
  await hold(page, page.locator('#recent-projects [data-project="alpha"]'));
  await page.mouse.up();
  await page.locator('#hide-menu button', { hasText: 'Hide all' }).click();
  assert.deepEqual(await keys(page, HIDDEN), ids(A, B, C, D));
  assert.equal(await only(page).textContent(), '1', 'D is still the batch\'s');
  // Unhidden while the batch still runs: the pin the hand hide took over does not come back.
  await swipe(page, B, 280);
  assert.deepEqual(await keys(page, PINS), []);
  await swipe(page, B, 280);
  await showAll(page);
  assert.deepEqual(await keys(page, HIDDEN), ids(A, B, C));
  await done();
});

test('a second Show only keeps the first one\'s removed pins', async () => {
  const { page, done } = await setup({ seed: { ...pinned(B), [HIDDEN]: {} } });
  await showOnly(page, A);
  await selecting(page);
  await openHidden(page);
  await pick(page, C);
  await page.click('#select-only');
  await showAll(page);
  assert.deepEqual(await keys(page, PINS), ids(B));
  await done();
});

test('after a reload mid-batch, Show all brings sessions and pins back', async () => {
  const { page, done } = await batchWithPin();
  await reopen(page);
  await showAll(page);
  assert.deepEqual(await keys(page, HIDDEN), []);
  assert.deepEqual(await keys(page, PINS), ids(A, B));
  await done();
});

test('a batch that expired while the page was closed is back, with pins, on the next load', async () => {
  const past = Date.now() - 60e3;
  const { page, done } = await setup({ seed: { ...hiddenSeed(B, C), [UNTIL]: { [B.sessionId]: past, [C.sessionId]: past }, [ONLY]: { ids: ids(B, C), until: past, pins: { [B.sessionId]: B } } } });
  assert.deepEqual(await keys(page, HIDDEN), []);
  assert.deepEqual(await keys(page, PINS), ids(B));
  assert.equal(await store(page, ONLY), null);
  await done();
});

// Only a non-interactive session can be swiped closed.
const BG = [A, B, C].map((s) => ({ ...s, kind: 'background' }));

test('a left swipe in select mode closes nothing', async () => {
  const { page, done } = await setup({ sessions: BG });
  await selecting(page);
  await swipe(page, B, -280);
  await page.clock.runFor(10000);
  assert.equal(await store(page, 'gl-session-closes-v1'), null);
  assert.equal(await row(page, B).count(), 1);
  await done();
});

test('closing a batch session takes it out of the count; closing the last ends the batch; Undo restores', async () => {
  const { page, done } = await setup({ sessions: BG });
  await page.context().route(new RegExp(`${API_BASE}/sessions/[^/]+/claude-pin`), (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await showOnly(page, A);
  await openHidden(page);
  // The row leaves the list once its slide-out ends.
  const close = async (s) => { await swipe(page, s, -280); await row(page, s).waitFor({ state: 'detached' }); };
  await close(B);
  assert.equal(await only(page).textContent(), '1');
  await close(C);
  assert.equal(await only(page).count(), 0);
  assert.equal(await store(page, ONLY), null);
  await undoToast(page);
  assert.equal(await only(page).textContent(), '1');
  await done();
});
