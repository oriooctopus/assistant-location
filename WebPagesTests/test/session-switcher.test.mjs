// Session switcher row + queue mode in session.html (docked above the reply row in the detail view).
// Same harness as session.test.mjs: mocked GL bridge, page.route() for /sessions/*, file:// page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
  const h = { sessions: sessions.map((s) => ({ ...s })), replies: [], offline: false, icons: opts.icons || { projects: {}, saved: [], jobs: [] }, iconCalls: [], iconGate: null };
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
  await context.route(new RegExp(`${API_BASE}/sessions/icons`), async (r) => {
    if (h.offline) return r.abort('connectionrefused');
    const req = r.request();
    const sub = new URL(req.url()).pathname.replace('/sessions/icons', '');
    const json = (body) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'GET') return json(h.icons);
    if (h.iconGate) await h.iconGate;
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    h.iconCalls.push({ method: req.method(), path: sub, body });
    if (sub === '/generate') {
      const job = { id: 'job-' + h.iconCalls.length, project: body.project, prompt: body.prompt, status: 'running', candidates: [], createdAt: Date.now() };
      h.icons.jobs.unshift(job);
      return json({ job });
    }
    return json({ ok: true });
  });
  const page = await context.newPage();
  await page.goto(SESSION_URL);
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  return { context, page, h };
}

async function openRow(page, name) {
  await page.click('#gl-tab-list');
  await page.locator('#session-recent-list .gl-row', { hasText: name }).click();
  await page.waitForSelector('#detail-scroll .gl-msg');
}
// Queue, Refresh, Compact and Open in Claude sit in the panel that the chat's title drops; a second tap on the title closes it.
const inPanel = async (page, sel) => { await page.click('#detail-title'); await page.click(sel); await page.click('#detail-title'); };
const cellIds = (page) => page.$$eval('#sw-cells .gl-sw-cell', (els) => els.map((e) => e.dataset.sessionId));
const curId = (page) => page.$eval('#sw-cells .gl-sw-cell.cur', (e) => e.dataset.sessionId);
const cell = (page, id) => page.locator(`#sw-cells .gl-sw-cell[data-session-id="${id}"]`);

const ALL = [WORKING, DONE_NEW, BLOCKED_NEW, DONE_OLD, BLOCKED_OLD];

test('row order: blocked then done, oldest first, working dimmed last; labels and avatars derived', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  assert.deepEqual(await cellIds(page), ['b-old', 'b-new', 'd-old', 'd-new', 'w-1']);
  assert.equal(await curId(page), 'b-new');
  assert.deepEqual(await page.$$eval('#sw-cells .gl-sw-label', (els) => els.map((e) => e.textContent)), ['chips', 'toggle', 'scenario', 'icon', 'delete']);
  assert.equal(await cell(page, 'w-1').evaluate((e) => e.classList.contains('dim')), true);
  assert.equal(await cell(page, 'b-old').evaluate((e) => e.classList.contains('dim')), false);
  // avatar: project letter; same project -> same color; no project -> gray with the name's first letter
  assert.equal(await cell(page, 'b-new').locator('.gl-av').textContent(), 'L');
  const colors = await page.$$eval('#sw-cells .gl-sw-cell .gl-av', (els) => els.map((e) => e.style.background));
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
  await inPanel(page, '#sw-toggle');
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

test('queue toggle: in the title panel; the count then shows under the title too, and Skip shows', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  assert.equal(await page.locator('#sw-toggle').isVisible(), false);
  assert.equal(await page.locator('#detail-queue').isVisible(), false);
  assert.equal(await page.locator('#sw-skip').isVisible(), false);
  await page.click('#detail-title');
  assert.equal(await page.locator('#sw-count').isVisible(), false);
  await page.click('#sw-toggle');
  assert.equal(await page.locator('#sw-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#sw-count').textContent(), '1/4');
  await page.click('#detail-title');
  assert.equal(await page.locator('#detail-queue').isVisible(), true);
  assert.equal(await page.locator('#detail-queue').textContent(), '1/4');
  assert.equal(await page.locator('#sw-skip').isVisible(), true);
  await context.close();
});

test('title panel: drops under the one-row header with the full title and project; closes on the title, the dimmed chat, or a tab', async () => {
  const long = S('long', 'superapp - collapse the three session chat header rows into one compact row', 'blocked', 2);
  const { context, page } = await setup([long, DONE_NEW]);
  await openRow(page, long.name);
  const open = () => page.locator('#sw-menu').isVisible();
  const box = (sel) => page.locator(sel).boundingBox();
  const head = await box('#gl-detail-head');
  assert.ok(head.height <= 55, 'one row even with a long title, was ' + head.height);
  assert.equal(await page.$eval('#detail-name', (e) => e.scrollWidth > e.clientWidth), true, 'the row cuts the title short');
  await page.click('#detail-title');
  assert.equal(await page.getAttribute('#detail-title', 'aria-expanded'), 'true');
  const menu = await box('#sw-menu');
  assert.deepEqual([menu.x, menu.width, Math.round(menu.y)], [0, 390, Math.round(head.y + head.height)]);
  assert.equal(await page.locator('#detail-full-name').textContent(), long.name);
  assert.equal(await page.$eval('#detail-full-name', (e) => e.scrollWidth <= e.clientWidth), true, 'whole title in the panel');
  for (const sel of ['#detail-compact', '#sw-toggle', '#gl-refresh-btn', '#sw-menu-icon', '#sw-menu-rename']) {
    const b = await box(sel);
    assert.ok(b.height >= 44 && b.width >= 44, sel + ' is a 44px target');
  }
  await page.click('#detail-title');
  assert.equal(await open(), false);
  assert.equal(await page.getAttribute('#detail-title', 'aria-expanded'), 'false');
  await page.click('#detail-title');
  await page.waitForTimeout(400); // the menu ignores the tail of the press that opened it
  await page.mouse.click(200, 800);
  assert.equal(await open(), false);
  await page.click('#detail-title');
  await page.click('#gl-tab-list');
  assert.equal(await open(), false);
  assert.equal(await page.locator('#gl-recent').isVisible(), true);
  await context.close();
});

test('title panel: a banner that appears above the header moves the panel down with it, so the title still closes it', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await page.click('#detail-title');
  h.offline = true;
  await page.click('#gl-refresh-btn');
  await page.waitForSelector('#gl-banners .gl-error-banner:not(.gl-hidden)');
  await page.waitForFunction(() => Math.abs(document.getElementById('sw-menu').getBoundingClientRect().top - document.getElementById('gl-detail-head').getBoundingClientRect().bottom) < 1);
  await page.click('#detail-title');
  assert.equal(await page.locator('#sw-menu').isVisible(), false);
  await context.close();
});

