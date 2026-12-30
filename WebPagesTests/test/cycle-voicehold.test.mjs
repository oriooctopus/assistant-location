// The recording screen over Cycle's dictation mics: its Cancel / Insert / Done. Native shell (bridge + recording) is faked and
// the box's /transcribe is stubbed; the field is the Log fight note.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { goFight } from './cycle-nav.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const URL_ = 'file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '../../CycleApp/web/index.html');
const CSS = fs.readFileSync(fileURLToPath(new URL('../../CycleApp/web/cycle.css', import.meta.url)), 'utf8') + '\n#fx{display:none}';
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
  await goFight(page);
  await page.waitForSelector('[data-a="mic:note"]');
  await page.fill('[data-d="note"]', 'We argued');
  return { context, page };
}
const hear = async (_page, text) => { said = text; };
const count = (page, cmd) => page.evaluate((c) => window.__bridge.filter((x) => x === c).length, cmd);
const stops = (page) => count(page, 'speech.stop');
const note = (page) => page.inputValue('[data-d="note"]');
async function startAndHear(page) {
  await page.click('[data-a="mic:note"]');
  await page.waitForSelector('.mic.rec[data-a="mic:note"]');
  await hear(page, 'at dinner');
}

test('Cancel on the recording screen puts the box back to before the mic and uploads nothing', async () => {
  const { context, page } = await open();
  await startAndHear(page);
  assert.equal(await note(page), 'We argued', 'nothing is inserted while recording');
  assert.equal(await page.$('[data-a="recins"]'), null, 'a mic that does not submit offers no Insert');
  await page.click('[data-a="reccancel"]');
  assert.equal(await page.$('.recv'), null, 'gone on the tap');
  assert.equal(await note(page), 'We argued');
  await page.waitForFunction(() => window.__bridge.includes('speech.cancel'));
  await page.waitForTimeout(150);
  assert.equal(await stops(page), 0);
  assert.equal(uploads, 0, 'a cancelled clip is never uploaded');
  assert.equal(await note(page), 'We argued');
  await context.close();
});

test('Done stops, the mic is busy while the clip uploads, then the transcript is appended to the box; no speech leaves the box alone and keeps the clip', async () => {
  const { context, page } = await open();
  delay = 400;
  await startAndHear(page);
  await page.click('[data-a="recdone"]');
  await page.waitForSelector('.mic.busy[data-a="mic:note"] .spin');
  assert.equal(await page.$eval('.mic.busy .spin', (e) => getComputedStyle(e).animationName), 'micspin');
  assert.equal(await page.$('.mic.rec'), null);
  await page.waitForFunction(() => document.querySelector('[data-d="note"]').value === 'We argued at dinner');
  assert.equal(await page.$('.mic.busy'), null);
  assert.equal(uploads, 1);
  said = ''; delay = 0;
  await page.click('[data-a="mic:note"]');
  await page.waitForSelector('.mic.rec');
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => !document.querySelector('.mic.rec, .mic.busy'));
  assert.equal(await note(page), 'We argued at dinner');
  await page.waitForSelector('.errbar:has-text("No words heard")'); // no speech is a visible failure and the clip stays kept
  await page.waitForSelector('[data-a^="clipretry:"]');
  await context.close();
});

// The fight detail's Add more box submits on Done (its data-go is notesave); Insert only fills it.
const notes = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.filter((o) => o.table === 'fight_notes').length);
test('Done on an auto-submit mic saves the note; Insert fills the box and leaves it unsaved', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.cycleNative.route('fight/fp'));
  await page.waitForSelector('[data-a="mic:more"][data-go="notesave"]');
  const more = () => page.inputValue('[data-d="more"]');
  await page.click('[data-a="mic:more"]');
  said = 'she hit herself';
  await page.click('[data-a="recins"]');
  await page.waitForFunction(() => document.querySelector('[data-d="more"]').value === 'she hit herself');
  await page.waitForTimeout(150);
  assert.equal(await notes(page), 0, 'Insert does not submit');
  assert.equal(await stops(page), 1);
  await page.click('[data-a="mic:more"]');
  said = 'super hard';
  await page.click('[data-a="recdone"]');
  await page.waitForFunction(() => document.querySelector('[data-d="more"]').value === '');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('cycle:shared.u-me')).outbox.some((o) => o.table === 'fight_notes'));
  assert.equal(await notes(page), 1, 'Done saved one note');
  assert.ok(await page.evaluate(() => document.body.textContent.includes('she hit herself super hard')));
  await context.close();
});
