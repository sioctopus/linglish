// Run against real HTML, production device injection, and deterministic local API fixtures.
// No account, external services, production data or media uploads are used.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium, devices } = require('playwright');
const { injectDeviceAdapt, registerStaticRoutes } = require('../routes/static');

const frontend = path.resolve(__dirname, '../../frontend');
const output = process.env.RESPONSIVE_SCREENSHOTS || path.join(os.tmpdir(), 'linglish-responsive-shots');
const captions = [
  ['Hello! How have you been?', '你好！最近怎么样？'],
  ['Pretty good. I just got back from a trip.', '挺好的，我刚旅行回来。'],
  ['That sounds great. Tell me about it.', '听起来不错，跟我说说吧。'],
].map(([text, translation], i) => ({ text, translation, start: i * 4, end: i * 4 + 4, start_sec: i * 4, end_sec: i * 4 + 4 }));
const video = { id: 1, title: 'A conversation with a friend', video_path: '/videos/fixture.webm', transcript_segments: captions, total_segments: captions.length, has_subtitles: true, duration_sec: 12, status: 'ready', tags: [], characters: [], difficulty_level: 'beginner', category: 'daily' };
let browser, server, origin;
before(async () => {
  await fs.mkdir(output, { recursive: true });
  server = http.createServer(async (req, res) => {
    try {
      if (new URL(req.url, 'http://local').pathname === '/videos/fixture.webm') {
        const bytes = await fs.readFile(path.join(__dirname, 'fixtures/lesson.webm'));
        res.setHeader('Content-Type', 'video/webm');
        res.setHeader('Accept-Ranges', 'bytes');
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
        if (start > end) { res.writeHead(416).end(); return; }
        if (range) {
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
        }
        res.setHeader('Content-Length', end - start + 1);
        res.end(bytes.subarray(start, end + 1));
        return;
      }
      const url = new URL(req.url, 'http://local');
      const file = path.resolve(frontend, '.' + url.pathname);
      if (!file.startsWith(frontend + path.sep)) { res.writeHead(404).end(); return; }
      const ext = path.extname(file);
      const bytes = await fs.readFile(file).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!bytes) {
        if (!url.pathname.startsWith('/js/') || !await registerStaticRoutes(url.pathname, req, res, url)) {
          res.writeHead(404).end();
        }
        return;
      }
      res.setHeader('Content-Type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' }[ext] || 'application/octet-stream');
      res.end(ext === '.html' ? injectDeviceAdapt(bytes.toString(), file) : bytes);
    } catch (_) { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function contextFor(t, width, height) {
  const device = width < 768 ? devices['iPhone 14'] : width < 1024 ? devices['iPad (gen 7)'] : {};
  const context = await browser.newContext({ ...device, viewport: { width, height } });
  t.after(() => context.close());
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/videos/')) return route.continue();
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      let body = { items: [], data: [], success: true };
      if (url.pathname === '/users/me') body = { id: 7, username: 'Demo Learner', email: 'learner@example.invalid', email_verified: true, membership_type: 'free', level: 'beginner' };
      else if (url.pathname === '/auth/profile') body = { user: { id: 7, level: 'beginner', email_verified: true } };
      else if (url.pathname === '/video-resources/1') body = { video };
      else if (url.pathname === '/video-resources') body = { items: [video] };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    // Development pages otherwise default to a separate API server on port 4000.
    window.LINGLISH_API_BASE = location.origin;
    const payload = btoa(JSON.stringify({ userId: 7, exp: 4102444800 }));
    const token = 'eyJhbGciOiJIUzI1NiJ9.' + payload + '.fixture';
    localStorage.setItem('authToken', token);
    localStorage.setItem('linglish_token', token);
    localStorage.setItem('linglish_onboarding_done', '1');
    localStorage.setItem('userEmail', 'learner@example.invalid');
  });
  return context;
}

for (const [width, height] of [[360, 640], [375, 667], [393, 852], [820, 1180], [1180, 820]]) {
  for (const [name, target] of [
    ['home', 'index-desktop.html'],
    ['reader', 'video-reader-desktop.html?videoId=1'],
    ['practice', 'practice-session-desktop.html?videoId=1&mode=shadowing'],
    ['practice-mobile', 'practice-session.html?videoId=1&mode=shadowing'],
    ['speaking', 'daily-speaking.html'],
  ]) {
    test(`${name} at ${width}×${height}: content fits and primary controls remain reachable`, { timeout: 30000 }, async (t) => {
      const context = await contextFor(t, width, height);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      const warnings = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') warnings.push(message.text()); });
      await page.goto(origin + '/' + target, { waitUntil: 'load' });
      if (name === 'home') await page.waitForFunction(() => document.querySelector('#user-display-name')?.textContent.includes('Demo Learner'));
      else if (name === 'reader') {
        assert.equal(await page.evaluate(() => typeof window.LinglishSentenceSegments?.toDisplayedSentences), 'function');
        assert.equal(await page.evaluate(() => typeof window.LinglishFirstLessonProgress?.stableSegmentId), 'function');
        if (width >= 1024) {
          assert.equal(await page.evaluate(() => typeof window.LinglishSentenceAnalysis?.analyze), 'function');
        }
        await page.locator(width <= 1023 ? '.mobile-transcript-item' : '#transcript-list .seg').first().waitFor({ state: 'attached' });
        await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).some(v => v.duration >= 12), null, { timeout: 5000 }).catch(async () => {
          const actual = await page.locator('video').evaluateAll(videos => videos.map(v => ({ src: v.currentSrc, duration: v.duration, error: v.error?.message })));
          assert.fail('fixture video failed to load: ' + JSON.stringify({ actual, errors, warnings }));
        });
      }
      await page.waitForTimeout(200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, `page overflows by ${overflow}px at ${page.url()}`);
      if (name === 'home' && width <= 1023) {
        assert.equal(await page.locator('.lx-home-bottom-nav').isVisible(), true);
        assert.equal(await page.locator('.lx-home-tile').count(), 8);
        await page.getByRole('button', { name: '我的', exact: true }).click();
        assert.equal(await page.locator('.lx-more-sheet').isVisible(), true);
        await page.keyboard.press('Escape');
      }
      if (name === 'reader' && width <= 1023) {
        const next = page.locator('#mobile-subtitle-next');
        const rect = await next.boundingBox();
        assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width + 1, 'next caption control must fit');
        assert.ok(rect.height >= 44, 'caption controls need a 44px touch target');
        await next.click();
      }
      if (name === 'speaking' && width <= 1023) {
        await page.locator('.lx-compact-chip').click();
        await page.getByRole('button', { name: '先说再看', exact: true }).click();
        assert.equal(await page.locator('#method-select').inputValue(), 'speak');
      }
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(output, `${name}-${width}.png`) });
      assert.deepEqual(errors, [], 'no uncaught errors in the real page');
    });
  }
}