test('header icons name themselves on a long press, and that release is not a tap', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  const hold = async (sel, name) => {
    await page.locator(sel).hover();
    await page.mouse.down();
    await page.waitForSelector('#gl-tip:not([hidden])');
    assert.equal(await page.locator('#gl-tip').textContent(), name);
    await page.mouse.up();
    assert.equal(await page.locator('#gl-tip').isVisible(), false);
  };
  await hold('#gl-tab-new', 'New');
  assert.equal(await page.locator('#detail-title').isVisible(), true, 'still in the chat');
  await hold('#gl-tab-list', 'Sessions');
  await hold('#detail-pin', 'Pin');
  assert.equal(await page.getAttribute('#detail-pin', 'aria-pressed'), 'false');
  await page.click('#detail-title');
  await hold('#detail-compact', 'Compact view');
  await hold('#sw-toggle', 'Queue mode');
  assert.equal(await page.getAttribute('#sw-toggle', 'aria-pressed'), 'false');
  await context.close();
});

test('status line: on a narrow phone the queue count drops out whole, never cut', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await inPanel(page, '#sw-toggle');
  const inLine = () => page.evaluate(() => {
    const r = (id) => document.getElementById(id).getBoundingClientRect();
    const line = document.querySelector('.gl-detail-meta').getBoundingClientRect(), q = r('detail-queue');
    return q.top >= line.bottom ? 'gone' : q.right <= line.right && q.bottom <= line.bottom + 1 ? 'whole' : 'cut';
  });
  assert.equal(await inLine(), 'whole');
  await page.setViewportSize({ width: 300, height: 700 });
  assert.equal(await inLine(), 'gone');
  await context.close();
});

test('caught up: no title, so the queue toggle and Refresh sit in the header, and go back to the panel with the next chat', async () => {
  const { context, page } = await setup([DONE_OLD, WORKING]);
  await openRow(page, 'scenario simulator eval calibration');
  await inPanel(page, '#sw-toggle');
  await page.click('#sw-skip');
  assert.equal(await page.locator('.gl-caught-title').isVisible(), true);
  for (const sel of ['#gl-tab-new', '#gl-tab-list', '#sw-toggle', '#gl-refresh-btn']) assert.equal(await page.locator('#gl-detail-head ' + sel).isVisible(), true, sel);
  for (const sel of ['#detail-title', '#detail-notify', '#detail-pin']) assert.equal(await page.locator(sel).isVisible(), false, sel);
  await cell(page, 'w-1').click();
  assert.equal(await page.locator('#gl-detail-head :is(#sw-toggle, #gl-refresh-btn)').count(), 0);
  assert.equal(await page.locator('#detail-title').isVisible(), true);
  await context.close();
});

test('Skip moves to the next ready session without replying; blocked is never cleared', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await inPanel(page, '#sw-toggle');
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
  await inPanel(page, '#sw-toggle');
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
  await inPanel(page, '#sw-toggle');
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

test('label override persists across reload; empty value removes it; hold menu offers Project icon, Rename, Pin, Hide and Always open at bottom', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await page.click('#detail-title');
  assert.deepEqual(await page.$$eval('#sw-menu > button, #sw-menu-times button', (els) => els.filter((e) => e.getClientRects().length).map((e) => e.textContent)), ['Project icon', 'Rename label', '∞', '1h', '3h', 'Tmrw', '1w', 'Always open at bottom']);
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
  await page.click('#detail-title');
  await page.click('#sw-menu-rename');
  await page.fill('#sw-rename-input', '');
  await page.click('#sw-rename-save');
  assert.equal(await cell(page, 'b-new').locator('.gl-sw-label').textContent(), 'toggle');
  await context.close();
});

// ---- project icons -------------------------------------------------------
const SVG = (color) => ({ id: 'svg-' + color, kind: 'svg', svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><path d="M12 2l4 8-4 12-4-12z"/></svg>', color });
const cands = () => ['#1e3a8a', '#7c2d12', '#14532d', '#581c87'].map((c, i) => ({ ...SVG(c), id: 'cand-' + i }));
const openIconSheetFromHeader = async (page, tab) => {
  await page.click('#detail-title');
  await page.click('#sw-menu-icon');
  if (tab) await page.click(`#ics-tabs [data-tab="${tab}"]`);
};
const colorOf = (loc) => loc.evaluate((e) => getComputedStyle(e).backgroundColor);

test('an avatar shows the project icon from /sessions/icons (svg glyph on its colour); no-project sessions keep the letter', async () => {
  const { context, page } = await setup([...ALL, S('np', 'scenario-free thing', 'done', 20)], { icons: { projects: { launcher: SVG('#1e3a8a') }, saved: [], jobs: [] } });
  await openRow(page, 'launcher - session toggle design');
  assert.equal(await page.locator('#detail-avatar .gl-av svg').count(), 1);
  assert.equal(await colorOf(page.locator('#detail-avatar .gl-av')), 'rgb(30, 58, 138)');
  assert.equal(await cell(page, 'd-new').locator('.gl-av svg').count(), 1);
  assert.equal(await cell(page, 'w-1').locator('.gl-av svg').count(), 0);
  assert.equal(await cell(page, 'np').locator('.gl-av').textContent(), 'S');
  await page.click('#detail-title');
  await page.click('#sw-menu-backdrop', { position: { x: 5, y: 700 } });
  await context.close();
});

const EMOJI = (text, color) => ({ id: 'em-' + text, kind: 'emoji', text, color });
const ICON_FALLBACK = [
  S('i-first', 'superapp pay feature red theme', 'done', 30),
  S('i-skill', 'fix the thing', 'done', 25, { skill: 'call' }),
  S('i-none', 'sidebar hover collapse', 'done', 20),
  S('i-prefix', 'launcher - x', 'done', 15),
];
const ICON_FALLBACK_ICONS = { projects: { superapp: EMOJI('\ud83e\uddb8', '#5e5ce6'), call: EMOJI('\ud83d\udcde', '#d6a23a'), launcher: EMOJI('\ud83d\ude80', '#5e5ce6') }, saved: [], jobs: [] };

test('the Sessions list rows repaint with the icons once /sessions/icons loads (nothing cached beforehand)', async () => {
  const { context, page } = await setup(ICON_FALLBACK, { icons: ICON_FALLBACK_ICONS });
  await page.click('#gl-tab-list');
  const av = (name) => page.locator('#session-recent-list .gl-row', { hasText: name }).locator('.gl-av');
  await page.waitForFunction(() => document.querySelector('#session-recent-list .gl-row .gl-av')?.textContent === '\ud83d\ude80');
  assert.equal(await av('launcher - x').textContent(), '\ud83d\ude80');
  assert.equal(await av('superapp pay feature').textContent(), '\ud83e\uddb8');
  assert.equal(await av('sidebar hover').textContent(), 'S');
  await context.close();
});

test('a session without a "project - " prefix takes its icon from its skill, else from a first word that has an icon, else the letter', async () => {
  const { context, page } = await setup(ICON_FALLBACK, { icons: ICON_FALLBACK_ICONS });
  await openRow(page, 'launcher - x');
  assert.equal(await cell(page, 'i-first').locator('.gl-av').textContent(), '\ud83e\uddb8', 'first word superapp');
  assert.equal(await cell(page, 'i-skill').locator('.gl-av').textContent(), '\ud83d\udcde', 'skill call');
  assert.equal(await cell(page, 'i-none').locator('.gl-av').textContent(), 'S', 'no icon under sidebar keeps the letter');
  assert.equal(await cell(page, 'i-prefix').locator('.gl-av').textContent(), '\ud83d\ude80', 'prefix launcher');
  await context.close();
});

test('the hold menu hides the Sent-to bar; a session with no project has no Project icon item', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await inPanel(page, '#sw-toggle');
  await page.fill('#detail-reply', 'go');
  await page.click('#detail-send');
  assert.equal(await page.locator('#sw-sent').isVisible(), true);
  const box = await cell(page, 'd-new').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForSelector('#sw-menu-backdrop:not([hidden])');
  await page.mouse.up();
  assert.equal(await page.locator('#sw-sent').isVisible(), false);
  assert.equal(await page.locator('#sw-menu-icon').isVisible(), true);
  await page.click('#sw-menu-backdrop', { position: { x: 5, y: 5 } });
  const nb = await cell(page, 'd-old').boundingBox();
  await page.mouse.move(nb.x + 20, nb.y + 20);
  await page.mouse.down();
  await page.waitForFunction(() => !document.getElementById('sw-menu-backdrop').hidden);
  await page.mouse.up();
  assert.equal(await page.locator('#sw-menu-icon').isVisible(), false);
  await context.close();
});

test('Letter tab Use repaints every avatar before the PUT answers, and the PUT carries the icon', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  let release;
  h.iconGate = new Promise((r) => { release = r; });
  await openIconSheetFromHeader(page, 'letter');
  await page.fill('#ics-letter-input', 'q');
  await page.locator('#ics-letter-sw button').nth(2).click();
  await page.click('#ics-letter-use');
  assert.equal(await page.locator('#icon-sheet').isHidden(), true, 'sheet closes at once');
  assert.equal(await page.locator('#detail-avatar .gl-av').textContent(), 'Q');
  assert.equal(await colorOf(page.locator('#detail-avatar .gl-av')), 'rgb(48, 176, 199)');
  assert.equal(await cell(page, 'd-new').locator('.gl-av').textContent(), 'Q');
  assert.equal(h.iconCalls.length, 0, 'the server has not answered yet');
  release();
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  assert.equal(h.iconCalls.length, 1);
  const c = h.iconCalls[0];
  assert.equal(c.method, 'PUT');
  assert.equal(c.path, '/project');
  assert.equal(c.body.project, 'launcher');
  assert.deepEqual({ kind: c.body.icon.kind, text: c.body.icon.text, color: c.body.icon.color }, { kind: 'letter', text: 'Q', color: '#30B0C7' });
  assert.ok(c.body.icon.id);
  await context.close();
});

