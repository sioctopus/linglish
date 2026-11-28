const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readPage } = require('./helpers/page-source');

const frontend = path.resolve(__dirname, '../../frontend');
const source = fs.readFileSync(path.join(frontend, 'js/auth-manager.js'), 'utf8');
const helperSource = fs.readFileSync(path.join(frontend, 'auth-helpers.js'), 'utf8');

function storage(initial = {}, writes = []) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => values.get(key) || null,
    setItem(key, value) { writes.push({ key, value: String(value) }); values.set(key, String(value)); },
    removeItem: key => values.delete(key),
  };
}
function jwt(exp, claims = {}) { return `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 7, exp, ...claims })).toString('base64url')}.fixture`; }
function cookieJar() {
  const cookies = new Map();
  return {
    cookies,
    document: {
      get cookie() {
        return [...cookies].map(([key, entry]) => key + '=' + entry.value).join('; ');
      },
      set cookie(value) {
        const [pair] = value.split(';');
        const [key, content] = pair.split('=');
        if (/expires=Thu, 01 Jan 1970/i.test(value)) cookies.delete(key);
        else cookies.set(key, { value: content, persistent: /;\s*(?:expires|max-age)=/i.test(value) });
      },
    },
  };
}
function harness(options = {}) {
  let now = 1_800_000_000_000;
  let blocked = Boolean(options.blocked);
  const localWrites = [];
  const sessionWrites = [];
  const local = storage(options.initial, localWrites);
  const session = storage(options.initialSession, sessionWrites);
  const requests = [];
  const sandbox = {
    Headers, Uint8Array, atob, Promise, URL, URLSearchParams,
    location: { href: 'https://linglish.example/today.html' },
    Date: class extends Date { static now() { return now; } },
    navigator: { cookieEnabled: Boolean(options.cookieStore) },
    document: options.cookieStore || { cookie: '' },
    XMLHttpRequest: options.XMLHttpRequest,
    console: { log() {}, warn() {}, error() {} },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return options.fetch ? options.fetch(url, init) : { ok: true, status: 200, json: async () => ({ access_token: jwt(Math.floor(now / 1000) + 3600), refresh_token: 'rotated-refresh' }) };
    },
  };
  for (const [name, value] of [['localStorage', local], ['sessionStorage', session]]) {
    Object.defineProperty(sandbox, name, { get() { if (blocked) throw new DOMException('Storage blocked', 'SecurityError'); return value; } });
  }
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context);
  return {
    manager: sandbox.AuthManager, sandbox, context, requests, local, session, localWrites, sessionWrites,
    advance(ms) { now += ms; }, block() { blocked = true; }, initialToken: jwt(1_800_003_600),
  };
}

function installExpiryPresentation(h, options = {}) {
  const alerts = [];
  const timers = [];
  Object.assign(h.sandbox, {
    location: { href: 'https://linglish.example/today.html' + (options.search || ''), pathname: '/today.html', search: options.search || '' },
    innerWidth: 1280,
    alert: message => alerts.push(message),
    setTimeout: action => timers.push(action),
    GuestCheck: { isGuest: () => Boolean(options.guest) },
  });
  vm.runInContext(helperSource, h.context);
  return { alerts, timers };
}

test('access identity preserves the issued subject and recognizes temporary guest access', () => {
  const { manager } = harness();
  const normal = manager.getAccessIdentity(jwt(4102444800, { email: 'fixture@example.invalid' }));
  const guest = manager.getAccessIdentity(jwt(4102444800, { sub: 9, email: 'guest_fixture@temp.linglish.local' }));
  assert.equal(normal.id, '7');
  assert.equal(normal.isGuest, false);
  assert.equal(guest.id, '9');
  assert.equal(guest.isGuest, true);
  assert.equal(manager.getAccessIdentity('opaque'), null);
});

test('persistent unauthorized response renews and replays once with expiry presentation installed', async () => {
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: async url => url === '/auth/refresh'
      ? new Response(JSON.stringify({ access_token: jwt(1_800_007_200), refresh_token: 'rotated-refresh' }))
      : new Response(JSON.stringify({ message: 'TOKEN_EXPIRED' }), { status: 401 }),
  });
  const { alerts, timers } = installExpiryPresentation(h);
  const response = await h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + h.initialToken } });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { message: 'TOKEN_EXPIRED' });
  assert.deepEqual(h.requests.map(r => r.url), ['/users/me', '/auth/refresh', '/users/me']);
  assert.equal(alerts.length, 1);
  assert.equal(timers.length, 1);
  assert.equal(h.manager.getToken(), null);
});

test('a superseded unauthorized response stays readable without renewing or clearing the new login', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: () => response,
  });
  const { alerts } = installExpiryPresentation(h);
  const fetching = h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + h.initialToken } });
  const newer = jwt(1_800_009_000);
  await h.manager.saveLogin({ access_token: newer, refresh_token: 'new-refresh' }, false);
  release(new Response(JSON.stringify({ message: 'TOKEN_EXPIRED' }), { status: 401 }));
  const failure = await fetching;
  assert.equal(failure.status, 401);
  assert.deepEqual(await failure.json(), { message: 'TOKEN_EXPIRED' });
  assert.deepEqual(h.requests.map(r => r.url), ['/users/me']);
  assert.equal(h.manager.getToken(), newer);
  assert.deepEqual(alerts, []);
});

