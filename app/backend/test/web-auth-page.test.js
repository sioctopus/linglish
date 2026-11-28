const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  createFormController,
  createNavigation,
  loginPayload,
  registerPayload,
} = require('../../frontend/js/auth-page.js');
const { createPlan } = require('../../frontend/js/onboarding-plan.js');

test('login completion and telemetry use the current local return destination', () => {
  const origin = 'https://linglish.example';
  const location = { origin, href: origin + '/mobile-auth.html', search: '' };
  const navigation = createNavigation(location);
  location.search = '?' + new URLSearchParams({
    next: './today.html?from=starter_continue#practice',
    from: 'landing',
  });
  assert.equal(navigation.getSafeNext('/'), '/today.html?from=starter_continue#practice');
  assert.deepEqual(navigation.getTrackingContext('register'), {
    auth_source: 'starter_continue', auth_next: '/today.html?from=starter_continue#practice', auth_mode: 'register',
  });
  location.search = '?from=landing';
  assert.equal(navigation.getSafeNext('/'), '/');
  assert.deepEqual(navigation.getTrackingContext('login'), {
    auth_source: 'landing', auth_next: '', auth_mode: 'login',
  });
});

test('navigation and telemetry treat rejected return destinations as missing', () => {
  const origin = 'https://linglish.example';
  const location = { origin, href: origin + '/desktop-auth.html', search: '' };
  const navigation = createNavigation(location);
  for (const next of [
    'https://untrusted.example/lesson',
    '/mobile-auth.html?mode=register',
    '/desktop-auth.html',
    origin + '//return-path',
  ]) {
    location.search = '?' + new URLSearchParams({ next, from: 'lesson' });
    assert.equal(navigation.getSafeNext('/index-desktop.html'), '/index-desktop.html');
    assert.deepEqual(navigation.getTrackingContext('login'), {
      auth_source: 'lesson', auth_next: '', auth_mode: 'login',
    });
  }
});

test('form controller blocks both submissions and tab changes until failure or restored history', () => {
  const callbacks = [];
  const tab = () => ({
    disabled: false,
    classList: { toggle(_name, active) { this.active = active; } },
    addEventListener(_event, callback) { this.click = callback; },
  });
  const loginTab = tab();
  const registerTab = tab();
  const submitButtons = [{ disabled: false }, { disabled: false }];
  let pageshow;
  const flow = createFormController({
    page: { addEventListener(event, fn) { assert.equal(event, 'pageshow'); pageshow = fn; } },
    loginTab,
    registerTab,
    submitButtons,
    onTabSelected: (mode, track) => callbacks.push([mode, track]),
    onRestore: mode => callbacks.push(['restored', mode]),
  });

  registerTab.click();
  assert.equal(flow.getMode(), 'register');
  assert.equal(flow.canSubmit('register'), true);
  assert.equal(flow.canSubmit('login'), false);
  assert.equal(registerTab.classList.active, true);
  flow.setPending(true);
  loginTab.click();
  pageshow({ persisted: false });
  assert.equal(flow.getMode(), 'register');
  assert.equal(flow.canSubmit('register'), false);
  assert.ok([loginTab, registerTab, ...submitButtons].every(control => control.disabled));
  pageshow({ persisted: true });
  assert.ok([loginTab, registerTab, ...submitButtons].every(control => !control.disabled));
  assert.equal(flow.canSubmit('register'), true);
  flow.selectMode('login');
  assert.equal(flow.canSubmit('login'), true);
  assert.deepEqual(callbacks, [['register', true], ['restored', 'register'], ['login', false]]);
});

test('both auth layouts share the existing account payload and onboarding data formats', () => {
  const storage = {
    vocab_difficulty_filter: 'intermediate',
    linglish_onboarding_goal: 'Practice daily',
    linglish_onboarding_daily_minutes: '12.6',
  };
  const plan = createPlan({ getStorage: () => ({ getItem: key => storage[key] ?? null }) });
  const profile = plan.registration().profile;
  assert.deepEqual(profile, {
    level: 'intermediate', daily_goal: 13, interests: ['Practice daily'], has_profile: true,
  });
  const account = '15550000000';
  const register = { username: 'Fixture', password: 'fixture', level: profile.level, profile };
  assert.deepEqual(loginPayload(account, register.password), { phone: account, password: 'fixture' });
  assert.deepEqual(loginPayload('learner@example.test', register.password), { email: 'learner@example.test', password: 'fixture' });
  assert.deepEqual(registerPayload(account, register), {
    username: 'Fixture', password: 'fixture', level: 'intermediate', phone: account,
    email: 'phone_15550000000@linglish.local', daily_goal: 13, interests: ['Practice daily'],
  });
  const unavailable = createPlan({ getStorage: () => { throw Error('storage unavailable'); } });
  const noProfile = unavailable.registration().profile;
  assert.deepEqual(registerPayload('learner@example.test', { ...register, profile: noProfile }), {
    username: 'Fixture', password: 'fixture', level: 'intermediate', email: 'learner@example.test',
  });
});

test('auth pages use the shared form, navigation and visitor owners', () => {
  for (const layout of ['mobile', 'desktop']) {
    const html = fs.readFileSync(path.resolve(__dirname, '../../frontend', layout + '-auth.html'), 'utf8');
    assert.match(html, /<script src="\.\/js\/auth-page\.js\?v=\d+"><\/script>/);
    assert.match(html, /LinglishAuthPage\.createFormController\(/);
    assert.match(html, /LinglishAuthPage\.createNavigation\(/);
    assert.match(html, /window\.LinglishVisitor\.getId\(/);
    assert.doesNotMatch(html, /linglish_visitor_id|function\s+(?:getSafeNext|getAuthTrackingContext|setAuthPending)\s*\(/);
  }
});