for (const [width, height] of [[393, 852], [820, 1180]]) {
  test(`compact textbook picker switches actual courses and restores failed choices at ${width}px`, { timeout: 15000 }, async (t) => {
    const context = await contextFor(t, width, height);
    await context.route('**/data/medical-vocab.js*', route => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(2500);
    await page.goto(origin + '/daily-speaking.html?pack=core');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('864'));
    const chip = page.locator('.lx-compact-chip');
    assert.match(await chip.textContent(), /基础表达/);
    await chip.click();
    for (const label of ['日常用语', '一日口语', '旅游口语', '儿童口语', '基础表达', '医学词汇']) {
      assert.equal(await page.getByRole('button', { name: label, exact: true }).isVisible(), true);
    }
    assert.equal(await page.getByRole('button', { name: '基础表达', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: '旅游口语', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已打开「旅游口语」'));
    assert.equal(await page.locator('#pack-select').inputValue(), 'travel');
    assert.match(await chip.textContent(), /旅游口语/);
    await chip.click();
    await page.getByRole('button', { name: '医学词汇', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('医学词汇没有加载成功'));
    assert.equal(await page.locator('#pack-select').inputValue(), 'travel');
    assert.match(await chip.textContent(), /旅游口语/);
    await chip.click();
    await page.getByRole('button', { name: '儿童口语', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已打开「儿童口语」'));
    assert.equal(await page.locator('#scene-select option').count(), 4);
    assert.match(await chip.textContent(), /儿童口语/);
  });
}

test('continue from the real phone homepage restores the saved video position', { timeout: 15000 }, async (t) => {
  const context = await contextFor(t, 393, 852);
  await context.addInitScript(() => {
    localStorage.setItem('linglish.study.recent.v1', JSON.stringify([{ id: '1', title: 'My saved lesson', seconds: 6, percent: 50, updatedAt: Date.now() }]));
  });
  const page = await context.newPage();
  await page.goto(origin + '/index-desktop.html');
  await page.locator('.lx-home-continue').click();
  await page.waitForURL('**/video-reader.html?*');
  assert.equal(new URL(page.url()).searchParams.get('startSec'), '6', 'continue must carry the saved position into the mobile route');
  await page.waitForFunction(() => {
    const video = document.getElementById('video-player');
    return video && video.currentTime >= 5.5;
  }, null, { timeout: 4000 }).catch(async () => {
    const actual = await page.evaluate(() => ({ time: videoPlayer.currentTime, duration: videoPlayer.duration, readyState: videoPlayer.readyState, pending: pendingResumeSeek }));
    assert.fail('saved position was not restored: ' + JSON.stringify(actual));
  });
  assert.equal(new URL(page.url()).searchParams.get('videoId'), '1');
});

test('real homepage logout restores login and preserves public cache entries', { timeout: 15000 }, async (t) => {
  const context = await contextFor(t, 393, 852);
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept());
  await page.goto(origin + '/index-desktop.html');
  await page.evaluate(() => caches.open('public-fixture'));
  await page.getByRole('button', { name: '我的', exact: true }).click();
  const access = await page.evaluate(() => AuthManager.getToken());
  const [revocation] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === '/auth/logout' && req.method() === 'POST'),
    page.waitForRequest(req => new URL(req.url()).pathname === '/auth/media-session' && req.method() === 'DELETE'),
    page.getByRole('button', { name: '退出登录', exact: true }).click(),
  ]);
  assert.equal(revocation.headers().authorization, 'Bearer ' + access);
  await page.locator('#guest-actions').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#guest-actions').getByRole('button', { name: '登录', exact: true }).isVisible(), true);
  assert.equal(await page.locator('.lx-home-bottom-nav').isVisible(), false);
  assert.equal(await page.evaluate(() => caches.has('public-fixture')), true);
});

test('first-run phone setup fits in a dismissible bottom sheet', { timeout: 15000 }, async (t) => {
  const context = await contextFor(t, 375, 667);
  await context.addInitScript(() => localStorage.removeItem('linglish_onboarding_done'));
  const page = await context.newPage();
  await page.goto(origin + '/index-desktop.html');
  await page.locator('#onboardingModal').waitFor({ state: 'visible' });
  const rect = await page.locator('#onboardingModal .onboarding-panel').boundingBox();
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 668);
  assert.ok(Math.abs(rect.y + rect.height - 667) <= 1, 'setup should sit at the bottom');
  await page.evaluate(() => closeOnboarding());
  assert.equal(await page.locator('#onboardingModal').isVisible(), false);
});

test('the first speaking lesson plays its own audio without a browser voice', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, serviceWorkers: 'block' });
  t.after(() => context.close());
  await context.addInitScript(() => {
    window.API_BASE = location.origin;
    window.SpeechSynthesisUtterance = undefined;
  });
  // A valid PCM clip exercises the browser's real media start and stop behavior.
  const clip = Buffer.alloc(44 + 16000 * 4);
  clip.write('RIFF');
  clip.writeUInt32LE(clip.length - 8, 4);
  clip.write('WAVEfmt ', 8);
  clip.writeUInt32LE(16, 16);
  clip.writeUInt16LE(1, 20);
  clip.writeUInt16LE(1, 22);
  clip.writeUInt32LE(8000, 24);
  clip.writeUInt32LE(16000, 28);
  clip.writeUInt16LE(2, 32);
  clip.writeUInt16LE(16, 34);
  clip.write('data', 36);
  clip.writeUInt32LE(clip.length - 44, 40);
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/tts/word') {
      if (url.searchParams.get('text') === 'I was responsible for the meeting.') {
        return route.fulfill({ contentType: 'audio/wav', body: clip });
      }
      return route.fulfill({ status: 503 });
    }
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|json|html)$/.test(url.pathname)) {
      return route.fulfill({ json: { items: [] } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  await page.goto(origin + '/today.html?starter=1');
  const listen = page.locator('#starter-listen');
  const sentence = await page.locator('#starter-line').innerText();
  const playback = Promise.all([
    page.waitForRequest(request => new URL(request.url()).pathname === '/tts/word'),
    page.waitForRequest(request => request.method() === 'POST' &&
      request.postDataJSON()?.event_name === 'starter_audio_result'),
  ]);
  playback.catch(() => {});
  await listen.click();
  const [stream, result] = await playback;
  assert.equal(new URL(stream.url()).searchParams.get('text'), sentence);
  assert.equal(result.postDataJSON().properties.outcome, 'started');
  assert.equal(result.postDataJSON().properties.voice_source, 'ava');
  assert.equal(result.postDataJSON().properties.sentence_number, 1);
  assert.equal(await listen.innerText(), '停止试听');
  await page.locator('#starter-self').click();
  await page.locator('#starter-again').click();
  assert.match(await page.locator('#starter-count').innerText(), /2 \/ 3/);
  assert.equal(await listen.innerText(), '试听这句');

  const failure = page.waitForRequest(request => request.method() === 'POST' &&
    request.postDataJSON()?.event_name === 'starter_audio_result');
  await listen.click();
  assert.equal((await failure).postDataJSON().properties.outcome, 'unavailable');
  assert.match(await page.locator('#starter-note').innerText(), /可以重试/);
  assert.equal(await listen.innerText(), '试听这句');
  await page.locator('#starter-self').click();
  await page.locator('#starter-again').click();
  assert.match(await page.locator('#starter-count').innerText(), /3 \/ 3/);
  const course = page.getByRole('link', { name: '练基础表达' });
  assert.equal(await course.isVisible(), false);
  await page.locator('#starter-self').click();
  await course.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#starter-account').isVisible(), true);
  const accountCookie = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
    sub: 9, sid: 'later-starter-account', exp: 4102444800,
  })).toString('base64url') + '.fixture';
  await context.addCookies([{ name: 'authToken', value: accountCookie, url: origin, httpOnly: true }]);
  const launched = page.waitForRequest(request => request.method() === 'POST' &&
    request.postDataJSON()?.properties?.name === 'starter_next_course');
  const ready = page.waitForRequest(request => request.method() === 'POST' &&
    request.postDataJSON()?.event_name === 'starter_next_course_result');
  const navigation = page.waitForRequest(request => request.isNavigationRequest() &&
    new URL(request.url()).pathname === '/daily-speaking.html');
  const courseEvents = Promise.all([launched, ready, navigation]);
  courseEvents.catch(() => {});
  await course.click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('864'));
  assert.equal(await page.locator('#pack-select').inputValue(), 'core');
  const [clickRequest, resultRequest, journey] = await courseEvents;
  assert.match(await journey.headerValue('cookie') || '', /authToken=/);
  assert.equal(await clickRequest.headerValue('cookie'), null);
  assert.equal(await resultRequest.headerValue('cookie'), null);
  const click = clickRequest.postDataJSON();
  const resultEvent = resultRequest.postDataJSON();
  const courseUrl = new URL(journey.url());
  assert.equal(courseUrl.searchParams.get('pack'), 'core');
  assert.equal(courseUrl.searchParams.get('from'), 'starter_next');
  assert.equal(resultEvent.properties.outcome, 'ready');
  assert.ok(click.visitor_id);
  assert.equal(resultEvent.visitor_id, click.visitor_id);
});

for (const guide of ['shadowing', 'interview', 'workplace']) {
  test(`a new visitor can start the first lesson from the ${guide} guide`, { timeout: 15000 }, async t => {
    const context = await browser.newContext({
      viewport: { width: guide === 'shadowing' ? 1280 : 360, height: 800 },
      serviceWorkers: 'block',
    });
    t.after(() => context.close());
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) return route.abort();
      if (request.method() !== 'GET') return route.fulfill({ json: { ok: true } });
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/' + guide + '.html');
    const destination = `/today.html?from=guide_${guide}&starter=1`;
    const entryLinks = page.locator('.nav-cta, .hero .btn-primary, .cta-section .btn-primary');
    assert.deepEqual(await entryLinks.evaluateAll(links => links.map(link => link.getAttribute('href'))),
      [destination, destination, destination]);
    const visible = page.waitForRequest(request => request.method() === 'POST' &&
      request.postDataJSON()?.event_name === 'starter_practice_view');
    visible.catch(() => {});
    await page.locator('.hero .btn-primary').click();
    await page.waitForURL(url => url.pathname === '/today.html' && url.searchParams.get('starter') === '1');
    const event = (await visible).postDataJSON();
    assert.equal(event.properties.url, destination);
    assert.equal(event.properties.mode, 'guest');
    assert.ok(event.visitor_id);
    await page.locator('#starter-line').waitFor();
    assert.ok(await page.locator('#starter-translation').textContent());
  });
}

