const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const frontend = path.resolve(__dirname, '../../frontend');
const correctedAssets = new Set([
  '/js/auth-manager.js',
  '/js/first-lesson-entry.js',
  '/js/workbench/import-bridge.js',
  '/css/video-reader/components.css',
  '/js/video-reader/sentence-segments.js',
  '/js/video-reader/library-filter.js',
  '/js/video-reader/video-metadata-editor.js',
  '/js/video-reader/main.js',
  '/js/mobile-power-app.js',
  '/mobile-auth.js',
  '/js/mobile-today.js',
  '/js/pages/mobile-league.js',
  '/mobile-stats.js',
  '/mobile-treasure.js',
  '/js/page-tracker.js',
  '/shared/dictionary-lookup.js',
  '/js/practice/voice-chat-coach.js',
  '/guest-check.js',
  '/auth-helpers.js',
  '/i18n.js',
]);

function htmlFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? htmlFiles(file) : entry.name.endsWith('.html') ? [file] : [];
  });
}

function pageScripts(file) {
  const source = fs.readFileSync(file, 'utf8');
  return Array.from(source.matchAll(/<script\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)>/gi), match => {
    const url = new URL(match[2], 'https://app.example.test/' + path.relative(frontend, file));
    return { path: url.pathname, version: url.searchParams.get('v'), attributes: match[1] + match[3] };
  });
}

test('every HTML reference to corrected release assets expires the previously immutable URL', () => {
  const seen = new Set();
  for (const file of htmlFiles(frontend)) {
    const source = fs.readFileSync(file, 'utf8');
    const base = new URL(path.relative(frontend, file), 'https://app.example.test/');
    for (const match of source.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
      const url = new URL(match[1], base);
      if (url.origin !== base.origin || !correctedAssets.has(url.pathname)) continue;
      seen.add(url.pathname);
      assert.ok(
        Number(url.searchParams.get('v')) >= 20261019,
        `${path.relative(frontend, file)} must expire the previous ${url.pathname} cache`,
      );
    }
  }
  assert.deepEqual(seen, correctedAssets, 'all corrected assets must retain their page references');
});

