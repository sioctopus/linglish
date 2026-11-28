const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../../frontend/js/practice/video-catalogue');

const emptyList = { items: [] };
const firstVideo = { id: 37, title: 'Practice lesson' };
const success = data => ({ ok: true, json: async () => data });

test('preferred difficulty falls back to the full catalogue with renewed access', async () => {
  const requests = [];
  let access = 'original';
  const client = create({
    getToken: () => access,
    async send(path, options) {
      requests.push([path, options.headers.Authorization]);
      if (requests.length === 1) {
        access = 'renewed';
        return success(emptyList);
      }
      return success({ items: [firstVideo] });
    },
  });
  assert.deepEqual(await client.loadList({ difficulty: 'intermediate', recommended: true }), [firstVideo]);
  assert.deepEqual(requests, [
    ['/video-resources?lite=1&difficulty=intermediate', 'Bearer original'],
    ['/video-resources?lite=1', 'Bearer renewed'],
  ]);
});

test('catalogue decoding discards a late response and skips fallback after ownership is lost', async () => {
  const requests = [];
  let access = 'original';
  let decoding;
  let finish;
  const jsonStarted = new Promise(resolve => { decoding = resolve; });
  const payload = new Promise(resolve => { finish = resolve; });
  const client = create({
    getToken: () => access,
    async send(path) {
      requests.push(path);
      return { ok: true, json() { decoding(); return payload; } };
    },
  });
  const pending = client.loadList({ recommended: true });
  await jsonStarted;
  access = null;
  finish(emptyList);
  assert.equal(await pending, null);
  assert.deepEqual(requests, ['/video-resources?lite=1&recommended=true']);
});

test('a visitor catalogue and transcript never adopt later browser credentials', async () => {
  const requests = [];
  const client = create({
    anonymous: true,
    getToken: () => 'later-account',
    async send(path, options) {
      requests.push([path, options]);
      if (path.endsWith('/transcript')) {
        return success({ videoId: 37, segments: [null, { text: 'First.' }, { index: 5, text: 'Next.' }] });
      }
      return success({ video: firstVideo, isMainlandUser: false });
    },
  });
  const selected = await client.selectVideo([], 37);
  assert.equal(selected.id, 37);
  assert.deepEqual(await selected.load(), {
    video: firstVideo,
    segments: [{ index: 1, text: 'First.' }, { index: 5, text: 'Next.' }],
  });
  assert.deepEqual(requests, [
    ['/video-resources/37', { credentials: 'omit' }],
    ['/video-resources/37/transcript', { credentials: 'omit' }],
  ]);
});

test('selection stays on the requested video when a detail ID differs', async () => {
  const client = create({
    getToken: () => 'account',
    async send() { return success({ video: firstVideo }); },
  });
  assert.equal(await client.selectVideo([firstVideo], 38), null);
});

for (const outcome of ['payload', 'error']) {
  test(`transcript fallback ignores a delayed ${outcome} after the opening session is lost`, async () => {
    let access = 'original';
    let decoding;
    let finish;
    let fail;
    const jsonStarted = new Promise(resolve => { decoding = resolve; });
    const payload = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    const client = create({
      getToken: () => access,
      async send(path) {
        return path.endsWith('/transcript')
          ? { ok: true, json() { decoding(); return payload; } }
          : success({ video: firstVideo });
      },
    });
    const selected = await client.selectVideo([], 37);
    const pending = selected.load();
    await jsonStarted;
    access = null;
    if (outcome === 'payload') finish({ videoId: 37, segments: [{ text: 'First.' }] });
    else fail(new Error('Response interrupted'));
    assert.equal(await pending, null);
  });
}