for (const [width, height] of [[360, 640], [1280, 800]]) {
  test(`anonymous starter through existing-account recovery at ${width}px`, { timeout: 30000 }, async (t) => {
    const mobile = width < 768;
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    t.after(() => context.close());
    await context.addInitScript((simulateDenial) => {
      window.API_BASE = location.origin;
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      window.speechSynthesis.speak = utterance => {
        window.fixtureSpoken = utterance.text;
        window.fixtureSpeechActive = true;
        utterance.onstart?.();
      };
      window.speechSynthesis.cancel = () => { window.fixtureSpeechActive = false; };
      window.SpeechRecognition = undefined;
      window.webkitSpeechRecognition = simulateDenial ? class {
        start() {
          window.fixtureSpeechDuringRecognition = window.fixtureSpeechActive;
          if (window.fixtureRecognitionStarted) return;
          window.fixtureRecognitionStarted = true;
          this.onerror({ error: 'not-allowed' });
          this.onend();
        }
        abort() {
          window.fixtureRecognitionAborted = true;
          this.onend();
        }
      } : undefined;
    }, !mobile);
    const events = [];
    let registers = 0;
    let releaseRequest;
    const hold = new Promise(resolve => { releaseRequest = resolve; });
    let releaseProfile;
    const pendingProfile = new Promise(resolve => { releaseProfile = resolve; });
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/tts/word') return route.fulfill({ status: 503 });
      if (url.pathname === '/auth/login') {
        const payload = Buffer.from(JSON.stringify({ userId: 7, exp: 4102444800 })).toString('base64url');
        return route.fulfill({ json: { access_token: 'eyJhbGciOiJIUzI1NiJ9.' + payload + '.fixture', user: { id: 7 } } });
      }
      if (url.pathname === '/users/me') {
        if (new URL(request.frame().url()).pathname === '/today.html') await pendingProfile;
        return route.fulfill({ json: { id: 7, level: 'beginner' } });
      }
      if (url.pathname === '/auth/register') {
        registers++;
        await hold;
        return route.fulfill({ status: 409, json: { message: 'EMAIL_ALREADY_EXISTS' } });
      }
      if (['/track/event', '/track/page-visit', '/events'].includes(url.pathname)) {
        events.push(request.postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|json|html)$/.test(url.pathname)) {
        return route.fulfill({ json: { items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/router.html?utm_campaign=fixture_campaign');
    await page.waitForURL('**/landing.html?utm_campaign=fixture_campaign');
    const visitorId = await page.evaluate(() => window.LinglishVisitor.getId());
    assert.match(visitorId, /^llv_[a-zA-Z0-9_-]{12,64}$/);
    const primary = page.locator('#btn-start');
    const rect = await primary.boundingBox();
    assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= height);
    assert.match(await primary.getAttribute('href') || '', /today\.html.*starter=1/);
    const preview = await page.locator('#hero-starter-line').innerText();
    assert.equal(preview, 'I was responsible for the meeting.');
    await page.screenshot({ path: path.join(output, `starter-home-${width}.png`) });
    await primary.click();
    await page.waitForURL('**/today.html?*starter=1');
    await page.locator('#starter-line').waitFor();
    assert.equal(await page.locator('#starter-line').innerText(), preview);
    assert.equal(await page.locator('#hero-title').isVisible(), false);
    assert.equal(await page.locator('.hero-panel').isVisible(), false);
    const listen = page.locator('#starter-listen');
    const listenBox = await listen.boundingBox();
    assert.ok(listenBox && listenBox.y >= 0 && listenBox.y + listenBox.height <= height);
    await page.screenshot({ path: path.join(output, `starter-lesson-${width}.png`) });
    await listen.click();
    const systemVoice = page.getByRole('button', { name: '用系统朗读' });
    await systemVoice.waitFor();
    assert.equal(await page.evaluate(() => window.fixtureSpeechActive), undefined);
    await systemVoice.click();
    await page.waitForFunction(() => window.fixtureSpeechActive === true);
    assert.equal(await page.evaluate(() => window.fixtureSpoken), preview);
    const self = page.locator('#starter-self');
    assert.equal(await self.isVisible(), true);
    for (let n = 1; n <= 3; n++) {
      assert.match(await page.locator('#starter-count').innerText(), new RegExp(n + ' / 3'));
      assert.ok((await page.locator('#starter-translation').innerText()).length);
      if (!mobile && n <= 2) {
        await page.locator('#starter-record').click();
        if (n === 1) {
          assert.match(await page.locator('#starter-note').innerText(), /麦克风/);
          assert.equal(await page.evaluate(() => window.fixtureSpeechDuringRecognition), false);
        }
        else assert.equal(await self.isEnabled(), true);
      }
      if (n === 3) {
        await self.press('Enter');
        assert.equal(await page.locator('#starter-next-course').evaluate(el => el === document.activeElement), true);
      } else {
        await self.click();
      }
      if (!mobile && n === 2) assert.equal(await page.evaluate(() => window.fixtureRecognitionAborted), true);
      if (n < 3) await page.locator('#starter-again').click();
    }
    assert.match(await page.locator('#starter-note').innerText(), /三句练完/);
    assert.equal(await page.locator('#starter-again').innerText(), '再练两句');
    assert.equal(await page.locator('#starter-next-course').isVisible(), true);
    await page.screenshot({ path: path.join(output, `starter-next-course-${width}.png`) });
    await page.locator('#starter-account').click();
    await page.waitForURL(mobile ? '**/mobile-auth.html?*' : '**/desktop-auth.html?*');
    const destination = new URL(page.url()).searchParams.get('next');
    assert.match(destination, /today\.html\?from=starter_continue&starter=1/);
    // Switch from an initial login URL, as on the ordinary homepage login path.
    const auth = new URL(page.url());
    auth.searchParams.delete('mode');
    await page.goto(auth.href);
    await page.locator(mobile ? '#register-tab' : '#tab-register').click();
    assert.equal(await page.locator('#login-account').isVisible(), false);
    await page.locator('#register-account').fill('existing@example.invalid');
    await page.locator('#register-username').fill('Learner');
    await page.locator('#register-password').fill('fixture-password');
    await page.locator(mobile ? '#register-confirm-password' : '#register-confirm').fill('fixture-password');
    await page.locator('#agree-terms').check();
    const submitted = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/register');
    await page.locator('#register-submit').click();
    await submitted;
    assert.equal(await page.locator('#register-submit').isDisabled(), true);
    await page.locator(mobile ? '#register-form' : '#form-register').evaluate(form => form.requestSubmit());
    releaseRequest();
    await page.locator('#login-account').waitFor({ state: 'visible' });
    assert.equal(registers, 1);
    assert.equal(await page.locator('#login-account').inputValue(), 'existing@example.invalid');
    assert.equal(await page.locator('#login-password').inputValue(), '');
    assert.equal(await page.locator('#login-password').evaluate(el => el === document.activeElement), true);
    assert.match(await page.locator('#login-note').innerText(), /已注册/);
    assert.equal(new URL(page.url()).searchParams.get('next'), destination);
    assert.deepEqual(events.filter(e => e.event_name === 'starter_sentence_practised').map(e => e.properties.sentence_number), [1, 2, 3]);
    assert.ok(events.some(e => e.event_name === 'auth_submit_error' && e.properties.auth_mode === 'register'));
    assert.equal(events.filter(e => e.event_name === 'starter_practice_view').length, 1);
    const funnel = {
      router_redirect: events.find(e => e.event_name === 'router_redirect'),
      landing_visit: events.find(e => e.page === 'landing' && !e.event_name),
      first_lesson_entry_click: events.find(e => e.event_name === 'first_lesson_entry_click'),
      starter_practice_view: events.find(e => e.event_name === 'starter_practice_view'),
      auth_page_view: events.find(e => e.event_name === 'auth_page_view'),
    };
    for (const [step, event] of Object.entries(funnel)) {
      assert.equal(event?.visitor_id, visitorId, step);
      assert.equal(event?.properties.visitor_id, visitorId, step);
    }
    assert.equal(funnel.first_lesson_entry_click.properties.campaign, 'fixture_campaign');
    const audioRequests = events.filter(e => e.event_name === 'starter_audio_request');
    assert.deepEqual(audioRequests.map(({ properties }) => [properties.outcome, properties.voice_source]), [
      ['requested', 'ava'],
      ['requested', 'system'],
    ]);
    const audioResults = events.filter(e => e.event_name === 'starter_audio_result');
    assert.deepEqual(audioResults.map(({ properties }) => [properties.outcome, properties.voice_source]), [
      ['unavailable', 'ava'],
      ['started', 'system'],
    ]);
    assert.equal(events.filter(e => e.event_name === 'starter_speech_attempt').length, mobile ? 0 : 2);
    assert.equal(events.filter(e => e.event_name === 'starter_speech_error').length, mobile ? 0 : 1);
    assert.equal(events.find(e => e.event_name === 'starter_speech_error')?.properties.reason, mobile ? undefined : 'permission');
    await page.locator('#login-password').fill('fixture-password');
    const loadingProfile = page.waitForRequest(request => new URL(request.url()).pathname === '/users/me' &&
      new URL(request.frame().url()).pathname === '/today.html');
    const returningStarterEvent = page.waitForRequest(request => new URL(request.url()).pathname === '/events' &&
      request.postDataJSON()?.event_name === 'starter_practice_view');
    await page.locator('#login-submit').click();
    try {
      await page.waitForURL('**/today.html?from=starter_continue&starter=1');
      await loadingProfile;
      const view = (await returningStarterEvent).postDataJSON();
      assert.equal(view.visitor_id, visitorId);
      assert.equal(view.properties.visitor_id, visitorId);
      assert.equal(view.properties.sentence_number, 4);
      assert.equal(view.properties.mode, 'account_pending');
      assert.equal(view.properties.tier, null);
      await page.waitForFunction(() => document.querySelector('#starter-count')?.textContent.includes('加练'));
      assert.equal(await page.locator('#starter-count').innerText(), '加练 · 第 1 / 2 句');
      assert.match(await page.locator('#starter-line').innerText(), /I will send the notes today/);
      assert.equal(await page.locator('#starter-account').isVisible(), false);
    } finally {
      releaseProfile();
    }
    await page.getByRole('link', { name: '免费 会员', exact: true }).waitFor();
    assert.equal(await page.locator('#starter-account').isVisible(), false);
    const nextCourse = page.locator('#starter-next-course');
    assert.equal(await nextCourse.isVisible(), true);
    await page.locator('#starter-self').click();
    await page.locator('#starter-again').click();
    await page.locator('#starter-self').click();
    assert.equal(await page.locator('#starter-again').isVisible(), false);
    assert.equal(await nextCourse.isVisible(), true);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#starter-count')?.textContent === '今日练习完成');
    assert.equal(await nextCourse.isVisible(), true);
    await page.route('**/data/core-850.js*', route => route.abort());
    const failed = page.waitForRequest(request => request.method() === 'POST' &&
      request.postDataJSON()?.event_name === 'starter_next_course_result');
    failed.catch(() => {});
    await nextCourse.click();
    assert.equal((await failed).postDataJSON().properties.outcome, 'unavailable');
    assert.match(await page.locator('#status').textContent(), /基础表达没有加载成功/);
  });
}

test('desktop password login stays on the form when the browser supersedes its installation', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  await context.addInitScript(() => {
    let manager;
    Object.defineProperty(window, 'AuthManager', {
      get: () => manager,
      set(value) {
        manager = value;
        manager.saveLogin = async () => false;
      },
    });
  });
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 7, exp: 4102444800 })).toString('base64url') + '.fixture';
  const events = [];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/auth/login') return route.fulfill({ json: { access_token: token, refresh_token: 'fixture-refresh' } });
    if (['/events', '/track/event'].includes(url.pathname)) {
      events.push(request.postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + '/desktop-auth.html?next=%2Fpricing.html');
  await page.locator('#login-account').fill('fixture@example.invalid');
  await page.locator('#login-password').fill('fixture-password');
  await page.locator('#login-submit').click();
  await page.locator('#login-error').waitFor({ state: 'visible', timeout: 2000 });
  assert.match(await page.locator('#login-error').innerText(), /登录会话/);
  assert.equal(await page.locator('#login-submit').isEnabled(), true);
  assert.equal(new URL(page.url()).pathname, '/desktop-auth.html');
  assert.equal(events.some(event => event.event_name === 'login_success'), false);
});