test('a valid renewal replays a Request body and custom headers without presenting an expiry', async () => {
  const renewed = jwt(1_800_007_200);
  const sent = [];
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: async (input, init) => {
      if (input === '/auth/refresh') return new Response(JSON.stringify({ access_token: renewed, refresh_token: 'rotated' }));
      const request = new Request(input, init);
      const auth = request.headers.get('Authorization');
      sent.push({ auth, body: await request.text(), requestId: request.headers.get('X-Request-Id') });
      return new Response(JSON.stringify({ valid: auth === 'Bearer ' + renewed }), {
        status: auth === 'Bearer ' + renewed ? 200 : 401,
      });
    },
  });
  const { alerts } = installExpiryPresentation(h);
  const result = await h.sandbox.fetch(new Request('https://linglish.example/notes', {
    method: 'POST', headers: { Authorization: 'Bearer ' + h.initialToken, 'X-Request-Id': 'note-direct' }, body: '{"text":"sample"}',
  }));
  assert.deepEqual(await result.json(), { valid: true });
  assert.deepEqual(sent, [h.initialToken, renewed].map(token => ({
    auth: 'Bearer ' + token, body: '{"text":"sample"}', requestId: 'note-direct',
  })));
  assert.deepEqual(alerts, []);
});

test('terminal renewal failure presents expiry while a transient failure preserves the session', async () => {
  for (const [status, message, notice] of [
    [401, 'TOKEN_EXPIRED', '登录已过期，请重新登录'],
    [403, 'BANNED', '账户已封禁，请联系管理员'],
    [403, 'FORBIDDEN', null],
    [503, 'UNAVAILABLE', null],
  ]) {
    const h = harness({
      initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
      fetch: async url => url === '/auth/refresh'
        ? new Response(JSON.stringify({ message }), { status })
        : new Response(JSON.stringify({ message: 'TOKEN_EXPIRED' }), { status: 401 }),
    });
    const { alerts } = installExpiryPresentation(h);
    const failure = await h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + h.initialToken } });
    assert.equal(failure.status, 401);
    assert.deepEqual(h.requests.map(r => r.url), ['/users/me', '/auth/refresh']);
    assert.deepEqual(alerts, notice ? [notice] : []);
    assert.equal(h.manager.getToken(), notice ? null : h.initialToken);
  }
});

test('expiry is still presented when proactive renewal ends before the protected response', async () => {
  let releaseRefresh;
  let releaseProtected;
  const refreshing = new Promise(resolve => { releaseRefresh = resolve; });
  const protectedResponse = new Promise(resolve => { releaseProtected = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: url => url === '/auth/refresh' ? refreshing : protectedResponse,
  });
  const { alerts } = installExpiryPresentation(h);
  h.advance(3_700_000);
  const old = h.manager.getToken();
  const renewal = h.manager.ensureSession();
  const request = h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + old } });
  releaseRefresh(new Response('{}', { status: 401 }));
  assert.equal(await renewal, null);
  releaseProtected(new Response('{}', { status: 401 }));
  assert.equal((await request).status, 401);
  assert.deepEqual(h.requests.map(r => r.url), ['/auth/refresh', '/users/me']);
  assert.equal(alerts.length, 1);
});

test('an uncredentialed 401 does not send the current credential or present expiry of a live account', async () => {
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: async () => new Response('{}', { status: 401 }),
  });
  const { alerts } = installExpiryPresentation(h);
  assert.equal((await h.sandbox.fetch('/users/me')).status, 401);
  assert.deepEqual(h.requests.map(r => r.url), ['/users/me']);
  assert.equal(h.manager.getToken(), h.initialToken);
  assert.deepEqual(alerts, []);
});

test('clients can follow access renewal without adopting a replacement session', async () => {
  const previous = jwt(1_800_003_600, { sid: 'previous-session' });
  const updated = jwt(1_800_006_000, { sid: 'previous-session' });
  const replacement = jwt(1_800_009_000, { sid: 'replacement-session' });
  const h = harness({ initial: { authToken: previous } });
  await h.manager.setToken(updated, true);
  assert.equal(h.manager.getTokenForSession(previous), updated);
  await h.manager.saveLogin({ access_token: replacement, refresh_token: 'replacement-refresh' }, false);
  assert.equal(h.manager.getTokenForSession(previous), null);
  await h.manager.discardRejectedAccess(updated, 401, {});
  assert.equal(h.manager.getToken(), replacement);
  assert.equal(h.session.getItem('linglish_refresh_token'), 'replacement-refresh');
});

test('a rejected access preserves renewable credentials except when the account is banned', async () => {
  const access = jwt(1_800_003_600, { sid: 'fixture-session' });
  const h = harness({ initial: { authToken: access, linglish_refresh_token: 'fixture-refresh' } });
  await h.manager.discardRejectedAccess(access, 401, {});
  await h.manager.discardRejectedAccess(access, 403, { message: 'FORBIDDEN' });
  assert.equal(h.manager.getToken(), access);
  assert.equal(h.requests.length, 0);
  await h.manager.discardRejectedAccess(access, 403, { message: 'BANNED' });
  assert.equal(h.manager.getToken(), null);
  assert.deepEqual(h.requests.map(request => request.url), ['/auth/media-session']);
});

