(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LinglishOnboardingPlan = api.createPlan({
    getStorage: () => root.localStorage,
    getAuth: () => root.AuthManager,
    fetch: (...args) => root.fetch(...args),
    lock: (key, task) => root.navigator.locks
      ? root.navigator.locks.request(key, task)
      : task(),
  });
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const KEY = 'linglish_onboarding_plan';
  const LEGACY_PENDING = 'linglish_onboarding_pending_profile_sync';
  const STORE_LOCK = 'linglish.onboarding.plan';
  const DONE = 'linglish_onboarding_done';
  const LEVEL = 'linglish_active_level';
  const VOCAB_LEVEL = 'vocab_difficulty_filter';
  const GOAL = 'linglish_onboarding_goal';
  const MINUTES = 'linglish_onboarding_daily_minutes';

  function profileOf(level, goal, minutes) {
    level = String(level || '').toLowerCase();
    const validLevel = ['beginner', 'intermediate', 'advanced'].includes(level) ? level : null;
    const interest = typeof goal === 'string' ? goal.trim() : '';
    const value = Number(minutes);
    const dailyGoal = Number.isFinite(value) && value >= 5 && value <= 180 ? Math.round(value) : null;
    return {
      level: validLevel,
      daily_goal: dailyGoal,
      interests: interest ? [interest] : null,
      has_profile: Boolean(validLevel || dailyGoal || interest),
    };
  }

  function readPreferences(storage) {
    return profileOf(
      storage.getItem(LEVEL) || storage.getItem(VOCAB_LEVEL),
      storage.getItem(GOAL),
      storage.getItem(MINUTES),
    );
  }

  function payloadOf(profile) {
    return {
      level: profile.level || 'beginner',
      daily_goal: profile.daily_goal ?? undefined,
      interests: profile.interests ?? undefined,
    };
  }

  function createPlan({ getStorage, getAuth, fetch, lock = (_key, task) => task() }) {
    const uploads = new Map();

    async function transact(task, key = STORE_LOCK) {
      try { return await lock(key, task); } catch (_) { return null; }
    }

    function serializeUpload(id, task) {
      const previous = uploads.get(id) || Promise.resolve();
      const running = previous.then(() => transact(task, STORE_LOCK + '.upload.' + id));
      uploads.set(id, running);
      void running.finally(() => {
        if (uploads.get(id) === running) uploads.delete(id);
      });
      return running;
    }

    function read() {
      try {
        const storage = getStorage();
        const raw = storage.getItem(KEY);
        if (raw === null) {
          const pending = storage.getItem(LEGACY_PENDING) === '1';
          return {
            storage, raw: pending ? '1' : null, legacy: true, pending,
            account: null, guestAccount: null, profile: readPreferences(storage),
          };
        }
        const data = JSON.parse(raw);
        if (data?.version !== 1 || typeof data.revision !== 'string' || typeof data.pending !== 'boolean'
            || !(data.account === null || typeof data.account === 'string') || !data.profile) return null;
        const { level, interests, daily_goal } = data.profile;
        return {
          storage,
          raw,
          revision: data.revision,
          account: data.account,
          guestAccount: typeof data.guestAccount === 'string' ? data.guestAccount : null,
          pending: data.pending,
          profile: profileOf(level, Array.isArray(interests) ? interests[0] : null, daily_goal),
        };
      } catch (_) {
        return null;
      }
    }

    function matches(before, now) {
      return before && now && before.raw === now.raw
        && (!before.legacy || JSON.stringify(before.profile) === JSON.stringify(now.profile));
    }

    function write({ profile, account, pending, revision, guestAccount = null }) {
      const entry = {
        version: 1,
        revision: revision ?? (globalThis.crypto?.randomUUID?.() ?? String(Math.random())),
        account,
        pending,
        guestAccount,
        profile: payloadOf(profile),
      };
      try {
        const raw = JSON.stringify(entry);
        getStorage().setItem(KEY, raw);
        const current = read();
        if (current?.raw !== raw) return null;
        // Older pages can remove the legacy flag without touching the new snapshot.
        try { current.storage.removeItem(LEGACY_PENDING); } catch (_) {}
        return current;
      } catch (_) {
        return null;
      }
    }

    function complete(snapshot, changes) {
      if (!snapshot?.pending || !matches(snapshot, read())) return null;
      return write({ ...snapshot, ...changes });
    }

    async function upload(owner, profile, apiBase = '') {
      const auth = getAuth();
      const token = auth?.getTokenForSession(owner);
      if (!token) return false;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(apiBase + '/auth/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify(payloadOf(profile)),
          signal: controller.signal,
        });
        if (!response.ok && (response.status === 401 || response.status === 403)) {
          const error = await response.json().catch(() => null);
          void auth.discardRejectedAccess(token, response.status, error);
        }
        return response.ok;
      } catch (_) {
        return false;
      } finally {
        clearTimeout(timeout);
      }
    }

    async function save({ level, goal, minutes }) {
      const profile = profileOf(level, goal, minutes);
      const auth = getAuth();
      const owner = auth?.getToken();
      const identity = auth?.getAccessIdentity(owner);
      async function savePlan() {
        if (owner && !auth.getTokenForSession(owner)) return null;
        const before = read();
        const saved = owner ? await upload(owner, profile) : false;
        return transact(() => {
          const token = auth?.getTokenForSession(owner) ?? null;
          if (owner ? !token : auth?.getToken()) return null;
          if (before && !matches(before, read())) return null;
          const profileSynced = saved && Boolean(token);
          // Never leave an unowned retry for an unrecognized authenticated subject.
          if (!token || identity) {
            const guest = identity?.isGuest;
            const written = write({
              profile, account: guest ? null : identity?.id ?? null,
              pending: !profileSynced || Boolean(guest),
              guestAccount: guest && profileSynced ? identity.id : null,
            });
            if (written) {
              try {
                const { storage } = written;
                storage.setItem(LEVEL, profile.level || 'beginner');
                storage.setItem(VOCAB_LEVEL, profile.level || 'beginner');
                storage.setItem(GOAL, profile.interests?.[0] ?? '');
                storage.setItem(MINUTES, profile.daily_goal ?? '');
                storage.setItem(DONE, '1');
              } catch (_) {}
            }
          }
          return { token, profileSynced };
        });
      }
      return identity ? serializeUpload(identity.id, savePlan) : savePlan();
    }

    async function syncPending(owner, apiBase) {
      const auth = getAuth();
      const identity = auth?.getAccessIdentity(auth.getTokenForSession(owner));
      if (!identity) return null;
      return serializeUpload(identity.id, async () => {
        const claimed = await transact(() => {
          if (!auth.getTokenForSession(owner)) return null;
          const draft = read();
          if (!draft?.pending) return null;
          if (identity.isGuest) return draft.account === null && draft.guestAccount !== identity.id ? draft : null;
          if (draft.account !== null) return draft.account === identity.id ? draft : null;
          const assigned = write({ ...draft, account: identity.id });
          return assigned?.account === identity.id ? assigned : null;
        });
        if (!claimed || !await upload(owner, claimed.profile, apiBase)) return null;
        return transact(() => {
          if (!auth.getTokenForSession(owner)) return null;
          const finished = complete(claimed, identity.isGuest
            ? { guestAccount: identity.id }
            : { account: identity.id, pending: false });
          return finished ? claimed.profile : null;
        });
      });
    }

    function registration() {
      const snapshot = read();
      const adoptable = snapshot && snapshot.account === null && (snapshot.legacy || snapshot.pending);
      return {
        profile: adoptable ? snapshot.profile : profileOf(),
        complete(access) {
          if (!adoptable || !snapshot.pending) return;
          return transact(() => {
            const auth = getAuth();
            const token = auth?.getTokenForSession(access);
            const identity = auth?.getAccessIdentity(token);
            if (identity && !identity.isGuest) complete(snapshot, { account: identity.id, pending: false });
          });
        },
      };
    }

    function preferences(access) {
      const snapshot = read();
      if (!snapshot) return profileOf();
      const auth = getAuth();
      const token = auth?.getTokenForSession(access);
      if (access && !token) return profileOf();
      const account = auth?.getAccessIdentity(token)?.id ?? null;
      if (snapshot.account !== null && snapshot.account !== account) return profileOf();
      try { return readPreferences(snapshot.storage); } catch (_) { return snapshot.profile; }
    }

    function hasFinished() {
      try {
        const done = getStorage().getItem(DONE);
        return done === '1' || done === 'true';
      } catch (_) {
        return false;
      }
    }

    function skip() {
      return transact(() => {
        try { getStorage().setItem(DONE, '1'); } catch (_) {}
        const snapshot = read();
        const auth = getAuth();
        const account = auth?.getAccessIdentity(auth.getToken())?.id ?? null;
        if (snapshot?.account === account) complete(snapshot, { pending: false });
      });
    }

    return { save, syncPending, registration, preferences, hasFinished, skip };
  }

  return { createPlan };
});