test('the icon op queue survives a reload while offline and replays exactly once when back online', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  h.offline = true;
  await openIconSheetFromHeader(page, 'emoji');
  await page.fill('#ics-emoji-input', '\ud83e\uddfa');
  await page.click('#ics-emoji-use');
  assert.equal(await page.locator('#detail-avatar .gl-av').textContent(), '\ud83e\uddfa');
  await page.waitForTimeout(300);
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('gl-session-icon-ops-v1'))).length, 1);
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('gl-session-icon-ops-v1'))).length, 1, 'still queued after the reload');
  await openRow(page, 'launcher - session toggle design');
  assert.equal(await page.locator('#detail-avatar .gl-av').textContent(), '\ud83e\uddfa', 'painted from the cache while offline');
  h.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(400);
  assert.deepEqual(h.iconCalls.map((c) => c.method + c.path), ['PUT/project']);
  await context.close();
});

test('Generate closes the sheet, spins the project avatars, and the Icons ready bar appears when the job flips', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page, 'ai');
  assert.equal(await page.inputValue('#ics-ai-input'), '');
  assert.equal(await page.locator('#ics-ai-go').isDisabled(), true, 'Generate waits for a prompt');
  assert.equal(await page.locator('#ics-ai-input').getAttribute('placeholder'), 'Describe the icon');
  await page.fill('#ics-ai-input', 'a red rocket');
  await page.click('#ics-ai-go');
  assert.equal(await page.locator('#icon-sheet').isHidden(), true);
  assert.equal(await page.locator('#detail-avatar .gl-av.spin').count(), 1);
  assert.equal(await cell(page, 'd-new').locator('.gl-av.spin').count(), 1);
  assert.equal(await cell(page, 'w-1').locator('.gl-av.spin').count(), 0, 'other projects do not spin');
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  const g = h.iconCalls[0];
  assert.equal(g.path, '/generate');
  assert.equal(g.body.project, 'launcher');
  assert.equal(g.body.prompt, 'a red rocket');
  assert.ok(g.body.key);
  assert.equal(await page.locator('#icon-bar-detail').isHidden(), true);
  h.icons.jobs[0].status = 'ready';
  h.icons.jobs[0].candidates = cands();
  await page.waitForSelector('#icon-bar-detail:not(.gl-hidden)', { timeout: 7000 });
  assert.match(await page.locator('#icon-bar-detail').textContent(), /Icons ready \u00b7 launcher/);
  assert.equal(await page.locator('#icon-bar-detail .gl-ib-thumbs .gl-av').count(), 4);
  assert.equal(await page.locator('#detail-avatar .gl-av.spin').count(), 0);
  await context.close();
});

test('Pick then Use + Save issues PUT project, POST saved, then dismiss, in that order', async () => {
  const job = { id: 'job-r', project: 'launcher', prompt: 'rocket', status: 'ready', candidates: cands(), createdAt: NOW };
  const { context, page, h } = await setup(ALL, { icons: { projects: {}, saved: [], jobs: [job] } });
  await openRow(page, 'launcher - session toggle design');
  await page.click('#icon-bar-detail button');
  assert.equal(await page.locator('#icp-grid .icp-cell').count(), 4);
  await page.locator('#icp-grid .icp-cell').nth(1).click();
  await page.click('#icp-save');
  assert.equal(await colorOf(page.locator('#detail-avatar .gl-av')), 'rgb(124, 45, 18)');
  assert.equal(await page.locator('#icon-bar-detail').isHidden(), true);
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  assert.deepEqual(h.iconCalls.map((c) => c.method + c.path), ['PUT/project', 'POST/saved', 'POST/jobs/job-r/dismiss']);
  assert.equal(h.iconCalls[0].body.icon.id, 'cand-1');
  assert.equal(h.iconCalls[1].body.icon.id, 'cand-1');
  await context.close();
});

