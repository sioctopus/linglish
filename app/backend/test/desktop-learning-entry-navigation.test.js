const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const frontend = path.resolve(__dirname, '../../frontend');
const homePath = path.join(frontend, 'index-desktop.html');
const todayPath = path.join(frontend, 'today.html');
const { readPage } = require('./helpers/page-source');

test('web entry routing and tracking load AuthManager without credential alias fallbacks', () => {
  for (const [file, entry] of [
    ['router.html', 'readAuthToken'],
    ['welcome.html', 'getToken'],
    ['index-desktop.html', 'trackEvent'],
  ]) {
    const html = fs.readFileSync(path.join(frontend, file), 'utf8');
    const manager = html.search(/<script src="\.\/js\/auth-manager\.js\?v=\d+"\s*>/);
    const consumer = html.indexOf('function ' + entry + '(');
    assert.ok(manager >= 0 && consumer > manager, file + ' must load the session manager first');
    assert.doesNotMatch(html, /['"](?:authToken|linglish_token|linglish_refresh_token)['"]/, file);
  }
});

test('web entry points have no dependencies on the retired shell or practice assets', () => {
  const retiredModules = ['api', 'auth', 'dictogloss', 'main', 'shadow-practice', 'state',
    'stats-refresh', 'timer-432', 'ui-manager', 'vocabulary'];
  const retired = new Set(['/app.js', ...retiredModules.map(name => '/js/app/' + name + '.js')]);
  const retiredTrees = ['/js/practice-session/', '/css/practice-session/'];
  for (const asset of retired) {
    assert.equal(fs.existsSync(path.join(frontend, asset)), false, asset + ' should remain retired');
  }
  for (const tree of retiredTrees) {
    assert.equal(fs.existsSync(path.join(frontend, tree)), false, tree + ' should remain retired');
  }
  const files = fs.readdirSync(frontend, { recursive: true, withFileTypes: true });
  for (const file of files) {
    if (!file.isFile() || !/\.(?:html|js|css|json|webmanifest)$/.test(file.name)) continue;
    const filename = path.join(file.parentPath, file.name);
    const relative = path.relative(frontend, filename).split(path.sep).join('/');
    const source = fs.readFileSync(filename, 'utf8');
    for (const match of source.matchAll(/["'`]((?!https?:)[^"'`\s]+\.(?:js|css))(?=[?#"'`])/g)) {
      const address = new URL(match[1], 'https://example.invalid/' + relative);
      if (address.origin !== 'https://example.invalid') continue;
      const isRetired = retired.has(address.pathname) || retiredTrees.some(tree => address.pathname.startsWith(tree));
      assert.equal(isRetired, false, relative + ' imports ' + match[1]);
    }
  }
});

test('home normal training stays ordinary while Today first lesson uses the focus contract', () => {
  const home = fs.readFileSync(homePath, 'utf8');
  const html = fs.readFileSync(todayPath, 'utf8');
  const startTodayLearning = home.match(/function startTodayLearning\(event, source = 'hero'\)\s*\{[\s\S]*?\n    \}/);
  const firstLessonHref = html.match(/function firstLessonHref\(\)\s*\{[\s\S]*?\n    \}/);

  assert.ok(startTodayLearning, 'startTodayLearning should exist');
  assert.ok(firstLessonHref, 'firstLessonHref should exist');
  assert.match(startTodayLearning[0], /getVideoHrefForLevel\(lv\)/);
  assert.doesNotMatch(startTodayLearning[0], /\.\/today\.html/);
  assert.match(
    html,
    /id="first-lesson-start"[^>]*href="\.\/video-reader-desktop\.html\?from=today_first_lesson&focus=first_lesson"/
  );
  assert.match(firstLessonHref[0], /video-reader-desktop\.html/);
  assert.match(firstLessonHref[0], /focus:\s*'first_lesson'/);
  assert.doesNotMatch(firstLessonHref[0], /practice-session-desktop\.html/);
  assert.doesNotMatch(startTodayLearning[0], /focus=first_lesson/);
});

function extractFirstLessonDecision(html) {
  const helper = html.match(/function handleFirstLessonStart\(event, trigger\)\s*\{[\s\S]*?\n    \}/);

  assert.ok(helper, 'handleFirstLessonStart should exist');
  return helper[0];
}

test('today first lesson delegates anonymous, valid, and expired sessions to the shared entry controller', () => {
  const html = fs.readFileSync(todayPath, 'utf8');
  const helper = extractFirstLessonDecision(html);

  assert.match(html, /<script src="\.\/js\/first-lesson-entry\.js[^>]*><\/script>/);
  assert.match(helper, /event\.preventDefault\(\)/);
  assert.match(helper, /LinglishFirstLessonEntry\.start\(/);
  assert.match(helper, /source:\s*'today_first_lesson'/);
  assert.match(helper, /videoId:\s*state\.firstVideo\?\.id/);
  assert.doesNotMatch(helper, /if\s*\(currentToken\)\s*return/);
});

test('focus next button uses the active shadowing state machine', () => {
  const html = readPage('practice-session-desktop.html');

  assert.match(html, /function handleFocusNextSentence\(\)/);
  assert.match(
    html,
    /currentPracticeMode === 'shadowing'[\s\S]*?goToNextSentence\(\)/
  );
  assert.match(
    html,
    /focusNextBtn\.onclick\s*=\s*\(\)\s*=>\s*handleFocusNextSentence\(\)/
  );
  assert.match(
    html,
    /function goToNextSentence\(\)[\s\S]*?shadowingCurrentIndex\+\+[\s\S]*?playCurrentSentenceAuto\(\)/
  );
});
