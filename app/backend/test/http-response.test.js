const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { createJsonWriter, sendError, sendJson } = require('../middleware/error-handler');

test('JSON response writers preserve route headers and envelopes', () => {
  const res = {
    writeHead(status, headers) { Object.assign(this, { status, headers }); },
    end(body) { this.body = JSON.parse(body); this.writableEnded = true; },
  };
  const write = createJsonWriter({
    'Content-Type': 'application/json',
    'Cache-Control': 'private, no-store',
  });
  assert.equal(write(res, 418, { success: false, error: 'NOT_READY' }), true);
  assert.equal(res.status, 418);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(res.body, { success: false, error: 'NOT_READY' });
  assert.equal(write(res, 200, {}), false);
  assert.equal(res.status, 418);

  res.writableEnded = false;
  assert.equal(sendError(res, 404, 'Not Found'), true);
  assert.equal(res.headers['Access-Control-Allow-Headers'], 'Content-Type, Authorization, X-Linglish-Device');
  assert.deepEqual(res.body, { code: 404, message: 'Not Found' });
  assert.equal(sendJson(res, 200, {}), true, 'a matched route remains handled if its stream is closed');
  assert.equal(res.status, 404);
});

test('deferred JSON writers leave headers mutable until end', async (t) => {
  const write = createJsonWriter({ 'Content-Type': 'application/json; charset=utf-8' }, { deferHeaders: true });
  const server = http.createServer((_req, res) => {
    const end = res.end.bind(res);
    res.end = body => {
      assert.equal(res.headersSent, false);
      res.setHeader('X-Response-Test', 'middleware');
      return end(body);
    };
    write(res, 201, { text: '你好' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch('http://127.0.0.1:' + server.address().port);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('X-Response-Test'), 'middleware');
  assert.deepEqual(await response.json(), { text: '你好' });
});

test('HTTP routes and middleware use the common JSON response writer', () => {
  const backend = path.resolve(__dirname, '..');
  const files = ['server.js', ...['routes', 'middleware'].flatMap(dir =>
    fs.readdirSync(path.join(backend, dir), { recursive: true }).map(file => path.join(dir, file)))];
  for (const file of files.filter(file => file.endsWith('.js') && file !== 'middleware/error-handler.js')) {
    assert.doesNotMatch(
      fs.readFileSync(path.join(backend, file), 'utf8'),
      /\bres\.(?:write|end)\s*\(\s*JSON\.stringify\s*\(/,
      `${file} writes JSON directly. Use the response writer and preserve the route's envelope and headers.`,
    );
  }
});
