// Home's split Check in button and the schedule sheet it opens (ckSheet/ckSet from Home): record, Keep asking, scheduled card,
// detail reschedule/delete, offline taps, and the voice-capture loss window for the ck_q field. Native shell is faked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import C from './cycle-load.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const SHOTS = process.env.VHOLD_SHOTS || '';
const UID = 'u-me';
const seed = () => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [{ user_id: UID, name: 'Mia Park', checkin_time: '21:00', hits_self: false }, { user_id: 'u-her', name: 'Jo Lee', checkin_time: '21:00', hits_self: true }],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, rewards: {}, redemptions: {}, fight_markers: { fp: { id: 'fp', couple_id: 'c1', logged_by: UID, at: '2026-11-01T12:00:00Z', repaired_at: null, hit_self: null, hit_related: null } }, fight_notes: {} },
    cursors: {}, outbox: [],
  },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
});

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

let said = '', delay = 0, uploads = 0; // what the box transcribes the next clip as ('' = 422), how long it takes, clips received
async function open() {
  said = ''; delay = 0;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript((sd) => {
    window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: 'https://box.test' };
    if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
    window.__bridge = [];
    window.webkit = { messageHandlers: { cycle: { postMessage: ({ id, cmd, args }) => {
      window.__bridge.push(cmd);
      setTimeout(() => {
        let r = null;
        if (cmd === 'store.get') r = localStorage.getItem('cycle:' + args.key);
        else if (cmd === 'store.set') localStorage.setItem('cycle:' + args.key, args.value);
        else if (cmd === 'store.keys') r = Object.keys(localStorage).filter((k) => k.startsWith('cycle:' + args.prefix)).map((k) => k.slice(6));
        else if (cmd === 'notify.status') r = 'granted';
        else if (cmd === 'lock.get') r = false;
        else if (cmd === 'speech.stop') r = { audio: 'QVVESU8=', mime: 'audio/mp4' }; // base64 'AUDIO'
        window.__cycleReply(id, r, null);
      }, 0);
    } } } };
  }, seed());
  await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
  await context.route('https://x.test/**', (route) => route.abort());
  uploads = 0;
  await context.route(/^https:\/\/box\.test\/transcribe(\?|$)/, async (route) => {
    uploads++;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return said ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: said, held: [new URL(route.request().url()).searchParams.get('clip')] }) }) : route.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"no speech"}' });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-a="upset"]');
  return { context, page };
}

const priv = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cycle:priv.u-me') || '{}'));
const settle = (page) => page.waitForTimeout(600); // persist() is debounced 50ms, then writes to the faked bridge store
async function schedule(page, q, chip) {
  await page.click('[data-a="ckhome"]');
  await page.waitForSelector('.bs.ck');
  if (q) await page.fill('.bs.ck textarea[data-d="ck_q"]', q);
  if (chip != null) await page.click('.bs.ck [data-a="ckchip:' + chip + '"]');
}

test('Home pin is one split pill: main body starts the check-in flow, clock opens the sheet', async () => {
  const { context, page } = await open();
  assert.equal(await page.locator('.pin [data-a]').count(), 2, 'two targets inside one pill');
  assert.equal(await page.locator('.pin .row.split').count(), 1);
  await page.waitForSelector('.pin .clk', { state: 'visible' });
  const clk = await page.locator('.pin .clk[data-a="ckhome"]').boundingBox();
  assert.ok(clk.width >= 56 && clk.height >= 48, 'clock tap target ' + clk.width + 'x' + clk.height);
  assert.match(await page.textContent('.pin .lb'), /^Check in/);
  await page.click('.pin .clk');
  await page.waitForSelector('.bs.ck textarea[data-d="ck_q"]');
  assert.equal(await page.locator('.bs.ck').count(), 1, 'one sheet, not two');
  await page.click('.bs.ck [data-a="sheet:close"]');
  await page.waitForSelector('.bs.ck', { state: 'detached' });
  await page.click('.pin .lb');
  await page.waitForSelector('.pin', { state: 'detached' });
  await context.close();
});