test('a failed job shows Retry, which dismisses it and generates again with the same prompt', async () => {
  const job = { id: 'job-f', project: 'launcher', prompt: 'a red rocket', status: 'failed', error: 'x', candidates: [], createdAt: NOW };
  const { context, page, h } = await setup(ALL, { icons: { projects: {}, saved: [], jobs: [job] } });
  await openRow(page, 'launcher - session toggle design');
  assert.match(await page.locator('#icon-bar-detail').textContent(), /Icons failed \u00b7 launcher/);
  await page.getByRole('button', { name: 'Retry' }).first().click();
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  assert.deepEqual(h.iconCalls.map((c) => c.method + c.path), ['POST/jobs/job-f/dismiss', 'POST/generate']);
  assert.equal(h.iconCalls[1].body.prompt, 'a red rocket');
  assert.equal(await page.locator('#detail-avatar .gl-av.spin').count(), 1);
  await context.close();
});

test('the ready bar also shows on the launcher list', async () => {
  const job = { id: 'job-r', project: 'launcher', prompt: 'rocket', status: 'ready', candidates: cands(), createdAt: NOW };
  const { context, page } = await setup(ALL, { icons: { projects: {}, saved: [], jobs: [job] } });
  await page.click('#gl-tab-list');
  assert.equal(await page.locator('#icon-bar-launcher').isVisible(), true);
  assert.match(await page.locator('#icon-bar-launcher').textContent(), /Icons ready \u00b7 launcher/);
  await context.close();
});

test('Saved tab: empty says None; tap uses an icon and closes; long-press deletes it from the library', async () => {
  const a = { id: 'sv-a', kind: 'emoji', text: '\ud83e\uddfa', color: '#34A06A' }, b = { id: 'sv-b', kind: 'letter', text: 'T', color: '#C25B8E' };
  const { context, page, h } = await setup(ALL, { icons: { projects: {}, saved: [a, b], jobs: [] } });
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page);
  assert.equal(await page.locator('#ics-grid .ics-tile').count(), 2);
  const box = await page.locator('#ics-grid .ics-tile').nth(1).boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.waitForSelector('.ics-del');
  await page.mouse.up();
  await page.click('.ics-del');
  assert.equal(await page.locator('#ics-grid .ics-tile').count(), 1);
  await page.locator('#ics-grid .ics-tile').first().click();
  assert.equal(await page.locator('#icon-sheet').isHidden(), true);
  assert.equal(await page.locator('#detail-avatar .gl-av').textContent(), '\ud83e\uddfa');
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  assert.deepEqual(h.iconCalls.map((c) => c.method + c.path), ['DELETE/saved/sv-b', 'PUT/project']);
  await openIconSheetFromHeader(page);
  await page.locator('#ics-grid .ics-tile').first().click({ button: 'right' }).catch(() => {});
  await context.close();
  const ctx2 = await setup(ALL);
  await openRow(ctx2.page, 'launcher - session toggle design');
  await openIconSheetFromHeader(ctx2.page);
  assert.equal(await ctx2.page.locator('#ics-grid').textContent(), 'None');
  await ctx2.context.close();
});

// ---- field dictation (rename label + icon prompt mics) ------------------------
const calls = (page, m) => page.evaluate((m) => window.__glCallLog.filter((c) => c.method === m), m);
const DRAFT = 'gl-session-iconprompt-draft-v1:launcher';

test('mic: a transcript that arrives after the sheet closed lands in the persisted draft, is acked after, and prefills the next open', async () => {
  const { context, page, h } = await setup(ALL);
  await page.evaluate(() => window.__glMock.configure({ responses: { voiceStop: { text: 'a red rocket', id: 'v1' } }, delays: { voiceStop: 1200 } }));
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page, 'ai');
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => window.__glCallLog.some((c) => c.method === 'voiceStart'));
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => window.__glCallLog.some((c) => c.method === 'voiceStop'));
  await page.click('#ics-close');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), DRAFT), null, 'not delivered yet');
  await page.waitForFunction((k) => localStorage.getItem(k) === 'a red rocket', DRAFT);
  assert.equal((await calls(page, 'voiceAck')).length, 1);
  assert.equal((await calls(page, 'voiceAck'))[0].params.id, 'v1');
  await page.waitForTimeout(300);
  assert.equal(h.iconCalls.filter((c) => c.path === '/generate').length, 0, 'a closed sheet generates nothing');
  assert.equal(await page.evaluate(() => localStorage.getItem('gl-session-icon-ops-v1')), null, 'nor queues it');
  await openIconSheetFromHeader(page, 'ai');
  assert.equal(await page.inputValue('#ics-ai-input'), 'a red rocket');
  await context.close();
});

test('mic: closing the sheet while still recording stops the clip and its transcript goes to the draft; an empty transcript keeps the clip', async () => {
  const { context, page } = await setup(ALL);
  await page.evaluate(() => window.__glMock.configure({ responses: { voiceStop: { text: 'blue ship', id: 'v2' } } }));
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page, 'ai');
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => window.__glCallLog.some((c) => c.method === 'voiceStart'));
  await page.waitForFunction(() => document.querySelector('#ics-ai-field .gl-icon-btn').classList.contains('recording'));
  await page.click('#ics-close');
  await page.waitForFunction((k) => localStorage.getItem(k) === 'blue ship', DRAFT);
  assert.equal((await calls(page, 'voiceAck')).length, 1);
  await page.evaluate(() => window.__glMock.configure({ responses: { voiceStop: { code: 'empty_transcript', id: 'v3' } } }));
  await openIconSheetFromHeader(page, 'ai');
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => document.querySelector('#ics-ai-field .gl-icon-btn').classList.contains('recording'));
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => window.__glCallLog.filter((c) => c.method === 'voiceStop').length === 2);
  await page.waitForTimeout(300);
  assert.equal((await calls(page, 'voiceAck')).length, 1, 'the empty clip is never acked');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), DRAFT), 'blue ship');
  await context.close();
});

test('mic: a queued (offline) clip whose transcript turns up after the sheet closed goes to the draft, not the launcher prompt', async () => {
  const { context, page } = await setup(ALL);
  await page.evaluate(() => window.__glMock.configure({ responses: { voiceStop: { code: 'queued', id: 'v4' } } }));
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page, 'ai');
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => document.querySelector('#ics-ai-field .gl-icon-btn').classList.contains('recording'));
  await page.click('#ics-ai-field .gl-icon-btn');
  await page.waitForFunction(() => window.__glCallLog.some((c) => c.method === 'voiceStop'));
  await page.click('#ics-close');
  await page.evaluate(() => window.__glMock.configure({ responses: { voicePending: { ready: [{ id: 'v4', text: 'late words' }], failed: [], pending: [], waiting: 0 } } }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction((k) => localStorage.getItem(k) === 'late words', DRAFT, { timeout: 7000 });
  assert.equal(await page.inputValue('#session-prompt'), '', 'the launcher prompt is untouched');
  await context.close();
});