test('a rejected OAuth install keeps completed onboarding on the retry screen', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  await context.addInitScript(() => {
    localStorage.setItem('linglish_onboarding_done', '1');
    let manager;
    Object.defineProperty(window, 'AuthManager', {
      get: () => manager,
      set(value) {
        manager = value;
        manager.saveLogin = async () => false;
      },
    });
  });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/auth/oauth/session') {
      return route.fulfill({ json: { access_token: 'fixture.access.token', refresh_token: 'fixture-refresh' } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + '/welcome.html?oauth=cookie_v1');
  await page.waitForLoadState('networkidle');
  assert.equal(new URL(page.url()).pathname, '/welcome.html');
  await page.getByRole('button', { name: '重试 Google 登录' }).waitFor({ timeout: 2500 });
  assert.equal(await page.evaluate(() => LinglishOAuthBootstrap.ready.then(result => result.error)), 'OAUTH_SESSION_FAILED');
});

for (const diagnostic of ['quick-fix.html', 'test-auth.html']) {
  test(`${diagnostic} installs the complete diagnostic sign-in through AuthManager`, { timeout: 15000 }, async (t) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 7, exp: 4102444800 })).toString('base64url') + '.fixture';
    const refresh = 'fixture-diagnostic-refresh';
    const requests = [];
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/login') {
        requests.push(request.headers());
        return route.fulfill({ json: { access_token: token, refresh_token: refresh } });
      }
      return route.continue();
    });

    const page = await context.newPage();
    await page.goto(origin + '/' + diagnostic);
    if (diagnostic === 'quick-fix.html') {
      await page.locator('#email').fill('fixture@example.invalid');
      await page.locator('#password').fill('fixture-password');
      await page.locator('button[type=submit]').click();
      await page.locator('#result.success').waitFor();
    } else {
      const replies = ['fixture@example.invalid', 'fixture-password'];
      page.on('dialog', dialog => {
        void dialog.accept(dialog.type() === 'prompt' ? replies.shift() : undefined);
      });
      await page.getByRole('button', { name: /Test Login/ }).click();
      await page.waitForFunction(() => document.querySelector('#test-results')?.textContent.includes('Token Status: FOUND'));
    }

    assert.equal(requests.length, 1);
    assert.match(requests[0]['x-linglish-device'], /^[a-z0-9]{32}$/);
    const session = await page.evaluate(() => [
      window.AuthManager.getToken(),
      localStorage.getItem('authToken'),
      localStorage.getItem('linglish_refresh_token'),
    ]);
    assert.deepEqual(session, [token, token, refresh]);
  });
}

test('router follows managed cookie access and discards expired access without refresh', { timeout: 15000 }, async (t) => {
  for (const [expires, expected] of [[4102444800, '/today.html'], [1, '/landing.html']]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 7, sid: 'router-fixture', exp: expires })).toString('base64url') + '.fixture';
    if (expires === 1) await context.addInitScript(value => localStorage.setItem('linglish_token', value), token);
    else await context.addCookies([{ name: 'authToken', value: token, url: origin }]);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (['/today.html', '/landing.html'].includes(url.pathname)) {
        return route.fulfill({ contentType: 'text/html', body: '<title>Router destination</title>' });
      }
      if (route.request().method() !== 'GET') return route.fulfill({ json: { ok: true } });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + '/router.html?utm_campaign=managed_entry_fixture');
    await page.waitForURL(url => url.pathname !== '/router.html', { timeout: 2500 });
    assert.equal(new URL(page.url()).pathname, expected);
    const params = new URL(page.url()).searchParams;
    if (expires === 1) assert.equal(params.get('utm_campaign'), 'managed_entry_fixture');
    else assert.equal(params.get('from'), 'router');
  }
});

for (const transition of ['replacement', 'sign-out']) {
  test('onboarding does not publish a held profile save after account ' + transition, { timeout: 15000 }, async (t) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    const credential = sub => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
      sub, sid: 'onboarding-fixture-' + sub, exp: 4102444800,
    })).toString('base64url') + '.fixture';
    const original = credential(7);
    const replacement = credential(9);
    await context.addInitScript(token => sessionStorage.setItem('authToken', token), original);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    t.after(release);
    let releaseRetry;
    const heldRetry = new Promise(resolve => { releaseRetry = resolve; });
    t.after(releaseRetry);
    const events = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/profile' && request.method() === 'PUT') {
        await (request.headers().authorization === 'Bearer ' + original ? held : heldRetry);
      }
      if (url.pathname === '/index-desktop.html') {
        return route.fulfill({ contentType: 'text/html', body: '<title>Training destination</title>' });
      }
      if (['/events', '/track/event'].includes(url.pathname)) events.push(request.postDataJSON());
      if (request.method() !== 'GET') return route.fulfill({ json: { ok: true } });
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    await page.goto(origin + '/welcome.html');
    const request = page.waitForRequest(req => new URL(req.url()).pathname === '/auth/profile');
    const saving = page.evaluate(() => {
      selectedGoal = 'daily';
      selectedMinutes = 15;
      selectedLevel = 'beginner';
      return persistOnboardingProfile();
    });
    assert.equal((await request).headers().authorization, 'Bearer ' + original);
    if (transition === 'replacement') {
      assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, false), replacement), true);
    } else {
      await page.evaluate(() => AuthManager.clearToken({ skipRevoke: true, skipMediaSession: true }));
    }
    release();
    assert.equal(await saving, null);
    assert.match(await page.locator('#save-plan-desc').textContent(), /登录状态已变化/);
    assert.equal(await page.evaluate(() => localStorage.getItem('linglish_onboarding_done')), null);
    assert.equal(events.some(event => event.event_name === 'onboarding_completed'), false);
    assert.equal(await page.evaluate(() => AuthManager.getToken()), transition === 'replacement' ? replacement : null);
    assert.equal(await page.evaluate(() => localStorage.getItem('linglish_onboarding_plan')), null);
    if (transition === 'sign-out') return;

    await page.evaluate(() => goToStep(steps.length - 1));
    const [retry] = await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === '/auth/profile'),
      page.locator('#savePlanBtn').click(),
    ]);
    assert.equal(retry.headers().authorization, 'Bearer ' + replacement);
    assert.deepEqual(retry.postDataJSON(), { level: 'beginner', daily_goal: 15, interests: ['daily'] });
    await page.evaluate(() => {
      selectedGoal = 'travel';
      selectedMinutes = '25';
    });
    const completion = page.waitForRequest(req => req.method() === 'POST' &&
      req.postDataJSON()?.event_name === 'onboarding_completed');
    releaseRetry();
    const completed = await completion;
    assert.equal(completed.headers().authorization, 'Bearer ' + replacement);
    assert.equal(completed.postDataJSON().properties.goal, 'daily');
    assert.equal(completed.postDataJSON().properties.daily_goal, 15);
    assert.equal(completed.postDataJSON().properties.profile_synced, true);
    await page.waitForURL(url => url.pathname === '/index-desktop.html');
    assert.equal(new URL(page.url()).searchParams.get('from'), 'onboarding_save_plan');
    assert.equal(await page.evaluate(() => localStorage.getItem('linglish_onboarding_goal')), 'daily');
  });
}

