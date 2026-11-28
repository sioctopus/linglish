const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { registerStaticRoutes } = require('../routes/static');

test('published learning scripts serve the same source consumed by Node', async (t) => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    registerStaticRoutes(url.pathname, req, res, url).catch(() => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const assets = [
    ['first-lesson-progress', '20260822', 'LinglishFirstLessonProgress', 'stableSegmentId'],
    ['sentence-segments', '2026103001', 'LinglishSentenceSegments', 'toDisplayedSentences'],
    ['sentence-analysis', '20261018', 'LinglishSentenceAnalysis', 'analyze'],
  ];
  for (const [name, version, globalName, method] of assets) {
    const url = `${origin}/js/video-reader/${name}.js?v=${version}`;
    const sourceFile = path.resolve(__dirname, '../../shared/learning', name + '.js');
    const source = fs.readFileSync(sourceFile, 'utf8');
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(res.headers.get('cache-control'), /immutable/);
    const script = await res.text();
    assert.equal(script, source);
    const browser = vm.createContext({});
    browser.window = browser;
    vm.runInContext(script, browser);
    assert.equal(typeof browser[globalName][method], 'function');
    assert.equal(typeof require(sourceFile)[method], 'function');
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(source)));
    assert.equal(await head.text(), '');
    const direct = await fetch(`${origin}/shared/learning/${name}.js`);
    assert.equal(direct.status, 404, 'the shared filesystem directory is not a static mount');
    await direct.text();
  }
});

test('backend services and routes load shared rules instead of web reader modules', () => {
  const backend = path.resolve(__dirname, '..');
  for (const layer of ['routes', 'services']) {
    for (const file of fs.readdirSync(path.join(backend, layer), { recursive: true }).filter(file => file.endsWith('.js'))) {
      const relativePath = path.join(layer, file);
      const source = fs.readFileSync(path.join(backend, relativePath), 'utf8');
      for (const [, imported] of source.matchAll(/\brequire\(\s*['"](\.\.[^'"]*\/frontend\/js\/video-reader\/[^'"]+)['"]\s*\)/g)) {
        assert.fail(`${relativePath} depends on reader implementation ${imported}`);
      }
    }
  }
});
