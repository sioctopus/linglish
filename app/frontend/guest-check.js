/**
 * 游客权限检查工具
 * 用于限制游客用户的某些操作
 */
(function() {
  if (typeof window === 'undefined') return;

  /**
   * 检查当前用户是否为游客
   * @returns {boolean} 是否为游客
   */
  function isGuest() {
    try {
      const isGuestFlag = localStorage.getItem('is_guest');
      return isGuestFlag === 'true';
    } catch (e) {
      return false;
    }
  }

  /**
   * 获取游客ID
   * @returns {string|null} 游客ID
   */
  function getGuestId() {
    try {
      if (!isGuest()) return null;
      return localStorage.getItem('guest_id') || null;
    } catch (e) {
      return null;
    }
  }

  function clearGuestFlags() {
    for (const storage of ['localStorage', 'sessionStorage']) {
      for (const key of ['is_guest', 'isGuest', 'guest_id']) {
        try { window[storage].removeItem(key); } catch (_) { }
      }
    }
  }

  /**
   * 显示游客限制提示
   * @param {string} feature - 功能名称
   */
  function showGuestRestriction(feature) {
    const message = `游客模式下无法使用【${feature}】功能\n\n请注册正式账号以使用完整功能`;
    alert(message);
  }

  /**
   * 检查并阻止游客操作
   * @param {string} feature - 功能名称
   * @returns {boolean} 是否应该阻止操作（true=阻止，false=允许）
   */
  function checkGuestRestriction(feature) {
    if (isGuest()) {
      showGuestRestriction(feature);
      return true; // 阻止操作
    }
    return false; // 允许操作
  }

  /**
   * 为元素添加游客限制
   * @param {string} selector - CSS选择器
   * @param {string} feature - 功能名称
   */
  function restrictForGuest(selector, feature) {
    if (!isGuest()) return;

    const elements = document.querySelectorAll(selector);
    elements.forEach(element => {
      element.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showGuestRestriction(feature);
      }, true);

      // 添加视觉提示
      element.style.opacity = '0.6';
      element.style.cursor = 'not-allowed';
      element.title = `游客模式下无法使用此功能`;
    });
  }

  /**
   * 在页面上显示游客提示横幅
   */
  function showGuestBanner() {
    if (!isGuest()) return;

    const guestId = getGuestId();
    // Determine the correct registration page based on current page type
    const path = String(location.pathname || '').toLowerCase();

    // 判断是否为移动端页面
    // 1. 路径包含 'mobile-' (如 mobile-auth.html, mobile-explore.html)
    // 2. 是 video-reader.html (移动端视频页面)
    const isMobilePage = path.includes('mobile-') ||
                         (path.includes('video-reader.html') && !path.includes('desktop'));

    const registerLink = isMobilePage ? './mobile-auth.html?mode=register' : './index-desktop.html?auth=register';

    const banner = document.createElement('div');
    banner.id = 'guest-banner';
    banner.innerHTML = `
      <div style="background: linear-gradient(135deg, #667eea, #764ba2); color: white; padding: 8px 20px; text-align: center; font-size: 13px; position: sticky; top: 0; z-index: 9999; box-shadow: 0 2px 8px rgba(0,0,0,0.2);">
        <span style="margin-right: 8px;">🎭</span>
        <strong>游客模式</strong> (ID: ${guestId || '未知'})
        <span style="margin: 0 10px;">|</span>
        <button id="guest-register-btn" style="background: transparent; border: none; color: white; text-decoration: underline; font-weight: bold; cursor: pointer; font-size: 13px; padding: 0;">注册账号</button>
      </div>
    `;

    const bannerElement = banner.firstElementChild;
    document.body.insertBefore(bannerElement, document.body.firstChild);
    const registerBtn = document.getElementById('guest-register-btn');
    if (registerBtn) {
      registerBtn.addEventListener('click', function(e) {
        e.preventDefault();
        try {
          window.AuthManager?.clearToken({ skipRevoke: true, skipMediaSession: true });
        } catch (_) { }
        clearGuestFlags();
        window.location.replace(registerLink + '&from_guest=1&_t=' + Date.now());
      });
    }
  }

  // 导出到全局
  window.GuestCheck = {
    isGuest,
    getGuestId,
    clearGuestFlags,
    showGuestRestriction,
    checkGuestRestriction,
    restrictForGuest,
    showGuestBanner
  };
})();