for (const destination of ['/today.html', '/mobile-today.html']) {
  test('pending survey sync belongs to its original account through ' + destination, { timeout: 20000 }, async (t) => {
    const mobile = destination === '/mobile-today.html';
    const context = await browser.newContext({ viewport: { width: mobile ? 393 : 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    await context.addInitScript(() => { window.API_BASE = location.origin; });
    const credential = (sub, sid) => 'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub, sid, exp: 4102444800 })).toString('base64url') + '.fixture';
    const first = credential(7, 'survey-first');
    const other = credential(9, 'survey-other');
    const returned = credential(7, 'survey-return');
    const writes = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/profile' && request.method() === 'PUT') {
        const auth = request.headers().authorization;
        writes.push({ auth, payload: request.postDataJSON() });
        return route.fulfill({ status: auth === 'Bearer ' + first ? 503 : 200, json: { ok: true } });
      }
      if (url.pathname === '/users/me') {
        return route.fulfill({ json: { id: request.headers().authorization === 'Bearer ' + other ? 9 : 7, level: 'beginner' } });
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { success: true, items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/welcome.html');
    const initial = await page.evaluate(async token => {
      await AuthManager.saveLogin({ access_token: token }, true);
      selectedGoal = '职场沟通';
      selectedMinutes = '25';
      selectedLevel = 'advanced';
      return persistOnboardingProfile();
    }, first);
    assert.equal(initial.profileSynced, false);

    async function openTrainingAs(token) {
      assert.equal(await page.evaluate(access => AuthManager.saveLogin({ access_token: access }, true), token), true);
      await Promise.all([
        page.waitForRequest(req => new URL(req.url()).pathname === '/users/me' &&
          req.headers().authorization === 'Bearer ' + token),
        page.goto(origin + destination),
      ]);
    }

    await openTrainingAs(other);
    assert.equal(writes.length, 1, 'a different learner must never send the saved survey');
    await openTrainingAs(returned);
    assert.deepEqual(writes[1], {
      auth: 'Bearer ' + returned,
      payload: { level: 'advanced', daily_goal: 25, interests: ['职场沟通'] },
    });
    await openTrainingAs(returned);
    assert.equal(writes.length, 2, 'a completed survey is not sent again');
  });
}

for (const layout of ['desktop', 'mobile']) {
  test(layout + ' registration preserves the temporary guest plan and consumes it once', { timeout: 18000 }, async (t) => {
    const mobile = layout === 'mobile';
    const context = await browser.newContext({ viewport: { width: mobile ? 393 : 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    await context.addInitScript(() => { window.API_BASE = location.origin; });
    const credential = (sub, email) => 'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub, email, sid: 'registration-' + sub, exp: 4102444800 })).toString('base64url') + '.fixture';
    const guest = credential(7, 'guest_preview@temp.linglish.local');
    const registered = credential(9, 'learner@example.invalid');
    const writes = [];
    const registrations = [];
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/profile' && request.method() === 'PUT') writes.push(request.headers().authorization);
      if (url.pathname === '/auth/register') {
        registrations.push(request.postDataJSON());
        return route.fulfill({ json: { access_token: registered, user: { id: 9 } } });
      }
      if (url.pathname === '/users/me') {
        return route.fulfill({ json: { id: 9, username: 'Learner', level: 'advanced' } });
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { success: true, items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/welcome.html');
    const guestSave = await page.evaluate(async token => {
      await AuthManager.saveLogin({ access_token: token }, false);
      selectedGoal = '日常交流';
      selectedMinutes = '25';
      selectedLevel = 'advanced';
      const result = await persistOnboardingProfile();
      await AuthManager.clearToken({ skipRevoke: true, skipMediaSession: true });
      return result;
    }, guest);
    assert.equal(guestSave.profileSynced, true);
    await page.goto(origin + '/' + layout + '-auth.html?mode=register&next=%2Ftoday.html');
    await page.locator('#register-account').fill('learner@example.invalid');
    await page.locator('#register-username').fill('Learner');
    await page.locator('#register-password').fill('fixture-password');
    await page.locator(mobile ? '#register-confirm-password' : '#register-confirm').fill('fixture-password');
    await page.locator('#agree-terms').check();
    await Promise.all([
      page.waitForRequest(request => new URL(request.url()).pathname === '/users/me' &&
        new URL(request.frame().url()).pathname === '/today.html'),
      page.locator('#register-submit').click(),
    ]);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].level, 'advanced');
    assert.equal(registrations[0].daily_goal, 25);
    assert.deepEqual(registrations[0].interests, ['日常交流']);
    assert.deepEqual(writes, ['Bearer ' + guest], 'the registration already synchronized the plan');
  });
}

for (const action of ['login', 'register']) {
  test('desktop modal finishes submitted ' + action + ' after the form mode changes', { timeout: 15000 }, async (t) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const access = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
      sub: 7, sid: 'desktop-modal', exp: 4102444800,
    })).toString('base64url') + '.fixture';
    await context.addInitScript(() => localStorage.setItem('linglish_onboarding_done', '1'));
    let releaseLogin;
    const login = new Promise(resolve => { releaseLogin = resolve; });
    t.after(releaseLogin);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/' + action) {
        await login;
        return route.fulfill({ json: { access_token: access, refresh_token: 'modal-issued-refresh', user: { id: 7 } } });
      }
      if (url.pathname === '/welcome.html') return route.fulfill({ contentType: 'text/html', body: '<title>Welcome fixture</title>' });
      if (url.pathname === '/users/me') {
        return route.fulfill({ json: { id: 7, username: 'Modal Learner', level: 'beginner', email_verified: true } });
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { ok: true, items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    await page.goto(origin + '/index-desktop.html');
    await page.evaluate(mode => {
      if (mode === 'login') window.showLogin({ userInitiated: true });
      else window.showRegister({ userInitiated: true });
    }, action);
    await page.locator('#email').fill('modal@example.invalid');
    await page.locator('#password').fill('fixture-password');
    const [submitted] = await Promise.all([
      page.waitForRequest(request => new URL(request.url()).pathname === '/auth/' + action),
      page.locator('#authForm button[type="submit"]').click(),
    ]);
    const credentials = { email: 'modal@example.invalid', password: 'fixture-password' };
    assert.deepEqual(submitted.postDataJSON(), action === 'login' ? credentials : { ...credentials, level: 'beginner' });
    await page.evaluate(() => window.switchMode());
    const event = page.waitForRequest(request => request.method() === 'POST' &&
      ['login_success', 'register_success'].includes(request.postDataJSON()?.event_name));
    releaseLogin();
    const completed = await event;
    assert.equal(completed.postDataJSON().event_name, action + '_success');
    assert.equal(completed.headers().authorization, 'Bearer ' + access);
    await page.locator('#user-display-name').getByText('Modal Learner').waitFor();
    assert.equal(await page.locator('#loginModal').isVisible(), false);
    assert.equal(await page.evaluate(() => AuthManager.getToken()), access);
    assert.equal(await page.evaluate(() => localStorage.getItem('userEmail')), 'modal@example.invalid');
    if (action === 'register') await page.waitForURL('**/welcome.html');
    else assert.equal(new URL(page.url()).pathname, '/index-desktop.html');
  });
}

for (const pagePath of ['/stats-desktop.html', '/index-desktop.html']) {
  test(pagePath + ' discards a held profile load when another account signs in', { timeout: 15000 }, async (t) => {
    const stats = pagePath === '/stats-desktop.html';
    const profileHeading = stats ? '#profile-name' : '#user-display-name';
    const followupPath = stats ? '/training/stats' : '/auth/profile';
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const credential = sub => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
      sub, sid: 'desktop-stats-' + sub, exp: 4102444800,
    })).toString('base64url') + '.fixture';
    const previous = credential(7);
    const current = credential(9);
    await context.addInitScript(() => localStorage.setItem('linglish_onboarding_done', '1'));
    await context.addCookies([{ name: 'authToken', value: previous, url: origin }]);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    t.after(release);
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/users/me') {
        if (request.headers().authorization === 'Bearer ' + previous) {
          await held;
          return route.fulfill({ json: { id: 7, username: 'Previous Learner' } });
        }
        return route.fulfill({ json: { id: 9, username: 'Current Learner' } });
      }
      if (url.pathname === '/training/stats') return route.fulfill({ json: { words_mastered: 17 } });
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { ok: true, items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const [first] = await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === '/users/me'),
      page.goto(origin + pagePath),
    ]);
    assert.equal(first.headers().authorization, 'Bearer ' + previous);
    assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, true), current), true);
    const extra = page.waitForRequest(req => new URL(req.url()).pathname === followupPath, { timeout: 1000 })
      .catch(error => { if (error.name === 'TimeoutError') return null; throw error; });
    release();
    assert.equal((await extra)?.headers().authorization ?? null, null);
    assert.doesNotMatch(await page.locator(profileHeading).textContent(), /Previous Learner/);
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === followupPath),
      page.reload(),
    ]);
    await page.locator(profileHeading).getByText('Current Learner').waitFor();
    if (stats) await page.locator('#stat-words').getByText('17 个').waitFor();
    else assert.equal(await page.locator('#level-switch').count(), 0);
  });
}