test('a ban received by a managed replay clears its renewed session even on a page without expiry UI', async () => {
  const initial = jwt(1_800_003_600, { sid: 'fixture-session' });
  const renewed = jwt(1_800_007_200, { sid: 'fixture-session' });
  const h = harness({
    initial: { authToken: initial, linglish_refresh_token: 'fixture-refresh' },
    fetch: async (url, init) => {
      if (url === '/auth/refresh') return new Response(JSON.stringify({ access_token: renewed, refresh_token: 'rotated-refresh' }));
      if (url === '/auth/media-session') return new Response('{}');
      return init.headers.get?.('Authorization') === 'Bearer ' + renewed
        ? new Response('{"message":"BANNED"}', { status: 403 })
        : new Response('{}', { status: 401 });
    },
  });
  const response = await h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + initial } });
  assert.equal(response.status, 403);
  assert.equal(h.manager.getToken(), renewed);
  await h.manager.discardRejectedAccess(initial, response.status, await response.json());
  assert.equal(h.manager.getToken(), null);
  assert.equal(h.local.getItem('linglish_refresh_token'), null);
});

test('guest and shell preview pages do not present expiry after a rejected request', async () => {
  for (const options of [{ guest: true }, { search: '?shell_preview=1' }]) {
    const h = harness({
      initial: { authToken: jwt(1_800_003_600) },
      fetch: async () => new Response('{}', { status: 401 }),
    });
    const { alerts } = installExpiryPresentation(h, options);
    await h.sandbox.fetch('/users/me', { headers: { Authorization: 'Bearer ' + h.initialToken } });
    assert.equal(h.manager.getToken(), h.initialToken);
    assert.deepEqual(alerts, []);
  }
});

test('browser access reads retain tier and alias precedence while cleaning expired copies', async () => {
  const persisted = jwt(1_800_003_600);
  const localAlias = jwt(1_800_009_100);
  const sessionToken = jwt(1_800_009_200);
  const h = harness({
    initial: { authToken: persisted, linglish_token: localAlias },
    initialSession: { linglish_token: sessionToken },
  });
  assert.equal(await h.manager.ready, persisted);
  assert.equal(h.manager.getToken(), persisted);
  h.advance(3_700_000);
  assert.equal(h.manager.getToken(), sessionToken);
  assert.equal(h.local.getItem('authToken'), null);
  assert.equal(h.local.getItem('linglish_token'), null);
  assert.equal(h.session.getItem('linglish_token'), sessionToken);
});

test('blocking startup refresh writes both access aliases using the existing session tier', async () => {
  const renewed = jwt(1_800_007_200);
  const calls = [];
  class StartupRefresh {
    open(method, url, async) { this.request = { method, url, async, headers: {} }; }
    setRequestHeader(key, value) { this.request.headers[key] = value; }
    send(body) {
      calls.push({ ...this.request, body: JSON.parse(body) });
      this.status = 200;
      this.responseText = JSON.stringify({ access_token: renewed, refresh_token: 'rotated-refresh' });
    }
  }
  const h = harness({
    initialSession: { linglish_token: jwt(1_800_000_100), linglish_refresh_token: 'startup-refresh' },
    XMLHttpRequest: StartupRefresh,
  });
  assert.equal(h.manager.getToken(), renewed, 'the initial token is synchronously available to inline consumers');
  assert.equal(await h.manager.ready, renewed);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].async, false);
  assert.equal(calls[0].url, '/auth/refresh');
  assert.equal(calls[0].headers['X-Linglish-Device'], calls[0].body.device_id);
  assert.equal(calls[0].body.refresh_token, 'startup-refresh');
  assert.equal(h.requests.length, 0, 'startup refresh uses the synchronous transport without media teardown');
  assert.equal(h.session.getItem('authToken'), renewed);
  assert.equal(h.session.getItem('linglish_token'), renewed);
  assert.equal(h.session.getItem('linglish_refresh_token'), 'rotated-refresh');
  assert.equal(h.local.getItem('authToken'), null);
  assert.deepEqual(h.sessionWrites.filter(write => write.key === 'linglish_refresh_token').map(write => write.value),
    ['rotated-refresh']);
});

test('startup renewal at the session tier replaces a stale higher-priority access alias', async () => {
  const renewed = jwt(1_800_007_200, { sid: 'fixture-session' });
  const h = harness({
    initial: { authToken: jwt(1_800_000_100, { sid: 'fixture-session' }) },
    initialSession: { linglish_refresh_token: 'session-refresh' },
    XMLHttpRequest: class {
      open() {}
      setRequestHeader() {}
      send() {
        this.status = 200;
        this.responseText = JSON.stringify({ access_token: renewed, refresh_token: 'rotated-refresh' });
      }
    },
  });
  assert.equal(h.manager.getToken(), renewed);
  assert.equal(await h.manager.ready, renewed);
  assert.equal(h.local.getItem('authToken'), null);
  assert.equal(h.session.getItem('authToken'), renewed);
});