// Tap to stop submits; only hold + Insert leaves the words in the field.
const LABELS = (page) => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('gl-session-labels-v1') || '{}')));
const hear = (page, text) => page.evaluate((t) => window.__glMock.configure({ responses: { voiceStop: { text: t, id: 'v' + Math.random() } } }), text);
const rec = async (page, sel) => { await page.click(sel); await page.waitForFunction((s) => document.querySelector(s).classList.contains('recording'), sel); };
async function holdTo(page, sel, word) {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
  const t = page.locator('.gl-field-mic .gl-hold-target:visible', { hasText: word }); await t.waitFor();
  const r = await t.boundingBox();
  assert.ok(r.x >= 0 && r.x + r.width <= page.viewportSize().width && r.y >= 0, word + ' is on screen ' + JSON.stringify(r));
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/pre-' + word + sel.replace(/\W+/g, '-') + '.png' });
  assert.equal(await t.evaluate((el, [x, y]) => { el.style.pointerEvents = 'auto'; const top = document.elementFromPoint(x, y); el.style.pointerEvents = ''; return top === el; }, [r.x + r.width / 2, r.y + r.height / 2]), true, word + ' is not covered or clipped');
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.waitForTimeout(250); // the held target has grown
  const hits = await page.evaluate(() => { // a title is measured by its text: its box stretches across the row
    const vis = (q) => [...document.querySelectorAll(q)].filter((e) => e.offsetParent), col = document.querySelector('.tray-backdrop:not([hidden]) .ics-head').getBoundingClientRect();
    const clipped = (e, r) => { for (let p = e.parentElement; p; p = p.parentElement) { const b = p.getBoundingClientRect(); if (getComputedStyle(p).overflowY !== 'visible' && (r.top < b.top || r.bottom > b.bottom)) return true; } return false; };
    return vis('.gl-field-mic .gl-hold-target').flatMap((e) => {
      const r = e.getBoundingClientRect();
      return vis('.ics-name, #ics-ai-go, #sw-rename-save, #icp-regen').map((o) => { const g = document.createRange(); g.selectNodeContents(o); return [o, (o.className === 'ics-name' ? g : o).getBoundingClientRect()]; }).filter(([, b]) => r.left < b.right + 2 && b.left < r.right + 2 && r.top < b.bottom + 2 && b.top < r.bottom + 2).map(([o]) => e.textContent + ' over ' + (o.id || o.className))
        .concat(r.left < col.left - 1 || r.right > col.right + 1 ? [e.textContent + ' outside the column'] : [])
        .concat(clipped(e, r) ? [e.textContent + ' clipped'] : []);
    });
  });
  assert.deepEqual(hits, [], 'the held targets touch neither the title nor a button');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/hold-' + word + sel.replace(/\W+/g, '-') + '.png' });
  await page.mouse.up();
}
async function openRenameSheet(page) { await page.click('#detail-avatar'); await page.click('#sw-menu-rename'); await page.waitForSelector('#sw-rename:not([hidden])'); }

test('mic: rename: tap to stop saves the spoken name in place of the old one; hold + Insert only fills; hold + Cancel discards', async () => {
  const { context, page } = await setup(ALL), M = '#sw-rename-row .gl-icon-btn';
  await openRow(page, 'launcher - session toggle design');
  await openRenameSheet(page);
  await hear(page, 'wrong');
  await rec(page, M); await holdTo(page, M, 'Cancel');
  await page.waitForTimeout(300);
  assert.equal((await calls(page, 'voiceCancel')).length, 1);
  assert.equal((await calls(page, 'voiceStop')).length, 0);
  await hear(page, 'Icons');
  await rec(page, M); await holdTo(page, M, 'Insert');
  await page.waitForFunction(() => document.querySelector('#sw-rename-input').value === 'Icons');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#sw-rename').isVisible(), true, 'still open');
  assert.deepEqual(await LABELS(page), [], 'nothing saved');
  await hear(page, 'two.');
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => document.querySelector('#sw-rename').hidden);
  assert.deepEqual(await LABELS(page), ['Icons two']);
  await openRenameSheet(page);
  await hear(page, 'Fresh.');
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => document.querySelector('#sw-rename').hidden);
  assert.deepEqual(await LABELS(page), ['Fresh'], 'a spoken name replaces the shown one');
  await context.close();
});

test('mic: rename: a transcript that arrives after the sheet closed, or that is only punctuation, never changes the name', async () => {
  const { context, page } = await setup(ALL), M = '#sw-rename-row .gl-icon-btn';
  await openRow(page, 'launcher - session toggle design');
  await openRenameSheet(page);
  await page.fill('#sw-rename-input', 'Mine'); await page.click('#sw-rename-save');
  assert.deepEqual(await LABELS(page), ['Mine']);
  await openRenameSheet(page);
  await hear(page, '...');
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => window.__glCallLog.some((c) => c.method === 'voiceAck'));
  await page.waitForTimeout(300);
  assert.deepEqual(await LABELS(page), ['Mine'], 'punctuation did not delete it');
  await page.fill('#sw-rename-input', 'Typed'); // a half-typed name he then closes on
  await page.evaluate(() => window.__glMock.configure({ responses: { voiceStop: { text: 'Late', id: 'late1' } }, delays: { voiceStop: 1000 } }));
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => window.__glCallLog.filter((c) => c.method === 'voiceStop').length === 2);
  await page.click('#sw-rename-close');
  await page.waitForFunction(() => window.__glCallLog.filter((c) => c.method === 'voiceAck').length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual(await LABELS(page), ['Mine'], 'the late words saved nothing');
  await context.close();
});

test('mic: icon prompt: tap to stop generates from the words; hold + Insert only fills and leaves Generate enabled', async () => {
  const { context, page } = await setup(ALL), M = '#ics-ai-field .gl-icon-btn';
  const jobs = () => page.evaluate(() => JSON.stringify(localStorage)).then((s) => s.includes('a red rocket with stars'));
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page, 'ai');
  await hear(page, 'a red rocket');
  await rec(page, M); await holdTo(page, M, 'Insert');
  await page.waitForFunction(() => document.querySelector('#ics-ai-input').value === 'a red rocket');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#icon-sheet').isVisible(), true);
  assert.equal(await page.locator('#ics-ai-go').isDisabled(), false);
  await hear(page, 'with stars');
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => document.querySelector('#icon-sheet').hidden);
  assert.equal(await jobs(), true, 'the generation was started with the whole prompt');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), DRAFT), null);
  await context.close();
});

test('mic: icon change: tap to stop regenerates with the spoken change; hold + Insert only fills', async () => {
  const job = { id: 'job-r', project: 'launcher', prompt: 'a red rocket', status: 'ready', candidates: cands(), createdAt: NOW };
  const { context, page, h } = await setup(ALL, { icons: { projects: {}, saved: [], jobs: [job] } });
  const M = '#icp-change-field .gl-icon-btn', gen = () => h.iconCalls.filter((c) => c.path === '/generate');
  await openRow(page, 'launcher - session toggle design');
  await page.click('#icon-bar-detail button');
  await hear(page, 'bluer');
  await rec(page, M); await holdTo(page, M, 'Insert');
  await page.waitForFunction(() => document.querySelector('#icp-change').value === 'bluer');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#icon-pick').isVisible(), true);
  assert.equal(gen().length, 0, 'Insert starts nothing');
  await hear(page, 'and rounder');
  await rec(page, M); await page.click(M);
  await page.waitForFunction(() => document.querySelector('#icon-pick').hidden && !localStorage.getItem('gl-session-icon-ops-v1'));
  assert.deepEqual(gen().map((c) => c.body.prompt), ['a red rocket. Change: bluer and rounder']);
  await context.close();
});

