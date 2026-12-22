// When chip: desktop mouse click opens the native picker via showPicker(); touch is left to the browser.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { goFight } from './cycle-nav.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
const UID = 'u-me', PID = 'u-her';
const HOUR = 36e5;
const seed = (me, her, hitsSelf) => ({
  session: { access_token: 't', refresh_token: 'r', expires_at: 4102444800, user: { id: UID, email: 'me@x.test' } },
  ['shared.' + UID]: {
    couple: { id: 'c1', tz: 'America/New_York', created_at: '2026-01-01T00:00:00Z', hold_ask_min: 60, hold_focus_min: 0, hold_truth_min: 0, hold_kudos_min: 0 },
    members: [
      { user_id: UID, name: me, checkin_time: '21:00', hits_self: hitsSelf },
      { user_id: PID, name: her, checkin_time: '21:00', hits_self: !hitsSelf },
    ],
    rows: { items: {}, todos: {}, todo_events: {}, checkins: {}, fight_markers: {}, fight_notes: {}, rewards: {}, redemptions: {} },
    cursors: {}, outbox: [],
  },
  ['priv.' + UID]: { fights: [], affirmations: [], prefs: {} },
});

// Desktop Chrome opens a date picker only from its own calendar icon, so a mouse click on the transparent overlay input
// of a When chip did nothing. The click handler must call showPicker() for fine pointers and leave touch alone.
describe('When chip picker', () => {
  let browser;
  before(async () => { browser = await chromium.launch({ headless: true }); });
  after(async () => { await browser.close(); });

  async function open(touch) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch });
    await context.addInitScript((sd) => {
      window.CYCLE_CONFIG = { supabaseUrl: 'https://x.test', supabaseAnonKey: 'k', boxUrl: '' };
      if (!localStorage.getItem('cycle:session')) for (const k in sd) localStorage.setItem('cycle:' + k, JSON.stringify(sd[k]));
      window.__picked = [];
      HTMLInputElement.prototype.showPicker = function () { window.__picked.push(this.type); };
    }, seed('Me', 'Her', false));
    await context.route('**/cycle.css', (route) => route.fulfill({ contentType: 'text/css', body: CSS }));
    await context.route('https://x.test/**', (route) => route.abort());
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await goFight(page);
    await page.waitForSelector('[data-a="fightsave"]');
    return { context, page };
  }

  test('mouse click on the date chip calls showPicker, and a changed date updates the chip', async () => {
    const { context, page } = await open(false);
    const chip = page.locator('.frow.wh label.pick').first();
    const before = await chip.locator('.pv').innerText();
    await chip.locator('input[type=date]').click();
    assert.deepEqual(await page.evaluate(() => window.__picked), ['date']);
    const cur = await chip.locator('input').inputValue();
    const d = new Date(cur + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
    await chip.locator('input').fill(d.toISOString().slice(0, 10));
    const after = await chip.locator('.pv').innerText();
    assert.notEqual(after, before);
    assert.match(after, new RegExp(String(d.getUTCDate())));
    if (process.env.SHOT) await page.locator('#app').screenshot({ path: process.env.SHOT });
    await context.close();
  });

  test('time chip click also calls showPicker', async () => {
    const { context, page } = await open(false);
    await page.locator('.frow.wh input[type=time]').first().click();
    assert.deepEqual(await page.evaluate(() => window.__picked), ['time']);
    await context.close();
  });

  test('touch (coarse pointer) tap does not call showPicker', async () => {
    const { context, page } = await open(true);
    assert.equal(await page.evaluate(() => matchMedia('(pointer: fine)').matches), false);
    await page.locator('.frow.wh input[type=date]').first().tap();
    assert.deepEqual(await page.evaluate(() => window.__picked), []);
    await context.close();
  });
});
