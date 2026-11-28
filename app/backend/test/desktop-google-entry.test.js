const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadDesktopReturn({ existing = null } = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, '../../frontend/desktop-auth.html'), 'utf8');
  const destinations = [];
  let finishExchange;
  let token = existing;
  const ready = new Promise(resolve => {
    finishExchange = payload => {
      if (payload.access_token) token = payload.access_token;
      resolve(payload);
    };
  });
  const context = {
    window: {
      LinglishOAuthBootstrap: { ready },
      AuthManager: { ready: Promise.resolve(), ensureSession: async () => token, isTokenExpired: () => false },
    },
    location: { search: '?next=%2Ftoday.html', replace: destination => destinations.push(destination) },
    URLSearchParams, isGuestCachedSession: () => false, hasSubmitted: () => false,
    getDefaultAuthNext: () => '/today.html', getSafeNext: () => '/today.html',
  };
  context.AuthManager = context.window.AuthManager;
  const start = source.lastIndexOf('    (async function () {');
  const end = source.indexOf('  </script>', start);
  const finished = vm.runInNewContext(source.slice(start, end), context);
  return { destinations, finishExchange, finished };
}

test('desktop auth waits for OAuth session exchange before returning to the requested learning page', async () => {
  const { destinations, finishExchange, finished } = loadDesktopReturn();
  assert.deepEqual(destinations, []);
  finishExchange({ access_token: 'test-account' });
  await finished;
  assert.deepEqual(destinations, ['/today.html']);
});

test('desktop auth keeps the rejected OAuth exchange on the retry screen', async () => {
  const { destinations, finishExchange, finished } = loadDesktopReturn({ existing: 'other-account' });
  finishExchange({ error: 'OAUTH_SESSION_FAILED' });
  await finished;
  assert.deepEqual(destinations, []);
});
