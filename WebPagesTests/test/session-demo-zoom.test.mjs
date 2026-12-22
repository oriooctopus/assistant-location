// The zoom viewer the demo hub injects into every HTML page under /demos/ (property-search
// web/public/demo-zoom.js, wired by app/api/demo-html). Runs against the REAL hub on this
// box (systemd user unit dwell-dev, port 8000) and its fixture page _zoom-test, so a hub that
// stops injecting the script fails here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Fixture written into the hub's (untracked) demos folder: a 1600x1000 image shown at 300px, plus a 16px icon.
const FIXTURE_DIR = '/home/esme/coding/property-search/web/public/demos/_zoom-test';
const svg = (w, h, body) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'>${body}</svg>`)}`;
const PAGE = 'http://localhost:8000/demos/_zoom-test/index.html';
let browser;
before(async () => {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(`${FIXTURE_DIR}/index.html`, `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>zoom test</title></head><body style="background:#0d1117;margin:20px"><img id="big" alt="" style="display:block;width:300px;height:188px" src="${svg(1600, 1000, "<rect width='1600' height='1000' fill='#446'/><circle cx='800' cy='500' r='300' fill='#fc6'/>")}"><img id="icon" alt="" style="display:block;width:16px;height:16px;margin-top:10px" src="${svg(16, 16, "<rect width='16' height='16' fill='red'/>")}"></body></html>`);
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser.close(); });

const width = '() => document.querySelector("[data-demo-zoom] img").getBoundingClientRect().width';

test('click an image opens the viewer; click zooms, wheel zooms, Escape closes; tiny images are ignored', async () => {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.goto(PAGE);
  await page.locator('#icon').click();
  assert.equal(await page.locator('[data-demo-zoom]').count(), 0, 'a 16px icon is not zoomable');
  await page.locator('#big').click();
  const viewer = page.locator('[data-demo-zoom]');
  assert.equal(await viewer.count(), 1);
  await page.mouse.click(500, 350);
  await page.waitForFunction(`(${width})() > 1590`);
  assert.ok((await page.evaluate(`(${width})()`)) < 1610, 'the toggle stops at natural size (1600px)');
  await page.mouse.move(800, 350);
  await page.mouse.down();
  await page.mouse.move(100, 350, { steps: 6 });
  await page.mouse.up();
  const edge = await page.evaluate(() => document.querySelector('[data-demo-zoom] img').getBoundingClientRect().right);
  assert.ok(Math.abs(edge - 1000) < 2, 'panning reaches the far edge of the image, right edge at ' + edge);
  await page.mouse.click(500, 350);
  await page.waitForFunction(`(${width})() < 1010`);
  await page.mouse.move(500, 350);
  await page.mouse.wheel(0, -400);
  await page.waitForFunction(`(${width})() > 1700`);
  await page.keyboard.press('Escape');
  assert.equal(await viewer.count(), 0);
  await context.close();
});

test('on a touch screen a double-tap zooms, tapping outside the image closes', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto(PAGE);
  await page.locator('#big').tap();
  assert.equal(await page.locator('[data-demo-zoom]').count(), 1);
  await page.touchscreen.tap(195, 422);
  await page.touchscreen.tap(195, 422);
  await page.waitForFunction(`(${width})() > 1590`);
  await page.touchscreen.tap(195, 422);
  await page.touchscreen.tap(195, 422);
  await page.waitForFunction(`(${width})() < 1010`);
  await page.touchscreen.tap(195, 20); // outside the image
  await page.waitForFunction(() => !document.querySelector('[data-demo-zoom]'));
  await context.close();
});
