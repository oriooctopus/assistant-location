// The DE Workbook shell works offline only if the host it loads is declared app-bound (WKWebView runs no service
// worker otherwise), and records only with a mic usage string (iOS kills the app without one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../../DEWorkbookApp/${f}`, import.meta.url), 'utf8');

test('DE Workbook: the loaded host is app-bound and the mic is declared', () => {
  const vc = read('DEWorkbookViewController.m');
  const plist = read('Info.plist');
  const host = new URL(/kWorkbookURL = @"([^"]+)"/.exec(vc)[1]).hostname;
  const domains = /<key>WKAppBoundDomains<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)[1];
  assert.ok(domains.includes(`<string>${host}</string>`));
  assert.match(vc, /limitsNavigationsToAppBoundDomains = YES/);
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+<\/string>/);
});