test('background renewal commits one refresh value to the current storage tier', async () => {
  const h = harness({
    initialSession: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
  });
  assert.ok(await h.manager.ensureSession({ force: true }));
  assert.deepEqual(h.sessionWrites.filter(write => write.key === 'linglish_refresh_token').map(write => write.value),
    ['rotated-refresh']);
  assert.equal(h.localWrites.some(write => write.key === 'linglish_refresh_token'), false);
});

test('renewal leaves a lower-priority session-only access copy available in its tab', async () => {
  const access = jwt(1_800_000_100, { sid: 'remembered-session' });
  const refresh = jwt(1_800_086_400, { sid: 'remembered-session', typ: 'refresh' });
  const tabAccess = jwt(1_800_007_200, { sub: 9, sid: 'tab-session' });
  const renewed = jwt(1_800_009_000, { sid: 'remembered-session' });
  const response = { access_token: renewed, refresh_token: refresh };
  const options = {
    initial: { authToken: access, linglish_refresh_token: refresh },
    initialSession: { authToken: tabAccess },
  };
  const startup = harness({
    ...options,
    XMLHttpRequest: class {
      open() {}
      setRequestHeader() {}
      send() { this.status = 200; this.responseText = JSON.stringify(response); }
    },
  });
  const runtime = harness({ ...options, fetch: async () => new Response(JSON.stringify(response)) });
  assert.equal(await startup.manager.ready, renewed);
  assert.equal(await runtime.manager.ensureSession({ force: true }), renewed);
  for (const h of [startup, runtime]) {
    assert.equal(h.manager.getToken(), renewed);
    assert.equal(h.session.getItem('authToken'), tabAccess);
  }
});

test('startup and background renewal keep a mismatched account response out of storage', async () => {
  const access = jwt(1_800_000_100, { sid: 'fixture-session' });
  const refresh = jwt(1_800_086_400, { sid: 'fixture-session', typ: 'refresh' });
  const unrelated = jwt(1_800_007_200, { sid: 'another-session' });
  const response = { access_token: unrelated, refresh_token: 'unexpected-refresh', device_id: 'unexpected-device' };
  const initial = { authToken: access, linglish_refresh_token: refresh };
  const startup = harness({
    initial,
    XMLHttpRequest: class {
      open() {}
      setRequestHeader() {}
      send() { this.status = 200; this.responseText = JSON.stringify(response); }
    },
  });
  const runtime = harness({ initial, fetch: async () => new Response(JSON.stringify(response)) });
  assert.equal(await startup.manager.ready, access);
  assert.equal(await runtime.manager.ensureSession({ force: true }), access);
  for (const h of [startup, runtime]) {
    assert.equal(h.manager.getToken(), access);
    assert.equal(h.local.getItem('linglish_refresh_token'), refresh);
    assert.notEqual(h.local.getItem('linglish_device_id'), response.device_id);
  }
});

test('background renewal awaiting media cleanup cannot overwrite a newer stored session', async () => {
  let releaseDelete;
  let readResponse;
  const responseRead = new Promise(resolve => { readResponse = resolve; });
  const newAccess = jwt(1_800_008_000, { sub: 9, sid: 'another-tab' });
  const h = harness({
    fetch: async () => ({
      status: 200, ok: true,
      json: async () => {
        readResponse();
        return { access_token: jwt(1_800_007_200), refresh_token: 'rotated-refresh' };
      },
    }),
  });
  h.sandbox.LinglishMediaSession = { clear: () => new Promise(resolve => { releaseDelete = resolve; }) };
  const clearing = h.manager.clearToken({ skipRevoke: true });
  h.local.setItem('authToken', h.initialToken);
  h.local.setItem('linglish_refresh_token', 'initial-refresh');
  const pending = h.manager.ensureSession({ force: true });
  await responseRead;
  await new Promise(setImmediate);
  h.local.setItem('authToken', newAccess);
  h.local.setItem('linglish_refresh_token', 'another-tab-refresh');
  releaseDelete();
  await clearing;
  assert.equal(await pending, null);
  assert.equal(h.manager.getToken(), newAccess);
  assert.equal(h.local.getItem('linglish_refresh_token'), 'another-tab-refresh');
});

test('a superseded renewal settles while a later sign-out still clears media', async () => {
  let releaseFetch;
  let releaseDelete;
  const response = new Promise(resolve => { releaseFetch = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'previous-refresh' },
    fetch: () => response,
  });
  h.sandbox.LinglishMediaSession = { clear: () => new Promise(resolve => { releaseDelete = resolve; }) };
  const pending = h.manager.ensureSession({ force: true });
  const clearing = h.manager.clearToken({ skipRevoke: true });
  releaseFetch({ status: 200, ok: true, json: async () => ({ access_token: jwt(1_800_007_200) }) });
  const settledDuringClear = await Promise.race([
    pending.then(() => true),
    new Promise(resolve => setImmediate(() => resolve(false))),
  ]);
  releaseDelete();
  await clearing;
  assert.equal(await pending, null);
  assert.equal(settledDuringClear, true);
});

