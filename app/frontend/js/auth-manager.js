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
            return decodeURIComponent(document.cookie.replace(new RegExp("(?:(?:^|.*;)\\s*" + encodeURIComponent(sKey).replace(/[\-\.\+\*]/g, "\\$&") + "\\s*\\=\\s*([^;]*).*$)|^.*$"), "$1")) || null;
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
            document.cookie = encodeURIComponent(sKey) + "=" + encodeURIComponent(sValue) + sExpires + (sDomain ? "; domain=" + sDomain : "") + (sPath ? "; path=" + sPath : "; path=/") + (bSecure ? "; secure" : "");
            return true;
        },
        removeItem: function (sKey, sPath, sDomain) {
            if (!this.hasItem(sKey)) { return false; }
            document.cookie = encodeURIComponent(sKey) + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT" + (sDomain ? "; domain=" + sDomain : "") + (sPath ? "; path=" + sPath : "; path=/");
            return true;
        },
        hasItem: function (sKey) {
            if (!sKey || /^(?:expires|max\-age|path|domain|secure)$/i.test(sKey)) { return false; }
            return (new RegExp("(?:^|;\\s*)" + encodeURIComponent(sKey).replace(/[\-\.\+\*]/g, "\\$&") + "\\s*\\=")).test(document.cookie);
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
    let refreshPersistent = true;
    let credentialRevision = 0;
    let terminalFailure = null;
    let authFailureHandler = null;
    const originalFetch = window.fetch ? window.fetch.bind(window) : null;

    const REFRESH_KEY = 'linglish_refresh_token';
    const DEVICE_KEY = 'linglish_device_id';
    const SESSION_MAX_AGE = 60 * 60 * 24 * 90;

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

    function tokenSubject(token) {
        const payload = decodeJwtPayload(token);
        return payload && payload.sub != null ? String(payload.sub) : null;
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
        const refresh = readRefresh();
        if (refresh) writeRefresh(refresh, Boolean(remember));
        for (const store of accessStores) {
            if (store.remember !== undefined && store.remember !== Boolean(remember)) continue;
            try {
                if (ACCESS_KEYS.every(key => store.write(key, token, remember))) return true;
            } catch (error) {
                console.warn('[AuthManager] Access storage failed in ' + store.name, error.message);
            }
        }
        return false;
    }

    function writeRefresh(token, remember) {
        if (!usable(token)) return;
        refreshPersistent = remember !== false;
        storageRemove('localStorage', REFRESH_KEY);
        storageRemove('sessionStorage', REFRESH_KEY);
        CookieStore.removeItem(REFRESH_KEY);
        MemoryStore.removeItem(REFRESH_KEY);
        if (refreshPersistent && useLocalStorage && storageSet('localStorage', REFRESH_KEY, token)) return;
        if (!refreshPersistent && useSessionStorage && storageSet('sessionStorage', REFRESH_KEY, token)) return;
        if (useCookies && CookieStore.setItem(REFRESH_KEY, token, refreshPersistent ? SESSION_MAX_AGE : null)) return;
        if (refreshPersistent && useLocalStorage === false && useSessionStorage && storageSet('sessionStorage', REFRESH_KEY, token)) return;
        MemoryStore.setItem(REFRESH_KEY, token);
    }

    function readRefresh() {
        const local = useLocalStorage ? storageGet('localStorage', REFRESH_KEY) : null;
        if (usable(local)) { refreshPersistent = true; return local; }
        const session = useSessionStorage ? storageGet('sessionStorage', REFRESH_KEY) : null;
        if (usable(session)) { refreshPersistent = false; return session; }
        const cookie = useCookies ? CookieStore.getItem(REFRESH_KEY) : null;
        if (usable(cookie)) { refreshPersistent = true; return cookie; }
        const memory = MemoryStore.getItem(REFRESH_KEY);
        if (usable(memory)) return memory;
        return null;
    }

    function clearRefresh() {
        storageRemove('localStorage', REFRESH_KEY);
        storageRemove('sessionStorage', REFRESH_KEY);
        CookieStore.removeItem(REFRESH_KEY);
        MemoryStore.removeItem(REFRESH_KEY);
    }

    function writeDeviceId(id) {
        if (!usable(id)) return;
        if (!(useLocalStorage && storageSet('localStorage', DEVICE_KEY, id))) {
            MemoryStore.setItem(DEVICE_KEY, id);
        }
    }

    function getDeviceId() {
        const existing = (useLocalStorage && storageGet('localStorage', DEVICE_KEY)) || MemoryStore.getItem(DEVICE_KEY);
        if (usable(existing) && /^[A-Za-z0-9_-]{16,80}$/.test(existing)) return existing;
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

    async function captureIssuedSession(response, revision) {
        if (!response || typeof response.clone !== 'function') return;
        try {
            const data = await response.clone().json();
            if (revision !== credentialRevision || !data || typeof data !== 'object') return;
            if (data.device_id) writeDeviceId(data.device_id);
            if (data.refresh_token) writeRefresh(data.refresh_token, true);
        } catch (_) { }
    }

    function startCredentialChange() {
        refreshInFlight = null;
        terminalFailure = null;
        return ++credentialRevision;
    }

    function clearLocalCredentials() {
        startCredentialChange();
        clearStoredTokens();
        clearRefresh();
        try { localStorage.removeItem('linglish_stage_type_scale'); } catch (_) { }
        try { sessionStorage.removeItem('linglish_stage_type_scale'); } catch (_) { }
    }

    console.log(`[AuthManager] Storage Status: LS=${useLocalStorage}, SS=${useSessionStorage}, Cookies=${useCookies}`);

    async function installAccess(token, remember, revision) {
        const previousToken = readRawAccess();
        if (previousToken && previousToken !== token) {
            const previousSub = tokenSubject(previousToken);
            const nextSub = tokenSubject(token);
            clearStoredTokens();
            if (previousSub && nextSub && previousSub !== nextSub) {
                await clearMediaSession();
            }
        } else if (mediaClearPromise) {
            await mediaClearPromise;
        }

        return revision === credentialRevision && persistAccess(token, remember);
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

        saveLogin: async function (payload, remember) {
            const data = payload || {};
            const revision = startCredentialChange();
            if (data.device_id) writeDeviceId(data.device_id);
            if (data.refresh_token) writeRefresh(data.refresh_token, remember !== false);
            const token = data.access_token || data.token || data.accessToken;
            if (!token) return false;
            return installAccess(token, remember !== false, revision);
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
            const refresh = readRefresh();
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
                    body: JSON.stringify({ refresh_token: refresh || undefined, device_id: getDeviceId() }),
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
            if (!force && current && accessSecondsLeft(current) > 300) return Promise.resolve(current);
            const run = refreshAccess({ force: force });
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

    async function refreshAccess(options) {
        const refresh = readRefresh();
        const current = readRawAccess();
        const remember = refreshPersistent;
        const revision = credentialRevision;
        const ownsResult = () => revision === credentialRevision && readRefresh() === refresh && readRawAccess() === current;
        const force = Boolean(options && options.force);
        if (!refresh || !originalFetch) {
            return current && !accessExpired(current) ? current : null;
        }
        if (!force && current && accessSecondsLeft(current) > 300) return current;
        try {
            const response = await originalFetch('/auth/refresh', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Linglish-Device': getDeviceId(),
                },
                body: JSON.stringify({ refresh_token: refresh, device_id: getDeviceId() }),
            });
            const data = await response.json().catch(function () { return {}; });
            if (!ownsResult()) return null;
            if (response.ok && data && data.access_token) {
                if (!await installAccess(data.access_token, remember, revision) || revision !== credentialRevision) return null;
                if (data.device_id) writeDeviceId(data.device_id);
                writeRefresh(data.refresh_token || refresh, remember);
                return data.access_token;
            }
            const reason = terminalRefreshReason(response.status, data);
            if (reason) {
                clearLocalCredentials();
                terminalFailure = { revision, reason };
                return null;
            }
            return current || null;
        } catch (err) {
            console.warn('[AuthManager] Session refresh skipped:', err && err.message ? err.message : err);
            return ownsResult() ? current : null;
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
        const current = readRawAccess() || readRefresh();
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
            const issuesSession = isSessionEndpoint(pathname);
            const signsOut = /\/auth\/logout$/.test(pathname);
            const sentAccess = !issuesSession && !signsOut ? requestAccess(input, init) : null;
            const owner = sentAccess || (authFailureHandler ? readRawAccess() || readRefresh() : null);
            let retryInput = input;
            try { if (sentAccess && typeof input?.clone === 'function') retryInput = input.clone(); }
            catch (_) { retryInput = null; }

            const nextInit = issuesSession || signsOut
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
                if (response?.ok && issuesSession) await captureIssuedSession(response, revision);
                const current = response?.status === 401 && sentAccess ? readRawAccess() : null;
                if (response?.status === 401 && retryInput && sameAccessSession(sentAccess, current || readRefresh())) {
                    const renewed = current !== sentAccess && current && !accessExpired(current)
                        ? current : await AuthManager.ensureSession({ force: true });
                    if (revision === credentialRevision && sameAccessSession(sentAccess, renewed)
                        && sameAccessSession(sentAccess, readRawAccess() || readRefresh())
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
        const refresh = readRefresh();
        const current = readRawAccess();
        if (!refresh) return current && !accessExpired(current) ? current : null;
        if (current && accessSecondsLeft(current) > 300) return current;
        if (typeof XMLHttpRequest !== 'function') return current || null;
        try {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/auth/refresh', false);
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.setRequestHeader('X-Linglish-Device', getDeviceId());
            xhr.send(JSON.stringify({ refresh_token: refresh, device_id: getDeviceId() }));
            const data = xhr.status === 200 || xhr.status === 403 ? JSON.parse(xhr.responseText || '{}') : null;
            if (xhr.status === 200) {
                if (data && data.access_token) {
                    if (data.device_id) writeDeviceId(data.device_id);
                    writeRefresh(data.refresh_token || refresh, refreshPersistent);
                    persistAccess(data.access_token, refreshPersistent);
                    return data.access_token;
                }
            }
            if (terminalRefreshReason(xhr.status, data)) {
                clearLocalCredentials();
                return null;
            }
        } catch (err) {
            console.warn('[AuthManager] Session refresh skipped:', err && err.message ? err.message : err);
        }
        return current || null;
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