test('desktop home sends managed Bearer tracking and falls back if an anonymous beacon is rejected', { timeout: 15000 }, async (t) => {
  const context = await contextFor(t, 1280, 800);
  await context.addInitScript(() => {
    navigator.sendBeacon = () => false;
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  await page.goto(origin + '/index-desktop.html');
  const token = await page.evaluate(() => AuthManager.getToken());
  assert.ok(token);
  for (const mode of ['signed_in', 'guest']) {
    if (mode === 'guest') {
      await page.evaluate(() => AuthManager.clearToken({ skipRevoke: true, skipMediaSession: true }));
    }
    const [event] = await Promise.all([
      page.waitForRequest(request => request.method() === 'POST' &&
        request.postDataJSON()?.properties?.fixture_mode === mode),
      page.evaluate(value => trackEvent('click', { fixture_mode: value }), mode),
    ]);
    assert.equal(new URL(event.url()).pathname, mode === 'signed_in' ? '/events' : '/track/event');
    assert.equal(event.headers().authorization, mode === 'signed_in' ? 'Bearer ' + token : undefined);
    assert.equal(event.postDataJSON().properties.page, 'index-desktop');
  }
});

test('landing shows a cookie-backed account and waits for managed sign-out', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
    sub: 7, sid: 'landing-cookie-fixture', exp: 4102444800,
  })).toString('base64url') + '.fixture';
  await context.addCookies([
    { name: 'authToken', value: token, url: origin },
    { name: 'linglish_refresh_token', value: 'fixture-landing-refresh', url: origin },
  ]);
  const revocations = [];
  let mediaDeletes = 0;
  let releaseMedia;
  const clearingMedia = new Promise(resolve => { releaseMedia = resolve; });
  t.after(releaseMedia);
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/users/me') {
      assert.equal(request.headers().authorization, 'Bearer ' + token);
      return route.fulfill({ json: { username: 'Cookie Fixture', membership_type: 'vip' } });
    }
    if (url.pathname === '/auth/logout') revocations.push(request.postDataJSON());
    if (url.pathname === '/auth/media-session') {
      mediaDeletes += 1;
      await clearingMedia;
    }
    if (request.method() !== 'GET') return route.fulfill({ json: { ok: true } });
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + '/landing.html');
  await page.locator('#account-chip').waitFor({ timeout: 2500 });
  assert.equal(await page.locator('#account-name').innerText(), 'Cookie Fixture');
  assert.equal(await page.locator('#hero-starter').isVisible(), false);
  let reloads = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) reloads += 1; });
  page.on('dialog', dialog => void dialog.accept());
  const cleanup = page.waitForRequest(req => new URL(req.url()).pathname === '/auth/media-session');
  await page.locator('#account-logout').click();
  await cleanup;
  assert.equal(await page.locator('#account-logout').isDisabled(), true);
  assert.equal(reloads, 0);
  const reloaded = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
  releaseMedia();
  await reloaded;
  await page.locator('#btn-login').waitFor();
  assert.equal(revocations.length, 1);
  assert.equal(revocations[0].refresh_token, 'fixture-landing-refresh');
  assert.equal(mediaDeletes, 1);
  await page.locator('#hero-starter').waitFor({ state: 'visible' });
});

for (const [filename, width] of [['practice-session.html', 393], ['practice-session-desktop.html', 1280]]) {
  for (const scenario of ['unlisted', 'summary', 'transcript']) {
    test(`${filename} opens the requested video from the ${scenario} response`, { timeout: 12000 }, async (t) => {
      const context = await contextFor(t, width, 800);
      const chosen = { ...video, id: 37, title: 'The requested practice video' };
      let detailRequests = 0;
      let transcriptRequests = 0;
      await context.route(url => url.pathname === '/video-resources', route => {
        const items = scenario === 'unlisted'
          ? [video] : [{ ...chosen, title: 'Catalogue summary', transcript_segments: undefined }];
        return route.fulfill({ json: { items } });
      });
      await context.route('**/video-resources/37', route => {
        detailRequests++;
        return route.fulfill({ json: {
          video: { ...chosen, transcript_segments: scenario === 'transcript' ? [] : captions },
          isMainlandUser: false,
        } });
      });
      await context.route('**/video-resources/37/transcript', route => {
        transcriptRequests++;
        return route.fulfill({ json: { videoId: 37, segments: captions } });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3500);
      await page.goto(origin + '/' + filename + '?videoId=37&mode=shadowing');
      await page.waitForFunction(() =>
        state.videoId === 37 && state.videoData?.title === 'The requested practice video' &&
        state.currentSegments.some(segment => segment.text.includes('How have you been?')));
      assert.equal(detailRequests, 1);
      assert.equal(transcriptRequests, scenario === 'transcript' ? 1 : 0);
    });
  }

  test(`${filename} drops a pending YouTube mount after the originating account is replaced`, { timeout: 12000 }, async (t) => {
    const context = await contextFor(t, width, 800);
    await context.route(url => url.pathname === '/video-resources', route => route.fulfill({ json: {
      items: [{ ...video, video_path: 'https://www.youtube.com/watch?v=abcdefghijk' }],
    } }));
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    await page.goto(origin + '/' + filename + '?videoId=1&mode=shadowing&segMode=smart', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => youtubePlayerInitializing);
    const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
      sub: 9, sid: 'practice-youtube-replacement', exp: 4102444800,
    })).toString('base64url') + '.fixture';
    assert.equal(await page.evaluate(value => AuthManager.saveLogin({ access_token: value }, false), token), true);
    await page.evaluate(() => {
      window.YT = { Player: class {
        constructor() {
          window.testYouTubeMounted = true;
          youtubePlayerInitializing = false;
        }
      } };
      window.onYouTubeIframeAPIReady();
    });
    await page.waitForFunction(() => !youtubePlayerInitializing);
    assert.equal(await page.evaluate(() => Boolean(window.testYouTubeMounted)), false);
  });
}

for (const [width, query, target, requestPath] of [
  [393, 'videoId=1&mode=dialogue', 'practice-session.html', '/video-resources'],
  [820, 'videoId=1&mode=shadowing', 'practice-session.html', '/video-resources'],
  [1280, 'videoId=1&mode=shadowing', 'practice-session-desktop.html', '/video-resources'],
  [393, 'videoId=1&share_token=fixture-share', 'practice-session-desktop.html', '/api/practice-shares/fixture-share'],
]) {
  test(`legacy practice bookmark reaches ${target} at ${width}px with ${query}`, { timeout: 12000 }, async (t) => {
    const context = await contextFor(t, width, 800);
    const shared = requestPath.startsWith('/api/practice-shares/');
    if (shared) {
      await context.route('**' + requestPath, route => route.fulfill({ json: { video, recordings: [] } }));
    }
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    const [arrival, request] = await Promise.all([
      page.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).pathname === '/' + target),
      page.waitForRequest(request => new URL(request.url()).pathname === requestPath),
      page.waitForURL(url => url.pathname === '/' + target),
      page.goto(origin + '/practice-session-refactored.html?' + query + '#practice'),
    ]);
    assert.equal(new URL(request.frame().url()).pathname, '/' + target);
    assert.equal(new URL(arrival.url()).search, '?' + query);
    assert.equal(new URL(page.url()).hash, '#practice');
    if (shared) await page.locator('#share-play-all-btn').waitFor();
  });
}

for (const filename of ['practice-session.html', 'practice-session-desktop.html']) {
  test(filename + ' follows only the session that opened the practice page', { timeout: 15000 }, async (t) => {
    const compact = filename === 'practice-session.html';
    const context = await browser.newContext({ viewport: { width: compact ? 393 : 1280, height: 800 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const credential = (sub, revision) => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
      sub, sid: 'practice-owner-' + sub, revision, exp: 4102444800,
    })).toString('base64url') + '.fixture';
    const initial = credential(7, 1);
    const rotated = credential(7, 2);
    const replacement = credential(9, 1);
    await context.addCookies([{ name: 'authToken', value: initial, url: origin }]);
    let completeSpeakers;
    const heldSpeakers = new Promise(resolve => { completeSpeakers = resolve; });
    t.after(completeSpeakers);
    const speakerRequests = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/videos/')) return route.continue();
      if (url.pathname === '/video-resources/123/speakers') {
        speakerRequests.push(url.pathname);
        await heldSpeakers;
        return route.fulfill({ status: 404, json: {} });
      }
      if (url.searchParams.get('videoId') === '123' || url.searchParams.get('video_id') === '123') {
        speakerRequests.push(url.pathname);
        return route.fulfill({ json: { profile: { role_rotation: 2 } } });
      }
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { items: [video], video } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const [firstRequest] = await Promise.all([
      page.waitForRequest(request => /^\/video-resources(?:\/1)?$/.test(new URL(request.url()).pathname)),
      page.goto(origin + '/' + filename + '?videoId=1&mode=shadowing'),
    ]);
    assert.equal(firstRequest.headers().authorization, 'Bearer ' + initial);
    const readPracticeToken = () => page.evaluate(() => getAuthToken());
    assert.equal(await readPracticeToken(), initial);
    assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, false), rotated), true);
    assert.equal(await readPracticeToken(), rotated);
    const beforeReplacement = page.waitForRequest(request => new URL(request.url()).pathname === '/video-resources/123/speakers');
    const loadingSpeakers = page.evaluate(() => loadPracticeSpeakers(123));
    assert.equal((await beforeReplacement).headers().authorization, 'Bearer ' + rotated);
    assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, false), replacement), true);
    await context.addCookies([{ name: 'authToken', value: replacement, url: origin }]);
    completeSpeakers();
    await loadingSpeakers;
    assert.equal(await page.evaluate(() => loadRoleProfile(123)), null);
    assert.deepEqual(speakerRequests, ['/video-resources/123/speakers']);
    assert.equal(await readPracticeToken(), null);
    assert.equal(await page.evaluate(() => AuthManager.getToken()), replacement);
  });
}