test('reader script preloading and execution use the same corrected URL', () => {
  const source = fs.readFileSync(path.join(frontend, 'video-reader.html'), 'utf8');
  const preload = source.match(/<link\b[^>]*href=["']([^"']*\/js\/video-reader\/main\.js[^"']*)["'][^>]*>/)?.[1];
  const script = source.match(/<script\b[^>]*src=["']([^"']*\/js\/video-reader\/main\.js[^"']*)["'][^>]*>/)?.[1];
  assert.ok(preload);
  assert.equal(preload, script);
});

test('all AuthManager preloads and scripts use a single revision newer than the old runtime', () => {
  const revisions = new Set();
  for (const file of htmlFiles(frontend)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
      const url = new URL(match[1], 'https://app.example.test/' + path.relative(frontend, file).split(path.sep).join('/'));
      if (url.origin !== 'https://app.example.test' || url.pathname !== '/js/auth-manager.js') continue;
      const revision = url.searchParams.get('v');
      assert.ok(/^\d{10}$/.test(revision || '') && Number(revision) >= 2026112715,
        path.relative(frontend, file) + ' must load the current session ownership policy');
      revisions.add(revision);
    }
  }
  assert.equal(revisions.size, 1);
});

test('auth form and OAuth scripts match the current AuthManager contract', () => {
  const support = new Map([
    ['/js/auth-page.js', 2],
    ['/js/oauth-bootstrap.js', 4],
    ['/js/first-lesson-entry.js', 3],
  ]);
  const usage = new Map();
  for (const file of htmlFiles(frontend)) {
    const scripts = pageScripts(file);
    const manager = scripts.findIndex(script => script.path === '/js/auth-manager.js');
    for (const [index, script] of scripts.entries()) {
      if (!support.has(script.path)) continue;
      assert.ok(manager >= 0 && manager < index,
        `${path.relative(frontend, file)} must load AuthManager before ${script.path}`);
      const currentRevision = {
        '/js/auth-page.js': 2026112715,
        '/js/first-lesson-entry.js': 2026112714,
        '/js/oauth-bootstrap.js': 2026112711,
      }[script.path];
      assert.ok(Number(script.version) >= currentRevision, `${script.path} must load the current auth flow`);
      usage.set(script.path, (usage.get(script.path) || 0) + 1);
    }
  }
  for (const [script, count] of support) {
    assert.ok(usage.get(script) >= count, `${script} must retain its authentication consumers`);
  }
});

test('active practice entry points load AuthManager before using page-scoped access', () => {
  for (const name of ['practice-session', 'practice-session-desktop']) {
    const page = name + '.html';
    const entry = '/js/pages/' + name + '-app.js';
    const file = path.join(frontend, page);
    const html = fs.readFileSync(file, 'utf8');
    const scripts = pageScripts(file);
    const manager = scripts.findIndex(script => script.path === '/js/auth-manager.js');
    const catalogue = scripts.findIndex(script => script.path === '/js/practice/video-catalogue.js');
    const index = scripts.findIndex(script => script.path === entry);
    assert.ok(manager >= 0 && catalogue > manager && index > catalogue, page);
    assert.match(html, /<script src="\.\/js\/auth-manager\.js\?v=\d+"><\/script>/, page);
    assert.equal(scripts[catalogue].version, '2026112718');
    assert.equal(scripts[index].version, '2026112718');
    const source = fs.readFileSync(path.join(frontend, entry), 'utf8');
    assert.match(source, /getTokenForSession\(practiceSessionOwner\)/, page);
    assert.doesNotMatch(source, /['"](?:authToken|linglish_token|linglish_refresh_token)['"]/, page);
    assert.doesNotMatch(source, /\/video-resources\?lite|\/video-resources\/[^\n]+\/transcript|transcript_segments_url/, page);
  }
});

test('survey, Today and registration load the single onboarding plan owner', () => {
  for (const page of ['welcome', 'today', 'mobile-today', 'desktop-auth', 'mobile-auth']) {
    const file = path.join(frontend, page + '.html');
    const scripts = pageScripts(file);
    const plan = scripts.findIndex(script => script.path === '/js/onboarding-plan.js');
    const manager = scripts.findIndex(script => script.path === '/js/auth-manager.js');
    assert.ok(manager >= 0 && plan > manager, page);
    assert.equal(scripts[plan].version, '2026112715');
    if (page === 'mobile-today') {
      const current = scripts.findIndex(script => script.path === '/js/mobile-today.js');
      assert.ok(current > plan);
      assert.equal(scripts[current].version, '2026112715');
    }
    const html = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(html, /linglish_onboarding_(?:pending_profile_sync|plan)/);
  }
  const mobile = fs.readFileSync(path.join(frontend, 'js/mobile-today.js'), 'utf8');
  assert.doesNotMatch(mobile, /linglish_onboarding_(?:pending_profile_sync|plan)/);
});

test('page trackers load the credential and visitor owners before tracking', () => {
  const revisions = new Set();
  for (const file of htmlFiles(frontend)) {
    const scripts = pageScripts(file);
    const tracker = scripts.findIndex(entry => entry.path === '/js/page-tracker.js');
    if (tracker < 0) continue;
    for (const dependency of ['/js/auth-manager.js', '/js/visitor-context.js']) {
      const index = scripts.findIndex(entry => entry.path === dependency);
      assert.ok(index >= 0 && index < tracker && !/\basync\b/i.test(scripts[index].attributes),
        path.relative(frontend, file) + ' must load ' + dependency + ' before the tracker');
    }
    revisions.add(scripts[tracker].version);
  }
  assert.equal(revisions.size, 1);
});

test('shared dictionary loads after AuthManager and uses the worker asset revision', () => {
  const revisions = new Set();
  for (const file of htmlFiles(frontend)) {
    const scripts = pageScripts(file);
    const lookup = scripts.findIndex(entry => entry.path === '/shared/dictionary-lookup.js');
    const consumer = scripts.findIndex(entry => ['/js/mobile-power-app.js', '/js/practice/voice-chat-coach.js'].includes(entry.path));
    assert.ok(consumer < 0 || (lookup >= 0 && lookup < consumer), file);
    assert.ok(!scripts.some(entry => entry.path === '/shared/dictionary-util.js'), file);
    if (lookup < 0) continue;
    const manager = scripts.findIndex(entry => entry.path === '/js/auth-manager.js');
    assert.ok(manager >= 0 && manager < lookup, file);
    revisions.add(scripts[lookup].version);
  }
  assert.equal(revisions.size, 1);
  const [revision] = revisions;
  const worker = fs.readFileSync(path.join(frontend, 'sw.js'), 'utf8');
  assert.ok(worker.includes('./shared/dictionary-lookup.js?v=' + revision));
  assert.ok(!worker.includes('/shared/dictionary-util.js'));
});

test('guest and expiry handlers load their credential owner first', () => {
  const handlers = ['/guest-check.js', '/auth-helpers.js'];
  for (const handler of handlers) {
    const revisions = new Set();
    for (const file of htmlFiles(frontend)) {
      const scripts = pageScripts(file);
      const index = scripts.findIndex(entry => entry.path === handler);
      if (index < 0) continue;
      const manager = scripts.findIndex(entry => entry.path === '/js/auth-manager.js');
      assert.ok(manager >= 0 && manager < index, file);
      revisions.add(scripts[index].version);
    }
    assert.equal(revisions.size, 1, handler);
    const source = fs.readFileSync(path.join(frontend, handler.slice(1)), 'utf8');
    assert.doesNotMatch(source, /['"](?:authToken|linglish_token|linglish_refresh_token)['"]/, handler);
    assert.doesNotMatch(source, /(?:window\.)?fetch\s*[=(]|\bensureSession\b/, handler);
  }
});
