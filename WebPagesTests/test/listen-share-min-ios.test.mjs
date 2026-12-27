import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// iOS installs an app whose extension needs a newer iOS than the phone runs, and just leaves the extension out: Listen
// was missing from the share sheet on iOS 17 because ListenShare asked for 18 while the app asked for 15.
test('the Listen share extension runs on every iOS the Listen app installs on', () => {
  const src = fs.readFileSync(new URL('../../Overland.xcodeproj/project.pbxproj', import.meta.url), 'utf8');
  const configs = src.match(/\{\s*isa = XCBuildConfiguration;[\s\S]*?\n\t\t\};/g);
  const targets = (id) => configs.filter((c) => c.includes(`PRODUCT_BUNDLE_IDENTIFIER = ${id};`)).map((c) => Number(c.match(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/)[1]));
  const app = targets('com.oliverullman.listen');
  const share = targets('com.oliverullman.listen.share');
  assert.equal(app.length, 2);
  assert.equal(share.length, 2);
  assert.ok(Math.max(...share) <= Math.min(...app), `share needs iOS ${share}, the app installs from ${app}`);
});
