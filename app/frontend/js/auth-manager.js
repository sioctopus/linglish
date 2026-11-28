/**
 * AuthManager - Centralized Authentication Handling
 * Keeps a 30-day sliding login (90-day ceiling) and a 1-hour data credential.
 * A credential that cannot be decoded locally is left in place; only a real
 * expiry with no refresh session is cleared.
 */
(function (window) {
    function isStorageAvailable(type) {
        try {
            const storage = window[type];
            const x = '__storage_test__';
            storage.setItem(x, x);
            storage.removeItem(x);
            return true;
        } catch (e) {
            return false;
        }
    }

    const CookieStore = {
        getItem: function (sKey) {
            if (!sKey) { return null; }
            try {
                return decodeURIComponent(document.cookie.replace(new RegExp("(?:(?:^|.*;)\\s*" + encodeURIComponent(sKey).replace(/[\-\.\+\*]/g, "\\$&") + "\\s*\\=\\s*([^;]*).*$)|^.*$"), "$1")) || null;
            } catch (_) { return null; }
        },
        setItem: function (sKey, sValue, vEnd, sPath, sDomain, bSecure) {
            if (!sKey || /^(?:expires|max\-age|path|domain|secure)$/i.test(sKey)) { return false; }
            var sExpires = "";
            if (vEnd) {
                switch (vEnd.constructor) {
                    case Number:
                        sExpires = vEnd === Infinity ? "; expires=Fri, 31 Dec 9999 23:59:59 GMT" : "; max-age=" + vEnd;
                        break;
                    case String:
                        sExpires = "; expires=" + vEnd;
                        break;
                    case Date:
                        sExpires = "; expires=" + vEnd.toUTCString();
                        break;
                }
            }
            try {
                document.cookie = encodeURIComponent(sKey) + "=" + encodeURIComponent(sValue) + sExpires + (sDomain ? "; domain=" + sDomain : "") + (sPath ? "; path=" + sPath : "; path=/") + (bSecure ? "; secure" : "");
                return this.getItem(sKey) === String(sValue);
            } catch (_) { return false; }
        },
        removeItem: function (sKey, sPath, sDomain) {
            if (!this.hasItem(sKey)) { return false; }
            try {
                document.cookie = encodeURIComponent(sKey) + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT" + (sDomain ? "; domain=" + sDomain : "") + (sPath ? "; path=" + sPath : "; path=/");
                return true;
            } catch (_) { return false; }
        },
        hasItem: function (sKey) {
            if (!sKey || /^(?:expires|max\-age|path|domain|secure)$/i.test(sKey)) { return false; }
            try {
                return (new RegExp("(?:^|;\\s*)" + encodeURIComponent(sKey).replace(/[\-\.\+\*]/g, "\\$&") + "\\s*\\=")).test(document.cookie);
            } catch (_) { return false; }
        }
    };

    const MemoryStore = {
        _data: {},
        getItem: function (k) { return this._data[k] || null; },
        setItem: function (k, v) { this._data[k] = String(v); },
        removeItem: function (k) { delete this._data[k]; }
    };

    const useLocalStorage = isStorageAvailable('localStorage');
    const useSessionStorage = isStorageAvailable('sessionStorage');
    const useCookies = navigator.cookieEnabled;
    let mediaClearPromise = null;
    let refreshInFlight = null;
    let memoryRefresh = null;
    let credentialRevision = 0;
    let terminalFailure = null;
    let authFailureHandler = null;
    const originalFetch = window.fetch ? window.fetch.bind(window) : null;

    const REFRESH_KEY = 'linglish_refresh_token';
    const REFRESH_SESSION_ONLY_COOKIE = 'linglish_refresh_session_only';
    const DEVICE_KEY = 'linglish_device_id';
    const SESSION_MAX_AGE = 60 * 60 * 24 * 90;
    const RENEWAL_MARGIN = 300;
    const REFRESH_URL = '/auth/refresh';

    function clearMediaSession() {
        if (mediaClearPromise) return mediaClearPromise;
        const request = window.LinglishMediaSession
            ? window.LinglishMediaSession.clear()
            : originalFetch
                ? originalFetch('/auth/media-session', { method: 'DELETE', credentials: 'include' })
                : Promise.resolve();
        const serialized = Promise.resolve(request).catch(function () { });
        const tracked = serialized.finally(function () {
            if (mediaClearPromise === tracked) mediaClearPromise = null;
        });
        mediaClearPromise = tracked;
        return tracked;
    }

    function storageGet(type, key) {
        try { return window[type].getItem(key); } catch (e) { return null; }
    }

    function storageSet(type, key, value) {
        try { window[type].setItem(key, value); return true; } catch (e) { return false; }
    }

    function storageRemove(type, key) {
        try { window[type].removeItem(key); } catch (e) { }
    }

    function usable(value) {
        return value && value !== 'null' && value !== 'undefined';
    }

    function decodeJwtPayload(token) {
        if (!token || typeof token !== 'string') return null;
        const parts = token.split('.');
        if (parts.length < 2 || !parts[1]) return null;
        try {
            let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            while (b64.length % 4) b64 += '=';
            return JSON.parse(atob(b64));
        } catch (err) {
            return null;
        }
    }

    function accessIdentity(token) {
        const payload = decodeJwtPayload(token);
        if (payload?.sub == null) return null;
        return {
            id: String(payload.sub),
            isGuest: /^guest_[a-z0-9]+@temp\.linglish\.local$/i.test(String(payload.email || '')),
        };
    }

    function tokenSubject(token) {
        return accessIdentity(token)?.id ?? null;
    }

    function accessExpired(token) {
        const payload = decodeJwtPayload(token);
        if (!payload || typeof payload.exp !== 'number') return false;
        return payload.exp < Math.floor(Date.now() / 1000);
    }

    function accessSecondsLeft(token) {
        const payload = decodeJwtPayload(token);
        if (!payload || typeof payload.exp !== 'number') return Number.POSITIVE_INFINITY;
        return payload.exp - Math.floor(Date.now() / 1000);
    }

    // Old clients read both aliases. This ordering is shared by startup,
    // normal reads, account switching and logout.
    const ACCESS_KEYS = ['authToken', 'linglish_token'];

    function webAccessStore(name, type, remember) {
        return {
            name,
            remember,
            read: key => storageGet(type, key),
            write: (key, value) => storageSet(type, key, value),
            remove: key => storageRemove(type, key),
        };
    }

    const accessStores = [
        useLocalStorage && webAccessStore('local', 'localStorage', true),
        useSessionStorage && webAccessStore('session', 'sessionStorage', false),
        useCookies && {
            name: 'cookie',
            read: key => CookieStore.getItem(key),
            write: (key, value, remember) => CookieStore.setItem(key, value, remember ? SESSION_MAX_AGE : null),
            remove: key => CookieStore.removeItem(key),
        },
        {
            name: 'memory',
            read: key => MemoryStore.getItem(key),
            write: (key, value) => { MemoryStore.setItem(key, value); return true; },
            remove: key => MemoryStore.removeItem(key),
        },
    ].filter(Boolean);

    function readStoredAccess(store) {
        return store.read(ACCESS_KEYS[0]) || store.read(ACCESS_KEYS[1]);
    }

    function clearAccessStore(store) {
        for (const key of ACCESS_KEYS) store.remove(key);
    }

    function clearStoredTokens() {
        for (const store of accessStores) clearAccessStore(store);
    }

    function readRawAccess() {
        for (const store of accessStores) {
            const token = readStoredAccess(store);
            if (usable(token)) return token;
        }
        return null;
    }

    function persistAccess(token, remember) {
        for (const [index, store] of accessStores.entries()) {
            if (store.remember !== undefined && store.remember !== Boolean(remember)) continue;
            try {
                if (ACCESS_KEYS.every(key => store.write(key, token, remember))) {
                    for (const shadowing of accessStores.slice(0, index)) clearAccessStore(shadowing);
                    return true;
                }
            } catch (error) {
                console.warn('[AuthManager] Access storage failed in ' + store.name, error.message);
            }
        }
        return false;
    }

    function persistSession(token, remember, refresh, deviceId) {
        if (!persistAccess(token, remember)) return false;
        if (refresh) writeRefresh(refresh, Boolean(remember));
        if (deviceId) writeDeviceId(deviceId);
        return true;
    }

    function writeRefresh(token, remember) {
        if (!usable(token)) return;
        clearRefresh();
        if (remember && useLocalStorage && storageSet('localStorage', REFRESH_KEY, token)) return;
        if (!remember && useSessionStorage && storageSet('sessionStorage', REFRESH_KEY, token)) return;
        if (useCookies && writeRefreshCookie(token, remember)) return;
        if (remember && !useLocalStorage && useSessionStorage && storageSet('sessionStorage', REFRESH_KEY, token)) return;
        memoryRefresh = { token, remember };
    }

    function writeRefreshCookie(token, remember) {
        if (remember) return CookieStore.setItem(REFRESH_KEY, token, SESSION_MAX_AGE);
        const sessionId = decodeJwtPayload(token)?.sid;
        if (typeof sessionId !== 'string' || !sessionId
            || !CookieStore.setItem(REFRESH_SESSION_ONLY_COOKIE, sessionId)) return false;
        if (CookieStore.setItem(REFRESH_KEY, token)
            && CookieStore.getItem(REFRESH_SESSION_ONLY_COOKIE) === sessionId) return true;
        CookieStore.removeItem(REFRESH_KEY);
        CookieStore.removeItem(REFRESH_SESSION_ONLY_COOKIE);
        return false;
    }

    function readRefresh() {
        const local = useLocalStorage ? storageGet('localStorage', REFRESH_KEY) : null;
        if (usable(local)) return { token: local, remember: true };
        const session = useSessionStorage ? storageGet('sessionStorage', REFRESH_KEY) : null;
        if (usable(session)) return { token: session, remember: false };
        const cookie = useCookies ? CookieStore.getItem(REFRESH_KEY) : null;
        if (usable(cookie)) {
            const temporarySession = CookieStore.getItem(REFRESH_SESSION_ONLY_COOKIE);
            return { token: cookie, remember: !temporarySession || decodeJwtPayload(cookie)?.sid !== temporarySession };
        }
        return memoryRefresh;
    }

    function clearRefresh() {
        storageRemove('localStorage', REFRESH_KEY);
        storageRemove('sessionStorage', REFRESH_KEY);
        CookieStore.removeItem(REFRESH_KEY);
        CookieStore.removeItem(REFRESH_SESSION_ONLY_COOKIE);
        memoryRefresh = null;
    }

    function writeDeviceId(id) {
        if (!usable(id)) return;
        if (!(useLocalStorage && storageSet('localStorage', DEVICE_KEY, id))) {
            MemoryStore.setItem(DEVICE_KEY, id);
        }
    }

    function getDeviceId(refreshToken = readRefresh()?.token) {
        const saved = useLocalStorage && storageGet('localStorage', DEVICE_KEY);
        const issued = decodeJwtPayload(refreshToken)?.did;
        const cached = MemoryStore.getItem(DEVICE_KEY);
        const device = [saved, issued, cached].find(value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(value));
        if (device) return device;
        const bytes = new Uint8Array(16);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            window.crypto.getRandomValues(bytes);
        } else {
            for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
        }
        const id = Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        writeDeviceId(id);
        return id;
    }

    function requestUrl(input) {
        if (typeof input === 'string') return input;
        if (input && typeof input.url === 'string') return input.url;
            if (input && typeof input.href === 'string') return input.href;
        return '';
    }

    function isSessionEndpoint(pathname) {
        return /\/auth\/(?:login|register|guest|refresh|oauth\/session)$/.test(pathname);
    }

    function requestAccess(input, init) {
        try {
            const headers = new Headers(init?.headers ?? input?.headers);
            const auth = headers.get('Authorization') || '';
            return auth.match(/^Bearer\s+(\S+)$/i)?.[1] || null;
        } catch (_) {
            return null;
        }
    }

    function sameAccessSession(sent, current) {
        if (!sent || !current) return false;
        if (sent === current) return true;
        const before = decodeJwtPayload(sent);
        const after = decodeJwtPayload(current);
        return before?.sub != null && after?.sub != null
            && String(before.sub) === String(after.sub) && before.sid === after.sid;
    }

    function conflictsWithSession(firstToken, secondToken) {
        const first = decodeJwtPayload(firstToken);
        const second = decodeJwtPayload(secondToken);
        return (first?.sub != null && second?.sub != null && String(first.sub) !== String(second.sub))
            || (first?.sid != null && second?.sid != null && first.sid !== second.sid);
    }

    function startCredentialChange() {
        refreshInFlight = null;
        terminalFailure = null;
        return ++credentialRevision;
    }

    function clearSessionPreferences() {
        try { localStorage.removeItem('linglish_stage_type_scale'); } catch (_) { }
        try { sessionStorage.removeItem('linglish_stage_type_scale'); } catch (_) { }
    }

    function clearLocalCredentials() {
        startCredentialChange();
        clearStoredTokens();
        clearRefresh();
        clearSessionPreferences();
    }

    console.log(`[AuthManager] Storage Status: LS=${useLocalStorage}, SS=${useSessionStorage}, Cookies=${useCookies}`);

    async function installAccess(token, remember, revision, { issued, resetLocal = false } = {}) {
        const previousToken = readRawAccess();
        const previousSub = tokenSubject(previousToken);
        const nextSub = tokenSubject(token);
        const accountChanged = previousSub && nextSub && previousSub !== nextSub;
        if (issued || (previousToken && previousToken !== token)) clearStoredTokens();
        if (issued) clearRefresh();
        if (resetLocal) clearSessionPreferences();

        if (resetLocal || accountChanged) await clearMediaSession();
        else if (mediaClearPromise) await mediaClearPromise;

        // Explicit login cleared the previous stores. A later tab may have
        // installed its own session while this page was waiting on media.
        if (revision !== credentialRevision || (issued && (readRawAccess() || readRefresh()))) return false;
        const refresh = issued ? issued.refresh_token : readRefresh()?.token;
        return persistSession(token, remember, refresh, issued?.device_id);
    }

    const AuthManager = {
        setAuthFailureHandler: function (handler) {
            authFailureHandler = typeof handler === 'function' ? handler : null;
        },

        setToken: async function (token, remember) {
            if (!token) {
                console.warn('[AuthManager] setToken: no token provided');
                return false;
            }

            return installAccess(token, remember, startCredentialChange());
        },

        saveLogin: async function (payload, remember, { resetLocal = false } = {}) {
            const data = payload || {};
            const token = data.access_token || data.token || data.accessToken;
            if (typeof token !== 'string' || !usable(token)) return false;
            return installAccess(token, remember !== false, startCredentialChange(), { issued: data, resetLocal });
        },

        getToken: function () {
            const refresh = readRefresh();
            let stale = null;
            for (const store of accessStores) {
                const token = readStoredAccess(store);
                if (!usable(token)) continue;
                if (accessExpired(token)) {
                    if (refresh) {
                        stale = stale || token;
                        continue;
                    }
                    console.warn('[AuthManager] Access credential expired in ' + store.name + ', removing that copy');
                    clearAccessStore(store);
                    continue;
                }
                return token;
            }
            if (stale) {
                this.ensureSession();
                return stale;
            }
            return null;
        },

        getAccessIdentity: accessIdentity,

        getTokenForSession: function (owner) {
            if (!owner) return null;
            const current = this.getToken();
            return sameAccessSession(owner, current) ? current : null;
        },

        discardRejectedAccess: function (sent, status, data) {
            const current = readRawAccess();
            // A managed replay may observe a ban after rotating the access value.
            const banned = status === 403 && isBanned(data) && sameAccessSession(sent, current);
            const unrenewable = status === 401 && sent && sent === current && !readRefresh();
            if (banned || unrenewable) {
                return this.clearToken({ skipRevoke: true });
            }
        },

        isTokenExpired: function (token) {
            if (!token || typeof token !== 'string') return true;
            const parts = token.split('.');
            if (parts.length !== 3) return true;
            const payload = decodeJwtPayload(token);
            if (!payload) return false;
            if (typeof payload.exp !== 'number') return false;
            return payload.exp < Math.floor(Date.now() / 1000);
        },

        clearToken: function (options) {
            const refresh = readRefresh()?.token;
            const access = readRawAccess();
            clearLocalCredentials();
            const jobs = [];
            if (!(options && options.skipRevoke) && originalFetch && (refresh || access)) {
                const headers = { 'Content-Type': 'application/json' };
                if (access) headers.Authorization = 'Bearer ' + access;
                jobs.push(originalFetch('/auth/logout', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: headers,
                    body: JSON.stringify({ refresh_token: refresh || undefined, device_id: getDeviceId(refresh) }),
                }).catch(function () { }));
            }
            if (!(options && options.skipMediaSession)) jobs.push(clearMediaSession());
            return Promise.all(jobs).then(function () { });
        },

        isLoggedIn: function () {
            return !!this.getToken() || !!readRefresh();
        },

        isValidTokenFormat: function (token) {
            if (!token || typeof token !== 'string') return false;
            if (token === 'undefined' || token === 'null') return false;
            const parts = token.split('.');
            return parts.length === 3;
        },

        ensureSession: function (options) {
            const force = Boolean(options && options.force);
            if (refreshInFlight) return refreshInFlight;
            const current = readRawAccess();
            if (!force && current && accessSecondsLeft(current) > RENEWAL_MARGIN) return Promise.resolve(current);
            const run = refreshAccess();
            const tracked = run.finally(function () {
                if (refreshInFlight === tracked) refreshInFlight = null;
            });
            refreshInFlight = tracked;
            return tracked;
        },

        healthCheck: function () {
            try {
                const token = readRawAccess();
                if (token && !this.isValidTokenFormat(token) && !readRefresh()) {
                    console.warn('[AuthManager] Invalid token detected, clearing...');
                    clearLocalCredentials();
                }
                return true;
            } catch (e) {
                console.error('[AuthManager] Health check failed:', e);
                return false;
            }
        },

        versionCheck: function (currentVersion) {
            const VERSION_KEY = 'linglish_app_version';
            try {
                let storedVersion = null;
                if (useLocalStorage) storedVersion = localStorage.getItem(VERSION_KEY);
                else if (useCookies) storedVersion = CookieStore.getItem(VERSION_KEY);
                else storedVersion = MemoryStore.getItem(VERSION_KEY);

                if (storedVersion !== currentVersion) {
                    console.log('[AuthManager] App version changed. Login session kept.', {
                        stored: storedVersion,
                        current: currentVersion
                    });
                    if (useLocalStorage) localStorage.setItem(VERSION_KEY, currentVersion);
                    else if (useCookies) CookieStore.setItem(VERSION_KEY, currentVersion, Infinity);
                    else MemoryStore.setItem(VERSION_KEY, currentVersion);
                }
                return true;
            } catch (e) {
                console.error('[AuthManager] Version check failed:', e);
                return false;
            }
        }
    };

    function readRenewalAttempt() {
        const refresh = readRefresh();
        return { refresh: refresh?.token, current: readRawAccess(), remember: refresh?.remember, revision: credentialRevision };
    }

    function ownsRenewalResult(attempt) {
        if (attempt.revision !== credentialRevision || readRawAccess() !== attempt.current) return false;
        const refresh = readRefresh();
        return refresh?.token === attempt.refresh && refresh?.remember === attempt.remember;
    }

    function renewalRequest(refresh) {
        const deviceId = getDeviceId(refresh);
        return {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Linglish-Device': deviceId },
            body: JSON.stringify({ refresh_token: refresh, device_id: deviceId }),
        };
    }

    function finishRenewal(attempt, status, data) {
        if (!ownsRenewalResult(attempt)) return null;
        const token = data?.access_token;
        if (status === 200 && typeof token === 'string' && usable(token)) {
            const refresh = data.refresh_token || attempt.refresh;
            if (conflictsWithSession(attempt.current, token) || conflictsWithSession(attempt.refresh, token)
                || conflictsWithSession(refresh, token)) return attempt.current;
            return persistSession(token, attempt.remember, refresh, data.device_id) ? token : null;
        }
        const reason = terminalRefreshReason(status, data);
        if (reason) {
            clearLocalCredentials();
            terminalFailure = { revision: attempt.revision, reason };
            return null;
        }
        return attempt.current;
    }

    async function refreshAccess() {
        const attempt = readRenewalAttempt();
        if (!attempt.refresh || !originalFetch) {
            return attempt.current && !accessExpired(attempt.current) ? attempt.current : null;
        }
        try {
            const response = await originalFetch(REFRESH_URL, renewalRequest(attempt.refresh));
            const data = await response.json().catch(function () { return {}; });
            if (response.status === 200 && data?.access_token && mediaClearPromise) {
                if (!ownsRenewalResult(attempt)) return null;
                await mediaClearPromise;
            }
            return finishRenewal(attempt, response.status, data);
        } catch (err) {
            console.warn('[AuthManager] Session refresh skipped:', err && err.message ? err.message : err);
            return ownsRenewalResult(attempt) ? attempt.current : null;
        }
    }

    function sameOriginPath(input) {
        const url = requestUrl(input);
        if (input && !url) return null;
        try {
            const page = new URL(window.location.href);
            const target = new URL(url, page);
            return target.origin === page.origin ? target.pathname : null;
        } catch (_) {
            return /^(?:\/(?!\/)|\.\.?\/)/.test(url) && !url.includes('\\') ? url.split(/[?#]/)[0] : null;
        }
    }

    function ignoresExpiryNotice(pathname) {
        return /\/auth\/(?:login|register|guest|refresh|logout|password-reset|email-verification|oauth)(?:\/|$)/.test(pathname)
            || pathname === '/track/event';
    }

    function isBanned(data) {
        return String(data?.message || '').toUpperCase() === 'BANNED';
    }

    function terminalRefreshReason(status, data) {
        if (status === 401) return 'expired';
        if (status === 403 && isBanned(data)) return 'banned';
        return null;
    }

    function ownsFailure(revision, owner) {
        if (revision !== credentialRevision && revision !== terminalFailure?.revision) return false;
        const current = readRawAccess() || readRefresh()?.token;
        if (!current) return revision === terminalFailure?.revision || !owner;
        return revision === credentialRevision && sameAccessSession(owner, current);
    }

    async function reportAuthFailure(response, pathname, revision, owner, sentAccess) {
        if (!authFailureHandler || (response?.status !== 401 && response?.status !== 403)
            || !ownsFailure(revision, owner)) return;
        try {
            if (response?.status === 403) {
                const data = await response.clone().json();
                if (isBanned(data) && ownsFailure(revision, owner)) {
                    authFailureHandler('banned');
                }
            } else if (response?.status === 401 && !ignoresExpiryNotice(pathname) && (sentAccess || !owner)) {
                authFailureHandler(terminalFailure?.revision === revision ? terminalFailure.reason : 'expired');
            }
        } catch (_) { }
    }

    if (originalFetch) {
        window.fetch = function (input, init) {
            const pathname = sameOriginPath(input);
            if (pathname === null) return originalFetch(input, init);
            const revision = credentialRevision;
            const sessionRequest = isSessionEndpoint(pathname);
            const signsOut = /\/auth\/logout$/.test(pathname);
            const sentAccess = !sessionRequest && !signsOut ? requestAccess(input, init) : null;
            const owner = sentAccess || (authFailureHandler ? readRawAccess() || readRefresh()?.token : null);
            let retryInput = input;
            try { if (sentAccess && typeof input?.clone === 'function') retryInput = input.clone(); }
            catch (_) { retryInput = null; }

            const nextInit = sessionRequest || signsOut
                ? Object.assign({}, init, {
                    headers: (function () {
                        const headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
                        if (!headers.has('X-Linglish-Device')) headers.set('X-Linglish-Device', getDeviceId());
                        return headers;
                    })()
                })
                : init;
            return originalFetch(input, nextInit).then(async function (response) {
                if (revision !== credentialRevision) {
                    await reportAuthFailure(response, pathname, revision, owner, sentAccess);
                    return response;
                }
                const current = response?.status === 401 && sentAccess ? readRawAccess() : null;
                if (response?.status === 401 && retryInput && sameAccessSession(sentAccess, current || readRefresh()?.token)) {
                    const renewed = current !== sentAccess && current && !accessExpired(current)
                        ? current : await AuthManager.ensureSession({ force: true });
                    if (revision === credentialRevision && sameAccessSession(sentAccess, renewed)
                        && sameAccessSession(sentAccess, readRawAccess() || readRefresh()?.token)
                        && renewed !== sentAccess && !accessExpired(renewed)) {
                        const headers = new Headers(init?.headers ?? input?.headers);
                        headers.set('Authorization', 'Bearer ' + renewed);
                        response = await originalFetch(retryInput, { ...init, headers });
                    } else if (readRefresh()) {
                        return response;
                    }
                }
                await reportAuthFailure(response, pathname, revision, owner, sentAccess);
                return response;
            });
        };
    }

    function refreshAccessBlocking() {
        const attempt = readRenewalAttempt();
        if (!attempt.refresh) return attempt.current && !accessExpired(attempt.current) ? attempt.current : null;
        if (attempt.current && accessSecondsLeft(attempt.current) > RENEWAL_MARGIN) return attempt.current;
        if (typeof XMLHttpRequest !== 'function') return attempt.current;
        try {
            const request = renewalRequest(attempt.refresh);
            const xhr = new XMLHttpRequest();
            xhr.open(request.method, REFRESH_URL, false);
            for (const [name, value] of Object.entries(request.headers)) xhr.setRequestHeader(name, value);
            xhr.send(request.body);
            const data = xhr.status === 200 || xhr.status === 403 ? JSON.parse(xhr.responseText || '{}') : null;
            return finishRenewal(attempt, xhr.status, data);
        } catch (err) {
            console.warn('[AuthManager] Session refresh skipped:', err && err.message ? err.message : err);
            return ownsRenewalResult(attempt) ? attempt.current : null;
        }
    }

    const APP_VERSION = '2024.12.16.002';

    try {
        AuthManager.versionCheck(APP_VERSION);
        AuthManager.healthCheck();
        AuthManager.ready = Promise.resolve(refreshAccessBlocking());
    } catch (e) {
        console.error('[AuthManager] Initialization checks failed:', e);
        AuthManager.ready = Promise.resolve(null);
    }

    window.AuthManager = AuthManager;

})(window);
