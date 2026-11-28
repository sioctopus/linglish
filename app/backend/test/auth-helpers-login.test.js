const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('login pages remember the account and can stay signed in together', () => {
  const desktop = fs.readFileSync(path.join(__dirname, '../../frontend/desktop-auth.html'), 'utf8');
  const mobile = fs.readFileSync(path.join(__dirname, '../../frontend/mobile-auth.html'), 'utf8');
  const home = fs.readFileSync(path.join(__dirname, '../../frontend/index-desktop.html'), 'utf8');
  for (const source of [desktop, mobile, home]) {
    assert.match(source, /userEmail/);
    assert.match(source, /ensureSession|prefillSavedAccount/);
  }
  assert.match(mobile, /autocomplete="username"/);
  assert.match(mobile, /autocomplete="current-password"/);
  assert.match(home, /await manager\?\.saveLogin\(session, true\)/);
  assert.doesNotMatch(desktop, /localStorage\.setItem\(\s*['"]password['"]/);
  assert.doesNotMatch(mobile, /localStorage\.setItem\(\s*['"]password['"]/);
});