test('a mobile dialogue assessment 401 never signs out a replacement account', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 393, height: 800 }, serviceWorkers: 'block' });
  t.after(() => context.close());
  const credential = sub => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
    sub, sid: 'dialogue-fixture-' + sub, exp: 4102444800,
  })).toString('base64url') + '.fixture';
  const original = credential(7);
  const replacement = credential(9);
  await context.addCookies([{ name: 'authToken', value: original, url: origin }]);
  let respond;
  const assessment = new Promise(resolve => { respond = resolve; });
  t.after(respond);
  const requests = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/pronunciation/assess' || url.pathname === '/auth/logout') {
      requests.push({ path: url.pathname, bearer: request.headers().authorization });
    }
    if (url.pathname === '/pronunciation/assess') {
      await assessment;
      return route.fulfill({ status: 401, json: { message: 'UNAUTHORIZED' } });
    }
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      return route.fulfill({ json: { items: [video], video } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(origin + '/practice-session.html?videoId=1&mode=dialogue');
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/pronunciation/assess');
  const submitting = page.evaluate(() => performDialogueASR(new Blob(['fixture recording']), 'Try again.'));
  assert.equal((await sent).headers().authorization, 'Bearer ' + original);
  assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, false), replacement), true);
  respond();
  assert.equal(await submitting, null);
  assert.equal(await page.evaluate(() => performDialogueASR(new Blob(['stale recording']), 'Try again.')), null);
  assert.equal(await page.evaluate(() => AuthManager.getToken()), replacement);
  assert.deepEqual(requests, [{ path: '/pronunciation/assess', bearer: 'Bearer ' + original }]);
});

test('today leaves a replacement account intact when its previous profile request gets 401', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  const credential = subject => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
    sub: subject, sid: 'today-fixture-' + subject, exp: 4102444800,
  })).toString('base64url') + '.fixture';
  const previous = credential(7);
  const replacement = credential(9);
  await context.addInitScript(({ origin, token }) => {
    window.API_BASE = origin;
    sessionStorage.setItem('authToken', token);
  }, { origin, token: previous });
  let releaseProfile;
  const pendingProfile = new Promise(resolve => { releaseProfile = resolve; });
  t.after(releaseProfile);
  const logouts = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/users/me') {
      await pendingProfile;
      return route.fulfill({ status: 401, json: { message: 'UNAUTHORIZED' } });
    }
    if (url.pathname === '/auth/logout') logouts.push(request);
    if (request.method() !== 'GET') return route.fulfill({ json: { ok: true } });
    return route.continue();
  });
  const page = await context.newPage();
  const loadingProfile = page.waitForRequest(request => new URL(request.url()).pathname === '/users/me');
  await page.goto(origin + '/today.html');
  assert.equal((await loadingProfile).headers().authorization, 'Bearer ' + previous);
  assert.equal(await page.evaluate(token => AuthManager.saveLogin({ access_token: token }, false), replacement), true);
  releaseProfile();
  await page.waitForFunction(() => document.getElementById('auth-action')?.getAttribute('href')?.includes('desktop-auth'));
  assert.equal(await page.evaluate(() => AuthManager.getToken()), replacement);
  assert.deepEqual(logouts, []);
});

test('cookie-only browser renewal preserves an unchecked Remember choice across reload', { timeout: 15000 }, async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  await context.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, key, { get() { throw new DOMException('Storage blocked', 'SecurityError'); } });
    }
  });
  const credential = claims => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({
    sub: 7, sid: 'cookie-fixture-session', exp: 4102444800, ...claims,
  })).toString('base64url') + '.fixture';
  const token = credential({});
  const deviceId = 'fixture_cookie_device';
  const initial = credential({ did: deviceId, typ: 'refresh' });
  const rotated = credential({ did: deviceId, typ: 'refresh', exp: 4102448400 });
  const rotations = [];
  const loginDevices = [];
  const fixture = origin + '/browser-auth-cookie-test';
  await context.route(fixture, route => route.fulfill({
    contentType: 'text/html',
    body: '<script src="/js/auth-manager.js"></script>',
  }));
  await context.route(origin + '/auth/refresh', route => {
    const request = route.request();
    const payload = request.postDataJSON();
    rotations.push(payload.refresh_token);
    if (request.headers()['x-linglish-device'] !== deviceId || payload.device_id !== deviceId) {
      return route.fulfill({ status: 401, json: { message: 'TOKEN_EXPIRED' } });
    }
    return route.fulfill({ json: { access_token: token, refresh_token: rotated, device_id: deviceId } });
  });
  await context.route(origin + '/auth/login', route => {
    loginDevices.push(route.request().headers()['x-linglish-device']);
    return route.fulfill({ status: 401, json: { message: 'INVALID_CREDENTIALS' } });
  });
  const page = await context.newPage();
  await page.goto(fixture);
  assert.equal(await page.evaluate(({ token, initial, deviceId }) =>
    AuthManager.saveLogin({ access_token: token, refresh_token: initial, device_id: deviceId }, false),
  { token, initial, deviceId }), true);
  await page.reload();
  assert.equal(await page.evaluate(async () => (await fetch('/auth/login', { method: 'POST' })).status), 401);
  assert.deepEqual(loginDevices, [deviceId]);
  assert.equal(await page.evaluate(() => AuthManager.ensureSession({ force: true })), token);
  assert.deepEqual(rotations, [initial]);
  const cookies = await context.cookies(origin);
  const refresh = cookies.find(cookie => cookie.name === 'linglish_refresh_token');
  assert.equal(refresh?.value, rotated);
  assert.equal(refresh.expires, -1);
  assert.equal(cookies.find(cookie => cookie.name === 'authToken')?.expires, -1);
  await page.evaluate(() => AuthManager.clearToken({ skipRevoke: true, skipMediaSession: true }));
  assert.equal((await context.cookies(origin)).some(cookie => /^(?:authToken|linglish_(?:refresh_|token))/.test(cookie.name)), false);
});

test('mobile vocabulary keeps the non-remembered session scoped and signs out through AuthManager', { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ ...devices['iPhone 14'], serviceWorkers: 'block' });
  t.after(() => context.close());
  const makeCredential = exp => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 'fixture', exp })).toString('base64url') + '.fixture';
  const initial = makeCredential(4102444800);
  const rotated = makeCredential(4102448400);
  await context.addInitScript(({ origin, token }) => {
    window.API_BASE = origin;
    if (location.pathname !== '/mobile-power.html') return;
    sessionStorage.setItem('authToken', token);
    sessionStorage.setItem('linglish_refresh_token', 'fixture-refresh');
  }, { origin, token: initial });

  const revocations = [];
  const mediaClears = [];
  let finishProfile;
  const pendingProfile = new Promise(resolve => { finishProfile = resolve; });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/auth/logout') revocations.push(request.postDataJSON());
    if (url.pathname === '/auth/media-session' && request.method() === 'DELETE') mediaClears.push(request.method());
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      if (url.pathname === '/users/me') {
        await pendingProfile;
        return route.fulfill({ json: { id: 7, username: 'Fixture Learner', membership_type: 'free', email_verified: true } });
      }
      return route.fulfill({ json: { items: [] } });
    }
    return route.continue();
  });

  const page = await context.newPage();
  try {
    const [list] = await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === '/vocab', { timeout: 5000 }),
      page.goto(origin + '/mobile-power.html'),
    ]);
    assert.equal(list.headers().authorization, 'Bearer ' + initial);
  } finally {
    finishProfile();
  }
  await page.waitForFunction(() => document.getElementById('mobile-user-name')?.textContent === 'Fixture Learner');
  assert.deepEqual(await page.evaluate(() => [window.vocabApp.token, localStorage.getItem('authToken'), localStorage.getItem('linglish_token')]),
    [initial, null, null]);
  assert.deepEqual(await page.evaluate(async token => {
    await AuthManager.setToken(token, false);
    return [window.vocabApp.token, sessionStorage.getItem('linglish_token'), localStorage.getItem('linglish_token')];
  }, rotated), [rotated, rotated, null]);

  await Promise.all([
    page.waitForURL('**/mobile-auth.html'),
    page.evaluate(() => { void authManager.logout(); }),
  ]);
  assert.equal(revocations.length, 1);
  assert.equal(revocations[0].refresh_token, 'fixture-refresh');
  assert.equal(mediaClears.length, 1);
  assert.deepEqual(await page.evaluate(() => ['authToken', 'linglish_token', 'linglish_refresh_token'].map(key => sessionStorage.getItem(key))),
    [null, null, null]);
});