test('cookie fallback writes, reads and removes both access aliases when web storage is blocked', async () => {
  const { cookies, document } = cookieJar();
  const h = harness({ blocked: true, cookieStore: document });
  await h.manager.setToken(h.initialToken, true);
  assert.equal(cookies.get('authToken').value, h.initialToken);
  assert.equal(cookies.get('linglish_token').value, h.initialToken);
  assert.equal(h.manager.getToken(), h.initialToken);
  await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  assert.equal(h.manager.getToken(), null);
  assert.equal(cookies.size, 1, 'the version marker remains separate from credential storage');
});

test('a non-remembered cookie session stays temporary after reload and renewal', async () => {
  const { cookies, document } = cookieJar();
  const first = harness({ blocked: true, cookieStore: document });
  const initial = jwt(1_800_080_000, { sid: 'temporary-session', typ: 'refresh' });
  const rotated = jwt(1_800_086_400, { sid: 'temporary-session', typ: 'refresh' });
  await first.manager.saveLogin({ access_token: first.initialToken, refresh_token: initial }, false);
  assert.equal(cookies.get('authToken').persistent, false);
  assert.equal(cookies.get('linglish_refresh_token').persistent, false);

  const reloaded = harness({
    blocked: true,
    cookieStore: document,
    fetch: async () => new Response(JSON.stringify({ access_token: first.initialToken, refresh_token: rotated })),
  });
  assert.equal(reloaded.manager.getToken(), first.initialToken);
  await reloaded.manager.ensureSession({ force: true });
  assert.equal(cookies.get('linglish_refresh_token').value, rotated);
  assert.equal(cookies.get('authToken').persistent, false);
  assert.equal(cookies.get('linglish_refresh_token').persistent, false);
  await reloaded.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  assert.deepEqual([...cookies.keys()], ['linglish_app_version']);
});

test('a remembered login from an older tab does not inherit another cookie session’s lifetime', async () => {
  const { cookies, document } = cookieJar();
  const first = harness({ blocked: true, cookieStore: document });
  const temporary = jwt(1_800_080_000, { sid: 'temporary-session', typ: 'refresh' });
  await first.manager.saveLogin({ access_token: first.initialToken, refresh_token: temporary }, false);
  assert.ok(cookies.has('linglish_refresh_session_only'));
  const access = jwt(1_800_008_000, { sid: 'remembered-session' });
  const refresh = jwt(1_800_086_400, { sid: 'remembered-session', typ: 'refresh' });
  document.cookie = `authToken=${access}; max-age=3600`;
  document.cookie = `linglish_refresh_token=${refresh}; max-age=3600`;
  const reloaded = harness({
    blocked: true,
    cookieStore: document,
    fetch: async () => new Response(JSON.stringify({ access_token: access, refresh_token: refresh })),
  });
  assert.equal(await reloaded.manager.ensureSession({ force: true }), access);
  assert.equal(cookies.get('linglish_refresh_token').persistent, true);
  assert.equal(cookies.has('linglish_refresh_session_only'), false);
});

test('a temporary cookie write that drops its lifetime marker uses refresh memory', async () => {
  const { cookies, document } = cookieJar();
  const cookieStore = {
    get cookie() { return document.cookie; },
    set cookie(value) {
      document.cookie = value;
      if (cookies.has('linglish_refresh_token')) cookies.delete('linglish_refresh_session_only');
    },
  };
  const h = harness({ blocked: true, cookieStore });
  const refresh = jwt(1_800_086_400, { sid: 'fixture-session', typ: 'refresh' });
  assert.equal(await h.manager.saveLogin({ access_token: h.initialToken, refresh_token: refresh }, false), true);
  assert.equal(cookies.has('linglish_refresh_token'), false);
  assert.equal(cookies.get('authToken').persistent, false);
  await h.manager.ensureSession({ force: true });
  assert.equal(JSON.parse(h.requests[0].init.body).refresh_token, refresh);
});

test('unmarked remembered cookies still renew as persistent credentials', async () => {
  const { cookies, document } = cookieJar();
  const first = harness({ blocked: true, cookieStore: document });
  document.cookie = `authToken=${first.initialToken}; max-age=3600`;
  document.cookie = 'linglish_refresh_token=initial-refresh; max-age=3600';
  const reloaded = harness({ blocked: true, cookieStore: document });
  await reloaded.manager.ensureSession({ force: true });
  assert.equal(cookies.get('authToken').persistent, true);
  assert.deepEqual(cookies.get('linglish_refresh_token'), { value: 'rotated-refresh', persistent: true });
});

test('a rejected or inaccessible cookie store falls back to in-page auth memory', async () => {
  const stores = [
    { get cookie() { return ''; }, set cookie(_) {} },
    {
      get cookie() { throw new DOMException('Cookies blocked', 'SecurityError'); },
      set cookie(_) { throw new DOMException('Cookies blocked', 'SecurityError'); },
    },
  ];
  for (const cookieStore of stores) {
    const h = harness({ blocked: true, cookieStore });
    assert.equal(await h.manager.saveLogin({ access_token: h.initialToken, refresh_token: 'initial-refresh' }, false), true);
    assert.equal(h.manager.getToken(), h.initialToken);
    assert.ok(await h.manager.ensureSession({ force: true }));
    assert.equal(JSON.parse(h.requests[0].init.body).refresh_token, 'initial-refresh');
    await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
    assert.equal(h.manager.getToken(), null);
  }
});

