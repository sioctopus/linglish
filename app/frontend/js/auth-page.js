(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LinglishAuthPage = api;
})(typeof window === 'undefined' ? null : window, function () {
  'use strict';

  // OAuth can update the location in place before login finishes, so each
  // lookup reads the current URL and applies the same return-path policy.
  function createNavigation(location) {
    function readDestination() {
      const params = new URLSearchParams(location.search || '');
      const next = params.get('next');
      let target = null;
      if (next) {
        try {
          const candidate = new URL(next, location.href);
          if (candidate.origin === location.origin
              && candidate.pathname.startsWith('/') && !candidate.pathname.startsWith('//')
              && !/\/(?:desktop-auth|mobile-auth)\.html$/i.test(candidate.pathname)) {
            target = candidate;
          }
        } catch (_) {}
      }
      return { target, from: params.get('from') };
    }

    function pathOf(target) {
      return target.pathname + target.search + target.hash;
    }

    return {
      getSafeNext(fallback) {
        const { target } = readDestination();
        return target ? pathOf(target) : fallback;
      },
      getTrackingContext(mode) {
        const { target, from } = readDestination();
        return {
          auth_source: target?.searchParams.get('from') || from || mode,
          auth_next: target ? pathOf(target) : '',
          auth_mode: mode,
        };
      },
    };
  }

  function createFormController({ page, loginTab, registerTab, submitButtons, onTabSelected, onRestore }) {
    let mode = 'login';
    let pending = false;
    let submitted = false;
    const controls = [loginTab, registerTab, ...submitButtons];

    function setPending(value) {
      pending = value;
      if (value) submitted = true;
      for (const control of controls) control.disabled = value;
    }

    function selectMode(next, { track = false } = {}) {
      if (pending) return;
      mode = next === 'register' ? 'register' : 'login';
      loginTab.classList.toggle('active', mode === 'login');
      registerTab.classList.toggle('active', mode === 'register');
      onTabSelected(mode, track);
    }

    loginTab.addEventListener('click', () => selectMode('login', { track: true }));
    registerTab.addEventListener('click', () => selectMode('register', { track: true }));
    page.addEventListener('pageshow', event => {
      if (event.persisted) {
        setPending(false);
        onRestore(mode);
      }
    });

    return {
      selectMode,
      setPending,
      getMode: () => mode,
      hasSubmitted: () => submitted,
      canSubmit: requestedMode => !pending && mode === requestedMode,
    };
  }

  function readOnboardingProfile(readPreference) {
    try {
      const level = readPreference('linglish_active_level') || readPreference('vocab_difficulty_filter');
      const validLevel = ['beginner', 'intermediate', 'advanced'].includes(level) ? level : null;
      const goal = readPreference('linglish_onboarding_goal');
      const minutes = Number(readPreference('linglish_onboarding_daily_minutes') || '');
      return {
        level: validLevel,
        daily_goal: Number.isFinite(minutes) && minutes >= 5 && minutes <= 180 ? Math.round(minutes) : null,
        interests: goal ? [goal] : null,
        has_profile: Boolean(validLevel || goal || minutes),
      };
    } catch (_) {
      return { level: null, daily_goal: null, interests: null, has_profile: false };
    }
  }

  function loginPayload(account, password) {
    return account.includes('@') ? { password, email: account } : { password, phone: account };
  }

  function registerPayload(account, { username, password, level, profile }) {
    const payload = { username, password, level };
    if (profile.daily_goal != null) payload.daily_goal = profile.daily_goal;
    if (profile.interests) payload.interests = profile.interests;
    if (account.includes('@')) {
      payload.email = account;
    } else {
      payload.phone = account;
      payload.email = `phone_${account}@linglish.local`;
    }
    return payload;
  }

  return { createFormController, createNavigation, loginPayload, readOnboardingProfile, registerPayload };
});