test('mobile learning pages use a session-only credential for their requests', { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ ...devices['iPhone 14'], serviceWorkers: 'block' });
  t.after(() => context.close());
  const payload = Buffer.from(JSON.stringify({ sub: 'fixture', exp: 4102444800 })).toString('base64url');
  const token = 'eyJhbGciOiJub25lIn0.' + payload + '.fixture';
  await context.addInitScript(({ origin, token }) => {
    window.API_BASE = origin;
    sessionStorage.setItem('authToken', token);
  }, { origin, token });

  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      if (url.pathname === '/users/me') {
        return route.fulfill({ json: { id: 7, username: 'Fixture Learner', level: 'beginner' } });
      }
      if (url.pathname === '/api/league/status') return route.fulfill({ json: null });
      if (url.pathname === '/api/league/tiers') return route.fulfill({ json: [] });
      return route.fulfill({ json: { items: [] } });
    }
    return route.continue();
  });

  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  for (const [pagePath, endpoint] of [
    ['/mobile-league.html', '/api/league/status'],
    ['/mobile-today.html', '/vocab/review-queue'],
    ['/mobile-treasure.html', '/training/stats'],
    ['/mobile-stats.html', '/events'],
  ]) {
    const [request] = await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === endpoint && req.method() === 'GET', { timeout: 7000 }),
      page.goto(origin + pagePath),
    ]);
    assert.equal(request.headers().authorization, 'Bearer ' + token, pagePath);
    assert.equal(await page.evaluate(() => localStorage.getItem('linglish_token')), null, pagePath);
    assert.deepEqual(pageErrors, [], pagePath);
  }
});

test('page visits preserve one visitor ID from anonymous to session-only and guest access', { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ ...devices['iPhone 14'], serviceWorkers: 'block' });
  t.after(() => context.close());
  const payload = Buffer.from(JSON.stringify({ sub: 'fixture', exp: 4102444800 })).toString('base64url');
  const token = 'eyJhbGciOiJub25lIn0.' + payload + '.fixture';
  await context.addInitScript(({ origin, token }) => {
    window.API_BASE = origin;
    const mode = new URLSearchParams(location.search).get('fixture');
    if (mode === 'anonymous') sessionStorage.removeItem('linglish_token');
    else sessionStorage.setItem('linglish_token', token);
    if (mode === 'guest') localStorage.setItem('is_guest', 'true');
    else localStorage.removeItem('is_guest');
  }, { origin, token });
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      return route.fulfill({ json: { items: [] } });
    }
    return route.continue();
  });

  const page = await context.newPage();
  let visitorId;
  for (const mode of ['anonymous', 'account', 'guest']) {
    const [visit] = await Promise.all([
      page.waitForRequest(req => req.method() === 'POST' &&
        ['/events', '/track/page-visit'].includes(new URL(req.url()).pathname), { timeout: 7000 }),
      page.goto(origin + '/mobile-stats.html?fixture=' + mode),
    ]);
    const body = visit.postDataJSON();
    visitorId ||= body.visitor_id;
    assert.match(visitorId || '', /^llv_[A-Za-z0-9_-]{12,64}$/);
    assert.equal(body.visitor_id, visitorId);
    assert.equal(body.properties.visitor_id, visitorId);
    assert.equal(new URL(visit.url()).pathname, mode === 'anonymous' ? '/track/page-visit' : '/events');
    assert.equal(visit.headers().authorization, mode === 'anonymous' ? undefined : 'Bearer ' + token);
    if (mode === 'anonymous') assert.equal(body.page, 'mobile-stats');
    else {
      assert.equal(body.event_name, mode === 'guest' ? 'guest_visit' : 'page_visit');
      assert.equal(body.properties.page, 'mobile-stats');
    }
  }
});

test('guest registration drops cookie and refresh credentials and stays on the register form', { timeout: 30000 }, async (t) => {
  const token = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub: 7, exp: 4102444800 })).toString('base64url') + '.fixture';
  for (const entry of ['mobile-banner', 'mobile-link', 'desktop-banner']) {
    const desktop = entry === 'desktop-banner';
    const context = await browser.newContext(desktop
      ? { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }
      : { ...devices['iPhone 14'], serviceWorkers: 'block' });
    t.after(() => context.close());
    await context.addCookies([
      { name: 'authToken', value: token, url: origin },
      { name: 'linglish_refresh_token', value: 'fixture-guest-refresh', url: origin },
    ]);
    await context.addInitScript(() => {
      if (sessionStorage.getItem('fixture_guest_seeded')) return;
      sessionStorage.setItem('fixture_guest_seeded', '1');
      localStorage.setItem('is_guest', 'true');
      localStorage.setItem('guest_id', 'fixture-guest');
      localStorage.setItem('linglish_onboarding_done', '1');
      sessionStorage.setItem('isGuest', 'true');
    });
    const logoutRequests = [];
    await context.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/auth/logout') logoutRequests.push(req.method());
      if (url.pathname === '/video-resources/1') return route.fulfill({ json: { video } });
      if (['fetch', 'xhr'].includes(req.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
        return route.fulfill({ json: { items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    if (entry === 'mobile-link') {
      await page.goto(origin + '/mobile-auth.html?mode=register&from_guest=1');
    } else {
      await page.goto(origin + (desktop ? '/practice-session-desktop.html?videoId=1&mode=shadowing' : '/mobile-stats.html'));
      if (!desktop) await page.evaluate(() => GuestCheck.showGuestBanner());
      await Promise.all([
        page.waitForURL(desktop ? '**/index-desktop.html**' : '**/mobile-auth.html?mode=register**'),
        page.locator('#guest-register-btn').click(),
      ]);
    }
    assert.deepEqual((await context.cookies(origin)).filter(cookie => /^(authToken|linglish_token|linglish_refresh_token)$/.test(cookie.name)), []);
    assert.deepEqual(await page.evaluate(() => [
      window.AuthManager.getToken(), localStorage.getItem('is_guest'),
      localStorage.getItem('guest_id'), sessionStorage.getItem('isGuest'),
    ]), [null, null, null, null]);
    if (desktop) {
      const title = page.locator('#loginModal.active #modalTitle');
      await title.waitFor();
      assert.equal(await title.innerText(), '注册');
    } else {
      await page.locator('#register-account').waitFor();
    }
    assert.equal(new URL(page.url()).searchParams.get('from_guest'), null);
    assert.deepEqual(logoutRequests, []);
  }
});

test('mobile vocabulary looks up and translates entries using its configured API base', { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ ...devices['iPhone 14'], serviceWorkers: 'block' });
  t.after(() => context.close());
  const payload = Buffer.from(JSON.stringify({ sub: 'fixture', exp: 4102444800 })).toString('base64url');
  const token = 'eyJhbGciOiJub25lIn0.' + payload + '.fixture';
  await context.addInitScript(({ origin, token }) => {
    window.API_PREFIX = origin + '/fixture-api';
    sessionStorage.setItem('authToken', token);
    localStorage.setItem('dict_lang_mode', 'zh');
  }, { origin, token });
  let translations = 0;
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/fixture-api/vocab') {
      return route.fulfill({ json: { items: [{ lemma: 'café', state: 'learning', definitions: { zh: '咖啡馆' } }] } });
    }
    if (url.pathname === '/fixture-api/dictionary/caf%C3%A9') {
      return route.fulfill({ json: { entry: { meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A small restaurant.' }] }] }, zh: '咖啡馆' } });
    }
    if (url.pathname === '/fixture-api/dictionary/caf%C3%A9/translate-definition') {
      translations++;
      return translations === 1
        ? route.fulfill({ status: 503, json: { message: '<strong>稍后重试</strong>' } })
        : route.fulfill({ json: { success: true, translation: '一家小餐馆。' } });
    }
    if (['fetch', 'xhr'].includes(req.resourceType()) && !/\.(js|css|html|json)$/.test(url.pathname)) {
      return route.fulfill({ json: { items: [] } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + '/mobile-power.html');
  const [lookup] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === '/fixture-api/dictionary/caf%C3%A9'),
    page.locator('.vocab-item-game').filter({ hasText: 'café' }).click(),
  ]);
  assert.equal(lookup.headers().authorization, 'Bearer ' + token);
  const card = page.locator('#detail-dict-card');
  const button = card.locator('.dict-translate-btn');
  const [translation] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === '/fixture-api/dictionary/caf%C3%A9/translate-definition'),
    button.click(),
  ]);
  assert.equal(translation.headers().authorization, 'Bearer ' + token);
  assert.deepEqual(translation.postDataJSON(), {
    meaningIndex: 0, definitionIndex: 0, text: 'A small restaurant.', type: 'definition',
  });
  await button.getByText('<strong>稍后重试</strong>', { exact: true }).waitFor();
  await button.click();
  await card.getByText('一家小餐馆。', { exact: true }).waitFor();
  assert.equal(translations, 2);
});