test('a completed session check releases its tracked promise so a later expiry refreshes', async () => {
  const h = harness({ initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' } });
  await h.manager.ready;
  assert.equal(await h.manager.ensureSession(), h.initialToken);
  h.advance(3_500_000);
  const renewed = await h.manager.ensureSession();
  assert.equal(h.requests.filter(r => r.url === '/auth/refresh').length, 1);
  assert.notEqual(renewed, h.initialToken);
  assert.equal(h.manager.getToken(), renewed);
});

test('concurrent forced refreshes share one rotation request and the same access token', async () => {
  let resolve;
  const response = new Promise(done => { resolve = done; });
  const h = harness({ initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' }, fetch: () => response });
  const checks = [h.manager.ensureSession({ force: true }), h.manager.ensureSession({ force: true }), h.manager.ensureSession({ force: true })];
  resolve({ ok: true, status: 200, json: async () => ({ access_token: jwt(1_800_007_200), refresh_token: 'rotated-once' }) });
  const tokens = await Promise.all(checks);
  assert.equal(h.requests.filter(r => r.url === '/auth/refresh').length, 1);
  assert.equal(new Set(tokens).size, 1);
});

test('completed refresh rotations release the tracked promise for the next access expiry', async () => {
  const h = harness({ initial: { authToken: jwt(1_800_000_100), linglish_refresh_token: 'initial-refresh' } });
  const first = await h.manager.ensureSession();
  h.advance(3_500_000);
  const second = await h.manager.ensureSession();
  assert.equal(h.requests.filter(r => r.url === '/auth/refresh').length, 2);
  assert.notEqual(first, second);
});

test('a concurrent fast session check does not swallow a forced 401 renewal', async () => {
  const h = harness({ initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' } });
  const normal = h.manager.ensureSession();
  const forced = h.manager.ensureSession({ force: true });
  await Promise.all([normal, forced]);
  assert.equal(h.requests.filter(r => r.url === '/auth/refresh').length, 1);
});

test('a failed refresh releases its promise and a later check can retry', async () => {
  let attempts = 0;
  const h = harness({
    initial: { authToken: jwt(1_800_000_100), linglish_refresh_token: 'initial-refresh' },
    fetch: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('offline');
      return { ok: true, status: 200, json: async () => ({ access_token: jwt(1_800_007_200), refresh_token: 'rotated-refresh' }) };
    },
  });
  await h.manager.ensureSession();
  assert.equal(await h.manager.ensureSession(), jwt(1_800_007_200));
  assert.equal(attempts, 2);
});

test('clearing the browser session detaches renewal and ignores its eventual success', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: () => response,
  });
  const refreshing = h.manager.ensureSession({ force: true });
  await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  const nextCheck = h.manager.ensureSession({ force: true });
  assert.notEqual(nextCheck, refreshing);
  assert.equal(await nextCheck, null);
  release({ ok: true, status: 200, json: async () => ({ access_token: jwt(1_800_007_200), refresh_token: 'late-refresh' }) });
  assert.equal(await refreshing, null);
  assert.equal(h.manager.getToken(), null);
  assert.equal(h.local.getItem('linglish_refresh_token'), null);
});

test('an old renewal failure cannot clear an explicitly replaced session', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'old-refresh' },
    fetch: (_url, init) => JSON.parse(init.body).refresh_token === 'old-refresh'
      ? response
      : { ok: true, status: 200, json: async () => ({ access_token: jwt(1_800_009_000), refresh_token: 'new-rotation' }) },
  });
  const refreshing = h.manager.ensureSession({ force: true });
  await h.manager.saveLogin({ access_token: jwt(1_800_006_000), refresh_token: 'new-refresh' }, false);
  const newRenewal = h.manager.ensureSession({ force: true });
  assert.notEqual(newRenewal, refreshing);
  assert.equal(await newRenewal, jwt(1_800_009_000));
  release({ ok: false, status: 401, json: async () => ({ message: 'TOKEN_EXPIRED' }) });
  assert.equal(await refreshing, null);
  assert.equal(h.manager.getToken(), jwt(1_800_009_000));
  assert.equal(h.session.getItem('linglish_refresh_token'), 'new-rotation');
});

test('a credential install waiting for media cleanup cannot restore a cleared session', async () => {
  let releaseMedia;
  const h = harness({ initial: { authToken: jwt(1_800_003_600) } });
  h.sandbox.LinglishMediaSession = { clear: () => new Promise(resolve => { releaseMedia = resolve; }) };
  const secondAccount = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 8, exp: 1_800_003_600 })).toString('base64url') + '.fixture';
  const installing = h.manager.setToken(secondAccount, true);
  assert.equal(typeof releaseMedia, 'function');
  await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  releaseMedia();
  assert.equal(await installing, false);
  assert.equal(h.manager.getToken(), null);
});