// ---- UI review fixes -----------------------------------------------------
test('hold menu: Pin becomes Unpin once pinned, and the held cell stays highlighted while it is open', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  const hold = async () => {
    const box = await cell(page, 'd-new').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.waitForSelector('#sw-menu-backdrop:not([hidden])');
    await page.mouse.up();
  };
  await hold();
  assert.equal(await page.locator('#sw-menu-pin').textContent(), 'Pin');
  assert.equal(await cell(page, 'd-new').evaluate((e) => e.classList.contains('held')), true);
  const cb = await cell(page, 'd-new').boundingBox();
  const mb = await page.locator('#sw-menu').boundingBox();
  assert.ok(mb.x >= 16 && Math.abs(mb.x - Math.max(16, Math.min(cb.x, 390 - mb.width - 16))) < 1.5, 'menu left edge aligned to the cell, clamped to the gutter');
  await page.click('#sw-menu-pin');
  assert.equal(await cell(page, 'd-new').evaluate((e) => e.classList.contains('held')), false);
  await hold();
  assert.equal(await page.locator('#sw-menu-pin').textContent(), 'Unpin');
  await context.close();
});

test('the queue toggle shows only its icon when nothing is ready (no 0/0)', async () => {
  const { context, page } = await setup([WORKING]);
  await openRow(page, 'picnic - did we actually delete the photos');
  await inPanel(page, '#sw-toggle');
  assert.equal(await page.locator('#sw-count').textContent(), '');
  await context.close();
});

test('Pick: Regenerate carries the change text onto the original prompt with a new key; empty change resends the prompt; View label on the Sent bar', async () => {
  const job = { id: 'job-r', project: 'launcher', prompt: 'a red rocket', status: 'ready', candidates: cands(), createdAt: NOW };
  const { context, page, h } = await setup(ALL, { icons: { projects: {}, saved: [], jobs: [job] } });
  await openRow(page, 'launcher - session toggle design');
  await page.click('#icon-bar-detail button');
  assert.equal(await page.locator('#icp-change').getAttribute('placeholder'), 'What to change');
  await page.fill('#icp-change', ' bluer ');
  assert.equal(await page.evaluate(() => localStorage.getItem('gl-session-iconchange-draft-v1:launcher')), ' bluer ');
  await page.click('#icp-regen');
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  const gen = h.iconCalls.filter((c) => c.path === '/generate');
  assert.equal(gen.length, 1);
  assert.equal(gen[0].body.prompt, 'a red rocket. Change: bluer');
  assert.ok(gen[0].body.key);
  assert.equal(await page.evaluate(() => localStorage.getItem('gl-session-iconchange-draft-v1:launcher')), null);
  // second round: nothing typed, the original prompt goes again under a different key
  h.icons.jobs[0] = { ...h.icons.jobs[0], prompt: 'a red rocket', status: 'ready', candidates: cands() };
  await page.waitForSelector('#icon-bar-detail:not(.gl-hidden) button', { timeout: 8000 });
  await page.click('#icon-bar-detail button');
  await page.click('#icp-regen');
  await page.waitForFunction(() => !localStorage.getItem('gl-session-icon-ops-v1'));
  const gen2 = h.iconCalls.filter((c) => c.path === '/generate');
  assert.equal(gen2.length, 2);
  assert.equal(gen2[1].body.prompt, 'a red rocket');
  assert.notEqual(gen2[1].body.key, gen2[0].body.key);
  await context.close();
});

test('the Sent bar button says View, and the icon sheet and its emoji input are not auto-focused', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'together - add chips button');
  await inPanel(page, '#sw-toggle');
  await page.fill('#detail-reply', 'go');
  await page.click('#detail-send');
  assert.equal(await page.locator('#sw-sent-back').textContent(), 'View');
  await openIconSheetFromHeader(page, 'emoji');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), '');
  await context.close();
});

test('icon sheet: tab row stays put across the four tabs', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await openIconSheetFromHeader(page);
  const ys = [];
  for (const t of ['saved', 'emoji', 'letter', 'ai']) {
    await page.click(`#ics-tabs [data-tab="${t}"]`);
    ys.push(JSON.stringify(await page.locator('#ics-tabs').boundingBox()), JSON.stringify(await page.locator('#icon-sheet .tray-sheet').boundingBox()));
  }
  assert.equal(new Set(ys).size, 2, 'tabs and sheet keep one box');
  await context.close();
});

const lsKeys = (page, key) => page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k) || '{}')), key);

test('bar order: pinned sessions first, hidden last, the rest in queue order, working ones after all', async () => {
  const { context, page } = await setup(ALL, { initScript: `(function () {
    if (localStorage.getItem('gl-session-hidden-v1') !== null) return;
    localStorage.setItem('gl-session-pins-v1', JSON.stringify({ 'w-1': { sessionId: 'w-1' } }));
    localStorage.setItem('gl-session-hidden-v1', JSON.stringify({ 'b-old': { sessionId: 'b-old' } }));
  })();` });
  await openRow(page, 'launcher - session toggle design');
  assert.deepEqual(await cellIds(page), ['b-new', 'd-old', 'd-new', 'b-old', 'w-1']);
  await context.close();
});

test('bar order: a pinned working session still sits after the blocked and done ones, dimmed', async () => {
  const { context, page } = await setup([WORKING, DONE_OLD, BLOCKED_OLD], { initScript: `(function () {
    if (localStorage.getItem('gl-session-hidden-v1') !== null) return;
    localStorage.setItem('gl-session-pins-v1', JSON.stringify({ 'w-1': { sessionId: 'w-1' } }));
    localStorage.setItem('gl-session-hidden-v1', '{}');
  })();` });
  await openRow(page, 'together - add chips button');
  assert.deepEqual(await cellIds(page), ['b-old', 'd-old', 'w-1']);
  assert.equal(await cell(page, 'w-1').evaluate((e) => e.classList.contains('dim')), true);
  await context.close();
});

