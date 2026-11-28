/* Page presentation for terminal browser credential failures. */
(function () {
  if (typeof window === 'undefined') return;

  function getLang() {
    try { return (window.i18n && i18n.currentLang) || (navigator.language || 'zh'); } catch (_) { return 'zh'; }
  }
  function tBanned() {
    try {
      if (window.i18n) {
        const v = i18n.t('auth.banned');
        if (v && v !== 'auth.banned') return v;
      }
    } catch (_) { }
    const l = String(getLang()).toLowerCase();
    return l.startsWith('en') ? 'Your account has been banned. Please contact support' : '账户已封禁，请联系管理员';
  }
  function tExpired() {
    try {
      if (window.i18n) {
        const v = i18n.t('upload.login_expired');
        if (v && v !== 'upload.login_expired') return v;
      }
    } catch (_) { }
    const l = String(getLang()).toLowerCase();
    return l.startsWith('en') ? 'Login expired, please log in again' : '登录已过期，请重新登录';
  }
  function redirectPath() {
    try {
      if (window.AUTH_REDIRECT && typeof window.AUTH_REDIRECT === 'string') return window.AUTH_REDIRECT;
      const path = String(location.pathname || '').toLowerCase();
      const isMobilePage = path.includes('mobile-') || (path.includes('video-reader.html') && !path.includes('desktop'));
      const isSmallViewport = typeof window !== 'undefined' && window.innerWidth && window.innerWidth <= 900;
      if (isMobilePage || isSmallViewport) return './mobile-auth.html';
      return './desktop-auth.html';
    } catch (_) { return './desktop-auth.html'; }
  }
  function isShellPreview() {
    try {
      return new URLSearchParams(window.location.search).get('shell_preview') === '1';
    } catch (_) {
      return false;
    }
  }

  let notified = false;
  window.AuthManager?.setAuthFailureHandler?.((reason) => {
    if (notified || isShellPreview()) return;
    if (reason === 'expired' && window.GuestCheck?.isGuest?.()) return;
    notified = true;

    try {
      window.AuthManager.clearToken({ skipRevoke: true, skipMediaSession: true });
    } catch (_) { }
    try { alert(reason === 'expired' ? tExpired() : tBanned()); } catch (_) { }
    try { setTimeout(() => { window.location.href = redirectPath(); }, 200); } catch (_) { }
  });
})();