test('explicit login exposes neither account while previous media is being cleared', async () => {
  const previous = jwt(1_800_003_600);
  const previousDevice = 'fixture-existing-device';
  const h = harness({ initial: {
    authToken: previous,
    linglish_refresh_token: 'previous-refresh',
    linglish_device_id: previousDevice,
  } });
  let releaseMedia;
  h.sandbox.LinglishMediaSession = { clear: () => new Promise(resolve => { releaseMedia = resolve; }) };
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 8, exp: 1_800_003_600 })).toString('base64url') + '.fixture';
  const pending = h.manager.saveLogin({ access_token: token, refresh_token: 'next-refresh', device_id: 'fixture-next-device' }, false);
  assert.equal(typeof releaseMedia, 'function');
  try {
    assert.equal(h.manager.getToken(), null);
    assert.equal(h.local.getItem('linglish_device_id'), previousDevice);
    assert.equal(h.local.getItem('linglish_refresh_token'), null);
    assert.equal(h.session.getItem('linglish_refresh_token'), null);
    assert.equal(await h.manager.ensureSession({ force: true }), null);
    assert.deepEqual(h.requests, []);
  } finally {
    releaseMedia();
  }
  assert.equal(await pending, true);
  assert.equal(h.manager.getToken(), token);
  assert.equal(h.session.getItem('linglish_refresh_token'), 'next-refresh');
  assert.equal(h.local.getItem('linglish_device_id'), 'fixture-next-device');
});

test('a malformed login response cannot overwrite a live session or its device', async () => {
  const h = harness({ initial: {
    authToken: jwt(1_800_003_600),
    linglish_refresh_token: 'previous-refresh',
    linglish_device_id: 'fixture-existing-device',
  } });
  assert.equal(await h.manager.saveLogin({ refresh_token: 'invalid-refresh', device_id: 'fixture-next-device' }), false);
  assert.equal(h.manager.getToken(), h.initialToken);
  assert.equal(h.local.getItem('linglish_refresh_token'), 'previous-refresh');
  assert.equal(h.local.getItem('linglish_device_id'), 'fixture-existing-device');
});

test('explicit login awaiting media cleanup cannot overwrite another tab’s installed session', async () => {
  let releaseMedia;
  const h = harness({ initial: { authToken: jwt(1_800_003_600) } });
  h.sandbox.LinglishMediaSession = { clear: () => new Promise(resolve => { releaseMedia = resolve; }) };
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 8, exp: 1_800_003_600 })).toString('base64url') + '.fixture';
  const pending = h.manager.saveLogin({ access_token: token, refresh_token: 'pending-refresh' }, true);
  assert.equal(typeof releaseMedia, 'function');
  h.local.setItem('authToken', h.initialToken);
  h.local.setItem('linglish_refresh_token', 'other-tab-refresh');
  releaseMedia();
  assert.equal(await pending, false);
  assert.equal(h.manager.getToken(), h.initialToken);
  assert.equal(h.local.getItem('linglish_refresh_token'), 'other-tab-refresh');
});

test('observing a login response after clearance does not restore credentials', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'previous-refresh' },
    fetch: () => response,
  });
  const login = h.sandbox.fetch('/auth/login', { method: 'POST' });
  await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  release(new Response(JSON.stringify({ access_token: jwt(1_800_007_200), refresh_token: 'late-login-refresh' })));
  assert.equal((await (await login).json()).refresh_token, 'late-login-refresh');
  assert.equal(h.manager.getToken(), null);
  assert.equal(h.local.getItem('linglish_refresh_token'), null);
});

test('a refresh response cannot clear replacement credentials written in another tab', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'old-refresh' },
    fetch: () => response,
  });
  const refreshing = h.manager.ensureSession({ force: true });
  h.local.setItem('authToken', jwt(1_800_009_000));
  h.local.setItem('linglish_refresh_token', 'other-tab-refresh');
  release({ ok: false, status: 401, json: async () => ({ message: 'TOKEN_EXPIRED' }) });
  assert.equal(await refreshing, null);
  assert.equal(h.manager.getToken(), jwt(1_800_009_000));
  assert.equal(h.local.getItem('linglish_refresh_token'), 'other-tab-refresh');
});

test('a protected response from the previous session is not retried after replacement', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'old-refresh' },
    fetch: () => response,
  });
  const request = h.sandbox.fetch('/articles', { headers: { Authorization: 'Bearer ' + h.initialToken } });
  await h.manager.saveLogin({ access_token: jwt(1_800_009_000), refresh_token: 'new-refresh' }, false);
  release({ status: 401 });
  assert.equal((await request).status, 401);
  assert.deepEqual(h.requests.map(entry => entry.url), ['/articles']);
});

test('a protected response is not retried across subjects when a different tab signs in', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'old-refresh' },
    fetch: () => response,
  });
  const request = h.sandbox.fetch('/articles', { headers: { Authorization: 'Bearer ' + h.initialToken } });
  const otherAccount = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 8, exp: 1_800_009_000 })).toString('base64url') + '.fixture';
  h.local.setItem('authToken', otherAccount);
  h.local.setItem('linglish_refresh_token', 'other-tab-refresh');
  release({ status: 401 });
  assert.equal((await request).status, 401);
  assert.deepEqual(h.requests.map(entry => entry.url), ['/articles']);
  assert.equal(h.manager.getToken(), otherAccount);
});