test('avatar menu offline: Hide on a pinned session drops the pin and moves its cell last; Pin on a hidden one unhides it', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  h.offline = true;
  const hold = async () => {
    const box = await cell(page, 'd-new').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.waitForSelector('#sw-menu-backdrop:not([hidden])');
    await page.mouse.up();
  };
  await hold();
  await page.click('#sw-menu-pin');
  assert.deepEqual(await cellIds(page), ['d-new', 'b-old', 'b-new', 'd-old', 'w-1']);
  await hold();
  assert.equal(await page.locator('#sw-menu-hide').isVisible(), false);
  await page.click('#sw-menu-times [aria-label="Hide, no limit"]');
  assert.deepEqual(await lsKeys(page, 'gl-session-hidden-v1'), ['d-new']);
  assert.deepEqual(await lsKeys(page, 'gl-session-pins-v1'), []);
  assert.deepEqual(await cellIds(page), ['b-old', 'b-new', 'd-old', 'd-new', 'w-1']);
  await hold();
  assert.equal(await page.locator('#sw-menu-hide').isVisible(), true);
  assert.equal(await page.locator('#sw-menu-times').isVisible(), false);
  await page.click('#sw-menu-pin');
  assert.deepEqual(await lsKeys(page, 'gl-session-pins-v1'), ['d-new']);
  assert.deepEqual(await lsKeys(page, 'gl-session-hidden-v1'), []);
  assert.deepEqual(await cellIds(page), ['d-new', 'b-old', 'b-new', 'd-old', 'w-1']);
  await context.close();
});

// ---- tap-to-close + hold-drag reorder --------------------------------------
const armed = (page, id) => cell(page, id).evaluate((e) => e.classList.contains('armed'));
const closes = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('gl-session-closes-v1') || '{}'));
async function dragCell(page, id, toId) {
  const box = await cell(page, id).boundingBox();
  const to = await cell(page, toId).boundingBox();
  const y = box.y + 20;
  await page.mouse.move(box.x + 20, y);
  await page.mouse.down();
  await page.waitForSelector('#sw-menu-backdrop:not([hidden])');
  const tx = to.x - 10; // well past the target's centre
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 20 + ((tx - box.x - 20) * i) / 10, y);
  await page.mouse.up();
}

test('tap on the current cell arms the close X, other cells only switch, and it disarms by itself', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'd-old').click();
  assert.equal(await armed(page, 'd-old'), false, 'a switching tap does not arm');
  await cell(page, 'b-new').click();
  assert.equal(await armed(page, 'b-new'), false);
  await cell(page, 'b-new').click();
  assert.equal(await armed(page, 'b-new'), true);
  await page.waitForTimeout(2700);
  assert.equal(await armed(page, 'b-new'), false);
  assert.equal(await curId(page), 'b-new');
  assert.equal(await page.evaluate(() => document.body.classList.contains('detail-mode')), true);
  await context.close();
});

test('tap, tap on the current cell closes it and opens the neighbour', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'b-new').click();
  await cell(page, 'b-new').click();
  assert.ok('b-new' in await closes(page), 'close recorded');
  assert.deepEqual(await cellIds(page), ['b-old', 'd-old', 'd-new', 'w-1']);
  assert.equal(await curId(page), 'd-old');
  assert.equal(await page.locator('#detail-name').textContent(), 'scenario simulator eval calibration');
  await context.close();
});

test('offline, tap-tap close still updates the row and the detail', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'd-old').click(); // cache d-old's transcript
  await page.waitForSelector('#detail-scroll .gl-msg');
  await cell(page, 'b-new').click();
  h.offline = true;
  await context.setOffline(true);
  await cell(page, 'b-new').click();
  assert.equal(await armed(page, 'b-new'), true);
  await cell(page, 'b-new').click();
  assert.deepEqual(await cellIds(page), ['b-old', 'd-old', 'd-new', 'w-1']);
  assert.equal(await curId(page), 'd-old');
  assert.equal(await page.locator('#detail-name').textContent(), 'scenario simulator eval calibration');
  await context.close();
});

test('closing the only session in the row returns to the list', async () => {
  const { context, page } = await setup([BLOCKED_NEW]);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'b-new').click();
  await cell(page, 'b-new').click();
  assert.ok('b-new' in await closes(page));
  await page.waitForFunction(() => !document.body.classList.contains('detail-mode'));
  await context.close();
});

test('hold then drag: menu closes, the cell reorders, the order survives a reload and clicks still work', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await dragCell(page, 'd-new', 'b-old');
  await page.waitForSelector('#sw-menu-backdrop', { state: 'hidden' });
  const ids = await cellIds(page);
  assert.equal(ids[0], 'd-new', 'dragged past b-old: ' + ids);
  assert.equal(await cell(page, 'd-new').evaluate((e) => e.classList.contains('drag')), false);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gl-session-switcher-order-v1'))), ids);
  await cell(page, 'd-old').click();
  assert.equal(await curId(page), 'd-old', 'no swallowed click after the drag');
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('session-project-pill').dataset.ready);
  await openRow(page, 'launcher - session toggle design');
  assert.deepEqual(await cellIds(page), ids);
  await context.close();
});

test('an armed cell that is held and dragged reorders instead of closing', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  await cell(page, 'b-new').click();
  assert.equal(await armed(page, 'b-new'), true);
  await dragCell(page, 'b-new', 'b-old');
  await page.waitForSelector('#sw-menu-backdrop', { state: 'hidden' });
  assert.equal((await cellIds(page))[0], 'b-new');
  assert.equal(await armed(page, 'b-new'), false);
  assert.equal(await curId(page), 'b-new');
  assert.deepEqual(await closes(page), {});
  await context.close();
});

test('Refresh in a chat spins from the tap until the transcript answer is in, and shows the new message', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await context.route(new RegExp(`${API_BASE}/sessions/b-new/transcript`), async (r) => {
    await gate;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      session: h.sessions.find((s) => s.sessionId === 'b-new'), truncated: false,
      messages: [{ uuid: 'm-b-new', role: 'assistant', text: 'transcript of b-new', tools: [], at: '2026-10-04T10:01:00Z' },
        { uuid: 'm-2', role: 'assistant', text: 'arrived on refresh', tools: [], at: '2026-10-04T10:02:00Z' }],
    }) });
  });
  const btn = page.locator('#gl-refresh-btn');
  await page.click('#detail-title');
  await btn.click();
  assert.equal(await btn.evaluate((e) => e.classList.contains('spinning') && getComputedStyle(e.querySelector('svg')).animationName), 'glmicspin');
  await page.waitForTimeout(900); // past the minimum spin: still waiting on the box
  assert.equal(await btn.evaluate((e) => e.classList.contains('spinning')), true);
  release();
  await page.waitForSelector('#detail-scroll .gl-msg:has-text("arrived on refresh")');
  await page.waitForFunction(() => !document.getElementById('gl-refresh-btn').classList.contains('spinning'));
  await context.close();
});

test('Refresh offline still spins on the tap, then stops', async () => {
  const { context, page, h } = await setup(ALL);
  await openRow(page, 'launcher - session toggle design');
  h.offline = true;
  const btn = page.locator('#gl-refresh-btn');
  await page.click('#detail-title');
  await btn.click();
  assert.equal(await btn.evaluate((e) => e.classList.contains('spinning')), true);
  await page.waitForFunction(() => !document.getElementById('gl-refresh-btn').classList.contains('spinning'));
  await context.close();
});