test('Set from Home, offline: sheet closes at once, Home shows the time card, record survives reload; empty question errors', async () => {
  const { context, page } = await open();
  await context.setOffline(true);
  await schedule(page, '', 5); // +1 hr
  await page.click('.bs.ck [data-a="ckset"]');
  assert.equal(await page.textContent('.bs.ck .ckerr'), 'Add a question');
  await page.fill('.bs.ck textarea[data-d="ck_q"]', 'Did we sort the visit?');
  await page.click('.bs.ck [data-a="ckset"]');
  assert.equal(await page.locator('.bs.ck').count(), 0, 'sheet closed on the same tap, offline');
  const card = page.locator('.nc.sch');
  assert.equal(await card.count(), 1);
  assert.match(await card.locator('.s').textContent(), /^\d{1,2}:\d\d(am|pm)$/);
  assert.equal(await card.locator('.x').textContent(), 'Did we sort the visit?');
  await settle(page);
  const u = (await priv(page)).upsets.filter((x) => x.q)[0];
  assert.equal(u.from, 'home'); assert.equal(u.conv, undefined); assert.equal(u.short, 'Did we sort the visit?'); assert.equal(u.nag, undefined, 'default on stores nothing');
  assert.ok(Date.parse(u.firstAt) > Date.now());
  assert.ok(C.upsetNags(u, 'America/New_York', Date.now()).length > 0, 'Keep asking on: nags exist');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nc.sch');
  assert.equal(await page.locator('.nc.sch .x').textContent(), 'Did we sort the visit?');
  await context.close();
});

test('Keep asking off stores nag:false and removes the nags', async () => {
  const { context, page } = await open();
  await schedule(page, 'Quiet one?', 5);
  assert.equal(await page.getAttribute('.bs.ck .cksw', 'aria-checked'), 'true', 'default on');
  await page.click('.bs.ck [data-a="cknag"]');
  assert.equal(await page.getAttribute('.bs.ck .cksw', 'aria-checked'), 'false');
  await page.click('.bs.ck [data-a="ckset"]');
  await page.waitForSelector('.nc.sch');
  await settle(page);
  const u = (await priv(page)).upsets.filter((x) => x.q)[0];
  assert.equal(u.nag, false);
  assert.deepEqual(C.upsetNags(u, 'America/New_York', Date.now()), []);
  assert.ok(C.upsetNextCheck(u, 'America/New_York') > Date.now(), 'the first ask is still scheduled');
  await context.close();
});

test('scheduled check-in: detail can reschedule and delete (delete cancels via reschedule)', async () => {
  const { context, page } = await open();
  await schedule(page, 'Later?', 5);
  await page.click('.bs.ck [data-a="ckset"]');
  await page.click('.nc.sch');
  await page.waitForSelector('.upszb');
  await settle(page);
  const before = Date.parse((await priv(page)).upsets.filter((x) => x.q)[0].firstAt);
  await page.click('.upszb');
  await page.waitForSelector('.upszs');
  await page.click('.upszs [data-a="upszp:1:2"]'); // +3h
  await page.click('.upszs [data-a="upszok"]');
  await settle(page);
  const sn = (await priv(page)).upsets.filter((x) => x.q)[0].snooze;
  assert.ok(Date.parse(sn.until) >= before + 3 * 3600000 - 61000, 'rescheduled later');
  await page.click('[data-a="updel"]');
  await page.click('[data-a="updelok"]');
  await page.waitForSelector('.pin');
  await settle(page);
  assert.equal(await page.locator('.nc.sch').count(), 0);
  assert.equal((await priv(page)).upsets.length, 0);
  await context.close();
});

test('voice: transcript that arrives after the sheet closed lands in the ck:home draft and shows on reopen, also after reload', async () => {
  const { context, page } = await open();
  await page.click('[data-a="ckhome"]');
  await page.waitForSelector('.bs.ck [data-a="mic:ck_q"]');
  await page.fill('.bs.ck textarea[data-d="ck_q"]', 'Typed first');
  await page.click('[data-a="mic:ck_q"]');
  await page.waitForSelector('.mic.rec[data-a="mic:ck_q"]');
  said = 'and spoken'; delay = 700;
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.mic.busy[data-a="mic:ck_q"] .spin'); // visible spinner between stop and transcript
  await page.click('.bs.ck [data-a="sheet:close"]'); // surface gone mid-upload
  await page.waitForFunction(() => { const p = JSON.parse(localStorage.getItem('cycle:priv.u-me') || '{}'); return p.drafts && p.drafts['ck:home'] && /spoken/.test(p.drafts['ck:home'].d.ck_q); });
  assert.equal(await page.locator('.nc.sch').count(), 0, 'never auto-submitted');
  assert.equal((await priv(page)).upsets.length, 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-a="ckhome"]');
  await page.click('[data-a="ckhome"]');
  assert.equal(await page.inputValue('.bs.ck textarea[data-d="ck_q"]'), 'Typed first and spoken');
  await context.close();
});
