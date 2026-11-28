/* Mobile page guard and account presentation. AuthManager owns credentials. */
const authManager = (() => {
  function readPreference(storage, key) {
    try {
      return window[storage].getItem(key);
    } catch (_) {
      return null;
    }
  }

  function clearPreferences(keys) {
    for (const storage of ['localStorage', 'sessionStorage']) {
      for (const key of keys) {
        try { window[storage].removeItem(key); } catch (_) {}
      }
    }
  }

  const guestKeys = ['is_guest', 'isGuest', 'guest_id'];

  function getToken() {
    return window.AuthManager?.getToken() || null;
  }

  function getUserInfo() {
    const token = getToken();
    const email = readPreference('localStorage', 'userEmail') || readPreference('sessionStorage', 'userEmail');
    let isGuest = readPreference('sessionStorage', 'isGuest') === 'true'
      || readPreference('sessionStorage', 'is_guest') === 'true'
      || readPreference('localStorage', 'is_guest') === 'true';

    if (token && isGuest && email && !email.includes('@temp.linglish.local')) {
      clearPreferences(guestKeys);
      isGuest = false;
    }

    return { email, isGuest, token };
  }

  async function logout() {
    try {
      await window.AuthManager?.clearToken();
    } catch (_) {}
    clearPreferences(['userEmail', 'returnUrl', ...guestKeys]);
    window.location.href = 'mobile-auth.html';
  }

  return {
    getToken,
    getUserInfo,
    get isGuest() { return getUserInfo().isGuest; },
    isAuthenticated() { return Boolean(getUserInfo().token); },
    logout,
    attachLogoutButton(buttonId = 'logout-btn') {
      document.getElementById(buttonId)?.addEventListener('click', () => {
        if (confirm('确定要退出登录吗？')) logout();
      });
    },
  };
})();

window.addEventListener('DOMContentLoaded', async () => {
  if (window.location.pathname.endsWith('/mobile-auth.html')) return;
  if (new URLSearchParams(window.location.search).get('shell_preview') === '1') return;
  try { await window.AuthManager?.ready; } catch (_) {}
  if (!authManager.isAuthenticated()) window.location.href = 'mobile-auth.html';
});