test('a session stopped on an approval shows what it asks for, and drops it once answered', async () => {
  const { context, page, h } = await setup([S('b-ask', 'launcher - hide timer', 'blocked', 5, { needs: 'approve Bash: rm -f $D/*.html', bridgeUrl: 'https://claude.ai/code/session_ask' }), BLOCKED_OLD]);
  await openRow(page, 'launcher - hide timer');
  assert.equal(await page.locator('.gl-needs-text').textContent(), 'Approve Bash: rm -f $D/*.html');
  assert.equal(await page.locator('a.gl-needs').getAttribute('href'), h.sessions[0].bridgeUrl); // a tap goes where it can be answered
  Object.assign(h.sessions[0], { state: 'working', needs: null }); // approved in the terminal
  await page.waitForSelector('#detail-state.working', { timeout: 7000 }); // the 4s poll, not the 15s idle one
  assert.equal(await page.locator('.gl-needs').count(), 0);
  await cell(page, 'b-old').click(); // blocked with a question it already asked in its last message
  await page.waitForSelector('#detail-scroll .gl-msg:has-text("transcript of b-old")');
  assert.equal(await page.locator('.gl-needs').count(), 0);
  await context.close();
});

test('a transcript whose body stalls after the headers does not end polling', async () => {
  // A real server: route.fulfill cannot send headers and then hold the body.
  let hits = 0;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    hits++;
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    if (hits === 1) return res.write('{"session":'); // never finished
    return res.end(JSON.stringify({ session: WORKING, truncated: false, messages: [{ uuid: 'n', role: 'assistant', text: 'newer message', tools: [], at: '2026-10-04T10:03:00Z' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { context, page } = await setup([WORKING]);
  await page.clock.install();
  await openRow(page, 'picnic - did we actually');
  await page.evaluate((port) => {
    const real = window.fetch;
    window.fetch = (u, o) => real(/transcript$/.test(u) ? `http://127.0.0.1:${port}/transcript` : u, o);
  }, server.address().port);
  for (let i = 0; i < 40 && !(await page.getByText('newer message').count()); i++) {
    await page.clock.runFor(1000);
    await new Promise((r) => setTimeout(r, 50)); // real time for the socket
  }
  assert.equal(await page.getByText('newer message').count(), 1);
  server.closeAllConnections();
  server.close();
  await context.close();
});

test('an idle background session stays in the switcher as a ready cell, like a done one', async () => {
  const { context, page } = await setup([DONE_NEW, S('i-1', 'hazel - rides', 'idle', 5)]);
  await openRow(page, 'icon picker');
  assert.deepEqual(await cellIds(page), ['d-new', 'i-1'], 'oldest first, like done ones');
  assert.equal(await cell(page, 'i-1').locator('.gl-sw-dot').evaluate((e) => e.className), 'gl-sw-dot done');
  assert.doesNotMatch(await cell(page, 'i-1').getAttribute('class'), /\bdim\b/);
  await context.close();
});

test('the row scrolls so the open session sits in the first slot, wherever it is in the order', async () => {
  const many = Array.from({ length: 12 }, (_, i) => S('m-' + i, `listen - topic${i}`, 'done', 60 - i));
  const { context, page, h } = await setup(many);
  const slot = () => page.evaluate(() => {
    const row = document.getElementById('sw-cells');
    return Math.round(row.querySelector('.cur').getBoundingClientRect().left - row.getBoundingClientRect().left) - 16; // the page gutter
  });
  const order = many.map((s) => s.sessionId);
  await openRow(page, 'listen - topic6');
  assert.deepEqual(await cellIds(page), order);
  assert.equal(await slot(), 0, 'opened from the list');
  await cell(page, 'm-8').click();
  assert.equal(await slot(), 0, 'tapped in the row');
  await cell(page, 'm-11').click();
  assert.equal(await slot(), 0, 'the last one too');
  await inPanel(page, '#sw-toggle');
  await page.waitForTimeout(100);
  assert.equal(await slot(), 0, 'queue mode on');
  await inPanel(page, '#sw-toggle');
  await page.click('#gl-tab-new');
  await page.click('#gl-tab-list');
  await page.waitForTimeout(100);
  assert.equal(await slot(), 0, 'back from the New tab');
  assert.deepEqual(await cellIds(page), order, 'the order itself never changes');

  // A poll that repaints the row leaves a scroll by hand alone; one that moves the open session's place follows it.
  const refresh = async (id, name) => {
    h.sessions.find((s) => s.sessionId === id).name = name;
    await inPanel(page, '#gl-refresh-btn');
    await page.waitForFunction((n) => [...document.querySelectorAll('#sw-cells .gl-sw-cell')].some((e) => e.getAttribute('aria-label') === n), name);
  };
  await page.evaluate(() => { document.getElementById('sw-cells').scrollLeft = 30; });
  await refresh('m-0', 'listen - renamed');
  assert.equal(await page.$eval('#sw-cells', (e) => e.scrollLeft), 30);
  h.sessions.push(S('m-x', 'listen - older', 'done', 90));
  await refresh('m-1', 'listen - again');
  assert.equal((await cellIds(page)).length, 13);
  assert.equal(await slot(), 0);
  await context.close();
});

test('a row that fits whole does not scroll', async () => {
  const { context, page } = await setup(ALL);
  await openRow(page, 'picnic - did we actually delete the photos');
  const r = await page.$eval('#sw-cells', (e) => [e.scrollLeft, e.scrollWidth - e.clientWidth]);
  assert.deepEqual(r, [0, 0]);
  await context.close();
});

test('a double tap on a cell opens that session, not the one that slid under the finger', async () => {
  const many = Array.from({ length: 12 }, (_, i) => S('m-' + i, `listen - topic${i}`, 'done', 60 - i));
  const { context, page } = await setup(many);
  await openRow(page, 'listen - topic2');
  const box = await cell(page, 'm-5').boundingBox();
  await page.mouse.dblclick(box.x + 28, box.y + 25);
  assert.equal(await curId(page), 'm-5');
  await page.waitForTimeout(400);
  await page.mouse.click(box.x + 28, box.y + 25);
  assert.equal(await curId(page), 'm-8', 'a later tap there works');
  await context.close();
});

test('a row that only just fits stays put: no shift, no scroll', async () => {
  const { context, page } = await setup(Array.from({ length: 7 }, (_, i) => S('m-' + i, `listen - topic${i}`, 'done', 60 - i)));
  for (const width of [414, 430, 440, 460]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 414) await openRow(page, 'listen - topic4');
    await page.waitForTimeout(100);
    const r = await page.$eval('#sw-cells', (e) => ({ over: e.classList.contains('over'), left: e.scrollLeft, spare: e.scrollWidth - e.clientWidth, cur: e.querySelector('.cur').getBoundingClientRect().left }));
    if (r.over) assert.equal(r.cur, 16, 'scrolls: first slot at ' + width);
    else assert.deepEqual([r.left, r.spare], [0, 0], 'fits: no scroll at ' + width);
  }
  await context.close();
});
