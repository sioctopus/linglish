const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '../../frontend');
const source = fs.readFileSync(path.join(frontend, 'shared/dictionary-lookup.js'), 'utf8');

test('dictionary lookup and translation use the active credential and caller API base', async () => {
  let token = 'manager-access';
  const calls = [];
  const window = { API_BASE: '/default-api', AuthManager: { getToken: () => token } };
  const abort = new AbortController();
  vm.runInNewContext(source, {
    window,
    localStorage: { getItem: () => 'obsolete-access' },
    console,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ entry: { word: 'hello' }, zh: '你好', success: true, translation: '招呼' }) };
    },
  });
  const { lookupWord, translateDefinition } = window.DictionaryLookup;
  const result = await lookupWord(' Hello! ', { apiBase: '/lesson-api', signal: abort.signal });
  assert.equal(result.entry.word, 'hello');
  assert.equal(result.wordTranslation, '你好');
  assert.equal(calls[0].url, '/lesson-api/dictionary/hello');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer manager-access');
  assert.equal(calls[0].options.signal, abort.signal);

  token = 'rotated-access';
  assert.equal(await translateDefinition('hello', 0, 0, 'a greeting', 'definition', { apiBase: '/lesson-api' }), '招呼');
  assert.equal(calls[1].url, '/lesson-api/dictionary/hello/translate-definition');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer rotated-access');
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    meaningIndex: 0, definitionIndex: 0, text: 'a greeting', type: 'definition',
  });

  token = null;
  await lookupWord('hello');
  assert.equal(calls[2].url, '/default-api/dictionary/hello');
  assert.equal(calls[2].options.headers.Authorization, undefined);
});

test('migrated dictionary clients leave access and dictionary HTTP transport to their owners', () => {
  assert.doesNotMatch(source, /['"](?:authToken|linglish_token|auth_token)['"]|document\.cookie/);
  for (const file of ['js/mobile-power-app.js', 'js/practice/voice-chat-coach.js']) {
    const code = fs.readFileSync(path.join(frontend, file), 'utf8');
    assert.doesNotMatch(code, /\bDictionaryUtil\b|\/dictionary\//, file);
  }
});
