const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const { parseBody, parseRawBody } = require('../utils/parsers');

test('JSON decoding preserves UTF-8 across chunk boundaries and JSON primitives', async () => {
  const bytes = Buffer.from('{"text":"你好"}');
  const cut = Buffer.byteLength('{"text":"') + 1;
  assert.deepEqual(await parseBody(Readable.from([bytes.subarray(0, cut), bytes.subarray(cut)])), { text: '你好' });
  for (const [json, value] of [['null', null], ['0', 0], ['false', false], ['[]', []]]) {
    assert.deepEqual(await parseBody(Readable.from([Buffer.from(json)])), value);
  }
});

test('empty and invalid JSON retain the requested route policy', async () => {
  assert.deepEqual(await parseBody(Readable.from([])), {});
  await assert.rejects(parseBody(Readable.from([]), { requireBody: true }), { message: 'INVALID_JSON' });
  await assert.rejects(parseBody(Readable.from(['{'])), { message: 'INVALID_JSON' });
  assert.deepEqual(await parseBody(Readable.from(['{']), { emptyOnInvalid: true }), {});
  await assert.rejects(
    parseBody(Readable.from(['{', '}']), { maxBytes: 1, emptyOnInvalid: true }),
    { message: 'BODY_TOO_LARGE' },
  );
  const broken = Readable.from((async function* () { throw new Error('REQUEST_ABORTED'); })());
  await assert.rejects(parseBody(broken, { emptyOnInvalid: true }), { message: 'REQUEST_ABORTED' });
});

test('raw body preserves binary bytes and enforces requested byte limits', async () => {
  const bytes = Buffer.from([0, 0x81, 0xff]);
  assert.deepEqual(await parseRawBody(Readable.from([bytes]), { maxBytes: 3 }), bytes);
  const req = Readable.from([bytes]);
  req.headers = { 'content-length': '50' };
  await assert.rejects(parseRawBody(req, { maxBytes: 3, checkContentLength: true }), { message: 'BODY_TOO_LARGE' });
  assert.deepEqual(await parseRawBody(req, { maxBytes: 3 }), bytes, 'early length rejection does not consume the stream');
  await assert.rejects(parseRawBody(Readable.from([Buffer.from('你')]), { maxBytes: 2 }), { message: 'BODY_TOO_LARGE' });
});

test('routes delegate buffered request reads to the shared parsers', () => {
  const routes = path.resolve(__dirname, '../routes');
  for (const file of fs.readdirSync(routes, { recursive: true }).filter(file => file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(routes, file), 'utf8');
    assert.doesNotMatch(
      source,
      /for\s+await\s*\([^)]*\bof\s+req\b|\breq\.(?:on|once)\s*\(\s*['"]data['"]/,
      `${file} reads request chunks directly. Use utils/parsers or a dedicated streaming upload handler.`,
    );
  }
});
