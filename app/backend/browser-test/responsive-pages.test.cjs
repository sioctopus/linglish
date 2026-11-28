// Run against real HTML, production device injection, and deterministic local API fixtures.
// No account, external services, production data or media uploads are used.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium, devices } = require('playwright');
const { injectDeviceAdapt } = require('../routes/static');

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
      const file = path.resolve(frontend, '.' + new URL(req.url, 'http://local').pathname);
      if (!file.startsWith(frontend + path.sep)) { res.writeHead(404).end(); return; }
      const ext = path.extname(file);
      const bytes = await fs.readFile(file);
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

test('real homepage logout restores the login action without reloading', { timeout: 15000 }, async (t) => {
  const context = await contextFor(t, 393, 852);
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept());
  await page.goto(origin + '/index-desktop.html');
  await page.getByRole('button', { name: '我的', exact: true }).click();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.locator('#guest-actions').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#guest-actions').getByRole('button', { name: '登录', exact: true }).isVisible(), true);
  assert.equal(await page.locator('.lx-home-bottom-nav').isVisible(), false);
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
  const click = clickRequest.postDataJSON();
  const resultEvent = resultRequest.postDataJSON();
  const courseUrl = new URL(journey.url());
  assert.equal(courseUrl.searchParams.get('pack'), 'core');
  assert.equal(courseUrl.searchParams.get('from'), 'starter_next');
  assert.equal(resultEvent.properties.outcome, 'ready');
  assert.ok(click.visitor_id);
  assert.equal(resultEvent.visitor_id, click.visitor_id);
});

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
      if (['fetch', 'xhr'].includes(request.resourceType()) && !/\.(js|json|html)$/.test(url.pathname)) {
        if (['/track/event', '/events'].includes(url.pathname)) events.push(request.postDataJSON());
        return route.fulfill({ json: { items: [] } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/landing.html');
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
