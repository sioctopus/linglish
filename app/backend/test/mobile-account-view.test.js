const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '../../frontend');
const source = fs.readFileSync(path.join(frontend, 'mobile-auth.js'), 'utf8');

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) };
}

function loadView({ token, local, session, search = '', ready, clearToken } = {}) {
  const listeners = new Map();
  const window = {
    AuthManager: { getToken: () => token, ready, clearToken },
    localStorage: storage(local),
    sessionStorage: storage(session),
    location: { href: '/mobile-power.html' + search, pathname: '/mobile-power.html', search },
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const view = vm.runInNewContext(source + '\n authManager;', { window, URLSearchParams });
  return {
    view, window, setToken: value => { token = value; }, mount: listeners.get('DOMContentLoaded'),
  };
}

test('mobile page authentication follows the canonical token after rotation or clearing', async () => {
  const h = loadView({
    token: 'current',
    local: { authToken: 'old-local-copy', userEmail: 'learner@example.test', is_guest: 'true' },
  });
  assert.equal(h.view.isAuthenticated(), true);
  assert.equal(h.view.getUserInfo().isGuest, false);
  assert.equal(h.window.localStorage.getItem('is_guest'), null);
  h.setToken('rotated');
  assert.equal(h.view.getUserInfo().token, 'rotated');

  h.setToken(null);
  assert.equal(h.view.getToken(), null);
  await h.mount();
  assert.equal(h.window.location.href, 'mobile-auth.html');
  assert.equal(h.window.localStorage.getItem('authToken'), 'old-local-copy', 'the view leaves credential storage to its owner');
});

test('the guard waits for credential readiness and keeps the layout preview route usable', async () => {
  let finish;
  const h = loadView({ ready: new Promise(resolve => { finish = resolve; }) });
  const mounted = h.mount();
  h.setToken('initialized');
  finish();
  await mounted;
  assert.equal(h.window.location.href, '/mobile-power.html');

  const preview = loadView({ search: '?shell_preview=1' });
  await preview.mount();
  assert.equal(preview.window.location.href, '/mobile-power.html?shell_preview=1');
});

test('mobile sign-out waits for the credential owner before leaving the page', async () => {
  let finish;
  let calls = 0;
  const h = loadView({
    token: 'current',
    local: { userEmail: 'learner@example.test' },
    session: { isGuest: 'true', guest_id: 'fixture', returnUrl: '/today.html' },
    clearToken: () => {
      calls++;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  const leaving = h.view.logout();
  assert.equal(calls, 1);
  assert.equal(h.window.location.href, '/mobile-power.html');
  finish();
  await leaving;
  assert.equal(h.window.location.href, 'mobile-auth.html');
  assert.equal(h.window.localStorage.getItem('userEmail'), null);
  assert.equal(h.window.sessionStorage.getItem('isGuest'), null);
  assert.equal(h.window.sessionStorage.getItem('guest_id'), null);
  assert.equal(h.window.sessionStorage.getItem('returnUrl'), null);
});

test('migrated mobile account consumers delegate credential storage to AuthManager', () => {
  for (const file of [
    'mobile-auth.js', 'js/mobile-power-app.js', 'mobile-explore.html', 'mobile-arena.html',
    'js/mobile-today.js', 'js/pages/mobile-league.js', 'mobile-stats.js', 'mobile-treasure.js',
    'mobile-more.html', 'mobile-vocabulary.html',
  ]) {
    const text = fs.readFileSync(path.join(frontend, file), 'utf8');
    assert.doesNotMatch(text, /['"](?:authToken|linglish_token|linglish_refresh_token)['"]|(?:document\.cookie)/, file);
  }
});
