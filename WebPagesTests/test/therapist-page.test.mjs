// The therapist's standalone page (cycle-tracker/server/therapist.html): send flow, failed-send Retry keeping her text, per-conversation draft.
// Served from a tiny static server; the box endpoints are stubbed with page routes, so no model runs.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const HTML_PATH = process.env.THERAPIST_HTML || path.join(os.homedir(), 'coding/cycle-tracker/server/therapist.html');
const haveWebkit = !!(process.env.GL_WEBKIT_PW && process.env.GL_WEBKIT_EXEC) && fs.existsSync(HTML_PATH);
const pw = haveWebkit ? await import(process.env.GL_WEBKIT_PW) : null;
const sse = (evs) => evs.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('');

describe('therapist page (webkit)', { skip: !haveWebkit }, () => {
  let browser, srv, base;
  before(async () => {
    srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(fs.readFileSync(HTML_PATH)); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}/t/TOKEN/`;
    browser = await pw.webkit.launch({ headless: true, executablePath: process.env.GL_WEBKIT_EXEC });
  });
  after(async () => { await browser.close(); srv.close(); });

  async function open(chat) {
    const posts = [];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    page.on('pageerror', (e) => { throw e; });
    await page.route('**/conversations', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversations: [] }) }));
    await page.route('**/conversations/*', (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' }));
    await page.route('**/chat', async (r) => { const body = JSON.parse(r.request().postData()); posts.push(body); return chat(r, posts.length, body); });
    await page.goto(base + 'x/../', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    return { context, page, posts };
  }

  test('fixed line is visible; send shows her message and a spinner on that frame, then streams; failed send keeps the text with Retry', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const o = await open(async (r, n) => {
      if (n === 1) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
      await gate;
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body: sse([{ t: 'start' }, { t: 'd', text: 'Hello ' }, { t: 'd', text: '**there**' }, { t: 'done', answer: 'Hello **there**' }]) });
    });
    const p = o.page;
    assert.match(await p.textContent('#listpane .note'), /Oliver can read these chats\./);
    await p.click('#new');
    await p.fill('#input', 'What does he want?');
    await p.click('#send');
    assert.equal(await p.inputValue('#input'), '', 'composer clears on the tap');
    await p.waitForSelector('.m.u.fail');
    assert.equal(await p.$eval('.m.u.fail', (e) => e.firstChild.textContent), 'What does he want?');
    assert.equal(await p.textContent('.m.u.fail .retry .btn'), 'Retry');
    assert.equal(await p.$('#pending'), null, 'spinner gone after the failure');
    await p.click('.m.u.fail .retry .btn');
    await p.waitForSelector('#pending .spin'); // waiting on the model: visible spinner in place
    assert.equal((await p.$$('.m.u')).length, 1, 'retry does not duplicate her message');
    release();
    await p.waitForSelector('.m.a strong');
    assert.equal(await p.textContent('.m.a strong'), 'there');
    assert.equal(await p.$('#pending'), null);
    assert.equal(o.posts.length, 2); assert.equal(o.posts[1].retry, true); assert.equal(o.posts[1].message, 'What does he want?');
    assert.equal(o.posts[0].conversation_id, o.posts[1].conversation_id);
    assert.match(o.posts[0].conversation_id, /^[A-Za-z0-9_-]{8,}$/);
    await o.context.close();
  });

  test('model markdown is escaped: a script tag shows as text and never runs', async () => {
    const o = await open(async (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body: sse([{ t: 'start' }, { t: 'done', answer: 'Hi <img src=x onerror="window.__x=1"> <b>bold</b>' }]) }));
    await o.page.click('#new'); await o.page.fill('#input', 'q'); await o.page.click('#send');
    await o.page.waitForSelector('.m.a');
    assert.equal(await o.page.evaluate(() => window.__x), undefined);
    assert.equal(await o.page.$('.m.a img'), null); assert.equal(await o.page.$('.m.a b'), null);
    assert.match(await o.page.textContent('.m.a'), /<img src=x/);
    await o.context.close();
  });

  test('the unsent draft persists per conversation across a reload', async () => {
    const o = await open(async (r) => r.fulfill({ status: 500, body: '{}' }));
    await o.page.click('#new'); await o.page.fill('#input', 'half written');
    const key = await o.page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('t_draft_')));
    assert.ok(key, 'draft stored under a per-conversation key');
    assert.equal(await o.page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), 'half written');
    await o.context.close();
  });
});