for (const endpoint of ['/auth/login', '/auth/register', '/auth/oauth/session']) {
  test(`${endpoint} leaves issuance to the explicit session installer`, async () => {
    const existingDevice = 'fixture-existing-device';
    const payload = { access_token: jwt(1_800_003_600), refresh_token: 'issued-refresh', device_id: 'fixture-issued-device' };
    const h = harness({
      initial: { linglish_device_id: existingDevice },
      fetch: async () => new Response(JSON.stringify(payload)),
    });

    const result = await h.sandbox.fetch(endpoint, { method: 'POST' });
    assert.equal(h.requests[0].init.headers.get('X-Linglish-Device'), existingDevice);
    assert.equal(h.local.getItem('linglish_refresh_token'), null);
    assert.equal(h.local.getItem('linglish_device_id'), existingDevice);
    assert.equal(h.session.getItem('linglish_refresh_token'), null);
    assert.equal(h.manager.getToken(), null);
    const data = await result.json();
    assert.deepEqual(data, payload);

    assert.equal(await h.manager.saveLogin(data, false), true);
    assert.equal(h.local.getItem('linglish_device_id'), payload.device_id);
    assert.equal(h.local.getItem('linglish_refresh_token'), null);
    assert.equal(h.session.getItem('linglish_refresh_token'), payload.refresh_token);
    assert.equal(h.manager.getToken(), payload.access_token);
  });
}

test('authenticated page requests refresh a 401 once and retry with the rotated credential', async () => {
  let requests = 0;
  const h = harness({
    initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' },
    fetch: async (url, init) => {
      if (url === '/auth/refresh') {
        return { ok: true, status: 200, json: async () => ({ access_token: jwt(1_800_007_200), refresh_token: 'rotated-refresh' }) };
      }
      requests += 1;
      return { ok: requests > 1, status: requests > 1 ? 200 : 401 };
    },
  });
  const response = await h.sandbox.fetch('/articles', { headers: { Authorization: `Bearer ${h.manager.getToken()}` } });
  assert.equal(response.status, 200);
  assert.equal(h.requests.filter(r => r.url === '/auth/refresh').length, 1);
  const retry = h.requests.filter(r => r.url === '/articles')[1];
  assert.equal(retry.init.headers.get('Authorization'), `Bearer ${jwt(1_800_007_200)}`);
});

test('storage property SecurityError still permits login and logout using memory', async () => {
  const h = harness({ blocked: true });
  assert.equal(await h.manager.saveLogin({ access_token: jwt(1_800_003_600), refresh_token: 'memory-refresh' }, true), true);
  assert.equal(h.manager.getToken(), h.initialToken);
  await h.manager.clearToken({ skipRevoke: true, skipMediaSession: true });
  assert.equal(h.manager.getToken(), null);
});

test('storage revoked after initialization falls back to memory without throwing', async () => {
  const h = harness();
  h.block();
  await h.manager.saveLogin({ access_token: jwt(1_800_003_600), refresh_token: 'memory-refresh' }, true);
  assert.equal(h.manager.getToken(), h.initialToken);
  assert.equal(await h.manager.ensureSession(), h.initialToken);
});

for (const page of ['document-import.html', 'daily-speaking.html', 'exam-paper.html']) {
  test(`${page} loads AuthManager before inline requests and reads credentials from it`, () => {
    const html = readPage(page);
    const managerScript = html.indexOf('src="./js/auth-manager.js');
    const inlineToken = html.indexOf('function readToken()');
    assert.ok(managerScript >= 0 && managerScript < inlineToken, 'the shared refresh and retry handler must load before requests');
    const functions = [...html.matchAll(/function (readToken|readAuthToken)\(\) \{([\s\S]*?)\n    \}/g)];
    assert.ok(functions.length > 0);
    for (const entry of functions) {
      const context = vm.createContext({ window: { AuthManager: { getToken: () => 'renewed-credential' } } });
      vm.runInContext(`${entry[0]}; result = ${entry[1]}();`, context);
      assert.equal(context.result, 'renewed-credential');
      context.window.AuthManager.getToken = () => null;
      vm.runInContext(`result = ${entry[1]}();`, context);
      assert.equal(context.result, '', 'a cleared session must not fall back to stale raw storage');
    }
  });
}

test('external API failures never refresh or receive account credentials', async () => {
  const h = harness({ initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' }, fetch: async () => ({ ok: false, status: 401 }) });
  const { alerts } = installExpiryPresentation(h);
  await h.sandbox.fetch(new URL('https://outside.example/media'), { headers: { Authorization: 'Bearer unrelated-external-token' } });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].init.headers.Authorization, 'Bearer unrelated-external-token');
  assert.deepEqual(alerts, []);
});

test('an external login response cannot replace the Linglish refresh session', async () => {
  const h = harness({ initial: { authToken: jwt(1_800_003_600), linglish_refresh_token: 'initial-refresh' }, fetch: async () => ({ ok: true, status: 200, clone() { return this; }, json: async () => ({ refresh_token: 'external-session', access_token: jwt(1_800_007_200) }) }) });
  await h.sandbox.fetch('https://outside.example/auth/login');
  await new Promise(setImmediate);
  assert.equal(h.manager.getToken(), h.initialToken);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].init, undefined);
});
