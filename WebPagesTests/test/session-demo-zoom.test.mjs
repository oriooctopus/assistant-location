// The zoom viewer the demo hub injects into every HTML page under /demos/ (property-search
// web/public/demos/_zoom.js, wired by app/api/demo-html). Runs against the REAL hub on this
// box (systemd user unit dwell-dev, port 8000) and its fixture page _zoom-test, so a hub that
// stops injecting the script fails here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const PAGE = 'http://localhost:8000/demos/_zoom-test/index.html';
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

const scale = '() => new DOMMatrix(getComputedStyle(document.querySelector("[data-demo-zoom] img")).transform).a';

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
  await page.waitForFunction(`(${scale})() > 2`);
  await page.mouse.click(500, 350);
  await page.waitForFunction(`(${scale})() < 1.01`);
  await page.mouse.move(500, 350);
  await page.mouse.wheel(0, -400);
  await page.waitForFunction(`(${scale})() > 1.5`);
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
  await page.waitForFunction(`(${scale})() > 2`);
  await page.touchscreen.tap(195, 422);
  await page.touchscreen.tap(195, 422);
  await page.waitForFunction(`(${scale})() < 1.01`);
  await page.touchscreen.tap(195, 20); // outside the image
  await page.waitForFunction(() => !document.querySelector('[data-demo-zoom]'));
  await context.close();
});
