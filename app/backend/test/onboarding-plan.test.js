const assert = require('node:assert/strict');
const test = require('node:test');
const { createPlan } = require('../../frontend/js/onboarding-plan.js');

const key = 'linglish_onboarding_plan';
const legacyKey = 'linglish_onboarding_pending_profile_sync';
const initial = { level: 'intermediate', goal: 'Daily conversation', minutes: 20 };
const revised = { level: 'advanced', goal: 'Work English', minutes: 30 };

function fixture({ legacy = false, storage: existing } = {}) {
  const values = new Map(legacy ? [
    [legacyKey, '1'],
    ['linglish_active_level', initial.level],
    ['linglish_onboarding_goal', initial.goal],
    ['linglish_onboarding_daily_minutes', String(initial.minutes)],
  ] : []);
  const storage = existing ?? {
    getItem: name => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, String(value)),
    removeItem: name => values.delete(name),
  };
  const writes = [];
  let token = null;
  const auth = {
    getToken: () => token,
    getTokenForSession: owner => owner && owner === token ? token : null,
    getAccessIdentity: access => access ? { id: access.split(':')[0], isGuest: access.startsWith('guest:') } : null,
    discardRejectedAccess() {},
  };
  const control = {
    setToken(value) { token = value; },
    response: () => ({ ok: true, status: 200 }),
  };
  const plan = createPlan({
    getStorage: () => storage,
    getAuth: () => auth,
    fetch: async (_url, init) => {
      const record = { auth: init.headers.Authorization, payload: JSON.parse(init.body) };
      writes.push(record);
      return control.response(record);
    },
  });
  return { plan, control, storage, writes };
}

function pending(storage) {
  return JSON.parse(storage.getItem(key));
}

test('a legacy pending plan can be adopted once and then retried by the same account', async () => {
  const { plan, control, storage, writes } = fixture({ legacy: true });
  control.setToken('learner:first');
  control.response = () => ({ ok: false, status: 503 });
  assert.equal(await plan.syncPending('learner:first'), null);
  assert.equal(pending(storage).account, 'learner');
  assert.equal(storage.getItem(legacyKey), null);
  storage.setItem('linglish_onboarding_goal', 'Later browser preference');
  control.setToken('other:session');
  assert.equal(await plan.syncPending('other:session'), null);
  assert.equal(writes.length, 1);
  assert.equal(plan.registration().profile.has_profile, false);
  assert.equal(plan.preferences('other:session').has_profile, false);

  control.setToken('learner:return');
  control.response = () => ({ ok: true, status: 200 });
  assert.equal((await plan.syncPending('learner:return')).daily_goal, initial.minutes);
  assert.deepEqual(writes[1].payload.interests, [initial.goal]);
  assert.equal(pending(storage).pending, false);
  assert.equal(await plan.syncPending('learner:return'), null);
  assert.equal(writes.length, 2);
});

test('a temporary guest can preview an unowned plan without taking it away from registration', async () => {
  const { plan, control, storage, writes } = fixture({ legacy: true });
  control.setToken('guest:temporary');
  assert.equal((await plan.syncPending('guest:temporary')).daily_goal, initial.minutes);
  assert.equal(await plan.syncPending('guest:temporary'), null);
  assert.equal(pending(storage).account, null);
  assert.equal(pending(storage).pending, true);
  const registration = plan.registration();
  assert.deepEqual(registration.profile.interests, [initial.goal]);

  control.setToken('registered:new');
  await registration.complete('registered:new');
  assert.equal(pending(storage).account, 'registered');
  assert.equal(pending(storage).pending, false);
  assert.equal(plan.registration().profile.has_profile, false);
  assert.equal(await plan.syncPending('registered:new'), null);
  assert.equal(writes.length, 1);
});

test('a successful temporary guest survey remains adoptable by a registered account', async () => {
  const { plan, control, storage } = fixture();
  control.setToken('guest:temporary');
  assert.equal((await plan.save(initial)).profileSynced, true);
  assert.equal(pending(storage).account, null);
  assert.deepEqual(plan.registration().profile.interests, [initial.goal]);
});

test('a later survey cannot send its write ahead of an older retry for the same account', async () => {
  const { plan, control, storage, writes } = fixture({ legacy: true });
  control.setToken('learner:session');
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let started;
  const beginning = new Promise(resolve => { started = resolve; });
  control.response = record => {
    if (record.payload.level !== initial.level) return { ok: true, status: 200 };
    started();
    return hold;
  };
  const retry = plan.syncPending('learner:session');
  await beginning;
  const save = plan.save(revised);
  await new Promise(setImmediate);
  assert.equal(writes.length, 1);
  release({ ok: true, status: 200 });
  assert.equal((await retry).level, initial.level);
  assert.equal((await save).profileSynced, true);
  assert.deepEqual(writes.map(write => write.payload.level), [initial.level, revised.level]);
  assert.equal(pending(storage).profile.level, revised.level);
});

test('a late acknowledgement from registration preserves a newly submitted browser draft', async () => {
  const { plan, control, storage } = fixture();
  await plan.save(initial);
  const registration = plan.registration();
  await plan.save(revised);
  const latest = storage.getItem(key);
  control.setToken('registered:new');
  await registration.complete('registered:new');
  assert.equal(storage.getItem(key), latest);
  assert.deepEqual(plan.registration().profile.interests, [revised.goal]);
});

test('a storage claim that reads back another account is never uploaded', async () => {
  const values = new Map([[legacyKey, '1'], ['linglish_active_level', 'advanced']]);
  const storage = {
    getItem: name => values.get(name) ?? null,
    setItem(name, value) {
      if (name === key) {
        const other = { ...JSON.parse(value), account: 'other', profile: { level: 'beginner' } };
        values.set(name, JSON.stringify(other));
      }
    },
  };
  const { plan, control, writes } = fixture({ storage });
  control.setToken('learner:session');
  assert.equal(await plan.syncPending('learner:session'), null);
  assert.equal(writes.length, 0);
  assert.equal(pending(storage).account, 'other');
  assert.equal(pending(storage).pending, true);
});
